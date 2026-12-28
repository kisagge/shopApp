import { describe, it, expect } from 'vitest';
import {
  variantUnavailable, swapLineVariant, planReorder, REORDER_SKIP,
  type VariantState, type ReorderVariant, type ReorderSkip,
} from '../src/cart-line';
import { MAX_CART_LINES, MAX_QUANTITY } from '../src/cart-sync';
import { PRODUCT_STATUS, isVisibleStatus } from '../src/product-publish';

const live: VariantState = {
  isActive: true, productStatus: 'ACTIVE', productDeleted: false, merchantStatus: 'APPROVED',
};

describe('담을 수 있는 옵션인가', () => {
  it('판매 중이면 담는다', () => {
    expect(variantUnavailable(live)).toBeNull();
  });

  it('자사 직매입 브랜드는 가맹점이 없어도 담는다', () => {
    expect(variantUnavailable({ ...live, merchantStatus: null })).toBeNull();
  });

  it('품절(SOLD_OUT 상태)인 상품도 "담을 수 없다" 는 아니다 — 재고는 따로 본다', () => {
    expect(variantUnavailable({ ...live, productStatus: 'SOLD_OUT' })).toBeNull();
  });

  it.each([
    ['행이 없다', null],
    ['상품이 지워졌다', { ...live, productDeleted: true }],
    ['작성 중이다', { ...live, productStatus: 'DRAFT' as const }],
  ])('%s — 없는 것', (_label, v) => {
    expect(variantUnavailable(v)).toBe('NOT_FOUND');
  });

  it.each([
    ['옵션 판매를 멈췄다', { ...live, isActive: false }],
    ['상품을 숨겼다', { ...live, productStatus: 'HIDDEN' as const }],
    /*
     * **검수 대기가 빠져 있었다.** 상태를 이름으로 적어 두어서(HIDDEN 하나), 가맹점이 고치려고
     * 상품을 검수 대기로 내려도 이미 담긴 줄은 그대로 팔렸다 — 매대에서 내려간 물건이 장바구니에서는
     * 팔리는 셈이고, 이쪽은 돈이 걸린 길이다.
     */
    ['검수를 기다린다', { ...live, productStatus: 'PENDING_REVIEW' as const }],
    ['가맹점이 정지됐다', { ...live, merchantStatus: 'SUSPENDED' }],
  ])('%s — 팔지 않는 것', (_label, v) => {
    /*
     * 가맹점 정지가 빠지기 쉽다. 상품 상태만 보면 정지 처분이 판매를 멈추지 못하고,
     * 옵션 바꾸기가 그 가게의 옵션으로 바꿔 담게 해 놓고 견적에서 막는다.
     */
    expect(variantUnavailable(v)).toBe('INACTIVE');
  });

  /**
   * **상태를 이름으로 적지 않는다.**
   *
   * 매대에 보이는 상태인지 하나로 묻는다 — 상태가 늘어도 여기가 따라 틀리지 않게. 작성 중(DRAFT)만
   * 예외로 앞에서 "없는 것" 으로 가른다: 한 번도 올라간 적 없는 물건이라 팔지 않는 것과 뜻이 다르다.
   */
  it('매대에 보이지 않는 상태는 전부 팔지 않는 것이다', () => {
    for (const status of PRODUCT_STATUS) {
      const result = variantUnavailable({ ...live, productStatus: status });
      expect(result === null, status).toBe(isVisibleStatus(status));
    }
  });
});

type Line = { variantId: string; quantity: number; selected: boolean; label: string };
const line = (variantId: string, quantity = 1, selected = true): Line =>
  ({ variantId, quantity, selected, label: variantId.toUpperCase() });

