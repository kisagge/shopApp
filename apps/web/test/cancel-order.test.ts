import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PaymentError, won, type Actor, type PaymentGateway } from '@shop/core';

const recordServerEvent = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/analytics/server', () => ({ recordServerEvent }));

const markNoticesDone = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/notifications/record', () => ({ markNoticesDone }));

const clearLowStockForVariants = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/notifications/low-stock', () => ({ clearLowStockForVariants }));

/** 잠근 뒤 다시 읽는 것도 같은 값을 보게 한다 — 달리 보이게 할 때만 트랜잭션 쪽을 바꾼다 */
const read = vi.hoisted(() => ({
  findOrder: vi.fn<(...a: any[]) => any>(),
  aggregate: vi.fn<(...a: any[]) => any>(),
  legacy: vi.fn<(...a: any[]) => any>(),
}));
const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn<(...a: any[]) => any>(),
  order: { findFirst: read.findOrder, updateMany: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>() },
  orderItem: { updateMany: vi.fn<(...a: any[]) => any>() },
  productVariant: { updateMany: vi.fn<(...a: any[]) => any>() },
  user: { update: vi.fn<(...a: any[]) => any>() },
  pointTransaction: { create: vi.fn<(...a: any[]) => any>(), findFirst: read.legacy },
  orderRefund: { create: vi.fn<(...a: any[]) => any>(), aggregate: read.aggregate },
  userCoupon: { update: vi.fn<(...a: any[]) => any>() },
  payment: { update: vi.fn<(...a: any[]) => any>() },
  orderStatusLog: { create: vi.fn<(...a: any[]) => any>() },
}));
const db = vi.hoisted(() => ({
  order: { findFirst: read.findOrder },
  // 앞서 돌려준 것 — 기본은 없다(부분 취소가 없던 주문)
  orderRefund: { aggregate: read.aggregate },
  pointTransaction: { findFirst: read.legacy },
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
/*
 * **오류함 싱크가 읽는 표.** 장부가 어긋나면 보고가 나가는데(`reportLedgerMismatch`),
 * 그 보고를 DB 에 쌓는 싱크가 이 표를 찾는다. 흉내에 없으면 싱크가 터지고 제 오류를
 * 삼켜 로그에 줄만 남는다 — 보고가 나갔다는 사실은 콘솔 싱크로 이미 재고 있다("수동 대사").
 */
const errorGroup = vi.hoisted(() => ({
  findUnique: vi.fn<(...a: any[]) => any>(() => Promise.resolve(null)),
  create: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ id: 'eg-1' })),
  update: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ id: 'eg-1' })),
}));
Object.assign(db, { errorGroup });
vi.mock('@shop/db', () => ({ prisma: db }));

/** 게이트웨이를 언제 만드는지 보려고 가로챈다 */
const payments = vi.hoisted(() => ({ getPaymentGateway: vi.fn<(...a: any[]) => any>() }));
vi.mock('~/lib/payments', () => payments);

const { cancelOrder, CancelError } = await import('~/lib/orders/cancel-order');

const customer: Actor = { id: 'u-1', role: 'CUSTOMER', merchantId: null };
const admin: Actor = { id: 'u-admin', role: 'ADMIN', merchantId: null };

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o-1', orderNo: '20260831-1234567', status: 'PAID', userId: 'u-1',
  pointsUsed: 3_000, payable: 286_000, usedCouponId: 'uc-1',
  items: [
    { variantId: 'v-coat-m', quantity: 2 },
    { variantId: 'v-knit-l', quantity: 1 },
  ],
  payment: { id: 'p-1', status: 'DONE', pgPaymentKey: 'pk_1', refundedAmount: 0 },
  ...over,
});

const gateway = (): PaymentGateway => ({
  provider: 'mock',
  inquire: vi.fn<(...a: any[]) => any>(),
  confirm: vi.fn<(...a: any[]) => any>(),
  cancel: vi.fn<(...a: any[]) => any>(async () => ({
    paymentKey: 'pk_1', approvalNo: null, method: 'CARD' as const, status: 'CANCELED' as const,
    amount: won(0), approvedAt: null, virtualAccount: null, raw: {},
  })),
});

