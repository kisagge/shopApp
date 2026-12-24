'use client';

import { useEffect, useRef } from 'react';
import { sameCart, type CartLineState } from '@shop/core';
import { useCartStore, type CartItem } from '~/stores/cart';

/**
 * 장바구니를 서버와 맞춘다.
 *
 * 비로그인은 지금까지처럼 localStorage 만 쓴다. 로그인하면 두 장바구니가
 * 만나므로 한 번 병합하고, 그 뒤로는 바뀔 때마다 서버에 저장한다.
 *
 * **화면은 여전히 스토어를 본다.** 서버를 진실로 삼고 매번 읽어 오면
 * 수량 버튼을 누를 때마다 왕복이 생겨 느려진다. 스토어가 앞서 가고
 * 서버가 따라오는 구조다.
 */

/** 서버에 보낼 최소 정보. 금액은 보내지 않는다 — 서버가 다시 계산한다. */
function toLines(items: readonly CartItem[]): CartLineState[] {
  return items.map((i) => ({
    variantId: i.variantId,
    quantity: i.quantity,
    selected: i.selected,
    /*
     * **보관 상태도 보낸다.** 스토어와 계약과 서버를 다 고쳐 놓고 **보내는 자리**를 빠뜨렸더니,
     * 저장은 성공하는데 서버는 "담긴 줄" 로 받아 적었다 — 새로 고치면 보관함이 조용히 비었다.
     * 단위 검사로는 안 보이는 자리다(스토어·계약·서버가 각자 맞았다). e2e 가 잡았다.
     */
    saved: i.saved === true,
  }));
}

/**
 * 병합을 기다리는 사이에 손님이 바꾼 것을 병합 결과 위에 다시 얹는다.
 *
 * **통째로 갈아 끼우면 방금 담은 것이 사라진다.** 병합 요청에는 보낸 순간의
 * 장바구니만 실려 있고, 그 뒤에 누른 담기·빼기는 서버가 모른다. 실제로 로그인한
 * 손님이 화면이 뜨자마자 담은 상품이 조용히 없어지고 있었다.
 *
 * 보낸 것(`sent`)과 지금(`now`)의 차이만 손님의 새 뜻으로 본다. 차이가 없는 줄은
 * 서버 것을 따른다 — 다른 기기에서 바꾼 수량이 거기 들어 있다.
 */
function replayPending(
  server: readonly CartItem[],
  sent: readonly CartItem[],
  now: readonly CartItem[],
): CartItem[] {
  const before = new Map(sent.map((i) => [i.variantId, i]));
  const after = new Map(now.map((i) => [i.variantId, i]));
  const touched = (variantId: string): boolean => {
    const a = before.get(variantId);
    const b = after.get(variantId);
    /*
     * **보관 상태는 여기서 따로 세지 않는다.** 옮기는 규칙이 고름을 함께 뒤집으므로
     * (core 의 `setLineSaved`) 보관만 달라지는 경우가 없다 — 적어 두면 닿지 않는 가지가 되고,
     * 돌연변이로 재면 "지워도 아무도 안 진다" 로 나온다. 아래 `mine.saved` 는 그 반대다:
     * 손댄 줄을 다시 쓸 때 보관 상태를 안 실으면 서버 값이 덮는다.
     */
    return a?.quantity !== b?.quantity || a?.selected !== b?.selected;
  };

  const result = server
    // 기다리는 사이 뺀 줄
    .filter((i) => !(before.has(i.variantId) && !after.has(i.variantId)))
    .map((i) => {
      const mine = after.get(i.variantId);
      return mine && touched(i.variantId)
        ? { ...i, quantity: mine.quantity, selected: mine.selected, saved: mine.saved === true }
        : { ...i };
    });

  // 기다리는 사이 새로 담은 줄
  const known = new Set(result.map((i) => i.variantId));
  for (const item of now) {
    if (!before.has(item.variantId) && !known.has(item.variantId)) result.push({ ...item });
  }
  return result;
}

/** 저장 요청을 몰아서 보낸다. 수량 버튼을 연타할 때 요청이 줄줄이 나가면 안 된다. */
const SAVE_DELAY_MS = 600;

