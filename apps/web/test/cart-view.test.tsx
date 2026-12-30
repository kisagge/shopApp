// @vitest-environment jsdom
import { render, screen, within } from './render';
import { act } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { CartQuoteResponse } from '@shop/contract';
import { MAX_CART_LINES } from '@shop/core';

const useCartQuote = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/use-cart-quote', () => ({ useCartQuote }));
const useSavedStock = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/use-saved-stock', () => ({ useSavedStock }));

const track = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/analytics/client', () => ({ track }));
const push = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock('next/link', () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
  // AppLink 가 이 훅을 쓴다 — 흉내 낼 때 빠뜨리면 링크를 그리는 순간 터진다
  useLinkStatus: () => ({ pending: false }),
}));

const { CartView } = await import('~/components/cart-view');
const { useCartStore } = await import('~/stores/cart');

const item = (over: Record<string, unknown> = {}) => ({
  variantId: 'v-coat-s', productId: 'p-coat', productName: '오버사이즈 울 블렌드 코트',
  brand: 'STUDIO NOON', optionLabel: '오트밀 / S',
  listPrice: 413_000, salePrice: 289_000, quantity: 9, selected: true,
  ...over,
});

const quote = (over: Partial<CartQuoteResponse> = {}): CartQuoteResponse => ({
  lines: [{
    variantId: 'v-coat-s', productSlug: 'oversized-wool-coat',
    productName: '오버사이즈 울 블렌드 코트', brandName: 'STUDIO NOON', optionLabel: '오트밀 / S',
    imageUrl: null, imageAlt: null, blurDataUrl: null,
    listPrice: 413_000, unitPrice: 289_000, discountPercent: 30,
    quantity: 4, requestedQuantity: 9, subtotal: 1_156_000, stock: 4, issue: 'STOCK_REDUCED',
  }],
  listTotal: 1_652_000, productDiscount: 496_000, merchandiseTotal: 1_156_000,
  couponDiscount: 0, couponName: null, couponCode: null, coupons: [], pointsUsed: 0, pointsAvailable: 0,
  shippingFee: 0, isFreeShipping: true, remainingForFreeShipping: 0,
  payable: 1_156_000, rewardPoints: 11_560,
  ...over,
});

const ok = (data: CartQuoteResponse) => ({ data, isPending: false, isError: false });

beforeEach(() => {
  useCartStore.setState({ items: [] });
  localStorage.clear();
  useCartQuote.mockReset();
  // 기본은 "아직 모른다" — 묻는 검사만 답을 준다
  useSavedStock.mockReturnValue({ data: undefined, isPending: false, isError: false });
  // 찜으로 옮기기가 창구를 부른다 — 기본은 성공
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ wishlisted: true }), { status: 200 })));
  track.mockClear();
});

describe('빈 장바구니', () => {
  it('안내와 쇼핑 링크를 보여 준다', () => {
    useCartQuote.mockReturnValue({ data: undefined, isPending: false, isError: false });
    render(<CartView />);
    expect(screen.getByText('장바구니가 비어 있습니다.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '쇼핑하러 가기' })).toHaveAttribute('href', '/');
  });
});

describe('무한 렌더 회귀', () => {
  it('항목이 있어도 한 번만 렌더된다', () => {
    // 셀렉터가 렌더마다 새 배열을 돌려주면 스토어 스냅샷이 계속 바뀌어
    // "Maximum update depth exceeded" 로 죽는다. 실제로 겪었던 버그다.
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item()] });

    expect(() => render(<CartView />)).not.toThrow();
    // 렌더 1회당 훅 호출 1회. 루프가 돌면 수십~수백 번이 된다.
    expect(useCartQuote.mock.calls.length).toBeLessThan(5);
  });
});

