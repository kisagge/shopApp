import { describe, it, expect } from 'vitest';
import {
  activeLines, hasRoomForLine, mergeCartLines, sameCart, savedLines, setLineSaved,
  MAX_CART_LINES, MAX_QUANTITY, type CartLineState,
} from '../src/cart-sync';

/** 줄 하나. 병합은 보관 상태도 들고 가므로 기대값에도 그 칸이 있다 */
const line = (variantId: string, quantity = 1, selected = true, saved = false): CartLineState =>
  ({ variantId, quantity, selected, saved });

describe('병합 — 수량', () => {
  it('한쪽에만 있으면 그대로 가져온다', () => {
    expect(mergeCartLines([line('a', 2)], [line('b', 3)]))
      .toEqual([line('b', 3), line('a', 2)]);
  });

  it('양쪽에 있으면 큰 쪽을 쓴다 — 더하지 않는다', () => {
    // 폰에서 2개, 노트북에서 1개 담았다면 원하는 건 3개가 아니라 2개다.
    // 더하면 로그인할 때마다 수량이 불어난다.
    expect(mergeCartLines([line('a', 1)], [line('a', 2)])).toEqual([line('a', 2)]);
    expect(mergeCartLines([line('a', 5)], [line('a', 2)])).toEqual([line('a', 5)]);
  });

  it('여러 번 병합해도 수량이 늘지 않는다', () => {
    let cart = [line('a', 2)];
    for (let i = 0; i < 5; i += 1) cart = mergeCartLines([line('a', 2)], cart);
    expect(cart).toEqual([line('a', 2)]);
  });

  it('상한을 넘지 않는다', () => {
    expect(mergeCartLines([line('a', 999)], [])[0]?.quantity).toBe(MAX_QUANTITY);
  });

  it('0이나 음수는 1로 올린다', () => {
    expect(mergeCartLines([line('a', 0)], [])[0]?.quantity).toBe(1);
    expect(mergeCartLines([line('a', -3)], [])[0]?.quantity).toBe(1);
  });

  it('소수는 버린다', () => {
    expect(mergeCartLines([line('a', 2.9)], [])[0]?.quantity).toBe(2);
  });
});

describe('병합 — 선택 상태', () => {
  it('로컬을 따른다 — 방금 한 행동이 더 최근의 의사다', () => {
    expect(mergeCartLines([line('a', 1, false)], [line('a', 1, true)])[0]?.selected).toBe(false);
    expect(mergeCartLines([line('a', 1, true)], [line('a', 1, false)])[0]?.selected).toBe(true);
  });

  it('로컬에 없으면 서버 것을 그대로 둔다', () => {
    expect(mergeCartLines([], [line('a', 1, false)])[0]?.selected).toBe(false);
  });
});

describe('병합 — 줄 수 상한', () => {
  it('넘치면 서버에 있던 것부터 남긴다', () => {
    // 로컬은 방금 담은 것이라 다시 담기 쉽지만,
    // 서버 것은 다른 기기에서 담아 둔 것이라 되찾기 어렵다.
    const server = Array.from({ length: MAX_CART_LINES }, (_, i) => line(`s${i}`));
    const local = [line('local-1'), line('local-2')];
    const merged = mergeCartLines(local, server);
    expect(merged).toHaveLength(MAX_CART_LINES);
    expect(merged.every((l) => l.variantId.startsWith('s'))).toBe(true);
  });

  it('상한 안이면 둘 다 살린다', () => {
    expect(mergeCartLines([line('a')], [line('b')])).toHaveLength(2);
  });
});

describe('빈 장바구니', () => {
  it('둘 다 비면 빈 결과', () => {
    expect(mergeCartLines([], [])).toEqual([]);
  });

  it('로컬만 비면 서버 것이 그대로 남는다', () => {
    // 로그인만 했는데 다른 기기의 장바구니가 비워지면 안 된다
    expect(mergeCartLines([], [line('a', 3)])).toEqual([line('a', 3)]);
  });
});

describe('같은 장바구니 판정', () => {
  it('순서가 달라도 같으면 같다', () => {
    expect(sameCart([line('a'), line('b')], [line('b'), line('a')])).toBe(true);
  });

  it('수량이 다르면 다르다', () => {
    expect(sameCart([line('a', 1)], [line('a', 2)])).toBe(false);
  });

  it('선택 상태가 다르면 다르다', () => {
    expect(sameCart([line('a', 1, true)], [line('a', 1, false)])).toBe(false);
  });

  it('개수가 다르면 다르다', () => {
    expect(sameCart([line('a')], [line('a'), line('b')])).toBe(false);
  });
});

/**
 * **나중에 살 것.** 지우기와 담아 두기 사이가 없었다 — 지금 안 살 물건을 두고 지우거나, 금액에
 * 섞인 채 두거나 뿐이었다.
 *
 * 보관함의 줄은 견적에 들어가지 않으므로 **고름과 함께** 다룬다.
 */
