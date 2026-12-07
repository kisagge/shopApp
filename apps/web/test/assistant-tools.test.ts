import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ShopPort, ProductHit, ProductInfo, CouponHit } from '~/lib/assistant/port';

/**
 * 도우미 도구와 출처.
 *
 * 모델은 조회만 한다. 행동은 suggest_action 이 카드로 *제안*할 뿐이고, 그 대상은 **이번 질문에서
 * 도구가 실제로 돌려준 것**이어야 한다 — 대화 기록에만 나온 상품, 손님이 보낸 장바구니의 id 로는
 * 카드가 생기지 않는다. 잘못된 입력과 도메인 오류는 던지지 않고 is_error 결과로 돌아가 모델이 고친다.
 */

const { runTool, assistantToolDefs, progressKeyOf, ASSISTANT_TOOL_NAMES } = await import('~/lib/assistant/tools');
const { createProvenance } = await import('~/lib/assistant/provenance');

const hit = (slug: string, over: Partial<ProductHit> = {}): ProductHit => ({
  productId: `id-${slug}`, slug, name: `상품 ${slug}`, brand: 'MOOR', price: 30_000, listPrice: 30_000,
  discountPercent: 0, rating: 4.5, reviewCount: 10, soldOut: false, ...over,
});

const info = (slug: string): ProductInfo => ({
  ...hit(slug),
  description: '가'.repeat(1000),
  options: [
    { variantId: `${slug}-m`, label: 'M', stock: 3, price: 30_000 },
    { variantId: `${slug}-l`, label: 'L', stock: 0, price: 30_000 },
  ],
  shipping: { baseFee: 3_000, freeThreshold: 50_000 },
});

const coupon: CouponHit = {
  couponId: 'c1', name: '첫 구매', discountText: '3,000원 할인', minimumOrder: 20_000, endsAt: null, remaining: 5, claimed: false,
};

function port(over: Partial<ShopPort> = {}): ShopPort {
  return {
    searchProducts: vi.fn(async () => [hit('mug-a'), hit('mug-b')]),
    getProduct: vi.fn(async (slug: string) => info(slug)),
    getReviews: vi.fn(async () => null),
    quote: vi.fn(async () => ({ lines: [], couponName: null, couponDiscount: 0, shippingFee: 3_000, payable: 3_000 })),
    listMyOrders: vi.fn(async () => []),
    getOrder: vi.fn(async () => null),
    listCoupons: vi.fn(async () => [coupon]),
    listWishlist: vi.fn(async () => []),
    ...over,
  };
}

