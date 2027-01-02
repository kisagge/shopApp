import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 교환 — 신청 반려와 교환 상품 발송.
 *
 * 교환은 **돈이 움직이지 않는 반품**이다. 여기서 보는 것: 반려하면 잡아 둔 재고를 풀고, 보내면 돌아온 옵션 재고가
 * 늘고 주문 줄이 바꾼 옵션을 가리키며 주문은 신청 전 자리로, 송장은 신청에 따로 남는다. 그리고 반품의 환불 길을
 * 타지 않는다.
 */

const tx = vi.hoisted(() => ({
  order: { updateMany: vi.fn<(...a: any[]) => any>() },
  orderItem: { updateMany: vi.fn<(...a: any[]) => any>() },
  productVariant: { updateMany: vi.fn<(...a: any[]) => any>() },
  returnRequest: { update: vi.fn<(...a: any[]) => any>(), updateMany: vi.fn<(...a: any[]) => any>() },
  orderStatusLog: { create: vi.fn<(...a: any[]) => any>() },
}));
const db = vi.hoisted(() => ({
  order: { findFirst: vi.fn<(...a: any[]) => any>() },
  /*
   * 처리하고 나면 "반품 신청이 들어왔다" 를 닫는다(`clearReturnRequested`) — 그 자리가
   * 남은 신청 수를 센다. 흉내에 없으면 조회가 터지고 제 오류를 삼켜, 로그에 줄만 남는다.
   * 닫는 일 자체는 그쪽 검사가 본다(`return-request`·`console-work-notices`).
   */
  returnRequest: { count: vi.fn<(...a: any[]) => any>(() => Promise.resolve(0)) },
  notification: { updateMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ count: 0 })) },
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('@shop/db', () => ({ prisma: db }));
const notifyExchangeShipped = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/orders/notify-exchange', () => ({ notifyExchangeShipped }));

/* 돌아온 재고로 "재고 부족" 을 닫는 일. 여기서 볼 것은 **어느 옵션이 돌아왔는가** 다 */
const clearLowStockForVariants = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/notifications/low-stock', () => ({ clearLowStockForVariants }));

const { completeExchange } = await import('~/lib/orders/complete-exchange');
const { resolveReturn } = await import('~/lib/orders/return-request');

const admin: Actor = { id: 'u-admin', role: 'ADMIN', merchantId: null };
const merchant: Actor = { id: 'u-m', role: 'MERCHANT', merchantId: 'm-a' };
const otherMerchant: Actor = { id: 'u-x', role: 'MERCHANT', merchantId: 'm-x' };

const LINE = { orderItemId: 'i-knit', fromVariantId: 'v-knit-s', fromOptionLabel: '블랙 / S', toVariantId: 'v-knit-m', toOptionLabel: '블랙 / M', quantity: 2 };

const order = (request: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  id: 'o-1', orderNo: '20260915-0000001', status: 'RETURN_REQUESTED', userId: 'u-buyer',
  confirmedAt: null, deliveredAt: new Date('2026-09-12'),
  items: [
    { id: 'i-coat', status: 'DELIVERED', canceledAt: null, merchantId: 'm-a' },
    { id: 'i-knit', status: 'RETURN_REQUESTED', canceledAt: null, merchantId: 'm-a' },
  ],
  returnRequests: [{
    id: 'rr-1', type: 'EXCHANGE', status: 'APPROVED', itemIds: ['i-knit'], receivedAt: null, exchangeLines: [LINE], ...request,
  }],
  ...over,
});

const SHIP = { carrier: 'CJ' as const, trackingNumber: '1234-5678-9012' };
const NOW = new Date('2026-09-15T03:00:00Z');

beforeEach(() => {
  vi.clearAllMocks();
  db.order.findFirst.mockResolvedValue(order());
  db.$transaction.mockImplementation(async (fn: any) => fn(tx));
  tx.returnRequest.updateMany.mockResolvedValue({ count: 1 });
  tx.orderItem.updateMany.mockResolvedValue({ count: 1 });
  tx.order.updateMany.mockResolvedValue({ count: 1 });
  tx.productVariant.updateMany.mockResolvedValue({ count: 1 });
});

