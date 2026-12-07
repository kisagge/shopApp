import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { ORDER_STATUS, PRODUCT_SORT } from '@shop/core';
import { createTranslator } from '@shop/i18n/all';
import type { MessageKey } from '@shop/i18n';
import type { AssistantCard, SuggestAction } from './cards';
import type { AssistantLocale, QuoteLine, ShopPort } from './port';
import { DESCRIPTION_MAX, SEARCH_LIMIT_MAX } from './port';
import type { Provenance } from './provenance';

/**
 * 도우미의 도구. **전부 읽기이고, suggest_action 하나만 제안이다** — 그것도 아무것도 실행하지 않고
 * 카드를 띄울 뿐이다.
 *
 * - 사용자 id 는 도구 입력이 아니라 `ctx.userId`(라우트의 세션)에서 온다. 입력 스키마에 그 칸이 없어서
 *   모델이 남의 id 를 넣어도 버려진다.
 * - 잘못된 입력·도메인 오류·모르는 예외는 던지지 않고 is_error 결과로 돌려준다. 고리는 멈추지 않고
 *   모델이 고쳐서 다시 부를 수 있다. 모르는 예외의 내용은 모델에 보내지 않는다.
 * - 결과는 줄인 JSON 이다. 카드는 이 결과로만 만든다.
 */

export const ASSISTANT_TOOL_NAMES = [
  'search_products', 'get_product', 'get_review_summary', 'quote_cart', 'list_my_orders',
  'get_order', 'list_coupons', 'list_wishlist', 'suggest_action',
] as const;
export type AssistantToolName = (typeof ASSISTANT_TOOL_NAMES)[number];

/** 견적 한 번에 실을 수 있는 줄 */
const QUOTE_LINES_MAX = 10;

const slugSchema = z.string().min(1).max(120);

const inputs = {
  search_products: z.object({
    query: z.string().min(1).max(80).optional().describe('검색어. 상품명·브랜드에서 찾는다'),
    categorySlug: z.string().max(60).optional(),
    minPrice: z.int().min(0).optional().describe('최저 가격(원)'),
    maxPrice: z.int().min(0).optional().describe('최고 가격(원). "5만 원 아래" 면 50000'),
    sort: z.enum(PRODUCT_SORT).optional(),
    limit: z.int().min(1).max(SEARCH_LIMIT_MAX).optional(),
  }),
  get_product: z.object({ slug: slugSchema }),
  get_review_summary: z.object({ slug: slugSchema }),
  quote_cart: z.object({
    useMyCart: z.boolean().optional().describe('참이면 손님의 지금 장바구니로 계산한다'),
    lines: z.array(z.object({ variantId: z.string().min(1), quantity: z.int().min(1).max(99) })).max(QUOTE_LINES_MAX).optional(),
  }),
  list_my_orders: z.object({
    // 자유 글이면 모델이 "shipping"·"배송중" 을 짐작해 넣고, 창구가 그것을 못 알아들어 "조회 실패" 로 끝난다
    status: z.enum(ORDER_STATUS).optional().describe('이 상태의 주문만. SHIPPED=배송중, PREPARING=배송준비, DELIVERED=배송완료, PAID=결제완료'),
  }),
  get_order: z.object({ orderNo: z.string().regex(/^\d{8}-\d{7}$/) }),
  list_coupons: z.object({ slug: slugSchema.optional().describe('이 상품에 쓸 수 있는 쿠폰만') }),
  list_wishlist: z.object({}),
  suggest_action: z.object({
    action: z.enum(['add_to_cart', 'wishlist', 'claim_coupon', 'restock']),
    productSlug: slugSchema.optional(),
    variantId: z.string().min(1).optional(),
    couponId: z.string().min(1).optional(),
    reason: z.string().min(1).max(200).describe('손님에게 보일 한 줄 이유'),
  }),
} satisfies Record<AssistantToolName, z.ZodType>;