/**
 * **누구인지는 서버가 알려 준다.**
 *
 * 예전에는 `authClient.useSession()` 으로 직접 물었는데, 그러려고 better-auth
 * 클라이언트를 모든 화면에 실어 나르고 있었다(gzip 12KB). 게다가 아래 두
 * 요청은 평범한 `fetch` 라 어차피 쿠키로 붙는다 — 서버가 못 알아보는 상황이면
 * 세션을 따로 물어봐야 소용이 없다. 서버가 아는 것과 같은 것을 보면 된다.
 */
export function CartSync({ userId }: { userId: string | null }) {

  // 마지막으로 서버에 반영된 내용. 같으면 저장하지 않는다.
  const savedRef = useRef<CartLineState[] | null>(null);
  const mergedForRef = useRef<string | null>(null);
  const timerRef = useRef<number | null>(null);

  // 로그인 상태가 바뀌면 병합한다. 사용자당 한 번만.
  useEffect(() => {
    if (!userId || mergedForRef.current === userId) return;
    mergedForRef.current = userId;

    const sent = useCartStore.getState().items;
    const local = toLines(sent);

    void (async () => {
      try {
        const response = await fetch('/api/cart/sync', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lines: local }),
        });
        if (!response.ok) return;

        const data = (await response.json()) as { items: CartItem[] };
        /*
         * 서버가 돌려준 것을 바탕으로 한다 — 다른 기기에서 담아 둔 것이 여기 화면에도
         * 나타나야 한다. 그 위에 기다리는 사이의 변경을 얹는다.
         *
         * **서버에 반영된 값을 먼저 적는다.** 스토어를 먼저 바꾸면 저장 구독이 아직
         * 병합 전(null)인 줄 알고 건너뛰어, 얹은 변경이 서버에 안 남는다.
         */
        savedRef.current = toLines(data.items);
        useCartStore.setState({ items: replayPending(data.items, sent, useCartStore.getState().items) });
      } catch {
        /*
         * 병합에 실패해도 로컬 장바구니는 그대로다. 다음 방문에 다시 시도한다.
         *
         * **이 한 줄은 지금 아무것도 바꾸지 않는다** — 돌연변이가 알려 줬다. 표시는
         * 인스턴스마다 있는 `useRef` 라 다시 그려지면(새 방문) 비어 있고, 로그아웃은
         * 아래 효과가 따로 비운다. 같은 `userId` 로 이 효과가 다시 도는 길이 없으니
         * (의존이 `[userId]` 다) 비워 둘 기회 자체가 오지 않는다.
         *
         * 그래도 둔다: 나중에 "실패하면 다시 시도" 를 붙이는 사람이 **이 표시를 먼저
         * 비워야 한다는 것**을 여기서 알게 된다. 커버리지가 "안 돈 줄" 로 가리키는데
         * 검사로 밟을 길이 없어 적어 둔다.
         */
        mergedForRef.current = null;
      }
    })();
  }, [userId]);

  // 로그아웃하면 다음 로그인 때 다시 병합해야 한다
  useEffect(() => {
    if (!userId) {
      mergedForRef.current = null;
      savedRef.current = null;
    }
  }, [userId]);

  // 스토어가 바뀌면 서버에 저장한다
  useEffect(() => {
    if (!userId) return;

    const unsubscribe = useCartStore.subscribe((state) => {
      const lines = toLines(state.items);
      // 병합이 끝나기 전에는 저장하지 않는다 —
      // 아직 서버 것을 못 받은 상태로 덮어쓰면 다른 기기의 장바구니가 날아간다.
      if (savedRef.current === null) return;
      if (sameCart(lines, savedRef.current)) return;

      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => {
        void fetch('/api/cart', {
          method: 'PUT',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ lines }),
        })
          .then((r) => {
            if (r.ok) savedRef.current = lines;
          })
          .catch(() => {
            // 저장 실패는 조용히 넘긴다. 다음 변경에서 다시 시도되고,
            // 로컬에는 남아 있으므로 사용자가 잃는 것은 없다.
          });
      }, SAVE_DELAY_MS);
    });

    return () => {
      unsubscribe();
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, [userId]);

  return null;
}