describe('담아 둔 사이에 생긴 문제를 사용자에게 알린다', () => {
  beforeEach(() => useCartStore.setState({ items: [item()] }));

  it('재고 부족이면 문장과 함께 몇 개로 줄었는지 보여 준다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);
    expect(screen.getByText('재고가 부족해 수량을 줄였습니다')).toBeInTheDocument();
    expect(screen.getByText('(9→4)')).toBeInTheDocument();
  });

  it('금액은 요청 수량이 아니라 서버가 계산한 값을 보여 준다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);
    // 289,000 × 9 = 2,601,000 이 아니라 × 4 = 1,156,000
    expect(screen.getAllByText(/1,156,000/).length).toBeGreaterThan(0);
    expect(screen.queryByText(/2,601,000/)).not.toBeInTheDocument();
  });

  it('품절이면 주문 버튼을 잠근다', () => {
    useCartQuote.mockReturnValue(
      ok(quote({
        lines: [{ ...quote().lines[0]!, quantity: 0, issue: 'SOLD_OUT' }],
        payable: 0,
      })),
    );
    render(<CartView />);
    const cta = screen.getByRole('button', { name: '주문할 수 있는 상품이 없습니다' });
    expect(cta).toHaveAttribute('aria-disabled', 'true');
  });

  it('살 수 있는 상품이 있으면 개수와 함께 주문 버튼을 연다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);
    expect(screen.getByRole('button', { name: '주문하기 (1)' })).toHaveAttribute('aria-disabled', 'false');
  });
});

describe('선택', () => {
  it('아무것도 선택하지 않으면 금액 대신 안내를 보여 준다', () => {
    useCartQuote.mockReturnValue({ data: undefined, isPending: false, isError: false });
    useCartStore.setState({ items: [item({ selected: false })] });
    render(<CartView />);
    expect(screen.getByText('주문할 상품을 선택해 주세요.')).toBeInTheDocument();
  });

  it('전체선택 상태를 개수로 보여 준다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item(), item({ variantId: 'v-2', selected: false })] });
    render(<CartView />);
    expect(screen.getByText('(1/2)')).toBeInTheDocument();
  });
});

describe('견적 실패', () => {
  it('금액을 못 불러오면 알린다 — 조용히 0원을 보여 주면 안 된다', () => {
    useCartQuote.mockReturnValue({ data: undefined, isPending: false, isError: true });
    useCartStore.setState({ items: [item()] });
    render(<CartView />);
    expect(screen.getByRole('alert')).toHaveTextContent('금액을 불러오지 못했습니다');
  });
});

/**
 * 담은 것이 무엇인지 눈으로 확인할 수 있어야 한다.
 *
 * 예전에는 "IMG" 라고 적힌 회색 칸이었다. 옵션이 비슷한 상품을 여럿 담으면
 * 무엇이 무엇인지 구별할 방법이 없었다.
 */
describe('장바구니 사진', () => {
  it('견적이 준 사진을 그린다', () => {
    useCartQuote.mockReturnValue(
      ok(quote({
        lines: [{ ...quote().lines[0]!, imageUrl: 'https://cdn.test/coat.jpg', imageAlt: '오트밀 코트' }],
      })),
    );
    useCartStore.setState({ items: [item()] });
    render(<CartView />);

    expect(screen.getByRole('img', { name: '오트밀 코트' })).toBeInTheDocument();
  });

  it('견적이 오기 전에도 담을 때 본 사진이 뜬다 — "IMG" 칸이 먼저 뜨지 않는다', () => {
    /*
     * 예전에는 사진 주소를 견적에서만 받아서, 견적이 오기 전까지 "IMG" 라고 적힌 칸이 먼저 떴다.
     * 담을 때 본 사진인데.
     */
    useCartQuote.mockReturnValue({ data: undefined, isPending: true, isError: false });
    useCartStore.setState({ items: [item({ imageUrl: 'https://cdn.test/coat.jpg', blurDataUrl: null })] });
    render(<CartView />);

    expect(screen.getByRole('img', { name: /오버사이즈 울 블렌드 코트/ }).getAttribute('src')).toContain('coat.jpg');
    expect(screen.queryByText('IMG')).toBeNull();
  });

  it('사진을 모르는 채 견적을 기다리면 글자 없는 빈 자리다', () => {
    useCartQuote.mockReturnValue({ data: undefined, isPending: true, isError: false });
    useCartStore.setState({ items: [item()] });
    render(<CartView />);

    expect(screen.queryByText('IMG')).toBeNull();
  });

  it('사진이 없으면 자리표시가 남는다 — 자리가 비지 않는다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item()] });
    render(<CartView />);

    // 사진이 없다고 이름까지 없어지지 않는다
    expect(screen.getByRole('img', { name: /오버사이즈 울 블렌드 코트/ })).toBeInTheDocument();
  });
});

