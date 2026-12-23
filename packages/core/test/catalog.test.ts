import { describe, it, expect } from 'vitest';
import {
  MAX_SEARCH_WORDS, MIN_SEARCH_LENGTH, PRICE_BUCKET, PRICE_BUCKET_IDS, PRODUCT_SORT, emptyResultReason, isLimitedTimeSale, isPriceBucketId, isProductSort, normalizePriceRange, normalizeSearchTerm, resolvePriceRange, saleIsOn, saleStateOf, searchTextFor, searchWords, sellingPriceOf, shouldNoticeSaleEnd, shouldNoticePriceDrop, priceDropPercent, PRICE_DROP_PERCENT,
  type SalePricing,
} from '../src/catalog';

describe('검색어 정규화', () => {
  it('앞뒤 공백을 자른다', () => {
    expect(normalizeSearchTerm('  울 코트  ')).toBe('울 코트');
  });

  it('가운데 연속 공백을 하나로 줄인다', () => {
    expect(normalizeSearchTerm('울    코트')).toBe('울 코트');
  });

  /*
   * 예전에는 한 글자를 전부 거절했다. 근거는 "카탈로그 전체가 걸린다" 였는데
   * **그건 라틴 문자 이야기였다.** 한글은 한 글자가 낱말이라, 운영에서
   * "울" 을 찾으면 상품 서른넷 중 여덟이 걸려야 하는데 0건이 나갔다.
   */
  it('한글 한 글자는 낱말이라 받는다', () => {
    expect(normalizeSearchTerm('울')).toBe('울');
    expect(normalizeSearchTerm(' 코 ')).toBe('코');
  });

  it('한자와 가나도 한 글자로 뜻이 선다', () => {
    expect(normalizeSearchTerm('麻')).toBe('麻');
    expect(normalizeSearchTerm('綿')).toBe('綿');
  });

  it('라틴 한 글자는 여전히 받지 않는다 — 거의 모든 것에 걸린다', () => {
    expect(normalizeSearchTerm('a')).toBeNull();
    expect(normalizeSearchTerm('7')).toBeNull();
  });

  it('낱자는 받지 않는다 — 조합 중이라는 뜻이지 낱말이 아니다', () => {
    /*
     * 한글 자판에서 "코" 를 치는 도중에 ㅋ 가 지나간다. 받으면 글자를 치는
     * 동안 뜻 없는 검색이 계속 나간다.
     */
    expect(normalizeSearchTerm('ㅋ')).toBeNull();
    expect(normalizeSearchTerm('ㅏ')).toBeNull();
  });

  it('빈 값은 받지 않는다', () => {
    expect(normalizeSearchTerm('')).toBeNull();
    expect(normalizeSearchTerm('   ')).toBeNull();
  });

  it(`${MIN_SEARCH_LENGTH}글자부터 받는다`, () => {
    expect(normalizeSearchTerm('코트')).toBe('코트');
  });

  it('공백만 있으면 null', () => {
    expect(normalizeSearchTerm('     ')).toBeNull();
  });

  it('지나치게 긴 입력은 잘라 낸다', () => {
    expect(normalizeSearchTerm('가'.repeat(200))).toHaveLength(60);
  });
});

describe('가격 범위', () => {
  it('둘 다 없으면 null 둘', () => {
    expect(normalizePriceRange({})).toEqual({ min: null, max: null });
  });

  it('뒤집힌 범위는 거절하지 않고 바로잡는다', () => {
    // 슬라이더나 두 칸 입력에서 흔히 나오는 상태다.
    // 막으면 사용자는 왜 결과가 없는지 알 수 없다.
    expect(normalizePriceRange({ min: 100_000, max: 50_000 }))
      .toEqual({ min: 50_000, max: 100_000 });
  });

  it('음수는 없는 것으로 본다', () => {
    expect(normalizePriceRange({ min: -1, max: 50_000 }))
      .toEqual({ min: null, max: 50_000 });
  });

  it('소수점은 버린다 — 원화에 소수는 없다', () => {
    expect(normalizePriceRange({ min: 1000.9 }).min).toBe(1000);
  });

  it('한쪽만 있어도 된다', () => {
    expect(normalizePriceRange({ min: 50_000 })).toEqual({ min: 50_000, max: null });
    expect(normalizePriceRange({ max: 50_000 })).toEqual({ min: null, max: 50_000 });
  });

  it('같은 값이면 그대로 둔다', () => {
    expect(normalizePriceRange({ min: 5000, max: 5000 })).toEqual({ min: 5000, max: 5000 });
  });
});