beforeEach(() => {
  vi.clearAllMocks();
  db.order.findFirst.mockResolvedValue(order());
  db.orderRefund.aggregate.mockResolvedValue({
    _sum: { amount: null, points: null, shippingDeducted: null }, _count: { _all: 0 },
  });
  db.pointTransaction.findFirst.mockResolvedValue(null);
  db.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx));
  tx.order.updateMany.mockResolvedValue({ count: 1 });
});

describe('주문 생성이 한 일을 역순으로 푼다', () => {
  it('재고를 되돌린다 — 안 풀면 팔 수 있는 물건이 영영 묶인다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 'v-coat-m' }, data: { stock: { increment: 2 } },
    });
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 'v-knit-l' }, data: { stock: { increment: 1 } },
    });
  });

  it('포인트를 돌려주고 원장에도 남긴다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(tx.user.update).toHaveBeenCalledWith({
      where: { id: 'u-1' }, data: { pointBalance: { increment: 3_000 } },
    });
    expect(tx.pointTransaction.create.mock.calls[0]![0].data).toMatchObject({
      amount: 3_000, reason: 'CANCEL_REFUND',
    });
  });

  it('쿠폰을 되살린다 — 취소했는데 쿠폰이 소멸되면 고객이 손해다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(tx.userCoupon.update).toHaveBeenCalledWith({
      where: { id: 'uc-1' }, data: { usedAt: null },
    });
  });

  it('포인트·쿠폰을 안 썼으면 건드리지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ pointsUsed: 0, usedCouponId: null }));
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(tx.user.update).not.toHaveBeenCalled();
    expect(tx.userCoupon.update).not.toHaveBeenCalled();
  });
});

describe('환불', () => {
  it('실제로 결제된 건만 PG 취소를 부른다', async () => {
    const gw = gateway();
    await cancelOrder('20260831-1234567', customer, '단순 변심', gw);
    expect(gw.cancel).toHaveBeenCalledWith(
      expect.objectContaining({ paymentKey: 'pk_1', amount: null, reason: '단순 변심' }),
    );
  });

  it('멱등키를 붙인다 — 재시도로 두 번 환불되는 사고를 막는 유일한 장치다', async () => {
    const gw = gateway();
    await cancelOrder('20260831-1234567', customer, '단순 변심', gw);
    expect((gw.cancel as ReturnType<typeof vi.fn>).mock.calls[0]![0].idempotencyKey)
      .toBe('cancel-20260831-1234567');
  });

  it('입금 전(READY)이면 PG 를 부르지 않는다 — 나간 돈이 없다', async () => {
    db.order.findFirst.mockResolvedValue(
      order({ status: 'PENDING', payment: { id: 'p-1', status: 'READY', pgPaymentKey: null, refundedAmount: 0 } }),
    );
    const gw = gateway();
    const r = await cancelOrder('20260831-1234567', customer, '단순 변심', gw);
    expect(gw.cancel).not.toHaveBeenCalled();
    expect(r.refunded).toBe(0);
    expect(r.status).toBe('CANCELLED');
  });

  it('환불이 일어나면 REFUNDED 까지 옮기고 refund 이벤트를 남긴다', async () => {
    const r = await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(r.status).toBe('REFUNDED');
    expect(r.refunded).toBe(286_000);
    expect(recordServerEvent.mock.calls[0]![0]).toMatchObject({
      name: 'refund', orderId: '20260831-1234567', value: 286_000,
    });
  });

  it('나간 돈이 없으면 refund 이벤트도 없다', async () => {
    db.order.findFirst.mockResolvedValue(
      order({ status: 'PENDING', payment: { id: 'p-1', status: 'READY', pgPaymentKey: null, refundedAmount: 0 } }),
    );
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(recordServerEvent).not.toHaveBeenCalled();
  });
});

