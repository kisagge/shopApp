import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 정산 목록 조회 — **범위 · 계좌 가리기 · 쪽 넘김.**
 *
 * 커버리지가 "이 함수는 권한 줄만 돌았다" 고 가리켰다. 권한은 옆 검사가 보지만(query-authz),
 * 그 안에 있는 것들은 아무도 본 적이 없다:
 *
 *   · **가맹점은 자기 것만** — 남의 정산 금액과 계좌가 한 화면에 섞이면 그걸로 끝이다.
 *   · **계좌는 뒤 네 자리만** — 목록은 "맞는 계좌인가" 를 눈으로 확인하는 자리지 계좌를 읽는
 *     자리가 아니다. 가리기가 풀리면 조용히 풀린다(화면은 그대로 그려진다).
 *   · **없는 쪽을 달라고 하면 마지막 쪽** — 24줄에서 끊겨 있던 것을 쪽으로 넘기게 고친 자리다.
 */

const db = vi.hoisted(() => ({
  settlement: { findMany: vi.fn<(...a: any[]) => any>(), count: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { getSettlements, SETTLEMENT_PAGE_SIZE } = await import('~/lib/queries/admin/settlements');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };
const merchant: Actor = { id: 'u-m', role: 'MERCHANT', merchantId: 'm-a' };

const row = (over: Record<string, unknown> = {}) => ({
  id: 's-1',
  periodStart: new Date('2026-08-01T00:00:00Z'),
  periodEnd: new Date('2026-08-31T23:59:59Z'),
  grossAmount: 1_000_000, commissionAmount: 100_000, refundAmount: 0,
  carriedAmount: 0, netAmount: 900_000,
  status: 'CONFIRMED', commissionPercent: 10, heldReason: null,
  carriedInto: null,
  merchant: {
    name: '무어',
    settlementBank: '국민', settlementAccount: '123456-01-234567', settlementHolder: '무어 주식회사',
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.settlement.findMany.mockResolvedValue([row()]);
  db.settlement.count.mockResolvedValue(1);
});

describe('정산 목록', () => {
  it('가맹점은 자기 것만 본다 — 조회와 셈에 같은 범위를 건다', async () => {
    await getSettlements(merchant);

    expect(db.settlement.findMany.mock.calls[0]?.[0].where).toEqual({ merchantId: 'm-a' });
    expect(
      db.settlement.count.mock.calls[0]?.[0].where,
      '세는 쪽에 범위가 없으면 쪽 수가 남의 것까지 세어 빈 쪽이 생긴다',
    ).toEqual({ merchantId: 'm-a' });
  });

  it('운영진은 전부 본다', async () => {
    await getSettlements(admin);

    expect(db.settlement.findMany.mock.calls[0]?.[0].where).toEqual({});
  });

  it('계좌는 뒤 네 자리만 내려간다', async () => {
    const { rows } = await getSettlements(admin);

    // 숫자만 남기고 뒤 넷을 뺀 만큼 별이다 — 123456-01-234567 은 숫자 14자리
    expect(rows[0]?.account).toEqual({ bank: '국민', tail: '**********4567', holder: '무어 주식회사' });
    expect(
      JSON.stringify(rows[0]),
      '계좌 전체가 화면까지 내려갔다 — 목록은 맞는 계좌인지 눈으로 보는 자리다',
    ).not.toContain('123456');
  });

  it('계좌가 없으면 null 이다 — 빈 칸을 "*" 로 그리지 않는다', async () => {
    db.settlement.findMany.mockResolvedValue([
      row({ merchant: { name: '무어', settlementBank: null, settlementAccount: null, settlementHolder: null } }),
    ]);

    expect((await getSettlements(admin)).rows[0]?.account).toBeNull();
  });

  /**
   * **같은 기간의 가맹점이 쪽마다 흔들리지 않아야 한다.** 기간만으로 정렬하면 같은 기간 안의
   * 순서가 정해지지 않아, 2쪽에서 1쪽의 줄을 다시 보거나 어떤 줄은 영영 안 보인다.
   */
  it('기간 내림차순 · 가맹점 오름차순으로 가른다', async () => {
    await getSettlements(admin);

    expect(db.settlement.findMany.mock.calls[0]?.[0].orderBy).toEqual([
      { periodEnd: 'desc' }, { merchantId: 'asc' },
    ]);
  });

  it('없는 쪽을 달라고 하면 마지막 쪽을 준다', async () => {
    db.settlement.count.mockResolvedValue(SETTLEMENT_PAGE_SIZE + 1);
    db.settlement.findMany.mockResolvedValueOnce([]).mockResolvedValueOnce([row({ id: 's-last' })]);

    const { rows, total } = await getSettlements(admin, 99);

    expect(rows.map((r) => r.id), '빈 쪽을 그대로 돌려줬다').toEqual(['s-last']);
    expect(total).toBe(SETTLEMENT_PAGE_SIZE + 1);
    // 마지막 쪽을 다시 읽는다 — 그 쪽의 자리만큼 건너뛴다
    expect(db.settlement.findMany.mock.calls[1]?.[0].skip).toBe(SETTLEMENT_PAGE_SIZE);
  });

  it('보류는 까닭을 싣고, 아닌 것은 싣지 않는다 — 지난 까닭이 남아 돌면 안 된다', async () => {
    db.settlement.findMany.mockResolvedValue([
      row({ status: 'HELD', heldReason: '계좌 확인 중' }),
      row({ id: 's-2', status: 'CONFIRMED', heldReason: '옛 까닭' }),
    ]);

    const { rows } = await getSettlements(admin);

    expect(rows[0]?.heldReason).toBe('계좌 확인 중');
    expect(rows[1]?.heldReason, '보류가 아닌데 까닭이 남았다').toBeNull();
  });
});