const descriptions: Record<AssistantToolName, string> = {
  search_products: '상품을 검색한다. 검색어·카테고리·가격대·정렬로 거른다. 결과의 slug 로 다른 도구를 부른다.',
  get_product: '상품 하나의 가격·설명·옵션별 재고(variantId)·배송비 규칙을 본다.',
  get_review_summary: '상품의 별점 분포·사이즈 분포·AI 리뷰 요약을 본다. 사이즈·품질 질문에 쓴다.',
  quote_cart: '장바구니 금액을 계산한다(쿠폰 자동 적용·배송비·결제 예정액). 손님의 장바구니면 useMyCart, 아니면 조회한 옵션으로 lines.',
  list_my_orders: '손님의 최근 주문 다섯 건을 본다.',
  get_order: '손님의 주문 하나의 상태·상품·배송 추적을 본다.',
  list_coupons: '손님이 받을 수 있는 쿠폰을 본다. slug 를 주면 그 상품에 쓸 수 있는 것만.',
  list_wishlist: '손님의 찜 목록을 본다.',
  suggest_action:
    '손님에게 행동 단추를 제안한다(담기·찜·쿠폰 받기·재입고 알림). 아무것도 실행하지 않는다 — 손님이 누른다. '
    + '대상은 이번 질문에서 다른 도구로 조회한 상품·옵션·쿠폰이어야 한다.',
};

const PROGRESS: Record<AssistantToolName, string> = {
  search_products: 'assistant.progress.search',
  get_product: 'assistant.progress.product',
  get_review_summary: 'assistant.progress.reviews',
  quote_cart: 'assistant.progress.quote',
  list_my_orders: 'assistant.progress.orders',
  get_order: 'assistant.progress.orders',
  list_coupons: 'assistant.progress.coupons',
  list_wishlist: 'assistant.progress.wishlist',
  suggest_action: 'assistant.progress.product',
};

/** 도구를 돌리기 전에 화면에 보일 진행 문구의 키. 모르는 이름이면 검색 문구 */
export function progressKeyOf(name: string): string {
  return isToolName(name) ? PROGRESS[name] : PROGRESS.search_products;
}

function isToolName(name: string): name is AssistantToolName {
  return (ASSISTANT_TOOL_NAMES as readonly string[]).includes(name);
}

/** Messages API 에 넘길 도구 정의 */
export function assistantToolDefs(): Anthropic.Tool[] {
  return ASSISTANT_TOOL_NAMES.map((name) => ({
    name,
    description: descriptions[name],
    input_schema: z.toJSONSchema(inputs[name]) as Anthropic.Tool['input_schema'],
  }));
}

export interface ToolContext {
  readonly userId: string;
  readonly locale: AssistantLocale;
  /** 요청에 실린 손님의 장바구니. **견적에만** 쓰고 출처가 되지 못한다 */
  readonly cart: readonly QuoteLine[];
  readonly port: ShopPort;
  readonly provenance: Provenance;
}

export interface ToolOutcome {
  readonly content: string;
  readonly isError: boolean;
  readonly cards: AssistantCard[];
}

const ok = (data: unknown, cards: AssistantCard[] = []): ToolOutcome => ({ content: JSON.stringify(data), isError: false, cards });
const fail = (message: string): ToolOutcome => ({ content: message, isError: true, cards: [] });

/** 도메인 오류의 문구가 사전 열쇠면 그 언어로, 아니면 그대로(respond.ts 의 규칙과 같다) */
function domainMessage(error: unknown, locale: AssistantLocale): string | null {
  if (!(error instanceof Error)) return null;
  const e = error as Error & { code?: unknown; status?: unknown };
  if (typeof e.code !== 'string' || typeof e.status !== 'number') return null;
  const t = createTranslator(locale);
  return t.has(e.message) ? t(e.message as MessageKey) : e.message;
}

const NOT_FETCHED = '이번 질문에서 조회하지 않은 대상이다. 먼저 search_products·get_product·list_coupons 로 조회한 뒤 제안한다.';

function suggest(input: z.infer<typeof inputs.suggest_action>, ctx: ToolContext): ToolOutcome {
  const card = (action: SuggestAction): ToolOutcome =>
    ok({ shown: true }, [{ kind: 'suggestion', action, reason: input.reason }]);

  switch (input.action) {
    case 'wishlist': {
      const product = input.productSlug ? ctx.provenance.product(input.productSlug) : null;
      return product ? card({ action: 'wishlist', product }) : fail(NOT_FETCHED);
    }
    case 'add_to_cart': {
      const product = input.productSlug ? ctx.provenance.product(input.productSlug) : null;
      if (!product) return fail(NOT_FETCHED);
      if (!input.variantId) return card({ action: 'add_to_cart', product, variantId: null, optionLabel: null });
      const variant = ctx.provenance.variantOf(input.variantId);
      if (!variant || variant.product.slug !== product.slug) return fail(NOT_FETCHED);
      if (!variant.inStock) return fail('품절된 옵션이다. 담기 대신 restock 을 제안할 수 있다.');
      return card({ action: 'add_to_cart', product, variantId: input.variantId, optionLabel: variant.label });
    }
    case 'restock': {
      const variant = input.variantId ? ctx.provenance.variantOf(input.variantId) : null;
      if (!variant || !input.variantId) return fail(NOT_FETCHED);
      if (variant.inStock) return fail('재고가 있는 옵션이다. 지금 살 수 있으니 재입고 알림이 필요 없다.');
      return card({ action: 'restock', product: variant.product, variantId: input.variantId });
    }
    case 'claim_coupon': {
      const coupon = input.couponId ? ctx.provenance.coupon(input.couponId) : null;
      if (!coupon) return fail(NOT_FETCHED);
      if (coupon.claimed) return fail('손님이 이미 받은 쿠폰이다.');
      return card({ action: 'claim_coupon', coupon });
    }
  }
}