describe('교환 상품 발송', () => {
  it('돌아온 옵션 재고를 늘리고, 줄이 바꾼 옵션을 가리키게 하고, 주문을 신청 전 자리로 되돌린다', async () => {
    const result = await completeExchange('20260915-0000001', SHIP, admin, NOW);

    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({ where: { id: 'v-knit-s' }, data: { stock: { increment: 2 } } });
    // 바꿀 옵션은 신청 때 이미 잡혔다 — 여기서 또 깎으면 두 번 깎는다
    expect(tx.productVariant.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.orderItem.updateMany).toHaveBeenCalledWith({
      where: { id: 'i-knit', orderId: 'o-1', status: 'RETURN_REQUESTED', canceledAt: null },
      data: { variantId: 'v-knit-m', optionLabel: '블랙 / M', status: 'DELIVERED' },
    });
    expect(tx.order.updateMany.mock.calls[0]?.[0].data).toEqual({ status: 'DELIVERED' });
    expect(result).toEqual({ orderNo: '20260915-0000001', orderStatus: 'DELIVERED', exchanged: 1 });
  });

  it('송장은 숫자만 남겨 신청에 적고, 회수 확인이 없었으면 함께 찍는다 — 주문의 첫 송장은 건드리지 않는다', async () => {
    await completeExchange('20260915-0000001', SHIP, admin, NOW);
    expect(tx.returnRequest.updateMany).toHaveBeenCalledWith({
      where: { id: 'rr-1', status: 'APPROVED' },
      data: {
        status: 'COMPLETED', resolvedAt: NOW, resolvedBy: 'u-admin',
        reshipCarrier: 'CJ', reshipTrackingNumber: '123456789012', reshippedAt: NOW,
        receivedAt: NOW, receivedBy: 'u-admin',
      },
    });
    expect(tx).not.toHaveProperty('shipment');
  });

  it('돈이 안 움직여 가맹점도 자기 상품 교환을 끝낸다. 남의 가맹점 주문은 없는 주문이다', async () => {
    await expect(completeExchange('20260915-0000001', SHIP, merchant, NOW)).resolves.toBeTruthy();
    await expect(completeExchange('20260915-0000001', SHIP, otherMerchant, NOW)).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
  });

  it('반품 신청·승인 전·이미 보낸 신청은 거절한다', async () => {
    db.order.findFirst.mockResolvedValue(order({ type: 'RETURN' }));
    await expect(completeExchange('20260915-0000001', SHIP, admin)).rejects.toMatchObject({ code: 'NOT_EXCHANGE' });
    db.order.findFirst.mockResolvedValue(order({ status: 'REQUESTED' }));
    await expect(completeExchange('20260915-0000001', SHIP, admin)).rejects.toMatchObject({ code: 'NOT_APPROVED' });
    db.order.findFirst.mockResolvedValue(order({ status: 'COMPLETED' }));
    await expect(completeExchange('20260915-0000001', SHIP, admin)).rejects.toThrow('이미 교환 상품을 보낸');
  });

  it('두 사람이 동시에 누르면 한 번만 — 신청을 조건부로 닫지 못하면 재고를 건드리지 않는다', async () => {
    tx.returnRequest.updateMany.mockResolvedValue({ count: 0 });
    await expect(completeExchange('20260915-0000001', SHIP, admin)).rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
    expect(tx.productVariant.updateMany).not.toHaveBeenCalled();
    expect(notifyExchangeShipped, '처리되지 않은 교환을 보냈다고 알렸다').not.toHaveBeenCalled();
  });

  it('보낸 뒤 손님에게 알린다 — 주문·송장(숫자만)·바꾼 줄을 넘기고, 교환 처리가 끝난 다음이다', async () => {
    const order: string[] = [];
    db.$transaction.mockImplementation(async (fn: any) => { order.push('tx'); return fn(tx); });
    notifyExchangeShipped.mockImplementation(() => { order.push('notify'); return Promise.resolve(); });
    await completeExchange('20260915-0000001', SHIP, admin, NOW);
    expect(notifyExchangeShipped).toHaveBeenCalledWith({
      orderNo: '20260915-0000001', userId: 'u-buyer', carrier: 'CJ', trackingNumber: '123456789012', lines: [LINE],
    });
    expect(order).toEqual(['tx', 'notify']);
  });

  it('확정까지 갔던 주문은 확정으로 돌아간다 — 확정일을 다시 쓰지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({}, { confirmedAt: new Date('2026-09-13') }));
    const result = await completeExchange('20260915-0000001', SHIP, admin, NOW);
    expect(result.orderStatus).toBe('CONFIRMED');
    expect(tx.order.updateMany.mock.calls[0]?.[0].data).toEqual({ status: 'CONFIRMED' });
  });
});