describe('누가 취소할 수 있는가', () => {
  it('고객은 출고 전까지만 스스로 취소한다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'SHIPPED' }));
    await expect(
      cancelOrder('20260831-1234567', customer, '단순 변심', gateway()),
    ).rejects.toMatchObject({ code: 'NOT_CANCELLABLE' });
  });

  it('고객은 자기 주문만 조회한다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());
    expect(db.order.findFirst.mock.calls[0]![0].where).toMatchObject({ userId: 'u-1' });
  });

  it('운영진은 소유자 조건 없이 조회한다', async () => {
    await cancelOrder('20260831-1234567', admin, '고객 요청', gateway());
    expect(db.order.findFirst.mock.calls[0]![0].where).not.toHaveProperty('userId');
  });

  it('그 사이 다른 요청이 먼저 취소했으면 거절한다', async () => {
    tx.order.updateMany.mockResolvedValue({ count: 0 });
    await expect(
      cancelOrder('20260831-1234567', customer, '단순 변심', gateway()),
    ).rejects.toBeInstanceOf(CancelError);
  });

  it('주문이 없으면 404 로 표시한다', async () => {
    db.order.findFirst.mockResolvedValue(null);
    await expect(
      cancelOrder('x', customer, '단순 변심', gateway()),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND', status: 404 });
  });
});

describe('취소할 수 없는 이유를 구분해서 알린다', () => {
  it('이미 취소된 주문에 "출고됐다"고 말하지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'CANCELLED' }));
    await expect(
      cancelOrder('20260831-1234567', customer, '중복 요청', gateway()),
    ).rejects.toMatchObject({ code: 'ALREADY_CANCELLED' });
  });

  /**
   * **어느 상태였는지까지 말해 준다.** 문구는 사전 열쇠라 여기서는 한국어가 아니라 그 열쇠를 본다 —
   * 상태 이름도 번역거리라 값에 열쇠를 실어 보낸다(api/respond 의 translateVars).
   */
  it('환불까지 끝난 주문도 마찬가지다 — 어느 상태인지 값으로 싣는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'REFUNDED' }));
    const p = cancelOrder('20260831-1234567', customer, '중복 요청', gateway());
    await expect(p).rejects.toMatchObject({
      code: 'ALREADY_CANCELLED',
      message: 'err.order.alreadyIn',
      vars: { status: 'orderStatus.REFUNDED' },
    });
  });

  it('구매확정된 주문은 운영진도 취소할 수 없다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'CONFIRMED' }));
    await expect(
      cancelOrder('20260831-1234567', admin, '고객 요청', gateway()),
    ).rejects.toMatchObject({ code: 'ALREADY_CONFIRMED' });
  });

  it('출고된 주문은 고객만 막히고 운영진은 취소할 수 있다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'SHIPPED' }));
    await expect(
      cancelOrder('20260831-1234567', customer, '변심', gateway()),
    ).rejects.toMatchObject({ code: 'NOT_CANCELLABLE' });

    db.order.findFirst.mockResolvedValue(order({ status: 'SHIPPED' }));
    await expect(
      cancelOrder('20260831-1234567', admin, '배송 사고', gateway()),
    ).rejects.toThrow(/배송중/); // 상태머신이 SHIPPED → CANCELLED 를 막는다
  });
});

/**
 * 끝난 일의 알림.
 *
 * **취소한 주문에는 보낼 물건이 없다.** "배송지가 바뀌었습니다" 는 보내기 전에 주소를 다시 보라는 말이라,
 * 취소와 함께 할 일이 없어진다. 상태로 닫는 쪽(transitionOrder)은 취소를 받지 않으므로 — 취소는 이 함수의
 * 일이다 — 그 알림도 여기서 닫는다.
 */