describe('정렬 값', () => {
  it('정의된 것만 받는다', () => {
    for (const s of PRODUCT_SORT) expect(isProductSort(s)).toBe(true);
    expect(isProductSort('random')).toBe(false);
  });

  it('평점순은 저장된 평균(ratingScore)으로 정렬한다', () => {
    // 평균은 파생값이라 DB 가 정렬할 수 없다. 리뷰가 그 값을 갱신한다.
    expect(isProductSort('rating')).toBe(true);
  });
});

describe('빈 결과 안내', () => {
  it('검색어보다 필터를 먼저 짚는다', () => {
    // "결과 없음" 만 보여 주면 검색어를 의심하지만 실제로는 필터가 원인일 때가 많다
    expect(emptyResultReason({ hasQuery: true, hasPriceRange: true, hasCategory: false })).toBe(
      'widen_price',
    );
  });

  it('둘 다 걸었으면 둘 다 짚는다', () => {
    expect(emptyResultReason({ hasQuery: false, hasPriceRange: true, hasCategory: true })).toBe(
      'widen_both',
    );
  });

  it('필터가 카테고리뿐일 수도 있다', () => {
    expect(emptyResultReason({ hasQuery: false, hasPriceRange: false, hasCategory: true })).toBe(
      'widen_category',
    );
  });

  it('검색어뿐이면 검색어를 의심하라고 한다', () => {
    expect(emptyResultReason({ hasQuery: true, hasPriceRange: false, hasCategory: false })).toBe(
      'other_term',
    );
  });

  it('아무 조건도 없으면 상품이 없는 것이다', () => {
    expect(emptyResultReason({ hasQuery: false, hasPriceRange: false, hasCategory: false })).toBe(
      'no_products',
    );
  });

  /*
   * 브랜드 칩 하나로 결과가 비었는데 "다른 검색어를 써 보라" 고 했다 — 사람은 멀쩡한 검색어를 바꿨다.
   */
  it('색상·사이즈·브랜드를 골랐으면 그것부터 풀라고 한다', () => {
    expect(emptyResultReason({ hasQuery: true, hasPriceRange: false, hasCategory: false, hasFilters: true }))
      .toBe('widen_filters');
    expect(emptyResultReason({ hasQuery: false, hasPriceRange: false, hasCategory: true, hasFilters: true }))
      .toBe('widen_filters');
  });

  it('고른 조건과 가격 범위가 함께 있으면 둘 다 넓히라고 한다', () => {
    expect(emptyResultReason({ hasQuery: true, hasPriceRange: true, hasCategory: false, hasFilters: true }))
      .toBe('widen_price_filters');
  });

  it('고른 조건이 없으면 예전과 같다', () => {
    expect(emptyResultReason({ hasQuery: true, hasPriceRange: false, hasCategory: false, hasFilters: false }))
      .toBe('other_term');
  });
});