describe('교환 반려', () => {
  it('잡아 둔 바꿀 옵션의 재고를 풀어 준다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'REQUESTED' }));

    await resolveReturn('20260915-0000001', { action: 'REJECT', rejectReason: '사진상 사용 흔적' }, admin);
    expect(tx.productVariant.updateMany).toHaveBeenCalledWith({ where: { id: 'v-knit-m' }, data: { stock: { increment: 2 } } });
    expect(tx.orderStatusLog.create.mock.calls[0]?.[0].data.note).toContain('교환 반려');
  });

  it('반품 반려는 재고를 건드리지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ type: 'RETURN', status: 'REQUESTED', exchangeLines: [] }));
    await resolveReturn('20260915-0000001', { action: 'REJECT', rejectReason: '기한 지남' }, admin);
    expect(tx.productVariant.updateMany).not.toHaveBeenCalled();
  });
});

/**
 * **재고가 돌아오면 그 할 일도 끝난다.**
 *
 * 교환은 재고가 두 번 움직인다 — 승인할 때 바꿀 옵션을 잡아 두고, 발송할 때 돌아온 물건을 되살린다.
 * 닫으러 가는 것은 **실제로 선반에 돌아온 쪽**이다.
 */
describe('돌아온 재고로 재고 부족 알림을 닫으러 간다', () => {
  it('교환을 발송하면 돌아온 물건의 옵션을 넘긴다', async () => {
    await completeExchange('20260915-0000001', SHIP, admin, NOW);

    expect(clearLowStockForVariants).toHaveBeenCalledWith(['v-knit-s']);
  });

  it('반려하면 잡아 두었던 옵션을 넘긴다 — 그 재고가 풀렸다', async () => {
    db.order.findFirst.mockResolvedValue(order({ status: 'REQUESTED' }));

    await resolveReturn('20260915-0000001', { action: 'REJECT', rejectReason: '사진상 사용 흔적' }, admin);

    expect(clearLowStockForVariants).toHaveBeenCalledWith(['v-knit-m']);
  });
});

/**
 * **두 번 눌러도 한 번만 — 그 자리가 증명된 적이 없었다.**
 *
 * 커버리지가 "실패를 다루는 줄이 안 돌았다" 고 가리켰고, 돌연변이로 재 보니 셋 다 **지워도 아무도
 * 안 졌다**(3/3 살아남음). 돈은 안 움직여도 **재고는 움직이는** 자리라, 두 번 돌면 돌아온 옵션의
 * 재고가 두 번 늘고 주문 줄이 두 번 옮겨진다.
 *
 * 셋은 막는 자리가 다르다: 신청(위 검사가 본다) · **줄** · **주문**. 가운데와 끝이 비어 있었다.
 */
describe('두 번 처리하지 않는다', () => {
  it('보낼 상품이 없는 신청은 발송으로 닫지 않는다', async () => {
    db.order.findFirst.mockResolvedValue(order({ exchangeLines: [] }));

    await expect(completeExchange('20260915-0000001', SHIP, admin, NOW))
      .rejects.toMatchObject({ code: 'NO_ITEMS' });
    expect(tx.returnRequest.updateMany, '보낼 것이 없는데 신청을 닫았다').not.toHaveBeenCalled();
  });

  it('줄이 이미 옮겨졌으면 멈춘다 — 재고가 두 번 늘면 안 된다', async () => {
    tx.orderItem.updateMany.mockResolvedValue({ count: 0 });

    await expect(completeExchange('20260915-0000001', SHIP, admin, NOW))
      .rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
  });

  it('주문이 이미 옮겨졌으면 멈춘다', async () => {
    tx.order.updateMany.mockResolvedValue({ count: 0 });

    await expect(completeExchange('20260915-0000001', SHIP, admin, NOW))
      .rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
    expect(tx.orderStatusLog.create, '멈췄는데 기록은 남겼다').not.toHaveBeenCalled();
  });

  /**
   * **멈추면 앞의 일도 없던 일이 되어야 한다.** 재고를 늘린 뒤에 줄을 옮기므로, 줄에서 멈추면
   * 그 증가분은 트랜잭션이 되돌린다 — 그래서 그 자리가 **한 트랜잭션 안**에 있어야 한다.
   */
  it('멈추는 일은 한 트랜잭션 안에서 벌어진다', async () => {
    tx.orderItem.updateMany.mockResolvedValue({ count: 0 });

    await expect(completeExchange('20260915-0000001', SHIP, admin, NOW)).rejects.toThrow();

    expect(db.$transaction, '트랜잭션 밖에서 고쳤다 — 되돌릴 것이 없다').toHaveBeenCalledTimes(1);
    expect(notifyExchangeShipped, '멈췄는데 손님에게 보냈다').not.toHaveBeenCalled();
  });
});
