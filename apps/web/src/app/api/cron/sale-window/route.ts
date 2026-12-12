import { cronRoute } from '~/lib/cron';
import { flipStaleSalePrices } from '~/lib/catalog/sale-window';
import { revalidateCatalog } from '~/lib/cache';

/**
 * 예약 할인의 경계를 넘긴 상품의 **색인 칸**을 맞추는 배치. 매일 KST 00:05 (UTC 15:05 전날) 에 돈다.
 *
 * 돈의 진실은 언제나 창으로 판정한다(`sellingPriceOf`) — 장바구니 견적과 주문 생성은 이 배치를
 * 기다리지 않는다. 이 배치가 맞추는 것은 **정렬과 범위 필터가 쓰는 칸**이다. 돌지 않으면 끝난
 * 세일의 상품이 "10만원 이하" 칩에 계속 걸리고, 막 시작한 세일은 그 칩에서 빠져 있다.
 *
 * **하루에 한 번은 사실 느리다.** 낮에 시작하는 세일은 다음 자정까지 색인에서 정가로 남는다
 * (손님이 보는 가격과 받는 가격은 맞다 — 목록의 가격 **정렬·필터**만 어긋난다). Vercel 무료
 * 요금제가 크론을 하루 한 번으로 제한해서 나머지와 맞춘 것이고, 요금제가 허락하면 vercel.json
 * 의 schedule 만 `0 * * * *` 로 바꾸면 된다 — 몇 번을 돌려도 결과가 같다.
 */
export const GET = cronRoute('catalog.saleWindow', async () => {
  const result = await flipStaleSalePrices();
  const moved = result.opened.length + result.closed.length;

  // 가격이 바뀐 상품이 있다 — 목록과 상세가 새로 읽어야 한다
  if (moved > 0) revalidateCatalog();

  return {
    body: result,
    audits: moved > 0
      ? [{
          action: 'catalog.saleWindow',
          targetType: 'product' as const,
          targetId: `${moved}건`,
          after: { opened: result.opened, closed: result.closed, checked: result.checked },
        }]
      : [],
  };
});