describe('취소하면 그 주문의 할 일 알림을 닫는다', () => {
  it('주문번호로 좁혀 읽음으로 남긴다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());

    expect(markNoticesDone).toHaveBeenCalledWith({
      kinds: ['ORDER_ADDRESS_CHANGED'],
      about: { key: 'orderNo', value: '20260831-1234567' },
    });
  });

  /**
   * **잠겼던 재고가 돌아왔다.** 그 옵션이 기준 위로 올라왔다면 그 가게의 "재고 부족" 도 끝난 일이다 —
   * 닫을 수 있는지는 그쪽이 본다(한 옵션이 돌아와도 다른 옵션이 임박이면 여전히 할 일이다).
   */
  it('돌아온 재고로 재고 부족 알림도 닫으러 간다', async () => {
    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());

    expect(clearLowStockForVariants).toHaveBeenCalledWith(['v-coat-m', 'v-knit-l']);
  });

  it('이미 취소된 줄은 세지 않는다 — 그 재고는 그때 돌아갔다', async () => {
    db.order.findFirst.mockResolvedValue(order({
      items: [
        { variantId: 'v-coat-m', quantity: 2, canceledAt: null },
        { variantId: 'v-knit-l', quantity: 1, canceledAt: new Date('2026-08-30') },
      ],
    }));

    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());

    expect(clearLowStockForVariants).toHaveBeenCalledWith(['v-coat-m']);
  });

  /** 막힌 취소는 아무것도 되돌리지 않았다 — 알림만 먼저 닫으면 할 일이 사라진다 */
  it('취소가 막히면 닫지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'CONFIRMED' }));

    await expect(cancelOrder('20260831-1234567', admin, '고객 요청', gateway())).rejects.toThrow();
    expect(markNoticesDone).not.toHaveBeenCalled();
  });
});

describe('결제가 잡히지 않은 주문', () => {
  it('게이트웨이를 아예 만들지 않는다', async () => {
    /*
     * **기본 인자로 미리 만들면 부를 때마다 만들어진다.** 결제 키가 없는
     * 배포에서는 그 자리에서 던져서, 돈이 오간 적 없는 주문의 취소가 통째로
     * 500 이었다 — 결제 대기 재고를 푸는 배치도 같은 이유로 한 건도 못
     * 풀었을 것이다.
     *
     * 여기서 게이트웨이를 넘기지 않는다. 만들려 들면 그 자리에서 터진다.
     */
    db.order.findFirst.mockResolvedValue(
      order({ status: 'PENDING', payment: { id: 'pay-1', status: 'READY', pgPaymentKey: null, refundedAmount: 0 } }),
    );

    // 만들려 들면 그 자리에서 터진다 — 키가 없는 배포가 그랬다
    payments.getPaymentGateway.mockImplementation(() => {
      throw new Error('결제 설정이 없습니다');
    });

    const result = await cancelOrder('20260101-0000001', customer, '단순 변심');

    expect(result.refunded).toBe(0);
    expect(result.status).toBe('CANCELLED');
  });
});

describe('일부 취소한 뒤의 전액 취소', () => {
  /*
   * 한 줄을 먼저 취소한 주문을 나중에 전부 취소할 때, 주문에 적힌 결제액·포인트를 통째로
   * 돌려주면 그 줄 몫이 **두 번** 나간다. 이미 돌아온 재고도 다시 올리면 없는 물건이 생긴다.
   */
  beforeEach(() => {
    db.order.findFirst.mockResolvedValue(order({
      items: [
        { id: 'i-1', variantId: 'v-coat-m', quantity: 2, canceledAt: null },
        { id: 'i-2', variantId: 'v-knit-l', quantity: 1, canceledAt: new Date('2026-09-10') },
      ],
      payment: { id: 'p-1', status: 'PARTIAL_CANCELED', pgPaymentKey: 'pk_1', refundedAmount: 40_000 },
    }));
    db.orderRefund.aggregate.mockResolvedValue({
      _sum: { amount: 40_000, points: 1_000, shippingDeducted: 3_000 }, _count: { _all: 1 },
    });
  });

  it('남은 돈과 남은 포인트만 돌려준다', async () => {
    const result = await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(result).toMatchObject({ refunded: 286_000 - 40_000, pointsReturned: 2_000 });
    expect(tx.payment.update.mock.calls[0]![0].data.refundedAmount).toBe(286_000);
  });

  it('이미 취소된 줄의 재고는 다시 올리지 않는다', async () => {
    await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(tx.productVariant.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 'v-coat-m' }, data: { stock: { increment: 2 } },
    });
  });

  it('환불 기록을 남기고, 앞서 뗀 배송비는 돌려준 것으로 적는다', async () => {
    await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(tx.orderRefund.create.mock.calls[0]![0].data).toMatchObject({
      amount: 246_000, points: 2_000, shippingDeducted: -3_000, kind: 'CANCEL', itemIds: ['i-1'],
    });
  });
});