describe('옵션 바꾸기', () => {
  it('그 자리에서 바꾼다 — 맨 뒤로 가면 방금 바꾼 줄을 찾아야 한다', () => {
    const lines = [line('a'), line('l', 2), line('b')];

    const next = swapLineVariant(lines, 'l', { variantId: 'm', label: 'M' });

    expect(next.map((l) => l.variantId)).toEqual(['a', 'm', 'b']);
  });

  it('수량과 선택을 그대로 옮긴다', () => {
    const next = swapLineVariant([line('l', 3, false)], 'l', { variantId: 'm', label: 'M' });

    expect(next[0]).toEqual({ variantId: 'm', label: 'M', quantity: 3, selected: false, saved: false });
  });

  it('새 옵션의 값으로 줄을 다시 적는다', () => {
    const next = swapLineVariant([line('l')], 'l', { variantId: 'm', label: '오트 / M' });
    expect(next[0]!.label).toBe('오트 / M');
  });

  it('바꾸려는 옵션이 이미 담겨 있으면 한 줄로 합치고 수량을 더한다', () => {
    /*
     * 같은 옵션이 두 줄이면 저장(variantId 가 열쇠)에서 한 줄이 사라진다.
     * 로그인 병합은 큰 쪽을 고르지만 여기는 L 2개와 M 1개를 따로 원했던 사람이다.
     */
    const lines = [line('m', 1), line('a'), line('l', 2)];

    const next = swapLineVariant(lines, 'l', { variantId: 'm', label: 'M' });

    expect(next.map((l) => [l.variantId, l.quantity])).toEqual([['a', 1], ['m', 3]]);
  });

  it('합쳐도 상한을 넘지 않는다', () => {
    const next = swapLineVariant([line('m', 90), line('l', 20)], 'l', { variantId: 'm', label: 'M' });
    expect(next[0]!.quantity).toBe(MAX_QUANTITY);
  });

  /**
   * **보관함에서 바꿔도 보관함에 남는다.**
   *
   * 안 실으면 고친 줄이 말없이 장바구니로 돌아가 금액이 바뀐다 — 바꾸는 것은 "이 줄을 고치는"
   * 일이지 "지금 사겠다" 가 아니다.
   */
  it('보관 상태를 들고 간다', () => {
    const saved = { ...line('l', 2, false), saved: true };

    const next = swapLineVariant([saved], 'l', { variantId: 'm', label: 'M' });

    expect(next[0]).toMatchObject({ variantId: 'm', saved: true, selected: false });
  });

  it('합쳐질 때는 담긴 쪽이 이긴다 — 사려는 뜻이 한쪽에라도 있으면 그쪽을 따른다', () => {
    const lines = [line('m', 1, true), { ...line('l', 2, false), saved: true }];

    const next = swapLineVariant(lines, 'l', { variantId: 'm', label: 'M' });

    expect(next[0]).toMatchObject({ variantId: 'm', quantity: 3, saved: false, selected: true });
  });

  it('둘 다 보관함이면 보관함에 남고, 고름은 풀린 채다', () => {
    const lines = [
      { ...line('m', 1, false), saved: true },
      { ...line('l', 2, false), saved: true },
    ];

    const next = swapLineVariant(lines, 'l', { variantId: 'm', label: 'M' });

    expect(next[0]).toMatchObject({ variantId: 'm', quantity: 3, saved: true, selected: false });
  });

  it('둘 중 하나라도 골라 둔 것이면 고른 채로 둔다', () => {
    const next = swapLineVariant([line('m', 1, false), line('l', 1, true)], 'l', { variantId: 'm', label: 'M' });
    expect(next[0]!.selected).toBe(true);
  });

  it('없는 줄이나 같은 옵션이면 아무것도 바꾸지 않는다', () => {
    const lines = [line('l')];
    expect(swapLineVariant(lines, 'x', { variantId: 'm', label: 'M' })).toEqual(lines);
    expect(swapLineVariant(lines, 'l', { variantId: 'l', label: 'L' })).toEqual(lines);
  });

  it('받은 배열을 고치지 않는다', () => {
    const lines = [line('l')];
    swapLineVariant(lines, 'l', { variantId: 'm', label: 'M' });
    expect(lines[0]!.variantId).toBe('l');
  });
});

/** 한도가 없는 평범한 옵션 — 한도를 보는 검사만 그 칸을 덮어쓴다 */
const stocked = (
  stock: number,
  over: Partial<VariantState> & {
    productId?: string; maxPerOrder?: number | null; maxPerUser?: number | null; purchased?: number;
  } = {},
): ReorderVariant => ({
  ...live,
  productId: 'p-1',
  maxPerOrder: null,
  maxPerUser: null,
  purchased: 0,
  ...over,
  stock,
});

