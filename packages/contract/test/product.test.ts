import { describe, it, expect } from 'vitest';
import { createProductSchema, updateProductSchema, updateStockSchema, createVariantSchema } from '../src';

const valid = {
  slug: 'oat-coat',
  name: '오트 코트',
  brandId: 'clh1abc2300000000000000000',
  categoryId: 'clh1abc2300000000000000001',
  listPrice: 413_000,
  salePrice: 289_000,
  status: 'ACTIVE',
};

describe('상품 등록 계약', () => {
  it('정상 입력을 통과시킨다', () => {
    expect(createProductSchema.safeParse(valid).success).toBe(true);
  });

  it('설명은 생략하면 빈 문자열이 된다', () => {
    const parsed = createProductSchema.parse(valid);
    expect(parsed.description).toBe('');
  });

  it('판매가가 정가보다 크면 거절한다', () => {
    const result = createProductSchema.safeParse({ ...valid, salePrice: 500_000 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['salePrice']);
  });

  it('판매가와 정가가 같은 것은 허용한다 — 할인 0%', () => {
    expect(createProductSchema.safeParse({ ...valid, salePrice: 413_000 }).success).toBe(true);
  });

  it('판매가 null 은 정가 판매를 뜻한다', () => {
    expect(createProductSchema.safeParse({ ...valid, salePrice: null }).success).toBe(true);
  });

  it.each([
    ['한글', '오트-코트'],
    ['공백', 'oat coat'],
    ['대문자', 'Oat-Coat'],
    ['연속 하이픈', 'oat--coat'],
    ['앞 하이픈', '-oat'],
    ['뒤 하이픈', 'oat-'],
  ])('슬러그에 %s 는 못 쓴다', (_label, slug) => {
    expect(createProductSchema.safeParse({ ...valid, slug }).success).toBe(false);
  });

  it('가격은 소수점을 받지 않는다 — 원 단위 정수만', () => {
    expect(createProductSchema.safeParse({ ...valid, listPrice: 413_000.5 }).success).toBe(false);
  });

  it('음수 가격은 거절한다', () => {
    expect(createProductSchema.safeParse({ ...valid, listPrice: -1 }).success).toBe(false);
  });

  it('모르는 상태값은 거절한다', () => {
    expect(createProductSchema.safeParse({ ...valid, status: 'DELETED' }).success).toBe(false);
  });
});

describe('상품 수정 계약', () => {
  it('일부만 보내도 통과한다', () => {
    expect(updateProductSchema.safeParse({ name: '새 이름' }).success).toBe(true);
  });

  it('둘 다 보낼 때는 가격 관계를 본다', () => {
    expect(
      updateProductSchema.safeParse({ listPrice: 100_000, salePrice: 200_000 }).success,
    ).toBe(false);
  });

  it('보내지 않은 필드는 결과에 나타나지 않는다', () => {
    // Zod 의 .partial() 은 .default() 를 걷어내지 않는다. 기본값이 딸려
    // 들어가면 이름만 고치는 요청이 판매가와 설명을 지워 버린다.
    expect(updateProductSchema.parse({ name: '새 이름' })).toEqual({ name: '새 이름' });
    expect(updateProductSchema.parse({ status: 'ACTIVE' })).toEqual({ status: 'ACTIVE' });
  });

  it('판매가를 지우려면 명시적으로 null 을 보내야 한다', () => {
    expect(updateProductSchema.parse({ salePrice: null })).toEqual({ salePrice: null });
  });

  it('판매가만 보내면 정가를 알 수 없어 통과시킨다 — 서버가 다시 본다', () => {
    // 계약은 한쪽만으로 판단할 수 없다. 이 경우의 최종 판단은 서비스 계층에 있다.
    expect(updateProductSchema.safeParse({ salePrice: 999_999 }).success).toBe(true);
  });
});

/**
 * **예약 할인(타임세일)의 창.**
 *
 * `salePrice` 는 얼마에, 창은 언제다. 둘이 어긋나면 "할인 예약됨" 처럼 보이면서 아무 일도
 * 하지 않는 상태가 되므로 계약에서 막는다.
 */
describe('예약 할인 계약', () => {
  const START = '2026-12-20T00:00:00+09:00';
  const END = '2026-12-25T00:00:00+09:00';

  it('창을 안 적으면 예전과 같다 — 둘 다 null 이 된다', () => {
    const parsed = createProductSchema.parse(valid);
    expect(parsed.saleStartsAt).toBeNull();
    expect(parsed.saleEndsAt).toBeNull();
  });

  it('창과 판매가가 함께 오면 통과한다', () => {
    expect(
      createProductSchema.safeParse({ ...valid, saleStartsAt: START, saleEndsAt: END }).success,
    ).toBe(true);
  });

  it('시작만 적어도 된다 — 그때부터 끝없이 할인', () => {
    expect(createProductSchema.safeParse({ ...valid, saleStartsAt: START }).success).toBe(true);
  });

  it('판매가 없이 창만 적으면 거절한다', () => {
    const result = createProductSchema.safeParse({ ...valid, salePrice: null, saleEndsAt: END });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['salePrice']);
  });

  it('종료가 시작보다 앞이면 거절한다', () => {
    const result = createProductSchema.safeParse({ ...valid, saleStartsAt: END, saleEndsAt: START });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['saleEndsAt']);
  });

  it('종료와 시작이 같은 시각이면 거절한다 — 아무 때도 할인이 아니다', () => {
    expect(createProductSchema.safeParse({ ...valid, saleStartsAt: START, saleEndsAt: START }).success)
      .toBe(false);
  });

  /*
   * **같은 시각을 다르게 적은 ISO 를 글자로 견주면 틀린다.** `2026-12-25T00:00:00+09:00` 과
   * `2026-12-24T15:00:00Z` 는 같은 순간인데 사전순으로는 뒤가 앞이다. 시각으로 읽어서 견준다.
   */
  it('시간대 표기가 달라도 같은 순간으로 본다', () => {
    const sameMomentAsEnd = '2026-12-24T15:00:00Z';
    expect(
      createProductSchema.safeParse({ ...valid, saleStartsAt: START, saleEndsAt: sameMomentAsEnd }).success,
      '+09:00 과 Z 를 글자로 견주고 있다',
    ).toBe(true);
    expect(
      createProductSchema.safeParse({ ...valid, saleStartsAt: sameMomentAsEnd, saleEndsAt: END }).success,
    ).toBe(false);
  });

  it('시간대 없는 글자는 거절한다 — 어느 시각인지 알 수 없다', () => {
    expect(createProductSchema.safeParse({ ...valid, saleStartsAt: '2026-12-20T00:00:00' }).success)
      .toBe(false);
  });

  it('수정은 창만 보내도 된다 — 합친 판단은 쓰기 경로가 한다', () => {
    expect(updateProductSchema.safeParse({ saleEndsAt: END }).success).toBe(true);
  });

  it('수정에서도 순서는 본다', () => {
    expect(updateProductSchema.safeParse({ saleStartsAt: END, saleEndsAt: START }).success).toBe(false);
  });

  it('수정에서 판매가를 지우며 창을 남기면 거절한다', () => {
    const result = updateProductSchema.safeParse({ salePrice: null, saleStartsAt: START });
    expect(result.success).toBe(false);
  });
});

