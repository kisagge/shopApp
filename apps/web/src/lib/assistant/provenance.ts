import type { CouponHit, ProductHit, ProductInfo } from './port';

/**
 * 한 질문 안에서 도구가 실제로 돌려준 것들의 모음.
 *
 * **제안 카드는 여기 든 것으로만 생긴다.** 모델이 지어낸 상품, 대화 기록에만 나온 상품, 손님이
 * 보낸 장바구니의 id 는 여기 들어오지 않는다 — 그래서 그것들로는 단추가 생길 수 없다.
 * 질문이 끝나면 버린다. 다음 질문은 빈 모음으로 시작한다.
 */
export interface Provenance {
  addProducts(hits: readonly ProductHit[]): void;
  addProduct(info: ProductInfo): void;
  addCoupons(hits: readonly CouponHit[]): void;
  product(slug: string): ProductHit | null;
  variantOf(variantId: string): { product: ProductHit; inStock: boolean; label: string } | null;
  coupon(couponId: string): CouponHit | null;
}

function hitOf(info: ProductInfo): ProductHit {
  return {
    productId: info.productId, slug: info.slug, name: info.name, brand: info.brand,
    price: info.price, listPrice: info.listPrice, discountPercent: info.discountPercent,
    rating: info.rating, reviewCount: info.reviewCount, soldOut: info.soldOut,
  };
}

export function createProvenance(): Provenance {
  const products = new Map<string, ProductHit>();
  const variants = new Map<string, { product: ProductHit; inStock: boolean; label: string }>();
  const coupons = new Map<string, CouponHit>();

  return {
    addProducts(hits) {
      for (const h of hits) products.set(h.slug, h);
    },
    addProduct(info) {
      const product = hitOf(info);
      products.set(product.slug, product);
      for (const option of info.options) variants.set(option.variantId, { product, inStock: option.stock > 0, label: option.label });
    },
    addCoupons(hits) {
      for (const c of hits) coupons.set(c.couponId, c);
    },
    product: (slug) => products.get(slug) ?? null,
    variantOf: (variantId) => variants.get(variantId) ?? null,
    coupon: (couponId) => coupons.get(couponId) ?? null,
  };
}
