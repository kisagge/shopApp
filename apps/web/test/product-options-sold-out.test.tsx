// @vitest-environment jsdom
import { render, screen } from './render';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const push = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh: vi.fn() }) }));
vi.mock('~/lib/analytics/client', () => ({ track: vi.fn() }));

const { ProductOptions } = await import('~/components/product-options');

/**
 * 품절 옵션.
 *
 * **고를 수 있어야 한다.** 막아 두면(aria-disabled, 클릭 무시) 품절 옵션을 골라야 뜨는 재입고 알림 신청이 어디서도 열리지
 * 않는다 — 실제로 그랬다. 고를 수 있되, 품절이라는 것이 이름에 함께 읽히고, 담기 대신 재입고 알림이 뜬다.
 */
const base = {
  id: 'p-1',
  name: '나일론 코치 자켓',
  brand: 'PLAIN LABEL',
  listPrice: 129_000,
  optionGroups: [
    { id: 'g-c', name: '색상', values: [{ id: 'c-b', value: '블랙' }, { id: 'c-i', value: '아이보리' }] },
    { id: 'g-s', name: '사이즈', values: [{ id: 's-m', value: 'M' }, { id: 's-xl', value: 'XL' }] },
  ],
  variants: [
    { id: 'v-bm', label: '블랙 / M', price: 129_000, stock: 3, optionValueIds: ['c-b', 's-m'] },
    { id: 'v-bxl', label: '블랙 / XL', price: 129_000, stock: 2, optionValueIds: ['c-b', 's-xl'] },
    { id: 'v-im', label: '아이보리 / M', price: 129_000, stock: 4, optionValueIds: ['c-i', 's-m'] },
    { id: 'v-ixl', label: '아이보리 / XL', price: 129_000, stock: 0, optionValueIds: ['c-i', 's-xl'] },
  ],
};

/** 조회가 주는 모양 전부를 흉내 내지 않는다 — 이 화면이 읽는 칸만 있으면 된다 */
const product = base as never;
/** 한도가 걸린 같은 상품 */
const withLimit = (maxPerUser: number) => ({ ...base, maxPerUser }) as never;

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({})));
});

describe('품절 옵션', () => {
  it('고른 색에서 품절인 사이즈는 이름에 "품절" 이 붙지만 막히지 않는다', async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={null} />);

    await user.click(screen.getByRole('radio', { name: '아이보리' }));
    const xl = screen.getByRole('radio', { name: 'XL 품절' });
    expect(xl.hasAttribute('aria-disabled')).toBe(false);
    expect(screen.getByRole('radio', { name: 'M' })).toBeTruthy();
  });

  it('품절 옵션을 고르면 담기·수량 대신 그 옵션의 재입고 알림 신청이 뜬다', async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={null} />);

    await user.click(screen.getByRole('radio', { name: '아이보리' }));
    await user.click(screen.getByRole('radio', { name: 'XL 품절' }));

    expect(screen.getByRole('radio', { name: 'XL 품절' }).getAttribute('aria-checked')).toBe('true');
    expect(screen.queryByRole('button', { name: '장바구니 담기' })).toBeNull();
    expect(screen.queryByRole('button', { name: /수량 늘리기|increase/i })).toBeNull();

    await user.click(screen.getByRole('button', { name: '아이보리 / XL 재입고 알림 신청' }));
    expect(await screen.findByRole('button', { name: '아이보리 / XL 재입고 알림 해제' })).toBeTruthy();
    expect(vi.mocked(fetch)).toHaveBeenCalledWith('/api/restock/v-ixl', { method: 'PUT' });
  });

  it('재고 있는 옵션으로 돌아가면 다시 담을 수 있다', async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={null} />);
    await user.click(screen.getByRole('radio', { name: '아이보리' }));
    await user.click(screen.getByRole('radio', { name: 'XL 품절' }));
    await user.click(screen.getByRole('radio', { name: 'M' }));
    expect(screen.getByRole('button', { name: '장바구니 담기' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: /재입고 알림/ })).toBeNull();
  });
});

/**
 * **몫을 다 쓴 사람에게는 담기를 내밀지 않는다.**
 *
 * 물건은 매대에 있지만 이 사람은 못 산다 — 담아도 장바구니가 0 으로 줄이고, 재입고 알림은 더더욱
 * 뜻이 없다(재고가 아니라 그 사람의 몫이 끝났으니 들어와도 못 산다).
 *
 * 수는 서버가 센다. 상품 읽기는 캐시를 지나므로 사람마다 다른 값은 캐시 밖에서 온다.
 */
describe('1인 누적 한도를 다 쓴 사람', () => {
  it('담기 대신 다 샀다고 말한다', async () => {
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={0} />);

    expect(screen.getByText('이 상품의 구매 가능 수량을 모두 사용했습니다')).toBeTruthy();
    expect(screen.queryByRole('button', { name: /장바구니/ })).toBeNull();
  });

  it('품절 옵션이어도 재입고 알림을 내밀지 않는다 — 들어와도 못 산다', async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={0} />);

    await user.click(screen.getByRole('radio', { name: '아이보리' }));
    await user.click(screen.getByRole('radio', { name: 'XL 품절' }));

    expect(screen.queryByRole('button', { name: /재입고/ })).toBeNull();
    expect(screen.getByText('이 상품의 구매 가능 수량을 모두 사용했습니다')).toBeTruthy();
  });

  it('이미 좀 산 사람에게는 남은 수를 말한다', () => {
    render(
      <ProductOptions
        product={withLimit(3)}
        loggedIn
        restockOn={[]}
        remaining={2}
      />,
    );

    expect(screen.getByText('2개 더 구매할 수 있습니다')).toBeTruthy();
  });

  it('아직 하나도 안 샀으면 말하지 않는다 — 위의 "1인 3개 한정" 과 겹친다', () => {
    render(
      <ProductOptions
        product={withLimit(3)}
        loggedIn
        restockOn={[]}
        remaining={3}
      />,
    );

    expect(screen.queryByText(/더 구매할 수 있습니다/)).toBeNull();
  });

  it('몫이 남았으면 그 수까지만 담긴다 — 재고와 같은 까닭으로 자른다', async () => {
    const user = userEvent.setup();
    render(<ProductOptions product={product} loggedIn restockOn={[]} remaining={2} />);

    await user.click(screen.getByRole('radio', { name: '아이보리' }));
    await user.click(screen.getByRole('radio', { name: 'M' }));
    const plus = screen.getByRole('button', { name: '수량 늘리기' });
    await user.click(plus);
    await user.click(plus);
    await user.click(plus);

    expect(screen.getByLabelText(/수량 2/), '남은 몫을 넘겨 담긴다').toBeTruthy();
  });
});