/**
 * **1회 구매 수량 한도.**
 *
 * 재고와 다른 말이다 — 재고는 기다리면 풀리고 한도는 안 풀린다. 0 은 받지 않는다: 그것은
 * "못 산다" 이고, 그 말은 판매 상태(HIDDEN·SOLD_OUT)가 한다.
 */
describe('구매 수량 한도 계약', () => {
  it('안 적으면 한도가 없다', () => {
    expect(createProductSchema.parse(valid).maxPerOrder).toBeNull();
  });

  it('1 이상이면 받는다', () => {
    expect(createProductSchema.safeParse({ ...valid, maxPerOrder: 1 }).success).toBe(true);
    expect(createProductSchema.safeParse({ ...valid, maxPerOrder: 5 }).success).toBe(true);
  });

  it('0 은 거절한다 — 품절처럼 보이는데 매대에는 서 있게 된다', () => {
    const result = createProductSchema.safeParse({ ...valid, maxPerOrder: 0 });
    expect(result.success).toBe(false);
    expect(result.error?.issues[0]?.path).toEqual(['maxPerOrder']);
  });

  it('음수와 소수도 거절한다', () => {
    expect(createProductSchema.safeParse({ ...valid, maxPerOrder: -1 }).success).toBe(false);
    expect(createProductSchema.safeParse({ ...valid, maxPerOrder: 1.5 }).success).toBe(false);
  });

  it('1인 누적 한도도 같은 규칙이다', () => {
    expect(createProductSchema.parse(valid).maxPerUser).toBeNull();
    expect(createProductSchema.safeParse({ ...valid, maxPerUser: 2 }).success).toBe(true);
    expect(createProductSchema.safeParse({ ...valid, maxPerUser: 0 }).success).toBe(false);
  });

  it('둘을 함께 적을 수 있다 — "한 번에 2개, 통틀어 4개"', () => {
    expect(createProductSchema.safeParse({ ...valid, maxPerOrder: 2, maxPerUser: 4 }).success).toBe(true);
  });

  it('수정은 한도만 보내도 된다 — 지우려면 null 을 보낸다', () => {
    expect(updateProductSchema.safeParse({ maxPerOrder: 3 }).success).toBe(true);
    expect(updateProductSchema.safeParse({ maxPerOrder: null }).success).toBe(true);
  });
});

describe('재고 계약', () => {
  const variantId = 'clh1abc2300000000000000002';

  it('음수 재고는 거절한다', () => {
    expect(updateStockSchema.safeParse({ variants: [{ variantId, stock: -1 }] }).success).toBe(false);
  });

  it('빈 배열은 거절한다', () => {
    expect(updateStockSchema.safeParse({ variants: [] }).success).toBe(false);
  });

  it('0 은 품절 처리라 허용한다', () => {
    expect(updateStockSchema.safeParse({ variants: [{ variantId, stock: 0 }] }).success).toBe(true);
  });
});

describe('옵션 계약', () => {
  it('SKU 는 대문자·숫자·하이픈만', () => {
    expect(createVariantSchema.safeParse({ sku: 'moor-ct', optionLabel: 'M' }).success).toBe(false);
    expect(createVariantSchema.safeParse({ sku: 'MOOR-CT-M', optionLabel: 'M' }).success).toBe(true);
  });

  it('초기 재고를 안 보내면 0 이다', () => {
    const parsed = createVariantSchema.parse({ sku: 'MOOR-CT-M', optionLabel: 'M' });
    expect(parsed.stock).toBe(0);
  });

  it('옵션명은 비울 수 없다', () => {
    expect(createVariantSchema.safeParse({ sku: 'MOOR-CT-M', optionLabel: '  ' }).success).toBe(false);
  });
});