describe('다시 담기', () => {
  it('주문한 만큼 담는다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 2, canceled: false }],
      new Map([['a', stocked(10)]]),
      new Set(),
    );
    expect(plan).toEqual({ add: [{ variantId: 'a', quantity: 2, reduced: false }], skipped: [] });
  });

  it('재고만큼만 담고, 줄였다고 말한다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 3, canceled: false }],
      new Map([['a', stocked(2)]]),
      new Set(),
    );
    expect(plan.add).toEqual([{ variantId: 'a', quantity: 2, reduced: true }]);
  });

  it('하나가 품절이어도 나머지는 담는다 — 통째로 실패시키지 않는다', () => {
    const plan = planReorder(
      [
        { variantId: 'a', quantity: 1, canceled: false },
        { variantId: 'b', quantity: 1, canceled: false },
      ],
      new Map([['a', stocked(0)], ['b', stocked(5)]]),
      new Set(),
    );
    expect(plan.add.map((l) => l.variantId)).toEqual(['b']);
    expect(plan.skipped).toEqual([{ variantId: 'a', reason: 'SOLD_OUT' }]);
  });

  it('취소·반품한 줄은 담지 않는다 — 돌려보낸 것을 다시 담으면 뜻밖이다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 1, canceled: true }],
      new Map([['a', stocked(5)]]),
      new Set(),
    );
    expect(plan).toEqual({ add: [], skipped: [{ variantId: 'a', reason: 'CANCELED' }] });
  });

  it.each([
    ['상품이 사라졌다', null],
    ['판매를 멈췄다', stocked(5, { isActive: false })],
    ['가맹점이 정지됐다', stocked(5, { merchantStatus: 'SUSPENDED' })],
  ])('%s — 팔지 않는 것은 담지 않는다', (_label, v) => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 1, canceled: false }],
      new Map([['a', v]]),
      new Set(),
    );
    expect(plan.skipped).toEqual([{ variantId: 'a', reason: 'UNAVAILABLE' }]);
  });

  it('같은 옵션이 두 줄이면 합쳐서 본다', () => {
    const plan = planReorder(
      [
        { variantId: 'a', quantity: 1, canceled: false },
        { variantId: 'a', quantity: 2, canceled: false },
      ],
      new Map([['a', stocked(10)]]),
      new Set(),
    );
    expect(plan.add).toEqual([{ variantId: 'a', quantity: 3, reduced: false }]);
  });

  it('줄 수 상한을 넘기지 않는다 — 넘친 것은 까닭과 함께 돌려준다', () => {
    const full = new Set(Array.from({ length: MAX_CART_LINES - 1 }, (_, i) => `c${i}`));
    const plan = planReorder(
      [
        { variantId: 'a', quantity: 1, canceled: false },
        { variantId: 'b', quantity: 1, canceled: false },
      ],
      new Map([['a', stocked(5)], ['b', stocked(5)]]),
      full,
    );
    expect(plan.add.map((l) => l.variantId)).toEqual(['a']);
    expect(plan.skipped).toEqual([{ variantId: 'b', reason: 'CART_FULL' }]);
  });

  it('이미 담긴 옵션은 줄이 늘지 않으니 상한에 세지 않는다', () => {
    const full = new Set(Array.from({ length: MAX_CART_LINES }, (_, i) => (i === 0 ? 'a' : `c${i}`)));
    const plan = planReorder(
      [{ variantId: 'a', quantity: 1, canceled: false }],
      new Map([['a', stocked(5)]]),
      full,
    );
    expect(plan.add.map((l) => l.variantId)).toEqual(['a']);
  });
});

/**
 * **다시 담지 못한 까닭은 다섯뿐이다.**
 *
 * 다섯 값은 각각 검사가 있다(위). 빠진 것은 **값이 하나 늘었을 때 지는 검사**다 — 까닭을 하나
 * 더하면서 화면에 그 말을 붙이는 것을 잊으면, 손님은 담기지 않은 줄을 보고 까닭을 못 듣는다.
 * 그래서 까닭마다 "그것이 실제로 나오는 입력" 을 표로 세운다. 값이 늘면 표에 없어 검사가 먼저 진다.
 */
/**
 * **다시 담기는 그 상품을 이미 산 사람의 단추다.**
 *
 * 그러니 1인 누적 한도를 가장 먼저 만난다 — 지난 주문이 곧 그 한도를 채운 주문일 수 있다.
 * 담아 놓고 장바구니가 0 으로 깎는 대신, 품절과 같은 자리에서 까닭과 함께 뺀다. 깎는 규칙은
 * 장바구니와 **같은 것**을 쓴다(clampLineQuantity).
 */
