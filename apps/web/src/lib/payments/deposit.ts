import 'server-only';
import { prisma } from '@shop/db';
import { depositDecision, isPaidStatus, transition, PaymentError, type PaymentGateway } from '@shop/core';
import { deliverOrderNotice, orderLocale, shipToLine } from '~/lib/orders/notify';
import { getPaymentGateway } from './index';
import { recordServerEvent } from '~/lib/analytics/server';
import { notifyLateDepositFound } from '~/lib/notifications/late-deposit';
import { reportLedgerMismatch } from '~/lib/errors/ledger';

/**
 * 가상계좌 입금 반영.
 *
 * 가상계좌는 결제창을 닫는 순간 끝나지 않는다. 계좌번호만 받고 나가서
 * 며칠 뒤에 입금할 수도 있다. 그 입금을 알려 주는 것이 웹훅이고,
 * **웹훅이 오기 전까지 주문은 결제 대기다.**
 */

export type DepositOutcome =
  | { readonly applied: true; readonly orderNo: string; readonly status: string }
  | { readonly applied: false; readonly reason: string };

/**
 * paymentKey 하나를 PG 에 다시 물어보고 그 결과로 주문을 갱신한다.
 *
 * **웹훅 본문은 쓰지 않는다.** 엔드포인트 주소만 알면 누구나 "입금됐다" 고
 * 보낼 수 있고, 본문을 믿으면 돈을 받지 않고 주문이 결제 완료가 된다.
 * 웹훅은 "가서 확인해라" 는 신호일 뿐이고 진실은 PG 에 물어서 가져온다.
 *
 * 그래서 이 함수는 웹훅이 아니라 **paymentKey 만** 받는다. 상태·금액을
 * 인자로 받게 두면 언젠가 누가 웹훅 본문을 그대로 넘기게 된다.
 */
