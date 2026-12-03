import { z } from 'zod';
import { MAX_CART_LINES } from '@shop/core';

/**
 * 도우미 창구의 몸통. 화면이 만들고 서버가 검증한다 — `server-only` 를 걸지 않는다.
 *
 * 앞선 대화는 **글만**, 최근 20개, 한 글에 2,000자. 도구 결과는 싣지 않는다 — 화면이 보낸
 * "도구 결과" 를 믿지 않아도 되고, 출처 모음이 한 질문 안에서 닫힌다.
 */
export const assistantRequestSchema = z.object({
  messages: z.array(z.object({ role: z.enum(['user', 'assistant']), text: z.string().max(2_000) })).max(20),
  question: z.string().trim().min(1).max(2_000),
  productSlug: z.string().max(120).nullable(),
  cart: z.array(z.object({ variantId: z.string().min(1), quantity: z.int().min(1).max(99) })).max(MAX_CART_LINES),
  locale: z.enum(['ko', 'en', 'ja']),
});
export type AssistantRequest = z.infer<typeof assistantRequestSchema>;