describe('파는 가격', () => {
  /** 창이 없는 할인 — 예약 없이 바로 거는 평소 모양 */
  const NOW = new Date('2026-12-12T03:00:00Z');

  /**
   * **창은 선택이 아니라 필수다 — 그 약속을 여기서 못 박는다.**
   *
   * 선택으로 두었더니 창을 안 싣고 넘기는 자리가 생겼고, 그때 이 규칙은 "창 없음" 으로 읽어
   * **예약 세일과 끝난 세일을 전부 할인가로** 셈했다(운영 목록이 실제로 그 모양이었다). 칸을
   * 이름으로 읽는 자리는 타입이 잡아 주지만 **통째로 펼쳐 넘기는 자리**는 조용히 빠진다.
   *
   * 아래 `@ts-expect-error` 는 **창을 다시 선택으로 돌리는 순간 타입 검사가 진다** — 오류가
   * 사라지면 그 줄이 "기대한 오류가 없다" 로 터지기 때문이다. 검사를 돌리는 것이 아니라
   * 컴파일이 지키는 약속이라, 여기서 부르는 값은 쓰지 않는다.
   */
  it('창을 안 적으면 컴파일되지 않는다', () => {
    // @ts-expect-error 창은 필수다 — 없으면 "지금부터 끝없이" 로 읽혀 예약 세일이 늘 걸린다
    const pricing: SalePricing = { listPrice: 413_000, salePrice: 289_000 };
    expect(pricing.listPrice).toBe(413_000);
  });

  it('할인가가 있으면 그것이 파는 가격이다', () => {
    expect(sellingPriceOf({ listPrice: 413_000, salePrice: 289_000, saleStartsAt: null, saleEndsAt: null }, NOW)).toBe(289_000);
  });

  it('할인가가 없으면 정가로 판다', () => {
    // null 을 0 으로 접으면 그 상품은 가격 필터에서 통째로 사라진다.
    expect(sellingPriceOf({ listPrice: 198_000, salePrice: null, saleStartsAt: null, saleEndsAt: null }, NOW)).toBe(198_000);
  });

  it('무료 상품이라도 0 을 정가로 되돌리지 않는다', () => {
    // ?? 가 아니라 || 를 쓰면 0원이 정가로 뒤집힌다.
    expect(sellingPriceOf({ listPrice: 10_000, salePrice: 0, saleStartsAt: null, saleEndsAt: null }, NOW)).toBe(0);
  });
});

/**
 * **예약 할인(타임세일).**
 *
 * 파는 가격이 쓰기 없이도 **시간이 지나면** 바뀌는 첫 자리다. 그래서 규칙을 한 함수에 두고
 * 시계를 부르는 쪽이 넘긴다 — 창을 보는 함수와 안 보는 함수가 둘 다 있으면 누군가 안 보는
 * 쪽을 고른다.
 */
