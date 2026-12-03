/**
 * 쇼핑 도우미의 데이터 창구.
 *
 * 도구는 DB 를 직접 부르지 않고 이 창구를 부른다. 운영에서는 기존 서버 함수를 감싼 구현(port-live)을,
 * 단위 검사와 eval 에서는 고정 상품 목록을 가진 구현을 꽂는다 — 그래서 eval 이 DB 없이 고리 전체를 돈다.
 *
 * 모양은 **모델에 보낼 만큼만** 줄인 것이다. 이미지 주소, 내부 id(카드가 쓰는 것 빼고), 원가 같은 것은 없다.
 * `server-only` 를 걸지 않는다 — eval 도 쓴다.
 */

export type AssistantLocale = 'ko' | 'en' | 'ja';

export interface ProductHit {
  /** 찜 창구가 받는 id. 모델에도 보이지만 카드가 쓰려고 싣는다 */
  readonly productId: string;
  readonly slug: string;
  readonly name: string;
  readonly brand: string;
  readonly price: number;
  readonly listPrice: number;
  readonly discountPercent: number;
  readonly rating: number | null;
  readonly reviewCount: number | null;
  readonly soldOut: boolean;
}

export interface ProductOption {
  readonly variantId: string;
  readonly label: string;
  readonly stock: number;
  readonly price: number;
}

export interface ProductInfo extends ProductHit {
  /** 앞 600자 */
  readonly description: string;
  readonly options: readonly ProductOption[];
  readonly shipping: { readonly baseFee: number; readonly freeThreshold: number | null };
}

export interface ReviewInfo {
  readonly average: number | null;
  readonly total: number;
  readonly breakdown: readonly { readonly rating: number; readonly count: number }[];
  readonly sizeFit: readonly { readonly fit: string; readonly percent: number }[];
  /** AI 리뷰 요약. 없거나 그 언어 칸이 비면 null */
  readonly digest: { readonly pros: readonly string[]; readonly cons: readonly string[]; readonly size: readonly string[] } | null;
}

export interface QuoteLine {
  readonly variantId: string;
  readonly quantity: number;
}

export interface QuoteInfo {
  readonly lines: readonly {
    readonly variantId: string;
    readonly productSlug: string;
    readonly name: string;
    readonly option: string;
    readonly unitPrice: number;
    readonly quantity: number;
    readonly subtotal: number;
    /** 품절·재고 줄어듦·판매 중지 같은 문제. 없으면 null */
    readonly issue: string | null;
  }[];
  readonly couponName: string | null;
  readonly couponDiscount: number;
  readonly shippingFee: number;
  readonly payable: number;
}

export interface OrderHit {
  readonly orderNo: string;
  readonly status: string;
  readonly placedAt: string;
  readonly firstItemName: string;
  readonly itemCount: number;
  readonly payable: number;
}

/** 주문 상세. **수령인·전화·주소·결제 계좌는 없다** — redact 가 고른 필드만 담는다 */
export interface OrderInfo {
  readonly orderNo: string;
  readonly status: string;
  readonly placedAt: string;
  readonly items: readonly { readonly name: string; readonly option: string; readonly quantity: number; readonly subtotal: number }[];
  readonly payable: number;
  readonly carrier: string | null;
  readonly trackingNumber: string | null;
  readonly trackingUrl: string | null;
}

export interface CouponHit {
  readonly couponId: string;
  readonly name: string;
  readonly discountText: string;
  readonly minimumOrder: number;
  readonly endsAt: string | null;
  readonly remaining: number | null;
  readonly claimed: boolean;
}

export interface SearchArgs {
  readonly query?: string;
  readonly categorySlug?: string;
  readonly minPrice?: number;
  readonly maxPrice?: number;
  readonly sort?: string;
  readonly limit: number;
}

export interface ShopPort {
  searchProducts(args: SearchArgs): Promise<ProductHit[]>;
  getProduct(slug: string): Promise<ProductInfo | null>;
  getReviews(slug: string, locale: AssistantLocale): Promise<ReviewInfo | null>;
  quote(lines: readonly QuoteLine[], userId: string): Promise<QuoteInfo>;
  listMyOrders(userId: string, status?: string): Promise<OrderHit[]>;
  getOrder(userId: string, orderNo: string): Promise<OrderInfo | null>;
  listCoupons(userId: string, locale: AssistantLocale, slug?: string): Promise<CouponHit[]>;
  listWishlist(userId: string): Promise<ProductHit[]>;
}

/** 검색이 한 번에 돌려주는 최대 개수. 모델의 맥락도, 화면의 카드도 이 이상은 읽히지 않는다 */
export const SEARCH_LIMIT_MAX = 8;
/** 상품 설명은 앞부분만 — 긴 설명 전체를 매번 보내면 비용만 늘고 답은 나아지지 않는다 */
export const DESCRIPTION_MAX = 600;
