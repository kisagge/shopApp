import 'server-only';
import { prisma } from '@shop/db';

/**
 * 이 계정들이 그 상품들을 **이미 산 수량** — 1인 누적 한도를 재는 축이다.
 *
 * **취소·반품으로 돌아간 줄은 빼고 센다**(`canceledAt`). 물건이 돌아왔으면 그 몫은 다시 살 수
 * 있어야 한다 — 전액 취소·부분 취소·반품 완료가 모두 그 칸을 찍는다.
 *
 * **결제 대기도 센다.** 안 세면 창을 여럿 띄워 한도를 넘길 수 있다(재고 홀드와 같은 이유).
 * 결제까지 안 가고 버린 주문은 배치가 풀면서 그 칸을 찍으므로 몫이 되돌아온다.
 *
 * **장바구니와 재입고 알림이 같은 이 함수를 쓴다.** 각자 세면 언젠가 어긋나고, 어긋나는 쪽이
 * 손님에게는 헛걸음이다 — 알림은 오는데 사러 오면 못 사는 모양이 된다.
 *
 * 줄은 옵션에 묶여 있어(`variantId`) 상품 기준으로 세려면 관계를 타야 한다. `groupBy` 는 관계
 * 칸으로 묶지 못하므로 줄을 받아 와 여기서 더한다 — **한도가 걸린 상품만** 묻는 것이 전제다.
 */
export async function purchasedQuantities(
  userIds: readonly string[],
  productIds: readonly string[],
): Promise<Map<string, number>> {
  if (userIds.length === 0 || productIds.length === 0) return new Map();

  const rows = await prisma.orderItem.findMany({
    where: {
      canceledAt: null,
      order: { userId: { in: [...userIds] } },
      variant: { productId: { in: [...productIds] } },
    },
    select: { quantity: true, order: { select: { userId: true } }, variant: { select: { productId: true } } },
  });

  const sums = new Map<string, number>();
  for (const row of rows) {
    const key = purchasedKey(row.order.userId, row.variant.productId);
    sums.set(key, (sums.get(key) ?? 0) + row.quantity);
  }
  return sums;
}

/**
 * 위 표의 열쇠. 사람과 상품을 **구분자로** 잇는다 — 그냥 이어 붙이면 `'ab'+'c'` 와 `'a'+'bc'` 가
 * 같은 열쇠가 된다(cuid 는 길이가 같아 지금은 안 겹치지만, 그걸 믿고 적어 둘 일은 아니다).
 */
export const purchasedKey = (userId: string, productId: string): string => `${userId}\u0000${productId}`;