describe('세일 창', () => {
  const START = new Date('2026-12-20T00:00:00+09:00');
  const END = new Date('2026-12-25T00:00:00+09:00');
  const sale = { listPrice: 100_000, salePrice: 70_000, saleStartsAt: START, saleEndsAt: END };

  it('창 안에서는 할인가다', () => {
    expect(sellingPriceOf(sale, new Date('2026-12-22T12:00:00+09:00'))).toBe(70_000);
  });

  it('시작 전에는 정가다 — 예약은 미리 적어 두는 것이다', () => {
    expect(sellingPriceOf(sale, new Date('2026-12-19T23:59:59+09:00'))).toBe(100_000);
  });

  it('시작 그 순간부터 할인가다', () => {
    expect(sellingPriceOf(sale, START)).toBe(70_000);
  });

  /*
   * **끝 시각은 포함하지 않는다(`[시작, 끝)`).** 두 세일을 잇대어 예약할 때 앞의 끝과 뒤의
   * 시작이 같은 시각이어야 겹치지 않고, "언제부터 정가인가" 가 한 시각으로 정해져야 환불·재주문
   * 금액을 설명할 수 있다. 화면에는 "24일 23:59 까지" 로 쓰고 저장하는 값은 25일 00:00 이다.
   */
  it('끝 그 순간부터 정가다', () => {
    expect(sellingPriceOf(sale, END)).toBe(100_000);
    expect(sellingPriceOf(sale, new Date(END.getTime() - 1))).toBe(70_000);
  });

  it('시작만 있으면 그때부터 끝없이 할인이다', () => {
    const open = { listPrice: 100_000, salePrice: 70_000, saleStartsAt: START, saleEndsAt: null };
    expect(sellingPriceOf(open, new Date('2030-01-01T00:00:00Z'))).toBe(70_000);
  });

  it('끝만 있으면 그때까지 할인이다 — 이미 걸려 있는 할인에 종료만 예약한 모양', () => {
    const until = { listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: END };
    expect(sellingPriceOf(until, new Date('2026-01-01T00:00:00Z'))).toBe(70_000);
    expect(sellingPriceOf(until, END)).toBe(100_000);
  });

  it('값 없는 창은 창이 아니다 — 할인가가 없으면 정가다', () => {
    const empty = { listPrice: 100_000, salePrice: null, saleStartsAt: START, saleEndsAt: END };
    expect(saleIsOn(empty, new Date('2026-12-22T12:00:00+09:00'))).toBe(false);
    expect(sellingPriceOf(empty, new Date('2026-12-22T12:00:00+09:00'))).toBe(100_000);
  });

  /**
   * **캐시를 지나온 값은 글자다.**
   *
   * 상세·목록 읽기는 `unstable_cache` 를 지나는데 그 캐시는 값을 JSON 으로 저장한다 — 첫
   * 호출에서는 `Date` 가 오고 **캐시 적중부터는 ISO 글자**가 온다. 처음에 `.getTime()` 만
   * 불렀더니 창이 걸린 상품의 화면이 통째로 넘어가는 자리였다(저장소는 이 함정을 이미 아는데
   * — `shelf.ts` 의 `epochOf` 와 `test/stubs/next-cache` 가 같은 이야기를 적어 두었다).
   */
  it('글자로 온 시각도 같게 본다 — 캐시를 지나면 그렇게 온다', () => {
    const asText = {
      listPrice: 100_000,
      salePrice: 70_000,
      saleStartsAt: START.toISOString(),
      saleEndsAt: END.toISOString(),
    };
    expect(sellingPriceOf(asText, new Date('2026-12-22T12:00:00+09:00'))).toBe(70_000);
    expect(sellingPriceOf(asText, new Date('2026-12-19T00:00:00+09:00'))).toBe(100_000);
    expect(sellingPriceOf(asText, END)).toBe(100_000);
  });

  /**
   * **"기간 한정" 이라고 말할 수 있는 때.**
   *
   * 파는 값이 할인가인 것과 "기간 한정" 이라고 말하는 것은 다르다 — 끝이 없는 할인은 값은
   * 깎여 있어도 언제까지인지 말할 수 없다. 상세와 목록이 같은 판정을 해야 해서 코어에 둔다.
   */
  it('열려 있고 끝이 정해져야 기간 한정이다', () => {
    const inWindow = new Date('2026-12-22T12:00:00+09:00');
    expect(isLimitedTimeSale(sale, inWindow)).toBe(true);
    // 끝이 없으면 값은 할인가지만 기간 한정은 아니다
    const open = { ...sale, saleEndsAt: null };
    expect(sellingPriceOf(open, inWindow)).toBe(70_000);
    expect(isLimitedTimeSale(open, inWindow)).toBe(false);
    // 시작 전·끝난 뒤도 아니다
    expect(isLimitedTimeSale(sale, new Date('2026-12-19T00:00:00+09:00'))).toBe(false);
    expect(isLimitedTimeSale(sale, END)).toBe(false);
    // 창 없는 보통 할인도 아니다
    expect(isLimitedTimeSale({ listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: null }, inWindow)).toBe(false);
  });

  /**
   * **운영진이 보는 네 자리.**
   *
   * 끝난 창이 남아 있는 것이 이 기능의 실제 위험이다 — 아무도 안 지우면 다음에 할인가를 고칠 때
   * 왜 할인이 안 걸리는지 모른다. 목록이 그것을 말해 주려면 상태를 한 낱말로 셀 수 있어야 한다.
   */
  it('창이 없으면 상태도 없다 — 상시 할인은 예약이 아니다', () => {
    expect(saleStateOf({ listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: null }, new Date())).toBe('none');
    expect(saleStateOf({ listPrice: 100_000, salePrice: null, saleStartsAt: null, saleEndsAt: null }, new Date())).toBe('none');
  });

  it('창이 있으면 지금 자리를 말한다', () => {
    expect(saleStateOf(sale, new Date('2026-12-19T00:00:00+09:00'))).toBe('scheduled');
    expect(saleStateOf(sale, new Date('2026-12-22T12:00:00+09:00'))).toBe('live');
    expect(saleStateOf(sale, END)).toBe('ended');
  });

  it('값 없는 창은 열리지 않는다 — 예약했다가 할인가를 지운 자리', () => {
    const empty = { ...sale, salePrice: null };
    expect(saleStateOf(empty, new Date('2026-12-22T12:00:00+09:00'))).toBe('scheduled');
    expect(saleStateOf(empty, END)).toBe('ended');
  });

  it('끝만 지난 창도 끝난 것이다 — 시작을 안 적어 두었어도', () => {
    const until = { listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: END };
    expect(saleStateOf(until, END)).toBe('ended');
  });

  /**
   * **찜한 상품의 세일이 곧 끝난다 — 알릴 때인가.**
   *
   * 배치의 질의가 끝 시각을 범위로 한 번 자르지만, 그 선별은 **거친 것**이다(시작 시각도
   * 할인가도 안 본다). 판정은 여기가 하고, 질의가 느슨해지는 날에도 이 줄이 받는다.
   */
  describe('세일 종료 알림', () => {
    const NOW = new Date('2026-12-24T12:00:00+09:00');
    const soon = { ...sale, saleStartsAt: START, saleEndsAt: new Date('2026-12-25T00:00:00+09:00') };

    it('하루 안에 끝나면 알린다', () => {
      expect(shouldNoticeSaleEnd(soon, NOW)).toBe(true);
    });

    it('하루보다 멀면 아직 아니다 — 일주일 전에 알리면 그날 잊는다', () => {
      const far = { ...sale, saleStartsAt: START, saleEndsAt: new Date('2026-12-27T00:00:00+09:00') };
      expect(shouldNoticeSaleEnd(far, NOW)).toBe(false);
    });

    it('아직 시작 안 한 세일은 알리지 않는다 — 끝만 가까운 예약이다', () => {
      const later = { ...soon, saleStartsAt: new Date('2026-12-24T23:00:00+09:00') };
      expect(shouldNoticeSaleEnd(later, NOW)).toBe(false);
    });

    it('끝이 없는 할인에는 할 말이 없다', () => {
      expect(shouldNoticeSaleEnd({ ...sale, saleEndsAt: null }, NOW)).toBe(false);
    });

    it('같은 세일은 두 번 알리지 않는다 — 표시는 그 세일의 끝 시각이다', () => {
      expect(shouldNoticeSaleEnd({ ...soon, saleNoticedFor: soon.saleEndsAt }, NOW)).toBe(false);
      // 글자로 와도 같다(캐시·JSON 을 지나면 그렇게 온다)
      expect(shouldNoticeSaleEnd({ ...soon, saleNoticedFor: soon.saleEndsAt.toISOString() }, NOW)).toBe(false);
    });

    it('다음 세일은 다시 알린다 — 끝 시각이 다르면 다른 세일이다', () => {
      const noticed = new Date('2026-11-01T00:00:00+09:00');
      expect(shouldNoticeSaleEnd({ ...soon, saleNoticedFor: noticed }, NOW)).toBe(true);
    });
  });

  it('창을 적지 않은 상품은 예전과 똑같다', () => {
    expect(saleIsOn({ listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: null }, new Date())).toBe(true);
    expect(sellingPriceOf({ listPrice: 100_000, salePrice: 70_000, saleStartsAt: null, saleEndsAt: null }, new Date())).toBe(70_000);
  });
});