/**
 * 초점.
 *
 * ✕ 를 누르면 **그 버튼이 속한 줄이 통째로 사라진다.** 챙기지 않으면 초점이
 * `<body>` 로 떨어지고, 키보드로 세 줄을 지우려면 탭으로 문서 맨 앞부터 세 번
 * 내려와야 한다.
 *
 * **자동 접근성 훑기로는 안 잡힌다.** 정지한 화면의 마크업은 지우기 전이나
 * 후나 멀쩡하다 — 사라진 뒤 초점이 어디 있는지는 axe 가 보지 않는다.
 */
describe('장바구니 — 줄을 지운 뒤 초점', () => {
  beforeEach(() => {
    // 이 묶음은 초점만 본다. 금액은 관계없으므로 견적을 비워 둔다.
    useCartQuote.mockReturnValue({ data: undefined, isPending: false, isError: false });
  });

  const three = [
    item({ variantId: 'v-1', productName: '코트' }),
    item({ variantId: 'v-2', productName: '니트' }),
    item({ variantId: 'v-3', productName: '팬츠' }),
  ];

  const removeButtons = () =>
    [...document.querySelectorAll<HTMLElement>('[data-remove-row]')];

  it('가운데 줄을 지우면 그 자리에 온 줄로 간다', async () => {
    useCartStore.setState({ items: three });
    render(<CartView />);

    await userEvent.click(removeButtons()[1]!);

    // 지운 자리를 이어받은 줄. 위에서 아래로 지워 나가는 동작이 끊기지 않는다.
    expect(document.activeElement).toBe(removeButtons()[1]);
    expect(document.activeElement).not.toBe(document.body);
  });

  it('마지막 줄을 지우면 그 앞줄로 간다', async () => {
    useCartStore.setState({ items: three });
    render(<CartView />);

    await userEvent.click(removeButtons()[2]!);

    const left = removeButtons();
    expect(left).toHaveLength(2);
    expect(document.activeElement).toBe(left[1]);
  });

  it('다 지우면 비었다는 말로 간다', async () => {
    /*
     * 마지막 줄을 지우면 목록이 통째로 다른 화면으로 바뀐다. 초점이 갈 곳이
     * 없으면 낭독기는 장바구니가 비었다는 말을 하지 않는다.
     */
    useCartStore.setState({ items: [item({ variantId: 'v-1' })] });
    render(<CartView />);

    await userEvent.click(removeButtons()[0]!);

    expect(document.activeElement).toBe(screen.getByRole('status'));
    expect(document.activeElement).toHaveTextContent('장바구니가 비어 있습니다');
  });

  it('처음 그릴 때는 초점을 끌어오지 않는다', () => {
    useCartStore.setState({ items: three });
    render(<CartView />);
    expect(document.activeElement).toBe(document.body);
  });
});

/**
 * 견적에 코드를 보내지 않으면 서버가 가장 많이 깎이는 쿠폰을 붙인다.
 * 그러면 장바구니에 보이는 값이 곧 지금 사면 낼 값이 된다 — 다만 **왜
 * 싸졌는지**를 함께 말해야 한다.
 */
