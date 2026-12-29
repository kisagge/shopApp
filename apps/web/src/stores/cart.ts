import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { MAX_QUANTITY, hasRoomForLine, setLineSaved, swapLineVariant } from '@shop/core';

export interface CartItem {
  readonly variantId: string;
  readonly productId: string;
  readonly productName: string;
  readonly brand: string;
  readonly optionLabel: string;
  /** 정가. 취소선 표시용 */
  readonly listPrice: number;
  /** 담을 당시의 판매 단가. 표시용이고, 결제 금액은 서버가 다시 계산한다. */
  readonly salePrice: number;
  quantity: number;
  selected: boolean;
  /**
   * 나중에 살 것으로 옮겼는가. 옛 장바구니에는 없다 — 그때는 담은 것으로 본다.
   *
   * 보관함의 줄은 **견적에 들어가지 않는다**. 지우기와 담아 두기 사이가 없어서, 지금 안 살
   * 물건을 두고 지우거나 금액에 섞인 채 두거나 뿐이었다.
   */
  saved?: boolean;
  /**
   * 담을 때 본 첫 사진과 그 흐린 미리보기. **화면 표시용이다.**
   *
   * 장바구니를 열면 사진 주소는 서버 견적이 알려 준다. 그런데 견적이 도착하기 전까지는 사진을
   * 몰라서 "IMG" 라고 적힌 회색 칸이 먼저 떴다 — 담을 때 이미 본 사진인데. 담을 때 함께 적어
   * 두면 열자마자 흐린 사진부터 보이고, 견적이 오면 그 값이 이긴다(상품 사진이 바뀌었을 수 있다).
   * 옛 장바구니에는 없다.
   */
  imageUrl?: string | null | undefined;
  blurDataUrl?: string | null | undefined;
}

// 상한은 core 에 있다. 서버 병합도 같은 값을 써야 두 곳이 어긋나지 않는다.
export { MAX_QUANTITY };

interface CartState {
  items: CartItem[];
  /**
   * 담는다. **담았으면 true**, 자리가 없으면 false 다(규칙은 core 의 hasRoomForLine).
   *
   * 부르는 쪽이 그 답을 써야 한다 — 거절을 삼키면 사람은 눌렀는데 아무 일도 안 일어난 것으로
   * 본다. 이 저장소가 가장 싫어하는 모양이다.
   */
  add: (item: Omit<CartItem, 'quantity' | 'selected'>, quantity?: number) => boolean;
  remove: (variantId: string) => void;
  removeSelected: () => void;
  setQuantity: (variantId: string, quantity: number) => void;
  increment: (variantId: string) => void;
  decrement: (variantId: string) => void;
  toggleSelected: (variantId: string) => void;
  /** 한 줄을 같은 상품의 다른 옵션으로 바꾼다. 규칙은 core 의 swapLineVariant */
  swapVariant: (fromVariantId: string, to: Omit<CartItem, 'quantity' | 'selected'>) => void;
  setAllSelected: (selected: boolean) => void;
  /** 나중에 살 것으로 옮기거나 되돌린다. 규칙은 core 의 setLineSaved(옮기면 고름이 풀린다) */
  setSaved: (variantId: string, saved: boolean) => void;
  clear: () => void;
}

/**
 * 장바구니는 클라이언트 상태다 — 비로그인 사용자도 담을 수 있어야 하므로
 * localStorage에 남긴다. 다만 **금액은 여기서 계산하지 않는다**.
 * 표시용 계산조차 서버(/api/cart/quote)가 정한 값을 쓰고, 이 스토어는
 * 무엇을 몇 개 담았는지만 안다. 가격을 클라이언트가 정하면 조작 가능해진다.
 */
export const useCartStore = create<CartState>()(
  persist(
    (set, get) => ({
      items: [],

      add: (item, quantity = 1) => {
        // 자리가 없으면 아무것도 바꾸지 않고 그 사실을 돌려준다. 보관함 줄도 같은 50 을 쓴다
        if (!hasRoomForLine(get().items, item.variantId)) return false;

        set((s) => {
          const existing = s.items.find((i) => i.variantId === item.variantId);
          if (existing) {
            // 같은 옵션을 다시 담으면 줄을 늘리지 않고 수량만 올린다
            return {
              items: s.items.map((i) =>
                i.variantId === item.variantId
                  ? { ...i, quantity: Math.min(MAX_QUANTITY, i.quantity + quantity) }
                  : i,
              ),
            };
          }
          return {
            items: [
              ...s.items,
              { ...item, quantity: Math.min(MAX_QUANTITY, Math.max(1, quantity)), selected: true },
            ],
          };
        });
        return true;
      },

      remove: (variantId) =>
        set((s) => ({ items: s.items.filter((i) => i.variantId !== variantId) })),

      removeSelected: () => set((s) => ({ items: s.items.filter((i) => !i.selected) })),

      setSaved: (variantId, saved) =>
        set((s) => ({ items: setLineSaved(s.items, variantId, saved) as CartItem[] })),

      setQuantity: (variantId, quantity) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.variantId === variantId
              ? { ...i, quantity: Math.min(MAX_QUANTITY, Math.max(1, Math.trunc(quantity))) }
              : i,
          ),
        })),

      increment: (variantId) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.variantId === variantId
              ? { ...i, quantity: Math.min(MAX_QUANTITY, i.quantity + 1) }
              : i,
          ),
        })),

      // 1개 아래로는 내리지 않는다. 0개는 "삭제"라는 별도 동작이어야 한다.
      decrement: (variantId) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.variantId === variantId ? { ...i, quantity: Math.max(1, i.quantity - 1) } : i,
          ),
        })),

      toggleSelected: (variantId) =>
        set((s) => ({
          items: s.items.map((i) =>
            i.variantId === variantId ? { ...i, selected: !i.selected } : i,
          ),
        })),

      swapVariant: (fromVariantId, to) =>
        set((s) => ({ items: swapLineVariant(s.items, fromVariantId, to) })),

      setAllSelected: (selected) =>
        set((s) => ({ items: s.items.map((i) => ({ ...i, selected })) })),

      clear: () => set({ items: [] }),
    }),
    {
      name: 'shop.cart',
      version: 1,
      storage: createJSONStorage(() => localStorage),
    },
  ),
);

/** 선택된 항목만 주문 대상이다 */
export const selectSelectedItems = (s: CartState): CartItem[] => s.items.filter((i) => i.selected);

export const selectItemCount = (s: CartState): number => s.items.length;

export const selectAllSelected = (s: CartState): boolean =>
  s.items.length > 0 && s.items.every((i) => i.selected);
