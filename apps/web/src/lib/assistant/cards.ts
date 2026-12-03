import { z } from 'zod';

/**
 * 도우미가 화면에 보내는 카드. **서버가 도구 결과로만 만든다** — 모델의 글에서 만들지 않는다.
 *
 * 화면도 이 스키마로 받은 카드를 검증한다. `server-only` 를 걸지 않는다.
 */

export const productHitSchema = z.object({
  productId: z.string(),
  slug: z.string(),
  name: z.string(),
  brand: z.string(),
  price: z.number(),
  listPrice: z.number(),
  discountPercent: z.number(),
  rating: z.number().nullable(),
  reviewCount: z.number().nullable(),
  soldOut: z.boolean(),
});

export const productInfoSchema = productHitSchema.extend({
  description: z.string(),
  options: z.array(z.object({ variantId: z.string(), label: z.string(), stock: z.number(), price: z.number() })).readonly(),
  shipping: z.object({ baseFee: z.number(), freeThreshold: z.number().nullable() }),
});

export const quoteInfoSchema = z.object({
  lines: z.array(z.object({
    variantId: z.string(),
    productSlug: z.string(),
    name: z.string(),
    option: z.string(),
    unitPrice: z.number(),
    quantity: z.number(),
    subtotal: z.number(),
    issue: z.string().nullable(),
  })).readonly(),
  couponName: z.string().nullable(),
  couponDiscount: z.number(),
  shippingFee: z.number(),
  payable: z.number(),
});

export const couponHitSchema = z.object({
  couponId: z.string(),
  name: z.string(),
  discountText: z.string(),
  minimumOrder: z.number(),
  endsAt: z.string().nullable(),
  remaining: z.number().nullable(),
  claimed: z.boolean(),
});

export const orderInfoSchema = z.object({
  orderNo: z.string(),
  status: z.string(),
  placedAt: z.string(),
  items: z.array(z.object({ name: z.string(), option: z.string(), quantity: z.number(), subtotal: z.number() })).readonly(),
  payable: z.number(),
  carrier: z.string().nullable(),
  trackingNumber: z.string().nullable(),
  trackingUrl: z.string().nullable(),
});

/** 제안. 누르면 기존 화면의 길이 처리한다 — 모델은 결과를 모른다 */
export const suggestActionSchema = z.discriminatedUnion('action', [
  /** 옵션을 고르지 않았으면 variantId·optionLabel 이 null — 화면은 상품 화면으로 보낸다 */
  z.object({ action: z.literal('add_to_cart'), product: productHitSchema, variantId: z.string().nullable(), optionLabel: z.string().nullable() }),
  z.object({ action: z.literal('wishlist'), product: productHitSchema }),
  z.object({ action: z.literal('claim_coupon'), coupon: couponHitSchema }),
  z.object({ action: z.literal('restock'), product: productHitSchema, variantId: z.string() }),
]);
export type SuggestAction = z.infer<typeof suggestActionSchema>;

export const assistantCardSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('products'), items: z.array(productHitSchema).readonly() }),
  z.object({ kind: z.literal('product'), product: productInfoSchema }),
  z.object({ kind: z.literal('quote'), quote: quoteInfoSchema }),
  z.object({ kind: z.literal('coupons'), items: z.array(couponHitSchema).readonly() }),
  z.object({ kind: z.literal('order'), order: orderInfoSchema }),
  /** reason 은 모델이 쓴 한 줄 이유 — 카드에 함께 보인다 */
  z.object({ kind: z.literal('suggestion'), action: suggestActionSchema, reason: z.string() }),
]);
export type AssistantCard = z.infer<typeof assistantCardSchema>;