describe('자동으로 붙은 쿠폰', () => {
  it('할인액과 쿠폰 이름을 함께 보여 준다', () => {
    useCartStore.setState({ items: [item()] });
    useCartQuote.mockReturnValue(
      ok(quote({
        couponDiscount: 30_000,
        couponName: '가을 아우터 20%',
        couponCode: 'AUTUMN20',
        payable: 183_000,
      })),
    );
    render(<CartView />);

    expect(screen.getByText(/가을 아우터 20%/)).toBeInTheDocument();
    expect(screen.getByText('-30,000원')).toBeInTheDocument();
  });

  it('붙은 쿠폰이 없으면 그 줄을 그리지 않는다 — 0원짜리 줄은 읽는 사람만 헷갈린다', () => {
    useCartStore.setState({ items: [item()] });
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);

    expect(screen.queryByText(/쿠폰 할인/)).toBeNull();
  });
});

describe('고르고 지우고 수를 바꾸는 단추들', () => {
  /*
   * **단추마다 가게의 동작이 붙어 있는데 하나도 안 돌고 있었다.** 장바구니는
   * 손님이 돈을 내기 바로 앞이고, 여기서 수가 틀리면 다음 화면의 금액이 전부
   * 틀린다 — 셈은 서버가 하지만 **무엇을 셈하라고 보낼지**는 이 단추들이 정한다.
   */
  const two = () => {
    useCartStore.setState({
      items: [item(), item({ variantId: 'v-knit-m', productName: '니트', selected: false })],
    });
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);
  };

  const items = () => useCartStore.getState().items;

  it('전체선택을 누르면 모두 골라진다 — 하나라도 빠져 있으면 켜는 쪽이다', async () => {
    two();

    await userEvent.click(screen.getByRole('checkbox', { name: /전체선택/ }));

    expect(items().every((i) => i.selected)).toBe(true);
  });

  it('다 골라진 상태에서 누르면 모두 풀린다', async () => {
    useCartStore.setState({ items: [item(), item({ variantId: 'v-knit-m' })] });
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);

    await userEvent.click(screen.getByRole('checkbox', { name: /전체선택/ }));

    expect(items().every((i) => !i.selected)).toBe(true);
  });

  it('줄의 체크박스는 그 줄만 바꾼다', async () => {
    two();

    await userEvent.click(screen.getByRole('checkbox', { name: '니트 주문 상품으로 선택' }));

    expect(items().find((i) => i.variantId === 'v-knit-m')!.selected).toBe(true);
    expect(items().find((i) => i.variantId === 'v-coat-s')!.selected).toBe(true);
  });

  it('선택삭제는 고른 줄만 지운다 — 안 고른 것은 남는다', async () => {
    two();

    await userEvent.click(screen.getByRole('button', { name: '선택삭제' }));

    expect(items().map((i) => i.variantId)).toEqual(['v-knit-m']);
  });

  it('수량 단추가 그 줄의 수를 올리고 내린다', async () => {
    useCartStore.setState({ items: [item({ quantity: 2 })] });
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);

    await userEvent.click(screen.getByRole('button', { name: '수량 늘리기' }));
    expect(items()[0]!.quantity).toBe(3);

    await userEvent.click(screen.getByRole('button', { name: '수량 줄이기' }));
    expect(items()[0]!.quantity).toBe(2);
  });
});