/**
 * **일부 취소와 동시에 들어온 전액 취소.**
 *
 * 일부 취소는 주문 상태를 바꾸지 않는다. 예전 전액 취소는 남은 줄과 돌려준 몫을 잠그기 전에 읽고
 * "상태가 그대로면" 만 보았으므로, 그사이 한 줄이 취소되면 그 줄의 재고와 포인트가 한 번 더 돌아갔다.
 * 잠근 뒤 다시 읽은 값으로 계산하는지 본다 — 처음 읽기는 두 줄이 살아 있고, 잠근 뒤에는 한 줄이 취소돼 있다.
 */
describe('그사이 들어온 일부 취소', () => {
  const before = order({
    items: [
      { id: 'i-1', variantId: 'v-coat-m', quantity: 2, canceledAt: null },
      { id: 'i-2', variantId: 'v-knit-l', quantity: 1, canceledAt: null },
    ],
  });
  const after = order({
    items: [
      { id: 'i-1', variantId: 'v-coat-m', quantity: 2, canceledAt: null },
      { id: 'i-2', variantId: 'v-knit-l', quantity: 1, canceledAt: new Date('2026-09-17') },
    ],
    payment: { id: 'p-1', status: 'PARTIAL_CANCELED', pgPaymentKey: 'pk_1', refundedAmount: 40_000 },
  });

  beforeEach(() => {
    const order = [before, after];
    read.findOrder.mockImplementation(async () => order.shift() ?? after);
    // 잠그기 전에는 부른 적이 없다 — 돌려준 몫은 잠근 뒤에만 읽는다
    read.aggregate.mockResolvedValue({
      _sum: { amount: 40_000, points: 1_000, shippingDeducted: 3_000 }, _count: { _all: 1 },
    });
  });

  it('잠근 뒤에 주문을 다시 읽는다', async () => {
    await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    /*
     * **"불렀다" 와 "잠갔다" 는 다른 말이다.** 아래 차례 단정은 `FOR UPDATE` 를 떼도 그대로
     * 통과한다 — 질의는 여전히 돌고 순서도 그대로이기 때문이다. 글자를 직접 본다.
     */
    expect(
      (tx.$queryRaw.mock.calls[0]?.[0] as readonly string[]).join('?'),
      '취소가 겹치면 재고가 두 번 돌아온다',
    ).toContain('FOR UPDATE');
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(read.findOrder.mock.invocationCallOrder[1]!);
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!).toBeLessThan(read.aggregate.mock.invocationCallOrder[0]!);
  });

  it('그사이 취소된 줄의 재고를 다시 올리지 않는다', async () => {
    await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(tx.productVariant.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({
      where: { id: 'v-coat-m' }, data: { stock: { increment: 2 } },
    });
  });

  it('그사이 돌려준 돈과 포인트를 빼고 돌려준다', async () => {
    const result = await cancelOrder('20260831-1234567', customer, '변심', gateway());
    expect(result).toMatchObject({ refunded: 246_000, pointsReturned: 2_000 });
    expect(tx.payment.update.mock.calls[0]![0].data.refundedAmount).toBe(286_000);
    expect(tx.orderRefund.create.mock.calls[0]![0].data).toMatchObject({ itemIds: ['i-1'] });
  });

  /*
   * 배치가 쓰는 자리다. 잠그기 전에 "풀어도 되는 주문인가" 를 보면, 그사이 결제가 끝난 주문을 취소하고
   * 환불까지 하게 된다. 잠금 안에서 다시 읽은 값으로 묻는다.
   */
  it('잠근 뒤 값으로 한 번 더 묻고, 아니라고 하면 아무것도 바꾸지 않는다', async () => {
    const g = gateway();
    const asked: { status: string; hasPaymentKey: boolean }[] = [];

    await expect(cancelOrder('20260831-1234567', admin, '기한 지남', g, (locked) => {
      asked.push({ status: locked.status, hasPaymentKey: locked.hasPaymentKey });
      return false;
    })).rejects.toMatchObject({ code: 'PRECONDITION_FAILED' });

    // 잠근 뒤 읽은 주문을 준다 — 처음 읽은 값이 아니다
    expect(asked).toEqual([{ status: 'PAID', hasPaymentKey: true }]);
    expect(g.cancel).not.toHaveBeenCalled();
    expect(tx.order.updateMany).not.toHaveBeenCalled();
    expect(tx.productVariant.updateMany).not.toHaveBeenCalled();
  });

  it('그렇다고 하면 그대로 취소한다', async () => {
    await expect(cancelOrder('20260831-1234567', customer, '변심', gateway(), () => true)).resolves.toMatchObject({
      status: 'REFUNDED',
    });
  });

  it('잠근 뒤 보니 이미 취소됐으면 결제 취소를 부르지 않는다', async () => {
    read.findOrder.mockReset();
    read.findOrder
      .mockResolvedValueOnce(before)
      .mockResolvedValueOnce(order({ status: 'CANCELLED' }));
    const g = gateway();

    await expect(cancelOrder('20260831-1234567', customer, '변심', g))
      .rejects.toMatchObject({ code: 'ALREADY_CANCELLED' });
    expect(g.cancel).not.toHaveBeenCalled();
    expect(tx.productVariant.updateMany).not.toHaveBeenCalled();
  });

  it('돈이 나간 뒤 장부에 못 적으면 크게 남기고 오류를 그대로 올린다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    tx.orderStatusLog.create.mockRejectedValueOnce(new Error('connection lost'));

    await expect(cancelOrder('20260831-1234567', customer, '변심', gateway())).rejects.toThrow('connection lost');
    // 멱등 키가 함께 남는다 — 이 줄을 읽는 사람이 "다시 눌러도 되는가" 를 그 값으로 판단한다
    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('수동 대사'),
      expect.objectContaining({ orderNo: '20260831-1234567', idempotencyKey: 'cancel-20260831-1234567' }),
      expect.anything(),
    );
    error.mockRestore();
  });

  /**
   * **취소가 "모르는 실패" 로 넘어지면 기록이 없었다.**
   *
   * 보고는 `pgDone` 뒤에만 났다 — 취소가 **성공한 뒤** DB 가 넘어진 자리다. 그런데 취소 자체가
   * `NETWORK_ERROR`·`BAD_RESPONSE` 로 넘어지면 **돌려줬는지 모르는 채** 아무 데도 안 남았다.
   * 같은 멱등 키로 다시 누르면 두 번 나가지는 않지만, 아무도 모르면 다시 누를 사람이 없다.
   */
  it('취소가 모르는 실패로 넘어져도 남긴다 — 돌려줬는지 모른다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g: PaymentGateway = {
      ...gateway(),
      cancel: vi.fn<(...a: any[]) => any>(() =>
        Promise.reject(new PaymentError('NETWORK_ERROR', 'PG 에 연결하지 못했습니다.', true)),
      ),
    };

    await expect(cancelOrder('20260831-1234567', customer, '변심', g)).rejects.toMatchObject({
      code: 'NETWORK_ERROR',
    });

    expect(error).toHaveBeenCalledWith(
      expect.stringContaining('수동 대사'),
      expect.objectContaining({ orderNo: '20260831-1234567', idempotencyKey: 'cancel-20260831-1234567', outcome: 'unknown' }),
      expect.anything(),
    );
    expect(tx.order.updateMany, '모르는 결과로 주문을 옮기지는 않는다').not.toHaveBeenCalled();
    error.mockRestore();
  });

  it('분명한 거절은 남기지 않는다 — 돈이 움직이지 않았다', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const g: PaymentGateway = {
      ...gateway(),
      cancel: vi.fn<(...a: any[]) => any>(() =>
        Promise.reject(new PaymentError('ALREADY_CANCELED_PAYMENT', '이미 취소된 결제')),
      ),
    };

    await expect(cancelOrder('20260831-1234567', customer, '변심', g)).rejects.toMatchObject({
      code: 'ALREADY_CANCELED_PAYMENT',
    });
    expect(error.mock.calls.some((c) => String(c[0]).includes('수동 대사'))).toBe(false);
    error.mockRestore();
  });
});

