import { z } from 'zod';
import { MAX_CART_LINES, MAX_QUANTITY } from '@shop/core';
import { cuidSchema } from './common';

/**
 * 장바구니 동기화 계약.
 *
 * **금액은 주고받지 않는다.** 무엇을 몇 개 담았는지만 오간다 —
 * 금액은 /api/cart/quote 가 서버에서 다시 계산한다.
 */
const cartLineSchema = z.object({
  variantId: cuidSchema,
  quantity: z.int('valid.quantityInteger').min(1, 'valid.quantityMin').max(MAX_QUANTITY, 'valid.quantityMax'),
  selected: z.boolean(),
  /**
   * 나중에 살 것으로 옮겼는가. **옛 브라우저는 안 보낸다** — 그때는 담은 것으로 본다.
   *
   * 보관함의 줄은 견적에 들어가지 않는다. 그래도 **저장은 한다** — 그것이 이 기능의 전부다
   * (지우지 않고 두는 것).
   */
  saved: z.boolean().default(false),
});

export const cartSyncSchema = z.object({
  lines: z.array(cartLineSchema).max(MAX_CART_LINES, 'valid.tooManyItems'),
});