describe('가격 구간 프리셋', () => {
  it('구간이 매대를 빠짐없이 덮는다', () => {
    /*
     * 칸 사이가 벌어지면 그 값의 상품은 어느 칩으로도 못 찾는다.
     * 겹치면 같은 상품이 두 칩에 나온다. 둘 다 사용자는 이유를 모른다.
     */
    for (const [i, bucket] of PRICE_BUCKET.entries()) {
      const next = PRICE_BUCKET[i + 1];
      if (next === undefined) {
        expect(bucket.max, '마지막 칸은 위가 열려 있어야 한다').toBeNull();
        continue;
      }
      expect(bucket.max, `${bucket.id} 는 끝이 있어야 한다`).not.toBeNull();
      expect(next.min).toBe(bucket.max! + 1);
    }
    expect(PRICE_BUCKET[0]?.min, '첫 칸은 아래가 열려 있어야 한다').toBeNull();
  });

  it('손으로 친 숫자가 프리셋을 이긴다', () => {
    // 눌린 칩과 다른 범위가 걸려 있으면 화면이 거짓말을 한다
    const r = resolvePriceRange({ minPrice: 50_000, price: 'over-300k' });
    expect(r).toEqual({ min: 50_000, max: null, bucket: null });
  });

  it('프리셋만 있으면 그 범위를 편다', () => {
    expect(resolvePriceRange({ price: '100k-200k' })).toEqual({
      min: 100_000,
      max: 199_999,
      bucket: '100k-200k',
    });
  });

  it('모르는 이름은 없는 것과 같다', () => {
    // 주소는 사용자가 고칠 수 있다. 오류 화면을 띄울 일이 아니다.
    expect(resolvePriceRange({ price: '공짜' })).toEqual({ min: null, max: null, bucket: null });
  });

  it('아무것도 없으면 범위도 없다', () => {
    expect(resolvePriceRange({})).toEqual({ min: null, max: null, bucket: null });
  });
});