describe('나중에 살 것', () => {
  it('옮기면 고름이 풀린다 — 안 살 것을 계산에 넣지 않는다', () => {
    expect(setLineSaved([line('a', 2, true)], 'a', true))
      .toEqual([{ variantId: 'a', quantity: 2, selected: false, saved: true }]);
  });

  it('되돌리면 다시 고른다 — 한 걸음을 더 밟게 하지 않는다', () => {
    expect(setLineSaved([line('a', 2, false, true)], 'a', false))
      .toEqual([{ variantId: 'a', quantity: 2, selected: true, saved: false }]);
  });

  it('남의 줄은 건드리지 않는다', () => {
    const before = [line('a'), line('b')];
    const after = setLineSaved(before, 'a', true);

    expect(after[1]).toEqual(line('b'));
    expect(before[0]!.saved, '받은 배열을 고쳤다').toBe(false);
  });

  it('견적이 보는 것은 담은 줄뿐이다', () => {
    const lines = [line('a'), line('b', 1, false, true)];

    expect(activeLines(lines).map((l) => l.variantId)).toEqual(['a']);
    expect(savedLines(lines).map((l) => l.variantId)).toEqual(['b']);
  });

  it('옛 장바구니(칸이 없는 줄)는 담은 것으로 본다', () => {
    const old = [{ variantId: 'a', quantity: 1, selected: true }];

    expect(activeLines(old)).toHaveLength(1);
    expect(savedLines(old)).toHaveLength(0);
  });

  it('병합은 로컬의 보관 상태를 따른다 — 방금 한 행동이 더 최근의 의사다', () => {
    const merged = mergeCartLines([line('a', 1, true, false)], [line('a', 1, true, true)]);

    expect(merged[0]?.saved, '다른 기기의 보관함이 여기서 꺼낸 것을 되돌린다').toBe(false);
  });

  it('같은 내용인지 볼 때 보관 상태도 본다 — 안 그러면 옮긴 것이 저장되지 않는다', () => {
    /*
     * **한 가지만 다르게 둔다.** 고름까지 함께 바꾸면, 보관 비교를 떼어 내도 고름 차이가 대신
     * 잡아 준다 — 그러면 이 검사는 보관 상태를 본 적이 없는 셈이다(돌연변이가 그 자리를 짚었다).
     */
    expect(sameCart([line('a', 1, false, false)], [line('a', 1, false, true)])).toBe(false);
  });
});

/**
 * **담을 자리가 남았는가 — 보관함 줄도 같은 수를 쓴다.**
 *
 * 담는 쪽에는 상한이 아예 없었다. 50줄을 넘기면 견적도 저장도 창구에서 거절되는데, 저장 실패는
 * 조용히 넘어가므로 장바구니가 **이 브라우저에만** 남고 서버와 갈라진다 — 다른 기기에서 열면 없다.
 */
describe('담을 자리', () => {
  const lines = (n: number, saved = false): CartLineState[] =>
    Array.from({ length: n }, (_, i) => ({ variantId: `v-${i}`, quantity: 1, selected: true, saved }));

  it('비어 있으면 담는다', () => {
    expect(hasRoomForLine([], 'v-new')).toBe(true);
  });

  it('가득 차면 새 줄은 못 담는다', () => {
    expect(hasRoomForLine(lines(MAX_CART_LINES), 'v-new')).toBe(false);
  });

  it('가득 차도 이미 있는 줄은 담는다 — 자리를 더 쓰지 않고 수량만 오른다', () => {
    expect(hasRoomForLine(lines(MAX_CART_LINES), 'v-3')).toBe(true);
  });

  it('보관함에 둔 것도 그 수에 든다 — 쌓아 두면 담을 자리가 준다', () => {
    expect(
      hasRoomForLine(lines(MAX_CART_LINES, true), 'v-new'),
      '보관함만 따로 세면 창구가 거절하는 줄을 담게 된다',
    ).toBe(false);
  });

  /**
   * **넘치면 보관함 줄부터 버린다.**
   *
   * 둘은 급한 정도가 다르다 — 담은 줄은 지금 사려는 것이고 보관함은 "언젠가" 다. 자리 순서대로
   * 자르면 보관함에 쌓아 둔 것이 지금 사려던 줄을 밀어낸다.
   */
  it('병합이 넘칠 때 담은 줄이 보관함 줄보다 먼저 남는다', () => {
    const server: CartLineState[] = [
      ...Array.from({ length: MAX_CART_LINES }, (_, i) => ({
        variantId: `s-${i}`, quantity: 1, selected: false, saved: true,
      })),
    ];
    const local: CartLineState[] = [{ variantId: 'l-1', quantity: 1, selected: true }];

    const merged = mergeCartLines(local, server);

    expect(merged).toHaveLength(MAX_CART_LINES);
    expect(
      merged.map((l) => l.variantId),
      '지금 사려던 줄이 보관함에 밀려났다',
    ).toContain('l-1');
  });
});