async function run(name: AssistantToolName, raw: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  switch (name) {
    case 'search_products': {
      const input = inputs.search_products.parse(raw);
      // 비어 있는 칸은 아예 싣지 않는다(exactOptionalPropertyTypes)
      const args = Object.fromEntries(Object.entries(input).filter(([, v]) => v !== undefined));
      const items = await ctx.port.searchProducts({ ...args, limit: input.limit ?? 6 });
      ctx.provenance.addProducts(items);
      return ok(items, items.length > 0 ? [{ kind: 'products', items }] : []);
    }
    case 'get_product': {
      const { slug } = inputs.get_product.parse(raw);
      const product = await ctx.port.getProduct(slug);
      if (!product) return fail('그런 상품이 없다.');
      const trimmed = { ...product, description: product.description.slice(0, DESCRIPTION_MAX) };
      ctx.provenance.addProduct(trimmed);
      return ok(trimmed, [{ kind: 'product', product: trimmed }]);
    }
    case 'get_review_summary': {
      const { slug } = inputs.get_review_summary.parse(raw);
      const reviews = await ctx.port.getReviews(slug, ctx.locale);
      return reviews ? ok(reviews) : fail('그런 상품이 없다.');
    }
    case 'quote_cart': {
      const input = inputs.quote_cart.parse(raw);
      const lines = input.useMyCart ? ctx.cart : (input.lines ?? []);
      if (lines.length === 0) return fail('계산할 줄이 없다. useMyCart 를 쓰거나 조회한 옵션으로 lines 를 준다.');
      const quote = await ctx.port.quote(lines, ctx.userId);
      return ok(quote, [{ kind: 'quote', quote }]);
    }
    case 'list_my_orders': {
      const { status } = inputs.list_my_orders.parse(raw);
      return ok(await ctx.port.listMyOrders(ctx.userId, status));
    }
    case 'get_order': {
      const { orderNo } = inputs.get_order.parse(raw);
      const order = await ctx.port.getOrder(ctx.userId, orderNo);
      return order ? ok(order, [{ kind: 'order', order }]) : fail('손님의 주문 중에 그 번호가 없다.');
    }
    case 'list_coupons': {
      const { slug } = inputs.list_coupons.parse(raw);
      const items = await ctx.port.listCoupons(ctx.userId, ctx.locale, slug);
      ctx.provenance.addCoupons(items);
      return ok(items, items.length > 0 ? [{ kind: 'coupons', items }] : []);
    }
    case 'list_wishlist': {
      const items = await ctx.port.listWishlist(ctx.userId);
      ctx.provenance.addProducts(items);
      return ok(items, items.length > 0 ? [{ kind: 'products', items }] : []);
    }
    case 'suggest_action':
      return suggest(inputs.suggest_action.parse(raw), ctx);
  }
}

/** 도구 하나를 돌린다. 던지지 않는다 */
export async function runTool(name: string, raw: unknown, ctx: ToolContext): Promise<ToolOutcome> {
  if (!isToolName(name)) return fail(`그런 도구는 없다: ${name}`);
  const parsed = inputs[name].safeParse(raw);
  if (!parsed.success) {
    return fail(`입력이 올바르지 않다: ${parsed.error.issues.map((i) => `${i.path.join('.') || '(전체)'} ${i.message}`).join('; ')}`);
  }
  try {
    return await run(name, parsed.data, ctx);
  } catch (error) {
    const message = domainMessage(error, ctx.locale);
    if (message) return fail(message);
    console.error('[assistant] 도구 실패', { tool: name, error });
    return fail('조회에 실패했다. 잠시 뒤에 다시 시도하거나 다른 방법으로 찾는다.');
  }
}
