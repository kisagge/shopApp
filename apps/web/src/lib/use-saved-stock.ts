'use client';
import { useQuery } from '@tanstack/react-query';
import type { CartStockResponse } from '@shop/contract';

/**
 * **보관함 줄이 아직 살 수 있는가.**
 *
 * 보관함은 금액에 안 들어가서 견적을 타지 않는다 — 그래서 재고를 따로 묻는다. 견적에 실을 수도
 * 없다: 견적은 줄이 하나 이상이어야 하고 받은 줄을 금액에 넣는다(전부 보관된 장바구니는 견적
 * 자체가 안 돈다).
 *
 * 창을 다시 보면 다시 묻는다 — 품절 알림을 받고 돌아오는 자리라, 멈춰 있던 탭이 옛 답을 들고
 * 있으면 알림과 화면이 어긋난다.
 */
export function useSavedStock(variantIds: readonly string[]) {
  const ids = [...variantIds].sort();

  return useQuery<CartStockResponse>({
    queryKey: ['cart-stock', ids],
    enabled: ids.length > 0,
    refetchOnWindowFocus: true,
    queryFn: async () => {
      const query = new URLSearchParams(ids.map((id) => ['variantId', id]));
      const res = await fetch(`/api/cart/stock?${query.toString()}`);
      if (!res.ok) throw new Error('재고를 불러오지 못했습니다');
      return res.json() as Promise<CartStockResponse>;
    },
  });
}
