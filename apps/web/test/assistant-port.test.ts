import { describe, it, expect, vi, beforeEach } from 'vitest';
import { join } from 'node:path';

/**
 * 도우미의 데이터 창구(운영 구현)와 주문의 개인정보 빼기.
 *
 * 주문은 **고른 필드만** 나간다(허용 목록). 빼는 목록이면 주문에 필드가 하나 늘 때 그대로 모델에 새어 나간다.
 */

const lib = vi.hoisted(() => ({
  searchProducts: vi.fn<(...a: any[]) => any>(),
  getProductBySlug: vi.fn<(...a: any[]) => any>(),
  getShippingPolicy: vi.fn<(...a: any[]) => any>(),
  getReviewSummary: vi.fn<(...a: any[]) => any>(),
  getVisibleDigest: vi.fn<(...a: any[]) => any>(),
  quoteCart: vi.fn<(...a: any[]) => any>(),
  getQuoteViewer: vi.fn<(...a: any[]) => any>(),
  getMyOrders: vi.fn<(...a: any[]) => any>(),
  getOrderForUser: vi.fn<(...a: any[]) => any>(),
  listDownloadableCoupons: vi.fn<(...a: any[]) => any>(),
  getWishlist: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('~/lib/queries/catalog/search', () => ({ searchProducts: lib.searchProducts }));
vi.mock('~/lib/queries/catalog/products', () => ({ getProductBySlug: lib.getProductBySlug }));
vi.mock('~/lib/shipping-policy', () => ({ getShippingPolicy: lib.getShippingPolicy }));
vi.mock('~/lib/queries/reviews', () => ({ getReviewSummary: lib.getReviewSummary }));
vi.mock('~/lib/queries/review-digest', () => ({ getVisibleDigest: lib.getVisibleDigest }));
vi.mock('~/lib/queries/cart', () => ({ quoteCart: lib.quoteCart }));
vi.mock('~/lib/grade/effective', () => ({ getQuoteViewer: lib.getQuoteViewer }));
vi.mock('~/lib/queries/mypage', () => ({ getMyOrders: lib.getMyOrders }));
vi.mock('~/lib/queries/orders', () => ({ getOrderForUser: lib.getOrderForUser }));
vi.mock('~/lib/coupons/downloadable', () => ({ listDownloadableCoupons: lib.listDownloadableCoupons }));
vi.mock('~/lib/wishlist/wishlist', () => ({ getWishlist: lib.getWishlist }));

const { liveShopPort } = await import('~/lib/assistant/port-live');
const { shapeProblems } = (await import('./support/contract-shape')).contractOf(
  join(process.cwd(), 'src', 'lib', 'assistant', 'port.ts'),
);
const { redactOrder } = await import('~/lib/assistant/redact');

const listItem = (i: number) => ({
  id: `p${i}`, slug: `item-${i}`, brand: 'MOOR', categorySlug: 'outer', name: `상품 ${i}`,
  price: 10_000, listPrice: 12_000, discountPercent: 16, rating: 4.5, reviewCount: 3,
  soldOut: false, isNew: false, imageUrl: 'https://img/x.jpg', imageAlt: 'x', blurDataUrl: 'data:',
});

const order = {
  orderNo: '20261201-1234567', status: 'SHIPPED', placedAt: new Date('2026-12-01T00:00:00Z'), paidAt: new Date(),
  listTotal: 50_000, productDiscount: 0, couponDiscount: 0, pointsUsed: 0, shippingFee: 0, payable: 50_000, rewardPoints: 500,
  recipient: '김민지', recipientPhone: '010-4821-7735', postalCode: '04001',
  address1: '서울 마포구 성미산로 23', address2: '302호', deliveryMemo: '문 앞',
  payment: { method: 'VIRTUAL', status: 'PAID', virtualAccount: '110-123-456789', virtualBank: '신한', virtualDueDate: null },
  refunds: [], deliveredAt: null, returnRequests: [],
  shipment: { carrier: 'CJ', trackingNumber: '123456789012', shippedAt: new Date() },
  items: [{ id: 'oi1', productName: '울 코트', brandName: 'MOOR', optionLabel: 'M', quantity: 1, subtotal: 50_000, unitPrice: 50_000 }],
};

beforeEach(() => {
  vi.clearAllMocks();
});

describe('redactOrder', () => {
  it('수령인·전화·주소·계좌가 결과 어디에도 없다', () => {
    const text = JSON.stringify(redactOrder(order as never, 'https://track/1'));
    for (const secret of ['김민지', '010-4821-7735', '성미산로', '302호', '110-123-456789', '문 앞', '04001']) {
      expect(text).not.toContain(secret);
    }
  });

  it('처음 보는 필드가 생겨도 나가지 않는다 — 키는 OrderInfo 의 것뿐', () => {
    const result = redactOrder({ ...order, secretNote: '비밀' } as never, null);
    expect(Object.keys(result).sort()).toEqual(
      ['carrier', 'items', 'orderNo', 'payable', 'placedAt', 'status', 'trackingNumber', 'trackingUrl'],
    );
    expect(Object.keys(result.items[0]!).sort()).toEqual(['name', 'option', 'quantity', 'subtotal']);
  });

  it('배송이 아직 없으면 택배사·송장·추적 주소가 셋 다 null', () => {
    /*
     * **빈 글자가 아니라 null 이어야 한다.** 모델에게 `carrier: ''` 는 "택배사가 있는데
     * 이름이 비었다" 로 읽히고, 그러면 "CJ 로 보냈습니다" 같은 말을 지어낼 자리가 생긴다.
     */
    const { shipment: _shipment, ...noShipment } = order;
    expect(redactOrder(noShipment as never, null)).toMatchObject({
      carrier: null, trackingNumber: null, trackingUrl: null,
    });
  });

  it('배송 정보를 싣는다', () => {
    expect(redactOrder(order as never, 'https://track/1')).toMatchObject({
      carrier: 'CJ', trackingNumber: '123456789012', trackingUrl: 'https://track/1', placedAt: '2026-12-01T00:00:00.000Z',
    });
  });
});

describe('liveShopPort', () => {
  it('검색은 최대 8개, ProductHit 모양만', async () => {
    lib.searchProducts.mockResolvedValue({ items: [listItem(1)], nextCursor: null, total: 1, term: 'x' });
    const hits = await liveShopPort.searchProducts({ query: '코트', maxPrice: 50_000, limit: 20 });

    expect(lib.searchProducts.mock.calls[0]![0]).toMatchObject({ q: '코트', maxPrice: 50_000, take: 8 });
    /*
     * **열 목록을 손으로 적지 않는다.** 계약(`port.ts`)에서 칸과 종류를 읽어 와 견준다 —
     * 고정 창구에도 같은 검사기를 쓴다(assistant-port-contract). 손으로 적으면 계약이 바뀔 때
     * 두 자리를 고쳐야 하고, 한쪽을 잊으면 그 검사는 옛 계약을 지킨다.
     */
    expect(shapeProblems(hits[0], 'ProductHit', '검색')).toEqual([]);
    expect(hits[0]).toMatchObject({ productId: 'p1', slug: 'item-1', price: 10_000 });
  });

  it('견적은 쿠폰을 적용하고, 등급 정보가 담긴 viewer 로 부른다', async () => {
    const viewer = { id: 'u1', pointBalance: 0, rewardPercent: 1 };
    lib.getQuoteViewer.mockResolvedValue(viewer);
    lib.quoteCart.mockResolvedValue({
      lines: [{
        variantId: 'v1', productSlug: 'item-1', productName: '상품 1', optionLabel: 'M',
        unitPrice: 10_000, quantity: 1, subtotal: 10_000, issue: null,
      }],
      couponName: '첫 구매', couponDiscount: 1_000, shippingFee: 0, payable: 9_000,
    });
    const quote = await liveShopPort.quote([{ variantId: 'v1', quantity: 1 }], 'u1');

    expect(lib.quoteCart).toHaveBeenCalledWith(
      { lines: [{ variantId: 'v1', quantity: 1 }], useCoupon: true, isRemoteArea: false }, viewer,
    );
    expect(lib.getQuoteViewer).toHaveBeenCalledWith('u1');
    expect(quote).toMatchObject({ couponName: '첫 구매', couponDiscount: 1_000, payable: 9_000 });
    expect(quote.lines[0]).toEqual({
      variantId: 'v1', productSlug: 'item-1', name: '상품 1', option: 'M', unitPrice: 10_000, quantity: 1, subtotal: 10_000, issue: null,
    });
  });

  it('남의 주문은 null', async () => {
    lib.getOrderForUser.mockResolvedValue(null);
    expect(await liveShopPort.getOrder('u1', '20261201-1234567')).toBeNull();
    expect(lib.getOrderForUser).toHaveBeenCalledWith('20261201-1234567', 'u1');
  });

  it('주문 상세는 개인정보를 뺀 모양', async () => {
    lib.getOrderForUser.mockResolvedValue(order);
    const info = await liveShopPort.getOrder('u1', '20261201-1234567');
    expect(JSON.stringify(info)).not.toContain('010-4821-7735');
  });

  it('없는 상품의 리뷰는 null — 요약도 묻지 않는다', async () => {
    lib.getProductBySlug.mockResolvedValue(null);
    expect(await liveShopPort.getReviews('no-such', 'ko')).toBeNull();
    expect(lib.getReviewSummary, '없는 상품의 요약을 물었다').not.toHaveBeenCalled();
  });

  it('리뷰: AI 요약이 없으면 digest null, 있으면 문장만', async () => {
    lib.getProductBySlug.mockResolvedValue({ id: 'p1', slug: 'item-1' });
    lib.getReviewSummary.mockResolvedValue({
      average: 4.2, total: 10, breakdown: [{ rating: 5, count: 6, percent: 60 }], sizeFit: [{ fit: 'small', count: 3, percent: 30 }],
    });
    lib.getVisibleDigest.mockResolvedValue(null);
    expect((await liveShopPort.getReviews('item-1', 'ko'))!.digest).toBeNull();

    lib.getVisibleDigest.mockResolvedValue({
      // 세 칸 다 한 줄씩 채운다 — 빈 칸만 주면 그 칸을 옮기는 줄이 아예 안 돈다(cons 가 그랬다)
      section: {
        pros: [{ text: '따뜻하다', reviewIds: ['r1'] }],
        cons: [{ text: '보풀이 난다', reviewIds: ['r3'] }],
        size: [{ text: '작다', reviewIds: ['r2'] }],
      },
      excerpts: {}, generatedAt: new Date(),
    });
    const info = await liveShopPort.getReviews('item-1', 'ko');
    expect(info!.digest).toEqual({ pros: ['따뜻하다'], cons: ['보풀이 난다'], size: ['작다'] });
    expect(lib.getVisibleDigest).toHaveBeenLastCalledWith('p1', 'ko');
  });

  it('주문 목록은 최근 5', async () => {
    lib.getMyOrders.mockResolvedValue({ items: [], total: 0 });
    await liveShopPort.listMyOrders('u1');
    expect(lib.getMyOrders.mock.calls[0]![0]).toBe('u1');
    expect(lib.getMyOrders.mock.calls[0]![2]).toMatchObject({ take: 5 });
  });
});

/**
 * **가드가 읽는 값을 만드는 자리.**
 *
 * 도우미의 안전장치는 전부 "이번에 조회한 것" 에 기댄다 — 품절 옵션에는 담기를 권하지 않고,
 * 이미 받은 쿠폰에는 받기를 권하지 않는다(tools 의 `variant.inStock`·`coupon.claimed`).
 * 그 판단이 읽는 값은 **이 창구가 만든다.** 그런데 검사들은 흉내 창구로 돌아서, 상품 상세·쿠폰
 * 목록·찜 목록의 매핑은 한 번도 돌지 않았다 — 가드는 지켜지는데 그 가드가 읽는 값이 맞는지는
 * 아무도 안 본 셈이다.
 */
describe('liveShopPort — 가드가 읽는 값', () => {
  const detail = {
    id: 'p1', slug: 'item-1', name: '울 코트', brand: 'MOOR', price: 90_000, listPrice: 120_000,
    discountPercent: 25, rating: 4.5, reviewCount: 12, soldOut: false,
    description: '가',
    variants: [
      { id: 'v-m', label: 'M', stock: 3, price: 90_000 },
      { id: 'v-l', label: 'L', stock: 0, price: 90_000 },
    ],
  };

  it('조건 없는 검색은 빈 칸을 아예 싣지 않는다 — undefined 를 넘기면 조회가 그것을 조건으로 센다', async () => {
    /*
     * "요즘 잘 나가는 것" 처럼 조건 없이 묻는 질문이 있다. 그때 `{ q: undefined }` 를 넘기면
     * 조회 쪽에서 그 칸이 있는 것으로 세어져 빈 결과가 나올 수 있다(exactOptionalPropertyTypes
     * 가 타입에서 막는 것과 같은 일을 값에서도 한다).
     */
    lib.searchProducts.mockResolvedValue({ items: [], nextCursor: null, total: 0, term: '' });
    await liveShopPort.searchProducts({ limit: 3 });

    expect(lib.searchProducts).toHaveBeenCalledWith({ take: 3 });
  });

  it('별점이 없는 상품은 null — 0.0 이면 "별점 0점" 이 된다', async () => {
    lib.searchProducts.mockResolvedValue({
      items: [{ ...listItem(1), rating: null, listPrice: null, discountPercent: null }], nextCursor: null, total: 1, term: 'x',
    });
    const [hit] = await liveShopPort.searchProducts({ query: '코트', limit: 3 });

    expect(hit).toMatchObject({ rating: null, discountPercent: 0 });
    // 정가가 없으면 판매가를 정가로 — 할인 없는 상품이다
    expect(hit!.listPrice).toBe(hit!.price);
  });

  it('상품 상세는 옵션마다 variantId 와 재고를 싣는다 — 담기 가드가 그 둘을 읽는다', async () => {
    lib.getProductBySlug.mockResolvedValue(detail);
    lib.getShippingPolicy.mockResolvedValue({ baseFee: 3_000, freeThreshold: 50_000, remoteSurcharge: 3_000 });

    const info = await liveShopPort.getProduct('item-1');

    expect(shapeProblems(info, 'ProductInfo', '상세')).toEqual([]);
    expect(info!.options).toEqual([
      { variantId: 'v-m', label: 'M', stock: 3, price: 90_000 },
      { variantId: 'v-l', label: 'L', stock: 0, price: 90_000 },
    ]);
    expect(info!.shipping).toEqual({ baseFee: 3_000, freeThreshold: 50_000 });
  });

  it('무료배송 기준이 없는 가게는 null — 0 으로 보내면 "지금 무료" 가 된다', async () => {
    lib.getProductBySlug.mockResolvedValue(detail);
    lib.getShippingPolicy.mockResolvedValue({ baseFee: 3_000, freeThreshold: null, remoteSurcharge: 3_000 });

    expect((await liveShopPort.getProduct('item-1'))!.shipping.freeThreshold).toBeNull();
  });

  it('설명은 상한에서 자른다 — 모델 입력이 상품 하나로 덮이지 않게', async () => {
    const { DESCRIPTION_MAX } = await import('~/lib/assistant/port');
    lib.getProductBySlug.mockResolvedValue({ ...detail, description: '가'.repeat(DESCRIPTION_MAX + 50) });
    lib.getShippingPolicy.mockResolvedValue({ baseFee: 3_000, freeThreshold: null, remoteSurcharge: 3_000 });

    expect((await liveShopPort.getProduct('item-1'))!.description).toHaveLength(DESCRIPTION_MAX);
  });

  it('없는 상품이면 null — 배송 정책도 묻지 않는다', async () => {
    lib.getProductBySlug.mockResolvedValue(null);
    expect(await liveShopPort.getProduct('no-such')).toBeNull();
    expect(lib.getShippingPolicy, '없는 상품에 정책을 물었다').not.toHaveBeenCalled();
  });

  const coupon = {
    id: 'c1', name: '첫 구매 10%', kind: 'PERCENT', percentOff: 10, amountOff: null,
    minimumOrder: 30_000, endsAt: new Date('2026-12-31T00:00:00Z'), remaining: 7, claimed: false,
  };

  it('쿠폰 목록은 그 상품의 세 값만 넘긴다 — 모델이 보낸 slug 로 상품을 다시 고른다', async () => {
    lib.getProductBySlug.mockResolvedValue({ id: 'p1', brandId: 'b1', categoryId: 'cat1', slug: 'item-1', secret: '안 나가야 한다' });
    lib.listDownloadableCoupons.mockResolvedValue([coupon]);

    await liveShopPort.listCoupons('u1', 'ko', 'item-1');

    expect(lib.listDownloadableCoupons).toHaveBeenCalledWith({
      userId: 'u1',
      product: { id: 'p1', brandId: 'b1', categoryId: 'cat1' },
    });
  });

  it('slug 가 없으면 상품 조건 없이 묻는다 — 빈 조건을 실으면 "조건에 맞는 쿠폰이 없다" 가 된다', async () => {
    lib.listDownloadableCoupons.mockResolvedValue([]);
    await liveShopPort.listCoupons('u1', 'ko');

    expect(lib.listDownloadableCoupons).toHaveBeenCalledWith({ userId: 'u1' });
    expect(lib.getProductBySlug, 'slug 가 없는데 상품을 찾았다').not.toHaveBeenCalled();
  });

  it('쿠폰에는 받은 것·남은 수가 실린다 — 받기 가드가 그 둘을 읽는다', async () => {
    lib.listDownloadableCoupons.mockResolvedValue([{ ...coupon, claimed: true, remaining: 0 }]);
    const [hit] = await liveShopPort.listCoupons('u1', 'ko');

    expect(shapeProblems(hit, 'CouponHit', '쿠폰')).toEqual([]);
    expect(hit).toMatchObject({ couponId: 'c1', claimed: true, remaining: 0, minimumOrder: 30_000 });
    expect(hit!.discountText, '할인 문구가 비었다 — 모델이 얼마인지 모른다').not.toBe('');
    expect(hit!.endsAt).toBe('2026-12-31T00:00:00.000Z');
  });

  it('끝나는 날이 없는 쿠폰은 null', async () => {
    lib.listDownloadableCoupons.mockResolvedValue([{ ...coupon, endsAt: null }]);
    expect((await liveShopPort.listCoupons('u1', 'ko'))[0]!.endsAt).toBeNull();
  });

  it('찜 목록은 못 사는 것을 빼고, 할인율은 정가와 가격에서 센다', async () => {
    lib.getWishlist.mockResolvedValue([
      { productId: 'p1', slug: 'item-1', name: '울 코트', brand: 'MOOR', price: 90_000, listPrice: 120_000, soldOut: false, unavailable: false },
      { productId: 'p2', slug: 'item-2', name: '내린 상품', brand: 'MOOR', price: 10_000, listPrice: 10_000, soldOut: true, unavailable: true },
    ]);

    const hits = await liveShopPort.listWishlist('u1');

    expect(hits.map((h) => h.slug), '못 사는 상품을 권할 수 있게 됐다').toEqual(['item-1']);
    expect(shapeProblems(hits[0], 'ProductHit', '찜')).toEqual([]);
    expect(hits[0]).toMatchObject({ discountPercent: 25, rating: null, reviewCount: null });
  });

  it('정가가 가격과 같으면 할인율은 0 — 음수나 0% 할인을 말하지 않게', async () => {
    lib.getWishlist.mockResolvedValue([
      { productId: 'p1', slug: 'item-1', name: '울 코트', brand: 'MOOR', price: 10_000, listPrice: 10_000, soldOut: false, unavailable: false },
    ]);
    expect((await liveShopPort.listWishlist('u1'))[0]!.discountPercent).toBe(0);
  });
});
