// @vitest-environment jsdom
import { render, screen } from './render';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { MAX_CART_LINES } from '@shop/core';
import { useCartStore } from '~/stores/cart';

/**
 * **담을 자리가 없으면 그렇게 말한다.**
 *
 * 장바구니는 50줄에서 막힌다(보관함에 둔 것도 그 수에 든다). 그런데 담는 쪽에는 상한이 아예
 * 없어서, 넘기면 **견적과 저장이 창구에서 거절**되고 저장 실패는 조용히 넘어간다 — 장바구니가
 * 이 브라우저에만 남아 서버와 갈라지고, 다른 기기에서 열면 없다.
 *
 * 누른 사람에게는 "아무 일도 안 일어난" 것으로 보인다. 이 저장소가 가장 싫어하는 모양이다.
 */

vi.mock('next/navigation', () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock('~/lib/analytics/client', () => ({ track: vi.fn() }));

const { ProductOptions } = await import('~/components/product-options');

const product = {
  id: 'p-1',
  name: '나일론 코치 자켓',
  brand: 'PLAIN LABEL',
  listPrice: 129_000,
  optionGroups: [{ id: 'g-s', name: '사이즈', values: [{ id: 's-m', value: 'M' }] }],
  variants: [{ id: 'v-m', label: 'M', price: 129_000, stock: 3, optionValueIds: ['s-m'] }],
  /*
   * **사진 칸이 없으면 담기가 조용히 터진다.** 담을 줄을 만들 때 `product.images[0]` 을 읽는데,
   * 그 예외는 손잡이 안에서 나므로 **검사 실패로도 안 보인다** — 아무 일도 안 일어난 것처럼
   * 보일 뿐이다(이 저장소에 적어 둔 함정이고, 여기서 한 번 더 밟았다).
   */
  images: [],
} as never;

const fill = (n: number, saved = false) => {
  useCartStore.setState({
    items: Array.from({ length: n }, (_, i) => ({
      variantId: `v-full-${i}`, productId: 'p-x', productName: '다른 것', brand: '무어',
      optionLabel: 'M', listPrice: 1, salePrice: 1, quantity: 1, selected: true, saved,
    })),
  });
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
  useCartStore.setState({ items: [] });
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
});

describe('장바구니가 가득 찼을 때', () => {
  const addIt = async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={null} />);
    await user.click(screen.getByRole('radio', { name: /M/ }));
    await user.click(screen.getByRole('button', { name: '장바구니 담기' }));
  };

  it('못 담았다고 말한다 — 조용한 실패가 가장 나쁘다', async () => {
    fill(MAX_CART_LINES);

    await addIt();

    expect(screen.getByRole('alert')).toHaveTextContent(/가득 찼습니다/);
    expect(screen.queryByText('장바구니에 담았습니다'), '못 담았는데 담았다고 말한다').toBeNull();
  });

  it('보관함에 쌓아 둔 것도 자리를 쓴다고 말한다', async () => {
    fill(MAX_CART_LINES, true);

    await addIt();

    expect(screen.getByRole('alert')).toHaveTextContent(/나중에 살 것에 둔 것도 함께 셉니다/);
  });

  it('자리가 남으면 담고 아무 경고도 하지 않는다', async () => {
    fill(MAX_CART_LINES - 1);

    await addIt();

    expect(screen.queryByRole('alert')).toBeNull();
    expect(useCartStore.getState().items).toHaveLength(MAX_CART_LINES);
  });
});