/**
 * **입금 전 가상계좌는 취소할 때 닫는다.**
 *
 * 닫지 않으면 계좌가 살아 있어, 취소한 주문에 손님이 그대로 입금할 수 있었다. 입금 전이라 돌려줄 돈이
 * 없고 환불 계좌도 필요 없다(PG 문서).
 */
describe('입금 전 가상계좌', () => {
  const waiting = () => order({
    status: 'PENDING',
    payment: { id: 'p-1', status: 'WAITING_FOR_DEPOSIT', pgPaymentKey: 'pk_va', refundedAmount: 0 },
  });

  it('PG 에 전액 취소를 요청해 계좌를 닫는다', async () => {
    db.order.findFirst.mockResolvedValue(waiting());
    const g = gateway();

    await cancelOrder('20260831-1234567', customer, '단순 변심', g);

    expect(g.cancel).toHaveBeenCalledWith({
      paymentKey: 'pk_va', amount: null, reason: '단순 변심', idempotencyKey: 'cancel-20260831-1234567',
    });
  });

  it('닫은 계좌는 결제에서도 취소로 남긴다 — 결제창에서 그만둔 것과 다르다', async () => {
    db.order.findFirst.mockResolvedValue(waiting());

    await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());

    expect(tx.payment.update.mock.calls[0]![0].data).toMatchObject({ status: 'CANCELED', refundedAmount: 0 });
  });

  it('돌려준 돈은 없다 — 입금 전이다', async () => {
    db.order.findFirst.mockResolvedValue(waiting());

    const result = await cancelOrder('20260831-1234567', customer, '단순 변심', gateway());

    expect(result.refunded).toBe(0);
  });

  it('닫기가 실패하면 주문을 취소하지 않는다 — 그사이 입금됐을 수 있다', async () => {
    db.order.findFirst.mockResolvedValue(waiting());
    const g = gateway();
    vi.mocked(g.cancel).mockRejectedValue(new Error('이미 입금된 결제'));

    await expect(cancelOrder('20260831-1234567', customer, '단순 변심', g)).rejects.toThrow('이미 입금된 결제');
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('결제 키가 없으면(계좌를 받기 전) PG 를 부르지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({
      status: 'PENDING',
      payment: { id: 'p-1', status: 'WAITING_FOR_DEPOSIT', pgPaymentKey: null, refundedAmount: 0 },
    }));
    const g = gateway();

    await cancelOrder('20260831-1234567', customer, '단순 변심', g);

    expect(g.cancel).not.toHaveBeenCalled();
  });

  it('카드 결제창에서 그만둔 주문은 PG 를 부르지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({
      status: 'PENDING',
      payment: { id: 'p-1', status: 'READY', pgPaymentKey: null, refundedAmount: 0 },
    }));
    const g = gateway();

    await cancelOrder('20260831-1234567', customer, '단순 변심', g);

    expect(g.cancel).not.toHaveBeenCalled();
    expect(tx.payment.update.mock.calls[0]![0].data.status).toBe('ABORTED');
  });
});
