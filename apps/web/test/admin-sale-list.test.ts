import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

const db = vi.hoisted(() => ({
  product: { count: vi.fn<(...a: any[]) => any>(), findMany: vi.fn<(...a: any[]) => any>() },
  restockNotification: { groupBy: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])) },
}));
vi.mock('@shop/db', () => ({ prisma: db, Prisma: {} }));

const { getAdminProducts, purchaseLimitWhere, saleWindowWhere } = await import('~/lib/queries/admin/products');

/**
 * 운영 목록이 **예약 할인을 말해 주는가.**
 *
 * 걸어 두고 **잊는 것**이 이 기능의 실제 위험이다. 끝난 창이 남아 있으면 다음에 그 상품의
 * 할인가를 고칠 때 왜 할인이 안 걸리는지 모른다 — 목록이 말해 주지 않으면 아무도 안 지운다.
 *
 * **거르개는 거칠다.** "지금 열린 것만" 을 DB 에 물으려면 창 판정을 SQL 에 다시 적어야 하고,
 * 그 순간 규칙이 둘이 된다. 창이 **적힌** 상품을 모아 오고 상태는 코어가 판정한다 — 경계
 * 배치가 쓰는 조건과 같다.
 */
const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };

const row = (over: Record<string, unknown> = {}) => ({
  id: 'p-1', slug: 'wide-pants', name: '와이드 팬츠',
  listPrice: 89_000, salePrice: 71_000, saleStartsAt: null, saleEndsAt: null,
  status: 'ACTIVE', createdAt: new Date(), reviewRequestedAt: null, publishRejection: null,
  deletedAt: null, archivedBy: null,
  brand: { name: 'MOOR' }, category: { name: '와이드 팬츠' },
  // 진짜 select 와 같은 모양 — 재고 줄은 `_count.restockAlerts` 까지 읽는다
  variants: [{ label: 'M', stock: 5, id: 'v-1', _count: { restockAlerts: 0 } }],
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.product.count.mockResolvedValue(0);
  db.product.findMany.mockResolvedValue([]);
});

describe('예약 할인 목록', () => {
  it('거르개는 창이 적힌 상품만 모은다 — 상태는 묻지 않는다', async () => {
    await getAdminProducts(admin, { sale: true });

    const where = db.product.findMany.mock.calls[0]?.[0].where;
    expect(where.OR, '창 판정을 SQL 에 다시 적고 있다').toEqual([
      { saleStartsAt: { not: null } },
      { saleEndsAt: { not: null } },
    ]);
    // 보관한 상품은 섞이지 않는다
    expect(where.deletedAt).toBeNull();
  });

  it('거르개를 내보내 배치와 같은 조건을 쓴다', () => {
    expect(saleWindowWhere()).toEqual({
      OR: [{ saleStartsAt: { not: null } }, { saleEndsAt: { not: null } }],
    });
  });

  it.each([
    ['아직 시작 전', { saleStartsAt: new Date(Date.now() + 86_400_000) }, 'scheduled'],
    ['열려 있다', { saleStartsAt: new Date(Date.now() - 60_000), saleEndsAt: new Date(Date.now() + 60_000) }, 'live'],
    ['끝났다', { saleStartsAt: new Date(Date.now() - 86_400_000), saleEndsAt: new Date(Date.now() - 60_000) }, 'ended'],
    ['창이 없다', {}, 'none'],
  ])('%s → %s', async (_name, window, expected) => {
    db.product.findMany.mockResolvedValue([row(window)]);

    const { rows } = await getAdminProducts(admin, {});

    expect(rows[0]?.saleState).toBe(expected);
  });

  it('창을 읽어 온다 — 안 읽으면 모든 줄이 "창 없음" 이 된다', async () => {
    await getAdminProducts(admin, {});

    const select = db.product.findMany.mock.calls[0]?.[0].select;
    expect(select.saleStartsAt).toBe(true);
    expect(select.saleEndsAt).toBe(true);
  });
});

/**
 * **한도는 스스로 끝나지 않는다.**
 *
 * 세일은 끝나면 값이 제자리로 돌아오지만 한도는 걸어 둔 채로 남는다 — 한정 판매가 끝난 뒤에도
 * "1인 1개" 가 그대로면 팔리지 않는 이유가 아무 데도 안 적힌다. 그래서 한 자리에 모아 본다.
 */
describe('구매 수량 한도 목록', () => {
  it('거르개는 한도가 적힌 상품만 모은다 — 상태는 묻지 않는다', async () => {
    await getAdminProducts(admin, { limit: true });

    const where = db.product.findMany.mock.calls[0]?.[0].where;
    expect(where.OR).toEqual([{ maxPerOrder: { not: null } }, { maxPerUser: { not: null } }]);
    expect(where.deletedAt, '보관한 상품이 섞인다').toBeNull();
  });

  it('둘 중 하나만 걸린 상품도 모은다 — OR 를 AND 로 적으면 절반이 사라진다', () => {
    expect(purchaseLimitWhere()).toEqual({
      OR: [{ maxPerOrder: { not: null } }, { maxPerUser: { not: null } }],
    });
  });

  it('한도 칸을 읽어 온다 — 흉내는 select 를 무시하니 직접 못 박는다', async () => {
    await getAdminProducts(admin, { limit: true });

    const select = db.product.findMany.mock.calls[0]?.[0].select;
    expect(select.maxPerOrder).toBe(true);
    expect(select.maxPerUser).toBe(true);
  });

  it('줄에 한도를 싣는다', async () => {
    db.product.findMany.mockResolvedValue([row({ maxPerOrder: 2, maxPerUser: 3 })]);

    const { rows } = await getAdminProducts(admin, { limit: true });

    expect(rows[0]).toMatchObject({ maxPerOrder: 2, maxPerUser: 3 });
  });
});
