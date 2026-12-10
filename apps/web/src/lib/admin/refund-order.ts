import 'server-only';
import { reclaimPurchaseReward, reclaimReviewReward } from '~/lib/orders/reclaim-reward';
import { prisma } from '@shop/db';
import {
  transition, canRefundOrder, mayHaveMoved, remainingRefund, ORDER_STATUS_LABEL,
  type Actor, type PaymentGateway,
} from '@shop/core';
import { getPaymentGateway } from '~/lib/payments';
import { recordServerEvent } from '~/lib/analytics/server';
import { clearLowStockForVariants } from '~/lib/notifications/low-stock';
import { refundedSoFar } from '~/lib/orders/refund-ledger';
import { reportLedgerMismatch } from '~/lib/errors/ledger';

export class RefundError extends Error {
  constructor(readonly code: string, message: string, readonly status = 409) {
    super(message);
    this.name = 'RefundError';
  }
}

export interface RefundResult {
  readonly orderNo: string;
  readonly orderStatus: 'REFUNDED';
  readonly refunded: number;
  /** 되돌린 재고 수량 합계. 취소분은 이미 풀려 있어 0이다. */
  readonly stockRestored: number;
  readonly pointsReturned: number;
  /** 구매확정으로 줬다가 되가져온 적립. 확정에 이른 적 없는 주문이면 0 이다. */
  readonly rewardReclaimed: number;
  /** 돌려받은 줄의 후기로 줬다가 되가져온 적립 */
  readonly reviewRewardReclaimed: number;
}

/** 결제 환불이 오래 걸려도 잠금을 무한히 쥐지 않는다 */
const LOCK_TIMEOUT_MS = 20_000;

function loadOrder(db: Pick<typeof prisma, 'order'>, orderNo: string) {
  return db.order.findFirst({
    where: { orderNo },
    select: {
      id: true, orderNo: true, status: true, userId: true, browserSessionId: true,
      pointsUsed: true, payable: true, usedCouponId: true, canceledAt: true, confirmedAt: true,
      items: { select: { id: true, variantId: true, quantity: true, canceledAt: true } },
      payment: { select: { id: true, status: true, pgPaymentKey: true, refundedAmount: true } },
    },
  });
}

type LoadedOrder = NonNullable<Awaited<ReturnType<typeof loadOrder>>>;

/** 환불할 수 있는 주문인지 보고, 환불할 결제를 돌려준다 */
function assertRefundable(order: LoadedOrder): { id: string; pgPaymentKey: string; refundedAmount: number } {
  if (order.status === 'REFUNDED') {
    throw new RefundError('ALREADY_REFUNDED', '이미 환불된 주문입니다.');
  }

  /*
   * 상태머신이 허용하지 않는 전이는 여기서 막힌다(취소·반품완료에서만 온다).
   *
   * **core 의 오류를 그대로 흘려보내지 않는다.** `transition` 은
   * `OrderTransitionError` 를 던지는데 창구는 `RefundError` 와
   * `TransitionError` 만 매핑한다 — 그대로 두면 **갈 수 없는 전이가 500** 이
   * 된다. 반품접수 상태에서 환불을 눌러 보다 실제로 그렇게 났다. 화면이 낡은
   * 단추를 들고 있었을 뿐인데 서버 잘못처럼 보인다.
   */
  try {
    transition(order.status, 'REFUNDED');
  } catch {
    throw new RefundError(
      'NOT_REFUNDABLE',
      `${ORDER_STATUS_LABEL[order.status]} 주문은 환불할 수 없습니다. 취소나 반품완료를 거쳐야 합니다.`,
      409,
    );
  }

  const payment = order.payment;
  const captured = payment?.status === 'DONE' || payment?.status === 'PARTIAL_CANCELED';
  if (!payment || !captured || !payment.pgPaymentKey) {
    /**
     * 돈이 나간 적 없으면 환불도 없다.
     *
     * 여기서 그냥 상태만 옮기면 "환불완료" 라고 적히는데 실제로는 아무 일도
     * 일어나지 않는다 — 이 파일이 고치려는 바로 그 상태가 된다.
     */
    throw new RefundError(
      'NOTHING_TO_REFUND',
      `${ORDER_STATUS_LABEL[order.status]} 주문에 환불할 결제가 없습니다.`,
    );
  }
  return { id: payment.id, pgPaymentKey: payment.pgPaymentKey, refundedAmount: payment.refundedAmount };
}