describe('다시 담기와 구매 한도', () => {
  it('몫을 다 썼으면 담지 않고 까닭을 말한다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 2, canceled: false }],
      new Map([['a', stocked(50, { maxPerUser: 3, purchased: 3 })]]),
      new Set(),
    );

    expect(plan.add).toEqual([]);
    expect(plan.skipped).toEqual([{ variantId: 'a', reason: 'LIMIT_REACHED' }]);
  });

  it('남은 몫만큼만 담고 줄였다고 말한다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 3, canceled: false }],
      new Map([['a', stocked(50, { maxPerUser: 3, purchased: 2 })]]),
      new Set(),
    );

    expect(plan.add).toEqual([{ variantId: 'a', quantity: 1, reduced: true }]);
  });

  it('1회 한도도 본다 — 장바구니에서 또 깎이지 않게', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 3, canceled: false }],
      new Map([['a', stocked(50, { maxPerOrder: 2 })]]),
      new Set(),
    );

    expect(plan.add).toEqual([{ variantId: 'a', quantity: 2, reduced: true }]);
  });

  it('같은 상품의 옵션 둘이 한 몫을 나눠 갖는다', () => {
    const plan = planReorder(
      [
        { variantId: 'a', quantity: 2, canceled: false },
        { variantId: 'b', quantity: 2, canceled: false },
      ],
      new Map([
        ['a', stocked(50, { maxPerUser: 3 })],
        ['b', stocked(50, { maxPerUser: 3 })],
      ]),
      new Set(),
    );

    expect(plan.add.reduce((sum, l) => sum + l.quantity, 0), '둘이 각자 한도만큼 담겼다').toBe(3);
  });

  it('품절이 한도보다 먼저다 — 매대에 없는 것이 먼저 할 말이다', () => {
    const plan = planReorder(
      [{ variantId: 'a', quantity: 1, canceled: false }],
      new Map([['a', stocked(0, { maxPerUser: 1, purchased: 1 })]]),
      new Set(),
    );

    expect(plan.skipped[0]?.reason).toBe('SOLD_OUT');
  });
});

describe('다시 담지 못한 까닭 — 다섯뿐이다', () => {
  /** 까닭 → 그 까닭이 나오는 가장 작은 입력 */
  const CAUSE: Readonly<Record<ReorderSkip, () => ReturnType<typeof planReorder>>> = {
    CANCELED: () =>
      planReorder([{ variantId: 'a', quantity: 1, canceled: true }], new Map([['a', stocked(5)]]), new Set()),
    UNAVAILABLE: () =>
      planReorder(
        [{ variantId: 'a', quantity: 1, canceled: false }],
        new Map([['a', stocked(5, { productStatus: 'DRAFT' })]]),
        new Set(),
      ),
    SOLD_OUT: () =>
      planReorder([{ variantId: 'a', quantity: 1, canceled: false }], new Map([['a', stocked(0)]]), new Set()),
    CART_FULL: () =>
      planReorder(
        [{ variantId: 'z', quantity: 1, canceled: false }],
        new Map([['z', stocked(5)]]),
        new Set(Array.from({ length: MAX_CART_LINES }, (_, i) => `c-${i}`)),
      ),
    LIMIT_REACHED: () =>
      planReorder(
        [{ variantId: 'a', quantity: 1, canceled: false }],
        new Map([['a', stocked(5, { maxPerUser: 2, purchased: 2 })]]),
        new Set(),
      ),
  };

  it.each([...REORDER_SKIP])('%s 는 planReorder 가 실제로 내놓는 까닭이다', (reason) => {
    const plan = CAUSE[reason]();

    expect(plan.skipped.map((s) => s.reason), reason).toContain(reason);
  });

  it('표의 열쇠가 REORDER_SKIP 과 같은 집합이다', () => {
    expect(Object.keys(CAUSE).toSorted()).toEqual([...REORDER_SKIP].toSorted());
  });

  /** 담지 못했으면 반드시 까닭이 남는다 — 조용히 빠지면 손님은 줄이 사라진 줄 안다 */
  it('담기지 않은 줄에는 늘 까닭이 붙는다', () => {
    const plan = planReorder(
      [
        { variantId: 'a', quantity: 1, canceled: true },
        { variantId: 'b', quantity: 1, canceled: false },
        { variantId: 'c', quantity: 1, canceled: false },
      ],
      new Map([['b', stocked(0)], ['c', stocked(3)]]),
      new Set(),
    );

    const accounted = plan.add.length + plan.skipped.length;
    expect(accounted).toBe(3);
  });
});