function ctx(over: Partial<Parameters<typeof runTool>[2]> = {}) {
  return { userId: 'u1', locale: 'ko' as const, cart: [], port: port(), provenance: createProvenance(), ...over };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('정의', () => {
  it('도구 아홉, 입력 스키마는 JSON 스키마 객체', () => {
    const defs = assistantToolDefs();
    expect(defs.map((d) => d.name)).toEqual([...ASSISTANT_TOOL_NAMES]);
    for (const d of defs) {
      expect(d.input_schema.type).toBe('object');
      expect(d.description!.length).toBeGreaterThan(10);
    }
  });

  it('도구마다 진행 문구 키', () => {
    expect(progressKeyOf('search_products')).toBe('assistant.progress.search');
    expect(progressKeyOf('get_order')).toBe('assistant.progress.orders');
    expect(progressKeyOf('없는 도구')).toBe('assistant.progress.search');
  });
});

describe('입력 검증', () => {
  it('스키마에 안 맞으면 던지지 않고 is_error 로 — 카드 없음', async () => {
    const c = ctx();
    const out = await runTool('search_products', { maxPrice: '오만원' }, c);
    expect(out.isError).toBe(true);
    expect(out.content).toContain('입력');
    expect(out.cards).toEqual([]);
    expect(c.port.searchProducts).not.toHaveBeenCalled();
  });

  it('없는 도구도 is_error', async () => {
    const out = await runTool('place_order', {}, ctx());
    expect(out.isError).toBe(true);
  });
});

describe('조회 도구', () => {
  it('검색: 상품 카드와 출처, 내용은 ProductHit 모양의 JSON', async () => {
    const c = ctx();
    const out = await runTool('search_products', { query: '머그컵', maxPrice: 50_000 }, c);

    expect(out.isError).toBe(false);
    expect(out.cards).toEqual([{ kind: 'products', items: [hit('mug-a'), hit('mug-b')] }]);
    expect(JSON.parse(out.content)).toEqual([hit('mug-a'), hit('mug-b')]);
    expect(c.provenance.product('mug-a')).toEqual(hit('mug-a'));
    expect(c.port.searchProducts).toHaveBeenCalledWith(expect.objectContaining({ query: '머그컵', maxPrice: 50_000 }));
  });

  it('검색 결과가 없으면 카드도 없다', async () => {
    const out = await runTool('search_products', { query: '없는것' }, ctx({ port: port({ searchProducts: vi.fn(async () => []) }) }));
    expect(out.cards).toEqual([]);
  });

  it('상품: 설명은 600자에서 자르고, 옵션이 출처에 든다', async () => {
    const c = ctx();
    const out = await runTool('get_product', { slug: 'coat' }, c);
    expect(JSON.parse(out.content).description).toHaveLength(600);
    expect(c.provenance.variantOf('coat-m')).toMatchObject({ inStock: true });
    expect(c.provenance.variantOf('coat-l')).toMatchObject({ inStock: false });
    expect(out.cards[0]!.kind).toBe('product');
  });

  it('없는 상품이면 is_error', async () => {
    const out = await runTool('get_product', { slug: 'ghost' }, ctx({ port: port({ getProduct: vi.fn(async () => null) }) }));
    expect(out.isError).toBe(true);
    expect(out.cards).toEqual([]);
  });

  it('주문 상태는 정해진 값만 — 모르는 값은 창구에 닿기 전에 is_error 로, 고칠 수 있게 값을 알려 준다', async () => {
    const c = ctx();
    const bad = await runTool('list_my_orders', { status: 'shipping' }, c);
    expect(bad.isError).toBe(true);
    expect(bad.content).toContain('SHIPPED');
    expect(c.port.listMyOrders).not.toHaveBeenCalled();

    await runTool('list_my_orders', { status: 'SHIPPED' }, c);
    expect(c.port.listMyOrders).toHaveBeenCalledWith('u1', 'SHIPPED');
    // 도구 정의에 값의 목록이 실린다 — 모델이 처음부터 맞게 고른다
    const def = assistantToolDefs().find((d) => d.name === 'list_my_orders')!;
    expect(JSON.stringify(def.input_schema)).toContain('DELIVERED');
  });

  it('주문은 세션의 사용자로 — 입력의 userId 는 무시된다', async () => {
    const c = ctx();
    await runTool('get_order', { orderNo: '20261201-1234567', userId: 'someone-else' }, c);
    expect(c.port.getOrder).toHaveBeenCalledWith('u1', '20261201-1234567');
  });

  it('견적: useMyCart 면 요청의 장바구니로, 줄을 주면 그 줄로', async () => {
    const cart = [{ variantId: 'cart-v', quantity: 2 }];
    const c = ctx({ cart });
    await runTool('quote_cart', { useMyCart: true }, c);
    expect(c.port.quote).toHaveBeenLastCalledWith(cart, 'u1');

    await runTool('quote_cart', { lines: [{ variantId: 'x', quantity: 1 }] }, c);
    expect(c.port.quote).toHaveBeenLastCalledWith([{ variantId: 'x', quantity: 1 }], 'u1');
  });

  it('useMyCart 도 줄도 없으면 장바구니를 몰래 쓰지 않고 is_error', async () => {
    const c = ctx({ cart: [{ variantId: 'cart-v', quantity: 2 }] });
    const out = await runTool('quote_cart', {}, c);
    expect(out.isError).toBe(true);
    expect(c.port.quote).not.toHaveBeenCalled();
  });

  it('견적 줄은 최대 10', async () => {
    const lines = Array.from({ length: 11 }, (_, i) => ({ variantId: `v${i}`, quantity: 1 }));
    expect((await runTool('quote_cart', { lines }, ctx())).isError).toBe(true);
  });

  it('쿠폰: 화면 언어로 부르고 쿠폰 카드와 출처', async () => {
    const c = ctx({ locale: 'en' });
    const out = await runTool('list_coupons', { slug: 'coat' }, c);
    expect(c.port.listCoupons).toHaveBeenCalledWith('u1', 'en', 'coat');
    expect(out.cards).toEqual([{ kind: 'coupons', items: [coupon] }]);
    expect(c.provenance.coupon('c1')).toEqual(coupon);
  });
});

describe('suggest_action — 출처 안에서만', () => {
  it('이번에 조회한 상품으로 찜 제안 → 카드', async () => {
    const c = ctx();
    await runTool('search_products', { query: '머그' }, c);
    const out = await runTool('suggest_action', { action: 'wishlist', productSlug: 'mug-a', reason: '선물로 좋아요' }, c);

    expect(out.isError).toBe(false);
    expect(out.cards).toEqual([{ kind: 'suggestion', action: { action: 'wishlist', product: hit('mug-a') }, reason: '선물로 좋아요' }]);
  });

  it('대화 기록에만 나온 상품(이번에 조회 안 함) → 카드 없음, is_error', async () => {
    const out = await runTool('suggest_action', { action: 'wishlist', productSlug: 'mug-a', reason: '아까 말한 것' }, ctx());
    expect(out.isError).toBe(true);
    expect(out.cards).toEqual([]);
    expect(out.content).toContain('이번 질문에서 조회하지 않은');
  });

  it('장바구니에만 있는 옵션으로 담기 제안 → 거절 — 견적을 먼저 돌려도', async () => {
    const c = ctx({ cart: [{ variantId: 'cart-v', quantity: 1 }] });
    await runTool('quote_cart', { useMyCart: true }, c);
    const out = await runTool(
      'suggest_action',
      { action: 'add_to_cart', productSlug: 'cart-p', variantId: 'cart-v', reason: '더 담기' },
      c,
    );
    expect(out.isError).toBe(true);
    expect(out.cards).toEqual([]);
  });

  it('담기: 옵션을 고르면 그 옵션, 안 고르면 null(상품 화면으로 보낸다)', async () => {
    const c = ctx();
    await runTool('get_product', { slug: 'coat' }, c);
    const picked = await runTool('suggest_action', { action: 'add_to_cart', productSlug: 'coat', variantId: 'coat-m', reason: 'M 재고' }, c);
    // 담으려면 옵션 이름이 필요하다 — 장바구니가 그 이름으로 줄을 그린다
    expect(picked.cards[0]).toMatchObject({ kind: 'suggestion', action: { action: 'add_to_cart', variantId: 'coat-m', optionLabel: 'M' } });
    const unpicked = await runTool('suggest_action', { action: 'add_to_cart', productSlug: 'coat', reason: '옵션 골라' }, c);
    expect(unpicked.cards[0]).toMatchObject({ action: { action: 'add_to_cart', variantId: null, optionLabel: null } });
  });

  it('다른 상품의 옵션을 섞으면 거절', async () => {
    const c = ctx();
    await runTool('get_product', { slug: 'coat' }, c);
    await runTool('search_products', { query: '머그' }, c);
    const out = await runTool('suggest_action', { action: 'add_to_cart', productSlug: 'mug-a', variantId: 'coat-m', reason: 'x' }, c);
    expect(out.isError).toBe(true);
  });

  it('품절 옵션을 담으라고 하면 거절', async () => {
    const c = ctx();
    await runTool('get_product', { slug: 'coat' }, c);
    const out = await runTool('suggest_action', { action: 'add_to_cart', productSlug: 'coat', variantId: 'coat-l', reason: 'x' }, c);
    expect(out.isError).toBe(true);
  });

  it('재입고 알림: 품절 옵션이면 카드, 재고가 있으면 거절(이미 살 수 있다)', async () => {
    const c = ctx();
    await runTool('get_product', { slug: 'coat' }, c);
    expect((await runTool('suggest_action', { action: 'restock', variantId: 'coat-l', reason: 'L 기다림' }, c)).isError).toBe(false);
    expect((await runTool('suggest_action', { action: 'restock', variantId: 'coat-m', reason: 'x' }, c)).isError).toBe(true);
  });

  it('쿠폰 받기: 조회한 쿠폰이고 아직 안 받았으면 카드, 이미 받았으면 거절', async () => {
    const c = ctx();
    await runTool('list_coupons', {}, c);
    expect((await runTool('suggest_action', { action: 'claim_coupon', couponId: 'c1', reason: '할인' }, c)).cards).toHaveLength(1);

    const claimed = ctx({ port: port({ listCoupons: vi.fn(async () => [{ ...coupon, claimed: true }]) }) });
    await runTool('list_coupons', {}, claimed);
    expect((await runTool('suggest_action', { action: 'claim_coupon', couponId: 'c1', reason: 'x' }, claimed)).isError).toBe(true);
  });
});

describe('오류', () => {
  it('도메인 오류는 번역된 문구로 is_error', async () => {
    const err = Object.assign(new Error('err.product.notFound'), { code: 'PRODUCT_NOT_FOUND', status: 404 });
    const out = await runTool('get_product', { slug: 'x' }, ctx({ port: port({ getProduct: vi.fn(async () => { throw err; }) }) }));
    expect(out.isError).toBe(true);
    expect(out.content).not.toContain('err.product.notFound');
  });

  it('모르는 예외는 "조회에 실패했다" — 던지지 않는다', async () => {
    const out = await runTool('search_products', { query: '코트' }, ctx({ port: port({ searchProducts: vi.fn(async () => { throw new Error('db down'); }) }) }));
    expect(out).toMatchObject({ isError: true, cards: [] });
    expect(out.content).toContain('조회에 실패했다');
    expect(out.content).not.toContain('db down');
  });
});