/**
 * 환불.
 *
 * **이 파일이 생기기 전까지 환불은 상태만 바꿨다.** 어드민이 주문을
 * 환불완료로 옮겨도 PG 취소가 나가지 않아, 화면에는 환불됐다고 적히고
 * 돈은 그대로 있었다. 반품을 승인해도 마찬가지였다.
 *
 * 그래서 상태 전이(transitionOrder)와 갈라 두었다. 환불은 외부로 돈을
 * 내보내는 동작이라 상태머신을 옮기는 범용 함수 안에 섞을 것이 아니다.
 * 대신 transitionOrder 는 REFUNDED 로 가는 길을 **막는다** — 그러지 않으면
 * 아무나 이 경로를 우회해 돈 없이 환불완료를 만들 수 있다.
 */
export async function refundOrder(
  orderNo: string,
  actor: Actor,
  reason: string,
  gateway: PaymentGateway = getPaymentGateway(),
): Promise<RefundResult> {
  if (!canRefundOrder(actor)) {
    throw new RefundError('FORBIDDEN', '이 동작을 수행할 권한이 없습니다.', 403);
  }

  const first = await loadOrder(prisma, orderNo);
  if (!first) throw new RefundError('ORDER_NOT_FOUND', '주문을 찾을 수 없습니다.', 404);
  // 잠그기 전에 한 번 본다 — 환불할 수 없는 주문으로 잠금을 쥐지 않는다
  assertRefundable(first);

  let refunded = 0;
  let stockRestored = 0;
  let pointsReturned = 0;
  let rewardReclaimed = 0;
  let reviewRewardReclaimed = 0;
  let quantity = 0;
  let fromReturn = false;
  let pgDone = false;

  try {
    await prisma.$transaction(async (tx) => {
      /*
       * **이 주문에 대한 다른 취소·환불은 여기서 기다린다.** 예전에는 남은 줄과 돌려준 몫을 잠그기 전에
       * 읽고 "상태가 그대로면" 만 보았다. 상태를 바꾸지 않는 일부 취소·일부 반품이 그사이 끝나면 그 몫이
       * 한 번 더 돌아갔다. 그 둘과 같은 잠금을 잡고, 그 안에서 다시 읽어 계산한다.
       */
      await tx.$queryRaw`SELECT id FROM orders WHERE id = ${first.id} FOR UPDATE`;

      const order = await loadOrder(tx, orderNo);
      if (!order) throw new RefundError('ORDER_NOT_FOUND', '주문을 찾을 수 없습니다.', 404);
      const payment = assertRefundable(order);

      /**
       * 재고를 되돌릴지는 **어디서 왔는지**가 정한다.
       *
       * 취소(cancelOrder)는 그 자리에서 이미 재고를 풀었다. 반품 경로는 아무도
       * 풀지 않아 지금까지 재고가 영영 잠겨 있었다.
       *
       * REFUNDED 로 들어오는 길이 이 둘뿐이라 이 판단이 성립한다. 길이 하나
       * 더 생기면 이 가정이 깨지므로, 상태머신을 지키는 테스트를 함께 두었다.
       */
      fromReturn = order.status === 'RETURNED';

      /*
       * **돌려줄 것은 받은 것 − 이미 돌려준 것이다.** 예전에는 포인트 원장에 돌려준 흔적이
       * 하나라도 있으면 건너뛰었다. 부분 취소가 생기자 그 흔적은 "일부만 돌려줬다" 일 수 있게
       * 됐고, 그대로 두면 **남은 포인트를 영영 안 돌려준다.** 환불 기록의 합으로 센다(옛 주문은
       * refundedSoFar 가 원장으로 판단한다).
       */
      const soFar = await refundedSoFar(tx, order);
      const rest = remainingRefund({
        payable: order.payable, cashRefunded: soFar.cash,
        pointsUsed: order.pointsUsed, pointsReturned: soFar.points,
      });
      // 출고 전에 일부 취소된 줄은 재고가 이미 돌아와 있다
      const live = order.items.filter((i) => !i.canceledAt);

      /*
       * 외부 호출은 롤백할 수 없다. 실패하면 아무것도 바꾸지 않은 채로 끝나고, 성공한 뒤 장부가
       * 실패하면 같은 키로 다시 시도하면 된다.
       */
      await gateway.cancel({
        paymentKey: payment.pgPaymentKey,
        amount: null, // 남은 금액 전부. 앞선 부분 취소 몫은 PG 가 이미 빼고 있다
        reason,
        // 같은 환불을 두 번 보내도 한 번만 처리되게 한다. 재시도로 두 번 돈이
        // 나가는 사고를 막는 유일한 장치다.
        idempotencyKey: `refund-${order.orderNo}`,
      });
      pgDone = true;

      const now = new Date();
      refunded = rest.cash;
      quantity = live.reduce((sum, i) => sum + i.quantity, 0);

      // 조건부 UPDATE — 그 사이 다른 요청이 먼저 환불했으면 0건이 나온다
      const { count } = await tx.order.updateMany({
        where: { id: order.id, status: order.status },
        /*
         * `canceledAt` 은 **돈이 나간 시각**이다. 결제 취소에서만 찍고 있었는데,
         * 반품으로 들어온 환불(RETURNED → REFUNDED)은 취소를 거치지 않아 이 칸이
         * 비어 있었다. 정산도 대시보드도 이 시각으로 환불을 세므로, 비어 있으면
         * 반품 환불이 어디에서도 빠지지 않는다 — 돌려준 돈이 장부에는 남는다.
         *
         * 취소 뒤 환불(CANCELLED → REFUNDED)이면 취소 시각을 덮어쓰지 않는다.
         * 그 주문의 돈은 취소 때 이미 멈췄고, 두 번 빼면 안 된다.
         */
        data: { status: 'REFUNDED', ...(order.canceledAt === null ? { canceledAt: now } : {}) },
      });
      if (count === 0) throw new RefundError('ALREADY_PROCESSED', '이미 처리된 주문입니다.');

      await tx.orderItem.updateMany({
        where: { orderId: order.id, canceledAt: null },
        // 확정 뒤 반품이면 정산이 돌아간 달에 뺀다(close-settlement)
        data: { status: 'REFUNDED', canceledAt: now, refundedAfterConfirm: order.confirmedAt !== null },
      });

      if (fromReturn) {
        for (const item of live) {
          await tx.productVariant.updateMany({
            where: { id: item.variantId },
            data: { stock: { increment: item.quantity } },
          });
          stockRestored += item.quantity;
        }
      }

      /**
       * 쓴 포인트를 돌려준다. 원장에 이미 있으면 건너뛴다.
       *
       * 취소 경로가 먼저 돌려줬을 수 있다. 상태로 판단하지 않고 원장을 보는
       * 이유는, 잔액만 두 번 올라가면 아무도 알아채지 못하기 때문이다 —
       * 적립 지급이 같은 이유로 같은 방식을 쓴다.
       */
      if (rest.points > 0) {
        await tx.user.update({
          where: { id: order.userId },
          data: { pointBalance: { increment: rest.points } },
        });
        await tx.pointTransaction.create({
          data: {
            userId: order.userId,
            amount: rest.points,
            reason: 'CANCEL_REFUND',
            orderId: order.id,
            note: `주문 ${order.orderNo} 환불`,
          },
        });
        pointsReturned = rest.points;
      }

      /*
       * 구매확정으로 준 적립은 되가져온다. 물건도 돌아오고 돈도 돌아가는데
       * 적립만 남으면, 확정 → 적립 → 하자 반품을 되풀이하는 만큼 쌓인다.
       * 확정에 이른 적 없는 주문이면 줄 적립도 없어서 아무 일도 하지 않는다.
       */
      rewardReclaimed = (await reclaimPurchaseReward(tx, order)).reclaimed;
      // 돌려받은 줄에 쓴 후기의 적립도 — 물건이 돌아왔으니 산 사람의 후기가 아니다
      reviewRewardReclaimed = (await reclaimReviewReward(tx, order, live.map((i) => i.id))).reclaimed;

      // 쿠폰 되살리기. 이미 풀려 있어도 같은 결과라 그대로 둔다.
      if (order.usedCouponId) {
        await tx.userCoupon.update({ where: { id: order.usedCouponId }, data: { usedAt: null } });
      }

      await tx.payment.update({
        where: { id: payment.id },
        data: {
          status: 'CANCELED',
          refundedAmount: payment.refundedAmount + refunded,
          canceledAt: now,
        },
      });

      await tx.orderRefund.create({
        data: {
          orderId: order.id,
          amount: refunded,
          points: rest.points,
          shippingDeducted: 0,
          itemIds: live.map((i) => i.id),
          kind: 'REFUND',
          reason,
          actorId: actor.id,
          idempotencyKey: `refund-${order.orderNo}`,
        },
      });

      await tx.orderStatusLog.create({
        data: {
          orderId: order.id, from: order.status, to: 'REFUNDED',
          actor: actor.id, note: reason,
        },
      });
    }, { timeout: LOCK_TIMEOUT_MS, maxWait: LOCK_TIMEOUT_MS });
  } catch (error) {
    /*
     * **돈이 움직였는지 모르는 실패도 남긴다.**
     *
     * 전에는 `pgDone` 뒤에만 남겼다 — 취소가 **성공한 뒤** DB 가 넘어진 자리다. 그런데 취소
     * 자체가 `NETWORK_ERROR`·`BAD_RESPONSE` 로 넘어지면 **돌려줬는지 모르는 채 기록이 없다.**
     * 같은 멱등 키로 다시 누르면 두 번 나가지는 않지만, 아무도 모르면 다시 누를 사람이 없다.
     */
    if (pgDone || mayHaveMoved(error)) {
      // 다시 누르면 같은 멱등 키가 나가 돈은 두 번 나가지 않고 장부만 채워진다 — 그 키를 남긴다
      await reportLedgerMismatch({
        stage: 'order.refund',
        orderNo,
        detail: { idempotencyKey: `refund-${orderNo}`, ...(pgDone ? {} : { outcome: 'unknown' }) },
        error,
      });
    }
    throw error;
  }

  /**
   * 매출 이벤트는 트랜잭션 밖에서.
   *
   * 분석 기록이 실패했다고 환불을 되돌릴 수는 없다 — 돈은 이미 나갔다.
   */
  await recordServerEvent({
    name: 'refund',
    occurredAt: new Date(),
    sessionId: first.browserSessionId ?? `order-${first.orderNo}`,
    anonymousId: first.browserSessionId ?? `order-${first.orderNo}`,
    userId: first.userId,
    path: '/admin',
    productId: null, variantId: null,
    orderId: first.orderNo,
    merchantId: null,
    value: refunded,
    quantity,
    props: { reason, fromReturn },
  });

  /*
   * **돌아온 물건이 있을 때만 묻는다.** 반품에서 온 환불만 재고를 되살린다(fromReturn) — 그냥 환불은
   * 물건이 손님에게 그대로 있어 선반에 돌아온 것이 없다.
   */
  if (stockRestored > 0) {
    await clearLowStockForVariants(first.items.filter((i) => !i.canceledAt).map((i) => i.variantId));
  }

  return {
    orderNo: first.orderNo,
    orderStatus: 'REFUNDED',
    refunded,
    stockRestored,
    pointsReturned,
    rewardReclaimed,
    reviewRewardReclaimed,
  };
}
