import 'server-only';
import type { OrderStatus, ProductSort } from '@shop/core';
import { trackingUrlFor } from '@shop/core';
import { createTranslator } from '@shop/i18n/all';
import { listDownloadableCoupons } from '~/lib/coupons/downloadable';
import { getQuoteViewer } from '~/lib/grade/effective';
import { couponDiscountText } from '~/lib/i18n/coupon-text';
import { quoteCart } from '~/lib/queries/cart';
import { getProductBySlug } from '~/lib/queries/catalog/products';
import { searchProducts } from '~/lib/queries/catalog/search';
import { getMyOrders } from '~/lib/queries/mypage';
import { getOrderForUser } from '~/lib/queries/orders';
import { getVisibleDigest } from '~/lib/queries/review-digest';
import { getReviewSummary } from '~/lib/queries/reviews';
import { getShippingPolicy } from '~/lib/shipping-policy';
import { getWishlist } from '~/lib/wishlist/wishlist';
import { DESCRIPTION_MAX, SEARCH_LIMIT_MAX, type ProductHit, type ShopPort } from './port';
import { redactOrder } from './redact';

/** 주문 목록은 최근 다섯 — "지난주 주문" 을 묻는 데 그 이상은 필요 없다 */
const ORDER_LIST_MAX = 5;

/**
 * 운영 데이터 창구. 기존 서버 함수를 **고치지 않고** 감싸서 모델에 보낼 모양으로 줄인다.
 *
 * 상품 조회 함수들은 이미 숨김·삭제·심사 중·정지 가맹점 상품을 거른다. 사용자 id 는 언제나
 * 부르는 쪽(라우트의 세션)에서 온다 — 모델 입력에서 오지 않는다.
 */
export const liveShopPort: ShopPort = {
  async searchProducts(args) {
    const page = await searchProducts({
      ...(args.query ? { q: args.query } : {}),
      ...(args.categorySlug ? { categorySlug: args.categorySlug } : {}),
      ...(args.minPrice !== undefined ? { minPrice: args.minPrice } : {}),
      ...(args.maxPrice !== undefined ? { maxPrice: args.maxPrice } : {}),
      ...(args.sort ? { sort: args.sort as ProductSort } : {}),
      take: Math.min(args.limit, SEARCH_LIMIT_MAX),
    } as Parameters<typeof searchProducts>[0]);
    return page.items.map((item): ProductHit => ({
      productId: item.id,
      slug: item.slug,
      name: item.name,
      brand: item.brand,
      price: item.price,
      listPrice: item.listPrice ?? item.price,
      discountPercent: item.discountPercent ?? 0,
      rating: item.rating ?? null,
      reviewCount: item.reviewCount,
      soldOut: item.soldOut,
    }));
  },

  async getProduct(slug) {
    const product = await getProductBySlug(slug);
    if (!product) return null;
    const shipping = await getShippingPolicy();
    return {
      productId: product.id,
      slug: product.slug,
      name: product.name,
      brand: product.brand,
      price: product.price,
      listPrice: product.listPrice,
      discountPercent: product.discountPercent,
      rating: product.rating ?? null,
      reviewCount: product.reviewCount,
      soldOut: product.soldOut,
      description: product.description.slice(0, DESCRIPTION_MAX),
      options: product.variants.map((v) => ({ variantId: v.id, label: v.label, stock: v.stock, price: v.price })),
      shipping: { baseFee: shipping.baseFee, freeThreshold: shipping.freeThreshold ?? null },
    };
  },

  async getReviews(slug, locale) {
    const product = await getProductBySlug(slug);
    if (!product) return null;
    const [summary, digest] = await Promise.all([getReviewSummary(product.id), getVisibleDigest(product.id, locale)]);
    return {
      average: summary.average ?? null,
      total: summary.total,
      breakdown: summary.breakdown.map((b) => ({ rating: b.rating, count: b.count })),
      sizeFit: summary.sizeFit.map((s) => ({ fit: s.fit, percent: s.percent })),
      digest: digest
        ? {
            pros: digest.section.pros.map((p) => p.text),
            cons: digest.section.cons.map((p) => p.text),
            size: digest.section.size.map((p) => p.text),
          }
        : null,
    };
  },

  async quote(lines, userId) {
    const quote = await quoteCart(
      { lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.quantity })), useCoupon: true, isRemoteArea: false },
      await getQuoteViewer(userId),
    );
    return {
      lines: quote.lines.map((l) => ({
        variantId: l.variantId,
        productSlug: l.productSlug,
        name: l.productName,
        option: l.optionLabel,
        unitPrice: l.unitPrice,
        quantity: l.quantity,
        subtotal: l.subtotal,
        issue: l.issue,
      })),
      couponName: quote.couponName,
      couponDiscount: quote.couponDiscount,
      shippingFee: quote.shippingFee,
      payable: quote.payable,
    };
  },

  async listMyOrders(userId, status) {
    const { items } = await getMyOrders(
      userId,
      status ? { statuses: [status as OrderStatus] } : {},
      { take: ORDER_LIST_MAX },
    );
    return items.map((o) => ({
      orderNo: o.orderNo,
      status: o.status,
      placedAt: o.placedAt.toISOString(),
      firstItemName: o.firstItemName,
      itemCount: o.itemCount,
      payable: o.payable,
    }));
  },

  async getOrder(userId, orderNo) {
    const order = await getOrderForUser(orderNo, userId);
    if (!order) return null;
    const shipment = order.shipment;
    const tracking = shipment?.carrier && shipment.trackingNumber
      ? trackingUrlFor(shipment.carrier, shipment.trackingNumber)
      : null;
    return redactOrder(order, tracking);
  },

  async listCoupons(userId, locale, slug) {
    const product = slug ? await getProductBySlug(slug) : null;
    const coupons = await listDownloadableCoupons({
      userId,
      ...(product ? { product: { id: product.id, brandId: product.brandId, categoryId: product.categoryId } } : {}),
    });
    const t = createTranslator(locale);
    return coupons.map((c) => ({
      couponId: c.id,
      name: c.name,
      discountText: couponDiscountText(t, locale, c),
      minimumOrder: c.minimumOrder,
      endsAt: c.endsAt ? c.endsAt.toISOString() : null,
      remaining: c.remaining,
      claimed: c.claimed,
    }));
  },

  async listWishlist(userId) {
    const items = await getWishlist(userId);
    return items
      .filter((w) => !w.unavailable)
      .map((w): ProductHit => ({
        productId: w.productId,
        slug: w.slug,
        name: w.name,
        brand: w.brand,
        price: w.price,
        listPrice: w.listPrice,
        discountPercent: w.listPrice > w.price ? Math.round((1 - w.price / w.listPrice) * 100) : 0,
        rating: null,
        reviewCount: null,
        soldOut: w.soldOut,
      }));
  },
};
