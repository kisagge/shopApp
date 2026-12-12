import 'server-only';
import { prisma } from '@shop/db';
import { sellingPriceOf } from '@shop/core';

/**
 * 색인 칸(`sellingPrice`)을 창에 맞춘다.
 *
 * **그 칸은 쓰기 없이도 낡는다.** 파는 가격의 진실은 창으로 판정하지만(`sellingPriceOf`),
 * 정렬과 범위 필터는 저장된 칸을 쓴다 — Prisma 는 COALESCE 로 정렬하지 못하고, 가져와서 JS 로
 * 정렬하면 커서 페이지네이션이 깨진다. 그래서 세일이 열리거나 닫히는 **경계에서** 칸을 뒤집는다.
 *
 * **규칙을 SQL 에 한 벌 더 적지 않는다.** `UPDATE … SET "sellingPrice" = "salePrice" WHERE …`
 * 한 방이 더 빠르지만, 그러려면 창 판정을 SQL 로 옮겨 적어야 한다 — 그 순간 규칙이 둘이 되고
 * 한쪽이 먼저 낡는다(`sellingPriceOf` 를 코어에 둔 까닭이 그것이다). 대신 이렇게 나눈다:
 *
 *   · 거친 선별만 DB 가 한다 — **창이 적힌 상품만** 고른다. 창이 없는 상품은 시간이 지나도
 *     낡지 않는다(쓰기 경로가 그때 맞춰 둔다).
 *   · 판정은 코어가 한다.
 *   · 쓰기는 차례로 돈다. 경계에 걸리는 것은 한 번에 몇 개뿐이고, 나란히 돌리면 같은 행을 두 번
 *     고치거나 반쯤 적힌 채로 남는다 — 밖에서는 되돌릴 트랜잭션이 없다.
 *
 * 몇 번을 돌려도 결과가 같다 — 이미 맞는 칸은 건드리지 않는다.
 */
export interface SaleFlipResult {
  /** 세일이 열려 할인가로 바꾼 상품 */
  readonly opened: readonly string[];
  /** 세일이 끝나 정가로 되돌린 상품 */
  readonly closed: readonly string[];
  /** 창이 적혀 있어 살펴본 상품 수 */
  readonly checked: number;
}

export async function flipStaleSalePrices(now: Date = new Date()): Promise<SaleFlipResult> {
  const windowed = await prisma.product.findMany({
    where: { OR: [{ saleStartsAt: { not: null } }, { saleEndsAt: { not: null } }] },
    select: {
      id: true, listPrice: true, salePrice: true, sellingPrice: true,
      saleStartsAt: true, saleEndsAt: true,
    },
  });

  const opened: string[] = [];
  const closed: string[] = [];

  for (const product of windowed) {
    const should = sellingPriceOf(product, now);
    if (should === product.sellingPrice) continue;

    await prisma.product.update({ where: { id: product.id }, data: { sellingPrice: should } });
    (should === product.listPrice ? closed : opened).push(product.id);
  }

  return { opened, closed, checked: windowed.length };
}
