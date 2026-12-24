import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 보관함 줄이 아직 살 수 있는가 — 조회와 창구.
 *
 * 품절 알림을 받고 들어온 사람이 보는 첫 화면이 장바구니인데, 보관함 줄은 **아무 말도 하지
 * 않았다**: 그 목록은 브라우저가 들고 있고(금액에 안 들어가니 견적을 안 탄다) 재고를 모르기
 * 때문이다. 알림은 "품절됐습니다" 라고 하는데 장바구니는 멀쩡한 줄을 그렸다.
 */

const db = vi.hoisted(() => ({
  productVariant: { findMany: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getSessionUser = session.getSessionUser;
const enforceRateLimit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/rate-limit', () => ({ enforceRateLimit }));

const { getCartStock } = await import('~/lib/cart/stock');
const { GET } = await import('~/app/api/cart/stock/route');

const V_L = 'cl0000000000000000000000l';
const V_M = 'cl0000000000000000000000m';

const variant = (id: string, stock: number, over: Record<string, unknown> = {}) => ({
  id, stock, isActive: true,
  product: {
    status: 'ACTIVE', deletedAt: null,
    brand: { merchant: { status: 'APPROVED' } },
  },
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  getSessionUser.mockResolvedValue(null);
  enforceRateLimit.mockResolvedValue(null);
  db.productVariant.findMany.mockResolvedValue([variant(V_L, 0), variant(V_M, 4)]);
});

describe('보관함 재고 조회', () => {
  it('품절이면 까닭을 말하고, 살 수 있으면 아무 말도 안 한다', async () => {
    const result = await getCartStock([V_L, V_M]);

    expect(result.variants).toEqual([
      { variantId: V_L, stock: 0, issue: 'SOLD_OUT' },
      { variantId: V_M, stock: 4, issue: null },
    ]);
  });

  it('물어본 차례대로 돌려준다 — 화면이 줄과 맞춰 본다', async () => {
    const result = await getCartStock([V_M, V_L]);

    expect(result.variants.map((v) => v.variantId)).toEqual([V_M, V_L]);
  });

  it('사라진 옵션도 빠뜨리지 않고 까닭을 말한다', async () => {
    db.productVariant.findMany.mockResolvedValue([]);

    const result = await getCartStock([V_L]);

    expect(result.variants, '없는 줄을 통째로 빼면 화면이 그 줄만 아무 말도 못 한다').toEqual([
      { variantId: V_L, stock: 0, issue: 'NOT_FOUND' },
    ]);
  });

  it('내린 상품은 재고가 남아 있어도 살 수 없다고 말한다', async () => {
    db.productVariant.findMany.mockResolvedValue([
      variant(V_M, 4, {
        product: {
          status: 'HIDDEN', deletedAt: null,
          brand: { merchant: { status: 'APPROVED' } },
        },
      }),
    ]);

    expect((await getCartStock([V_M])).variants[0]).toMatchObject({ issue: 'INACTIVE' });
  });

  /**
   * **판정 차례가 견적과 같아야 한다.** 보관함이 다른 차례로 답하면 같은 줄이 옮기기 전후로 다른
   * 말을 한다 — 내려간 상품의 재고가 0 이면 "품절" 이 아니라 "판매하지 않음" 이다(기다려도
   * 안 풀리는 쪽을 말해야 한다).
   */
  it('내려가고 품절이면 내려간 것을 말한다', async () => {
    db.productVariant.findMany.mockResolvedValue([
      variant(V_M, 0, {
        product: {
          status: 'HIDDEN', deletedAt: null,
          brand: { merchant: { status: 'APPROVED' } },
        },
      }),
    ]);

    expect((await getCartStock([V_M])).variants[0]).toMatchObject({ issue: 'INACTIVE' });
  });
});

describe('보관함 재고 창구', () => {
  const call = (query: string) => GET(new Request(`http://localhost/api/cart/stock?${query}`));

  it('비회원도 묻는다 — 비회원도 장바구니를 쓴다', async () => {
    const res = await call(`variantId=${V_L}`);

    expect(res.status).toBe(200);
    expect(enforceRateLimit, '견적과 같은 칸으로 세야 한다').toHaveBeenCalledWith(
      'quote', expect.anything(), null,
    );
  });

  it('재고가 담긴 답은 캐시에 남기지 않는다', async () => {
    const res = await call(`variantId=${V_L}`);

    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it('이름이 없거나 모양이 틀리면 거른다', async () => {
    expect((await call('')).status, '빈 물음에 DB 를 부른다').toBe(400);
    expect((await call('variantId=아무거나')).status).toBe(400);
    expect(db.productVariant.findMany).not.toHaveBeenCalled();
  });

  it('칸이 찼으면 막힌다', async () => {
    enforceRateLimit.mockResolvedValue(new Response(null, { status: 429 }));

    expect((await call(`variantId=${V_L}`)).status).toBe(429);
    expect(db.productVariant.findMany).not.toHaveBeenCalled();
  });
});