describe('searchWords — 낱말이 붙어 있지 않아도 찾는다', () => {
  it('빈칸으로 쪼갠다', () => {
    /*
     * 예전에는 검색어 전체를 한 덩어리로 봤다. "블렌드 코트" 는 1건을 찾는데
     * **"울 코트" 는 0건**이었다 — 두 낱말이 다 있는데 사이에 다른 말이
     * 끼어 있었기 때문이다. 한국어로 물건을 찾을 때 아주 자연스러운 말이
     * 0건이면 손님은 안 파는 물건이라고 읽는다.
     */
    expect(searchWords('울 코트')).toEqual(['울', '코트']);
    expect(searchWords('코트 울')).toEqual(['코트', '울']);
  });

  it('소문자로 맞춘다 — searchText 가 소문자로 저장돼 있다', () => {
    expect(searchWords('MOOR 니트')).toEqual(['moor', '니트']);
  });

  it('한 낱말이면 그대로다', () => {
    expect(searchWords('코트')).toEqual(['코트']);
  });

  it('한 글자는 버리되, 그 한 글자로 뜻이 서면 남긴다', () => {
    // "울" 은 낱말이고 "s" 는 아니다 — normalizeSearchTerm 과 같은 잣대다
    expect(searchWords('울 코트')).toContain('울');
    expect(searchWords('s coat')).toEqual(['coat']);
  });

  it('낱말이 너무 많으면 잘라 낸다 — 조건이 무한정 늘지 않게', () => {
    const many = Array.from({ length: 20 }, (_, i) => `낱말${i}`).join(' ');
    expect(searchWords(many)).toHaveLength(MAX_SEARCH_WORDS);
  });

  it('남는 낱말이 없으면 검색어를 통째로 쓴다', () => {
    // 빈손으로 답하지 않는다 — 무엇이든 찾아 보려던 사람이다
    expect(searchWords('a b')).toEqual(['a b']);
  });
});

/**
 * **검색용 글자는 쓰는 곳이 둘이라 규칙도 하나여야 한다.**
 *
 * 브랜드명을 상품 행에 복사해 둔다(검색 OR 가 두 테이블에 걸치면 인덱스를 못 쓴다).
 * 예전에는 이 규칙이 어드민 쓰기 경로에만 있어서 **시드가 그 칸을 비워 두었고, 갓
 * 시드한 DB 에서는 검색이 아무것도 못 찾았다** — 함수 주석이 그 사고를 적는다.
 *
 * 그래서 규칙을 한 곳으로 모았는데, **그 함수를 부르는 검사가 없었다.** 소문자로
 * 떨어뜨리는 것을 빼면 대문자로 적힌 브랜드가 검색에서 사라진다.
 */