describe('주문하기 단추', () => {
  /*
   * **눌리는 것을 막지 않으므로 핸들러가 지킨다.** `Button` 은 `disabled` 대신
   * `aria-disabled` 를 쓴다(못 누르는 단추는 초점을 못 받아 왜 못 누르는지
   * 들리지 않는다) — 살 수 있는 것이 없을 때 눌리면 **빈 주문서로 넘어간다.**
   */
  const assign = vi.fn();

  beforeEach(() => {
    // jsdom 은 주소를 옮기지 못한다 — 옮기려 했는지만 본다
    Object.defineProperty(window, 'location', {
      value: { ...window.location, assign },
      configurable: true,
    });
    assign.mockClear();
  });

  it('살 수 있는 것이 있으면 주문서로 넘어가며 그 걸음을 적는다', async () => {
    useCartStore.setState({ items: [item()] });
    useCartQuote.mockReturnValue(ok(quote()));
    render(<CartView />);

    await userEvent.click(screen.getByRole('button', { name: /주문하기/ }));

    expect(assign).toHaveBeenCalledWith('/checkout');
    expect(track).toHaveBeenCalledWith('begin_checkout', { itemCount: 1 });
  });

  it('품절뿐이면 눌려도 아무 데도 안 간다 — 빈 주문서로 넘어가지 않는다', async () => {
    useCartStore.setState({ items: [item()] });
    useCartQuote.mockReturnValue(ok(quote({
      lines: [{ ...quote().lines[0]!, quantity: 0, stock: 0, issue: 'SOLD_OUT' }],
    })));
    render(<CartView />);

    // 단추 이름 자체가 왜 못 누르는지 말한다
    const button = screen.getByRole('button', { name: '주문할 수 있는 상품이 없습니다' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();

    await userEvent.click(button);

    expect(assign).not.toHaveBeenCalled();
    // 장바구니를 연 걸음(view_cart)은 찍혀 있다 — 주문 걸음만 안 찍힌다
    expect(track).not.toHaveBeenCalledWith('begin_checkout', expect.anything());
  });
});

/**
 * **지우기와 담아 두기 사이.**
 *
 * 지금 안 살 물건을 두고 할 수 있는 일이 둘뿐이었다 — 지우거나(다시 찾아야 한다), 둔 채로
 * 두거나(금액에 섞인다). 보관함의 줄은 **견적에도 주문에도 들어가지 않고** 눈에만 남는다.
 */
describe('나중에 살 것', () => {
  it('옮기면 담은 목록에서 빠지고 보관함에 선다', async () => {
    const user = userEvent.setup();
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item({ productName: '울 코트' })] });
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '나중에 사기' }));

    /*
     * **접근 이름에 개수가 붙는다.** 제목이 "나중에 살 것 1개" 로 읽히므로 정확히 맞추면 진다 —
     * 조각 사이 공백은 계산기마다 다르기도 하다. 느슨하게 찾는다.
     */
    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).getByText('울 코트')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '나중에 사기' }), '담은 목록에 남아 있다').toBeNull();
  });

  it('옮기면 금액 셈에서 빠진다 — 안 살 것을 계산에 넣지 않는다', async () => {
    const user = userEvent.setup();
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item()] });
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '나중에 사기' }));

    expect(useCartStore.getState().items[0]?.selected, '고른 채로 남았다').toBe(false);
  });

  it('되돌리면 다시 담긴다', async () => {
    const user = userEvent.setup();
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '장바구니로' }));

    expect(useCartStore.getState().items[0]).toMatchObject({ saved: false, selected: true });
  });

  /**
   * **보관함 줄도 살 수 있는지 말해야 한다.**
   *
   * 품절 알림을 받고 들어온 사람이 보는 첫 화면이 여기인데, 보관함 줄은 아무 말도 하지 않았다 —
   * 그 목록은 금액에 안 들어가서 견적을 타지 않고, 그래서 재고를 몰랐다. 알림은 "품절됐습니다"
   * 라고 하는데 장바구니는 멀쩡한 줄을 그렸다.
   */
  it('품절이면 보관함 줄도 말한다', () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    useSavedStock.mockReturnValue({
      data: { variants: [{ variantId: item().variantId, stock: 0, issue: 'SOLD_OUT' }] },
      isPending: false, isError: false,
    });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).getByRole('status')).toHaveTextContent('품절');
  });

  it('살 수 있으면 아무 말도 붙이지 않는다', () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    useSavedStock.mockReturnValue({
      data: { variants: [{ variantId: item().variantId, stock: 4, issue: null }] },
      isPending: false, isError: false,
    });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).queryByRole('status'), '멀쩡한 줄에 경고를 붙였다').toBeNull();
  });

  it('보관함 줄만 묻는다 — 담긴 줄은 견적이 이미 말한다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({
      items: [item(), item({ variantId: 'v-saved', saved: true, selected: false })],
    });
    render(<CartView />);

    expect(useSavedStock.mock.calls.at(-1)?.[0]).toEqual(['v-saved']);
  });

  /**
   * **품절인 보관함 줄은 여기서 고칠 수 있어야 한다.**
   *
   * 되돌리면 담긴 목록에서 또 막힌다 — 되돌렸다가 바꾸고 다시 보관하는 세 걸음이 된다.
   */
  it('품절이면 옵션 바꾸기를 함께 준다', () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    useSavedStock.mockReturnValue({
      data: { variants: [{ variantId: item().variantId, stock: 0, issue: 'SOLD_OUT' }] },
      isPending: false, isError: false,
    });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).getByRole('button', { name: /옵션 변경/ })).toBeTruthy();
  });

  it('살 수 있는 줄에는 바꾸기를 붙이지 않는다 — 고칠 것이 없다', () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    useSavedStock.mockReturnValue({
      data: { variants: [{ variantId: item().variantId, stock: 4, issue: null }] },
      isPending: false, isError: false,
    });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).queryByRole('button', { name: /옵션 변경/ })).toBeNull();
  });

  /**
   * **수도 보관함에서 고친다.**
   *
   * 둘 살 것을 하나로 줄이려면 되돌렸다 고치고 다시 보관하는 세 걸음이었다 — 옵션 바꾸기와
   * 같은 자리다. 금액에는 여전히 안 들어간다.
   */
  it('보관함 줄의 수를 고친다', async () => {
    const user = userEvent.setup();
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false, quantity: 2 })] });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    await user.click(within(saved).getByRole('button', { name: '수량 줄이기' }));

    expect(useCartStore.getState().items[0]).toMatchObject({ quantity: 1, saved: true });
  });

  it('수를 고쳐도 금액에는 안 들어간다 — 보관함은 계산 밖이다', async () => {
    const user = userEvent.setup();
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false, quantity: 1 })] });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    await user.click(within(saved).getByRole('button', { name: '수량 늘리기' }));

    const asked = useCartQuote.mock.calls.at(-1)?.[0] as { items: { variantId: string }[] };
    expect(asked.items, '보관함 줄이 견적에 실렸다').toEqual([]);
  });

  /**
   * **자리가 없다는 것은 여기서 말해야 한다.**
   *
   * 상품 화면은 "못 담았다" 고 알려 주지만 왜 그런지는 이 목록을 봐야 안다 — 보관함에 쌓아 둔
   * 줄도 같은 수를 쓰고, 그 목록이 바로 아래 있다.
   */
  it('가득 차면 그렇게 말한다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({
      items: Array.from({ length: MAX_CART_LINES }, (_, i) => item({ variantId: `v-${i}` })),
    });
    render(<CartView />);

    expect(screen.getByText(/가득 찼습니다/)).toBeTruthy();
  });

  it('자리가 남으면 아무 말도 하지 않는다 — 늘 서 있는 경고는 읽히지 않는다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({
      items: Array.from({ length: MAX_CART_LINES - 1 }, (_, i) => item({ variantId: `v-${i}` })),
    });
    render(<CartView />);

    expect(screen.queryByText(/가득 찼습니다/)).toBeNull();
  });

  /**
   * **"나중에" 목록이 둘인데 어느 쪽에 둘지 말해 준 적이 없었다.**
   *
   * 한 줄이 그 답이다 — 금액에서 빠진다는 것과, 자리를 담은 줄과 나눠 쓴다는 것. 옆의 "찜으로"
   * 단추가 왜 거기 있는지도 그 줄이 말한다.
   */
  it('이 목록이 무엇인지 한 줄로 말한다', () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
    render(<CartView />);

    const saved = screen.getByRole('region', { name: /나중에 살 것/ });
    expect(within(saved).getByText(/자리를 나눠 씁니다/)).toBeTruthy();
    expect(within(saved).getByText(/찜으로 옮기세요/), '옮길 데를 말하지 않는다').toBeTruthy();
  });

  it('보관함이 비면 그 구역을 그리지 않는다 — 빈 칸은 묻게 만든다', () => {
    useCartQuote.mockReturnValue(ok(quote()));
    useCartStore.setState({ items: [item()] });
    render(<CartView />);

    expect(screen.queryByRole('region', { name: /나중에 살 것/ })).toBeNull();
  });
});

