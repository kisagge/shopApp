import { describe, it, expect, vi, beforeEach } from 'vitest';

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
    expect(Object.keys(hits[0]!).sort()).toEqual(
      ['brand', 'discountPercent', 'listPrice', 'name', 'price', 'productId', 'rating', 'reviewCount', 'slug', 'soldOut'],
    );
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

  it('리뷰: AI 요약이 없으면 digest null, 있으면 문장만', async () => {
    lib.getProductBySlug.mockResolvedValue({ id: 'p1', slug: 'item-1' });
    lib.getReviewSummary.mockResolvedValue({
      average: 4.2, total: 10, breakdown: [{ rating: 5, count: 6, percent: 60 }], sizeFit: [{ fit: 'small', count: 3, percent: 30 }],
    });
    lib.getVisibleDigest.mockResolvedValue(null);
    expect((await liveShopPort.getReviews('item-1', 'ko'))!.digest).toBeNull();

    lib.getVisibleDigest.mockResolvedValue({
      section: { pros: [{ text: '따뜻하다', reviewIds: ['r1'] }], cons: [], size: [{ text: '작다', reviewIds: ['r2'] }] },
      excerpts: {}, generatedAt: new Date(),
    });
    const info = await liveShopPort.getReviews('item-1', 'ko');
    expect(info!.digest).toEqual({ pros: ['따뜻하다'], cons: [], size: ['작다'] });
    expect(lib.getVisibleDigest).toHaveBeenLastCalledWith('p1', 'ko');
  });

  it('주문 목록은 최근 5', async () => {
    lib.getMyOrders.mockResolvedValue({ items: [], total: 0 });
    await liveShopPort.listMyOrders('u1');
    expect(lib.getMyOrders.mock.calls[0]![0]).toBe('u1');
    expect(lib.getMyOrders.mock.calls[0]![2]).toMatchObject({ take: 5 });
  });
});