describe('검색용 글자', () => {
  it('이름과 브랜드를 한 칸 띄워 잇고 소문자로 떨어뜨린다', () => {
    expect(searchTextFor({ name: '울 코트', brandName: 'MOOR' })).toBe('울 코트 moor');
  });

  it('대소문자를 섞어 적어도 같은 값이 된다 — 비교 때 신경 쓰지 않으려고 저장할 때 떨어뜨린다', () => {
    expect(searchTextFor({ name: 'Wool Coat', brandName: 'Moor' }))
      .toBe(searchTextFor({ name: 'WOOL COAT', brandName: 'MOOR' }));
  });
});

/**
 * 가격 구간 이름이 우리 것인지 — 주소로 들어온 글자를 그대로 믿지 않는다.
 */
describe('가격 구간 이름', () => {
  it.each(PRICE_BUCKET_IDS)('%s 은 우리 구간이다', (id) => {
    expect(isPriceBucketId(id)).toBe(true);
  });

  it.each(['', 'over-300k ', 'OVER-300K', '0-50k;drop', 'free'])('%s 은 아니다', (value) => {
    expect(isPriceBucketId(value)).toBe(false);
  });

  // 목록을 손으로 적지 않았는지 — 구간이 늘면 위 루프도 함께 늘어야 한다
  it('구간 목록과 이름 목록의 길이가 같다', () => {
    expect(PRICE_BUCKET_IDS).toHaveLength(PRICE_BUCKET.length);
  });
});

/**
 * **찜한 상품의 값이 내렸다.**
 *
 * 세일 종료는 알리면서 시작은 안 알리고 있었다 — 찜은 "나중에 살 것" 이라는 표시인데, 그 나중이
 * 올 때까지 값이 내린 줄 모르면 찜은 아무 일도 하지 않는 목록이다.
 *
 * 견주는 값은 **지난번 알려 준 값**이다(찜할 때 값으로 시작한다). 정가와 견주면 늘 세일 중인
 * 상품이 매일 울리고, 어제 값과 견주면 100원씩 야금야금 내릴 때마다 울린다.
 */
describe('가격 인하 알림', () => {
  it('지난번 알려 준 값보다 많이 내렸으면 알린다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 100_000, price: 90_000 })).toBe(true);
  });

  it('조금 내린 것은 알리지 않는다 — 알림함이 쓰레기가 된다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 100_000, price: 99_000 })).toBe(false);
  });

  it(`기준은 ${PRICE_DROP_PERCENT}% 다 — 딱 그만큼이면 알린다`, () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 100_000, price: 95_000 })).toBe(true);
    expect(shouldNoticePriceDrop({ noticedPrice: 100_000, price: 95_001 })).toBe(false);
  });

  it('올랐으면 알리지 않는다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 90_000, price: 100_000 })).toBe(false);
  });

  it('같으면 알리지 않는다 — 매일 도는 배치가 매일 울린다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 90_000, price: 90_000 })).toBe(false);
  });

  it('기준이 없으면 알리지 않는다 — 본 적 없는 값을 두고 "내렸다" 고 할 수 없다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: null, price: 10 })).toBe(false);
  });

  it('기준이 0 이면 알리지 않는다 — 나눗셈이 무한이 된다', () => {
    expect(shouldNoticePriceDrop({ noticedPrice: 0, price: 0 })).toBe(false);
  });

  it('얼마나 내렸는지 반올림해 말한다 — 알림에 싣는다', () => {
    expect(priceDropPercent(100_000, 71_000)).toBe(29);
    expect(priceDropPercent(90_000, 90_000), '안 내렸으면 0').toBe(0);
    expect(priceDropPercent(0, 0), '기준이 0 이면 0').toBe(0);
  });
});