/**
 * **보관함에서 찜으로.**
 *
 * 담을 자리는 쉰 줄뿐이고 보관함도 그 수를 쓴다 — "쌓아 두면 담을 자리가 준다" 고 말해 놓고
 * 옮길 데가 없으면 손님이 할 수 있는 일은 지우는 것뿐이다.
 */
describe('보관함에서 찜으로', () => {
  const saved = () => {
    useCartQuote.mockReturnValue(ok(quote({ lines: [] })));
    useCartStore.setState({ items: [item({ saved: true, selected: false })] });
  };

  it('찜에 넣고 그 줄을 지운다', async () => {
    const user = userEvent.setup();
    saved();
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '찜으로' }));

    expect(vi.mocked(fetch).mock.calls[0]?.[0]).toBe(`/api/wishlist/${item().productId}`);
    expect(vi.mocked(fetch).mock.calls[0]?.[1]).toMatchObject({ method: 'PUT' });
    expect(useCartStore.getState().items, '옮겼는데 보관함에 남았다').toHaveLength(0);
  });

  it('창구가 거절하면 줄을 지우지 않고 까닭을 말한다 — 찜도 상한이 있다', async () => {
    const user = userEvent.setup();
    saved();
    vi.mocked(fetch).mockResolvedValue(
      new Response(JSON.stringify({ message: '찜은 200개까지 담을 수 있습니다' }), { status: 409 }),
    );
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '찜으로' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(/200개/);
    expect(useCartStore.getState().items, '못 옮겼는데 지웠다 — 양쪽에서 사라진다').toHaveLength(1);
  });

  /**
   * **연타는 한 번만 나간다.**
   *
   * state 로 쥐면 다시 그리기 전에 둘 다 옛 값을 읽어 둘 다 나간다 — 찜은 몇 번을 넣어도
   * 같지만(upsert), 두 번째 답이 오기 전에 줄을 지우면 무엇을 지웠는지 꼬인다. 첫 요청을 손에
   * 쥔 채 한 번 더 눌러야 그 자리가 보인다.
   */
  it('보내는 중에 또 눌러도 한 번만 보낸다', async () => {
    const user = userEvent.setup();
    saved();
    let finish!: (r: Response) => void;
    vi.mocked(fetch).mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
    render(<CartView />);

    const button = screen.getByRole('button', { name: '찜으로' });
    await user.click(button);
    await user.click(button);

    expect(fetch, '다시 그리기 전에 둘 다 나갔다').toHaveBeenCalledTimes(1);

    await act(async () => {
      finish(new Response(JSON.stringify({ wishlisted: true }), { status: 200 }));
    });
    expect(useCartStore.getState().items).toHaveLength(0);
  });

  it('비회원은 로그인으로 보낸다 — 막아 두면 왜 안 되는지 알 수 없다', async () => {
    const user = userEvent.setup();
    saved();
    vi.mocked(fetch).mockResolvedValue(new Response(null, { status: 401 }));
    render(<CartView />);

    await user.click(screen.getByRole('button', { name: '찜으로' }));

    expect(push).toHaveBeenCalledWith('/login?next=%2Fcart');
    expect(useCartStore.getState().items).toHaveLength(1);
  });
});
