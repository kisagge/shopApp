import { describe, it, expect } from 'vitest';
import { won } from '@shop/core';
import { listSelect, toListItem } from '~/lib/queries/catalog/shelf';

/**
 * 매대 카드가 받는 모양.
 *
 * **값과 말은 다른 판정이다.** 창이 열려 있으면 값은 할인가지만, "기간 한정" 이라고 말하려면
 * 끝이 정해져 있어야 한다 — 끝이 없는 할인은 언제까지인지 말할 수 없다. 상세와 목록이 같은
 * 판정을 쓰도록 규칙은 코어에 한 줄로 있다(`isLimitedTimeSale`).
 *
 * 상세 쪽 검사(`product-detail-shape`)만으로는 이 자리가 안 재어진다 — 거기서는 질의가 끝
 * 시각을 한 번 더 보기 때문에(날짜로 바꾸려면 null 이 아니어야 한다) 코어의 끝 검사가 가려진다.
 */
const NOW = new Date('2026-12-22T12:00:00+09:00').getTime();
const START = new Date('2026-12-20T00:00:00+09:00');
const END = new Date('2026-12-25T00:00:00+09:00');

const row = (over: Record<string, unknown> = {}) => ({
  id: 'p-1', slug: 'wide-pants', name: '와이드 팬츠',
  brand: { name: 'MOOR' }, category: { slug: 'pants-wide' },
  listPrice: 89_000, salePrice: 71_000,
  saleStartsAt: null, saleEndsAt: null,
  maxPerOrder: null, maxPerUser: null,
  ratingSum: 0, reviewCount: 0, publishedAt: null,
  images: [], variants: [{ stock: 5 }],
  ...over,
});

describe('매대 카드의 기간 한정', () => {
  it('열려 있고 끝이 정해지면 기간 한정이다', () => {
    const item = toListItem(row({ saleStartsAt: START, saleEndsAt: END }), NOW);

    expect(item.limitedTime).toBe(true);
    expect(item.price).toBe(won(71_000));
  });

  it('끝이 없으면 값은 할인가지만 기간 한정은 아니다', () => {
    const item = toListItem(row({ saleStartsAt: START, saleEndsAt: null }), NOW);

    expect(item.price, '할인은 걸려 있다').toBe(won(71_000));
    expect(item.limitedTime, '언제까지인지 말할 수 없는데 기간 한정이라고 한다').toBe(false);
  });

  it('아직 시작 안 했으면 값도 정가고 말도 안 한다', () => {
    const later = new Date('2026-12-24T00:00:00+09:00');
    const item = toListItem(row({ saleStartsAt: later, saleEndsAt: END }), NOW);

    expect(item.price).toBe(won(89_000));
    expect(item.limitedTime).toBe(false);
  });

  it('끝난 세일도 마찬가지다', () => {
    const item = toListItem(
      row({ saleStartsAt: START, saleEndsAt: new Date('2026-12-21T00:00:00+09:00') }),
      NOW,
    );

    expect(item.price).toBe(won(89_000));
    expect(item.limitedTime).toBe(false);
  });

  it('창 없는 보통 할인은 기간 한정이 아니다', () => {
    const item = toListItem(row(), NOW);

    expect(item.price).toBe(won(71_000));
    expect(item.limitedTime).toBe(false);
  });

  /**
   * **캐시를 지나온 값은 글자다.** 목록 읽기도 `unstable_cache` 를 지난다 — 첫 호출엔 `Date`,
   * 캐시 적중부터는 ISO 글자다.
   */
  it('글자로 온 창도 같게 본다', () => {
    const item = toListItem(
      row({ saleStartsAt: START.toISOString(), saleEndsAt: END.toISOString() }),
      NOW,
    );

    expect(item.limitedTime).toBe(true);
    expect(item.price).toBe(won(71_000));
  });
});

/**
 * **매대에서 바로 보인다.** 한도가 걸린 물건을 담아 보고서야 아는 것은 늦다 — 기간 한정과 같은
 * 자리에서 말한다.
 *
 * **수는 말하지 않는다.** 카드는 "마음껏 살 수 있는 물건이 아니다" 까지고, 몇 개까지인지는
 * 상세가 말한다 — 1회·1인 둘을 한 줄에 담을 수도 없다.
 */
describe('매대 카드의 수량 한정', () => {
  it.each([
    ['1회 한도만 걸려도', { maxPerOrder: 2, maxPerUser: null }],
    ['1인 누적만 걸려도', { maxPerOrder: null, maxPerUser: 3 }],
    ['둘 다 걸려도', { maxPerOrder: 2, maxPerUser: 3 }],
  ])('%s 수량 한정이다', (_name, limits) => {
    expect(toListItem(row(limits), NOW).limitedQuantity).toBe(true);
  });

  it('한도가 없으면 아무 말도 하지 않는다', () => {
    expect(toListItem(row(), NOW).limitedQuantity).toBe(false);
  });

  it('기간 한정과 함께 설 수 있다 — 한정 수량 타임세일이 그런 물건이다', () => {
    const item = toListItem(row({ saleStartsAt: START, saleEndsAt: END, maxPerUser: 1 }), NOW);

    expect(item.limitedTime).toBe(true);
    expect(item.limitedQuantity).toBe(true);
  });
});

/**
 * **읽지 않은 칸은 null 로 온다.** 매대 줄의 판정은 전부 `toListItem` 이 하는데, 그 판정이 보는
 * 칸이 select 에 없으면 모든 줄이 조용히 "없음" 이 된다 — 세일 창도 한도도 같은 모양이다.
 *
 * 흉내는 select 를 무시하니 줄 검사로는 못 잡는다. 적어 둔 칸을 직접 센다.
 */
describe('매대가 읽어 오는 칸', () => {
  it.each([
    ['세일 창(시작)', 'saleStartsAt'],
    ['세일 창(끝)', 'saleEndsAt'],
    ['1회 한도', 'maxPerOrder'],
    ['1인 누적 한도', 'maxPerUser'],
    ['등록 시각 — NEW 가 이것을 본다', 'publishedAt'],
  ] as const)('%s 을 읽는다', (_name, column) => {
    expect(listSelect[column], '안 읽으면 모든 줄이 그 말을 못 한다').toBe(true);
  });
});
