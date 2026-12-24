import 'server-only';
import { prisma } from '@shop/db';
import { variantUnavailable } from '@shop/core';
import type { CartStockResponse } from '@shop/contract';
import { variantStateOf } from '~/lib/queries/cart';

/**
 * **보관함 줄이 아직 살 수 있는가** — 재고와 까닭만.
 *
 * 품절 알림을 받고 들어온 사람이 보는 첫 화면이 장바구니인데, 보관함 줄은 **아무 말도 하지
 * 않았다**: 그 목록은 브라우저가 들고 있고(금액에 안 들어가니 견적을 안 탄다) 재고를 모르기
 * 때문이다. 알림은 "품절됐습니다" 라고 하는데 장바구니는 멀쩡한 줄을 그렸다.
 *
 * **캐시를 거치지 않는다** — 옵션 바꾸기와 같은 판단이다(매대 캐시는 재고가 한 시간까지 늦는다).
 * 살 수 있는지 다시 묻는 자리에서 늦은 재고는 틀린 답과 같다.
 *
 * **판정 차례는 견적과 같다**: 없어졌나 → 내렸나 → 품절인가. 보관함이 다른 차례로 답하면 같은
 * 줄이 옮기기 전후로 다른 말을 한다.
 */
export async function getCartStock(
  variantIds: readonly string[],
): Promise<CartStockResponse> {
  const rows = await prisma.productVariant.findMany({
    where: { id: { in: [...variantIds] } },
    select: {
      id: true, stock: true, isActive: true,
      product: {
        select: {
          status: true, deletedAt: true,
          brand: { select: { merchant: { select: { status: true } } } },
        },
      },
    },
  });
  const byId = new Map(rows.map((r) => [r.id, r]));

  return {
    // 물어본 차례대로 돌려준다 — 화면이 줄과 맞춰 보는 데 쓴다
    variants: variantIds.map((variantId) => {
      const v = byId.get(variantId);
      if (!v) return { variantId, stock: 0, issue: 'NOT_FOUND' as const };

      const unavailable = variantUnavailable(variantStateOf(v));
      return {
        variantId,
        stock: v.stock,
        issue: unavailable ?? (v.stock <= 0 ? ('SOLD_OUT' as const) : null),
      };
    }),
  };
}