export async function applyDeposit(
  paymentKey: string,
  gateway: PaymentGateway = getPaymentGateway(),
): Promise<DepositOutcome> {
  const payment = await prisma.payment.findUnique({
    where: { pgPaymentKey: paymentKey },
    select: {
      id: true,
      status: true,
      amount: true,
      order: {
        select: {
          id: true, orderNo: true, status: true, userId: true, browserSessionId: true,
          // 안내 메일이 쓴다
          locale: true, payable: true, recipient: true, postalCode: true,
          address1: true, address2: true,
          items: { select: { productName: true, optionLabel: true, quantity: true, unitPrice: true } },
          // id 를 함께 읽는다 — 알림함에 남기려면 누구의 것인지 알아야 한다
          user: { select: { id: true, email: true, name: true } },
        },
      },
    },
  });
  if (!payment) return { applied: false, reason: '우리 결제가 아닙니다' };

  // 이미 반영했으면 아무 일도 하지 않는다. 웹훅은 여러 번 온다.
  if (payment.status === 'DONE') {
    return { applied: false, reason: '이미 반영된 입금입니다' };
  }

  /*
   * **다시 물어도 같은 답이 올 실패는 웹훅에 500 을 주지 않는다.**
   *
   * 조회가 넘어지면 그대로 던져 손잡이가 500 을 줬다. 일시적 장애라면 그편이 맞다 — 토스가
   * 다시 보내 준다. 그런데 `NOT_FOUND_PAYMENT`·`UNAUTHORIZED_KEY` 처럼 **다시 물어도 같은
   * 답**인 실패에는 재전송이 한 번도 성공할 수 없다. 재전송 횟수만 태우고, 토스가 포기하면
   * 들어온 돈은 아무 데도 적히지 않은 채 남는다 — 그 모양으로 한 번 터진 적이 있다.
   *
   * 그래서 PG 가 "다시 보내도 같다" 고 말한 실패는 **사람에게 넘긴다.** 주문번호를 아는 자리가
   * 여기다(손잡이는 paymentKey 하나만 안다). 그리고 웹훅에는 처리했다고 답한다.
   */
  let result: Awaited<ReturnType<PaymentGateway['inquire']>>;
  try {
    result = await gateway.inquire(paymentKey);
  } catch (error) {
    if (!(error instanceof PaymentError) || error.retryable) throw error;
    await reportLedgerMismatch({
      stage: 'payment.deposit',
      orderNo: payment.order.orderNo,
      detail: { paymentKey, code: error.code },
      error,
    });
    return { applied: false, reason: 'PG 가 이 결제를 확인해 주지 않습니다 — 사람이 확인해야 합니다' };
  }

  if (!isPaidStatus(result.status)) {
    return { applied: false, reason: `아직 입금 전입니다 (${result.status})` };
  }

  /*
   * **결제 대기가 아닌 주문에 들어온 입금은 남기고 멈춘다.**
   *
   * 대개 손님이 취소한 뒤 입금한 것이다(취소가 계좌를 닫기 전에 엇갈렸거나, 그 전의 주문). 예전에는 아래의
   * "결제완료로 옮기기" 를 계산하다 상태머신이 던져서, 웹훅이 끝없이 재시도하고 받은 돈은 아무 데도 적히지
   * 않았다. 입금 뒤의 환불은 손님 계좌가 있어야 해서(PG 규칙) 여기서 돌려줄 수 없다 — 사람이 처리하도록
   * 남기고, 웹훅에는 처리했다고 답한다. 다시 와도 한 번만 적는다. 금액은 PG 가 알려 준 대로 적는다 —
   * 사람이 직접 송금하므로 주문 금액과 다를 수 있다.
   */
  if (depositDecision(payment.order.status) === 'LATE') {
    const { count } = await prisma.payment.updateMany({
      where: { id: payment.id, lateDepositAt: null },
      data: { lateDepositAt: result.approvedAt ?? new Date(), lateDepositAmount: result.amount },
    });
    if (count > 0) {
      console.error('[deposit] 결제 대기가 아닌 주문에 입금이 들어왔다 — 사람이 환불해야 한다', {
        orderNo: payment.order.orderNo, orderStatus: payment.order.status, amount: result.amount,
      });
      // 처음 적은 때만 알린다 — 웹훅은 여러 번 온다
      await notifyLateDepositFound({ orderNo: payment.order.orderNo, userId: payment.order.userId, amount: result.amount });
    }
    return { applied: false, reason: '결제 대기가 아닌 주문에 들어온 입금입니다 — 환불이 필요합니다' };
  }

  /**
   * 금액이 다르면 반영하지 않는다.
   *
   * 가상계좌는 사용자가 직접 송금하므로 **금액을 틀리게 보낼 수 있다.**
   * 덜 보냈는데 결제 완료로 넘기면 그만큼 손해다. 사람이 확인해야 하는
   * 상황이므로 남기고 멈춘다.
   */
  if (result.amount !== payment.amount) {
    console.error('[deposit] 입금액이 주문 금액과 다릅니다', {
      orderNo: payment.order.orderNo,
      expected: payment.amount,
      received: result.amount,
    });
    return { applied: false, reason: '입금액이 주문 금액과 다릅니다' };
  }

  const nextStatus = transition(payment.order.status, 'PAID');

  const applied = await prisma.$transaction(async (tx) => {
    // 조건부 UPDATE. 그 사이 다른 웹훅이 먼저 처리했으면 0건이 나온다.
    const { count } = await tx.order.updateMany({
      where: { id: payment.order.id, status: 'PENDING' },
      data: { status: nextStatus, paidAt: result.approvedAt ?? new Date() },
    });
    if (count === 0) return false;

    await tx.orderItem.updateMany({
      where: { orderId: payment.order.id },
      data: { status: nextStatus },
    });
    await tx.orderStatusLog.create({
      data: {
        orderId: payment.order.id,
        from: 'PENDING',
        to: nextStatus,
        actor: 'system',
        note: '가상계좌 입금 확인',
      },
    });
    await tx.payment.update({
      where: { id: payment.id },
      data: {
        status: 'DONE',
        approvedAt: result.approvedAt ?? new Date(),
        rawResponse: result.raw as object,
      },
    });

    return true;
  });

  /*
   * **반영하지 못했으면 여기서 멈춘다.**
   *
   * 조건부 UPDATE 가 0건이면 그 사이 다른 웹훅이 먼저 처리했거나 주문이 이미
   * 다른 상태로 갔다는 뜻이다. 그런데 예전에는 트랜잭션 안에서만 빠져나가고
   * **바깥은 그대로 돌았다** — 웹훅은 여러 번 오므로 같은 매출이 두 번 찍힐
   * 수 있었다. 앞의 DONE 검사가 대부분 막아 주지만 경합에서는 지나간다.
   */
  if (!applied) {
    return { applied: false, reason: '다른 처리가 먼저 반영했습니다' };
  }

  // 매출 이벤트는 서버에서만 기록한다. 브라우저가 보낸 것은 수집 API 가 버린다.
  const session = payment.order.browserSessionId ?? `order-${payment.order.orderNo}`;
  await recordServerEvent({
    name: 'purchase',
    occurredAt: result.approvedAt ?? new Date(),
    // 조회·담기와 같은 세션으로 찍어야 퍼널이 이어진다
    sessionId: session,
    anonymousId: session,
    userId: payment.order.userId,
    path: '/checkout',
    productId: null, variantId: null,
    orderId: payment.order.orderNo,
    merchantId: null,
    value: payment.amount,
    quantity: null,
    props: { provider: gateway.provider, method: 'VIRTUAL_ACCOUNT', via: 'deposit_webhook' },
  });

  // 입금이 확인된 순간이 이 주문의 결제가 성립한 순간이다.
  // 그때의 말을 알 길이 여기에는 없으므로 주문이 들고 있던 값을 쓴다.
  await deliverOrderNotice('deposited', {
    userId: payment.order.user.id,
    to: payment.order.user.email,
    buyerName: payment.order.user.name,
    orderNo: payment.order.orderNo,
    locale: orderLocale(payment.order.locale),
    items: payment.order.items,
    payable: payment.order.payable,
    shipTo: shipToLine(payment.order),
  });

  return { applied: true, orderNo: payment.order.orderNo, status: nextStatus };
}
