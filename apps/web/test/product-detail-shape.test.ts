import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  product: {
    findFirst: vi.fn<(...a: any[]) => any>(),
    findMany: vi.fn<(...a: any[]) => any>(),
  },
  productSlug: { findFirst: vi.fn<(...a: any[]) => any>() },
  category: {
    findMany: vi.fn<(...a: any[]) => any>(),
    findUnique: vi.fn<(...a: any[]) => any>(),
  },
}));
vi.mock('@shop/db', () => ({ prisma: db, Prisma: {} }));

const {
  getProductBySlug, getProductsBySlugs, getProductSlugMovedTo,
  getIndexableCategorySlugs, getCategoryWithChildren, getTopCategories,
} = await import('~/lib/queries/catalog/products');

/**
 * 상세 화면이 받는 모양.
 *
 * **거르는 조건은 보고 있었는데 내놓는 모양이 안 돌았다**(`storefront-visibility`
 * 가 where 절을 본다). 흉내가 늘 `null` 을 돌려주어 매핑 안쪽이 한 줄도 안
 * 돌았고, 거기에 **값과 품절과 옵션 가격**이 들어 있다 — 손님이 보고 누르는 수다.
 *
 * 같은 파일의 사이트맵·카테고리 조회도 함께 본다.
 */

const row = (over: Record<string, unknown> = {}) => ({
  id: 'p-1', slug: 'wool-coat', name: '울 코트', description: '설명',
  brand: { name: '무어', slug: 'moor' }, brandId: 'b-1',
  category: { name: '코트', slug: 'outer-coat' }, categoryId: 'c-1',
  listPrice: 200_000, salePrice: null,
  // 창도 읽는다 — 흉내가 이 칸을 빼면 `saleIsOn` 이 "창 없음" 으로 보고 지나간다
  saleStartsAt: null, saleEndsAt: null,
  // 한도도 읽는다 — 안 읽으면 상세가 한도를 말하지 못한다
  maxPerOrder: null, maxPerUser: null,
  ratingSum: 0, reviewCount: 0,
  optionGroups: [], variants: [], images: [],
  ...over,
});

const variant = (over: Record<string, unknown> = {}) => ({
  id: 'v-1', sku: 'MOOR-1', label: '오트 / M', stock: 3,
  optionValues: [{ id: 'ov-1' }, { id: 'ov-2' }],
  priceOverride: null,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findFirst.mockResolvedValue(null);
  db.product.findMany.mockResolvedValue([]);
  db.productSlug.findFirst.mockResolvedValue(null);
  db.category.findMany.mockResolvedValue([]);
  db.category.findUnique.mockResolvedValue(null);
});

describe('값', () => {
  it('할인이 없으면 목록가가 곧 판매가고 할인율은 0 이다', async () => {
    /*
     * 0 이지 `undefined` 가 아니다 — 재는 쪽(core 의 `discountRateOf`)이 "깎인
     * 것이 없다" 를 0 으로 말한다. 띠를 띄울지는 화면이 그 수를 보고 정한다.
     */
    db.product.findFirst.mockResolvedValue(row());

    const p = (await getProductBySlug('wool-coat'))!;

    expect(p.listPrice).toBe(200_000);
    expect(p.price).toBe(200_000);
    expect(p.discountPercent).toBe(0);
  });

  it('할인가가 있으면 그 값이 판매가다', async () => {
    db.product.findFirst.mockResolvedValue(row({ salePrice: 150_000 }));

    const p = (await getProductBySlug('wool-coat'))!;

    expect(p.price).toBe(150_000);
    expect(p.discountPercent).toBe(25);
  });

  it('없는 주소는 null 이다 — 거기서 더 읽지 않는다', async () => {
    await expect(getProductBySlug('없는-주소')).resolves.toBeNull();
  });
});

describe('별점', () => {
  it('리뷰가 없으면 별점이 없다 — 0.0 이라고 적으면 나쁜 상품으로 보인다', async () => {
    db.product.findFirst.mockResolvedValue(row({ ratingSum: 0, reviewCount: 0 }));

    expect((await getProductBySlug('wool-coat'))!.rating).toBeUndefined();
  });

  it('리뷰가 있으면 합을 수로 나눈다', async () => {
    db.product.findFirst.mockResolvedValue(row({ ratingSum: 22, reviewCount: 5 }));

    expect((await getProductBySlug('wool-coat'))!.rating).toBe(4.4);
  });
});

describe('품절', () => {
  it('옵션이 아직 없으면 품절이 아니다 — 등록 직후의 상품이다', async () => {
    db.product.findFirst.mockResolvedValue(row({ variants: [] }));

    expect((await getProductBySlug('wool-coat'))!.soldOut).toBe(false);
  });

  it('모든 옵션이 0 이하면 품절이다', async () => {
    db.product.findFirst.mockResolvedValue(row({
      variants: [variant({ stock: 0 }), variant({ id: 'v-2', stock: -1 })],
    }));

    expect((await getProductBySlug('wool-coat'))!.soldOut).toBe(true);
  });

  it('하나라도 남아 있으면 품절이 아니다', async () => {
    db.product.findFirst.mockResolvedValue(row({
      variants: [variant({ stock: 0 }), variant({ id: 'v-2', stock: 1 })],
    }));

    expect((await getProductBySlug('wool-coat'))!.soldOut).toBe(false);
  });
});

describe('옵션', () => {
  it('값 id 만 추려 준다 — 화면은 그 id 로 고른 조합을 맞춘다', async () => {
    db.product.findFirst.mockResolvedValue(row({ variants: [variant()] }));

    expect((await getProductBySlug('wool-coat'))!.variants[0]).toMatchObject({
      id: 'v-1', sku: 'MOOR-1', label: '오트 / M', stock: 3,
      optionValueIds: ['ov-1', 'ov-2'],
    });
  });

  it('따로 적은 값이 없으면 상품 판매가를 쓴다', async () => {
    db.product.findFirst.mockResolvedValue(row({
      salePrice: 150_000, variants: [variant({ priceOverride: null })],
    }));

    expect((await getProductBySlug('wool-coat'))!.variants[0]!.price).toBe(150_000);
  });

  it('따로 적은 값이 있으면 그 값을 쓴다', async () => {
    db.product.findFirst.mockResolvedValue(row({
      salePrice: 150_000, variants: [variant({ priceOverride: 170_000 })],
    }));

    expect((await getProductBySlug('wool-coat'))!.variants[0]!.price).toBe(170_000);
  });

  it('0 원도 적은 값이다 — 비운 것과 다르다', async () => {
    /*
     * 이 저장소는 `null` 을 "기본가" 로, `0` 을 "0원짜리 옵션" 으로 쓴다.
     * 떨어뜨려 쓰면(`priceOverride || price`) 사은품 옵션이 제값을 받는다.
     */
    db.product.findFirst.mockResolvedValue(row({
      salePrice: 150_000, variants: [variant({ priceOverride: 0 })],
    }));

    expect((await getProductBySlug('wool-coat'))!.variants[0]!.price).toBe(0);
  });
});

describe('최근 본 상품을 slug 로 가져올 때', () => {
  it('빈 목록이면 DB 를 부르지 않는다', async () => {
    await expect(getProductsBySlugs([])).resolves.toEqual([]);

    expect(db.product.findMany).not.toHaveBeenCalled();
  });
});

describe('옮겨 간 주소', () => {
  it('옛 주소를 물으면 지금 주소를 돌려준다', async () => {
    db.productSlug.findFirst.mockResolvedValue({ product: { slug: 'wool-coat' } });

    await expect(getProductSlugMovedTo('coat')).resolves.toBe('wool-coat');
  });

  it('기록이 없으면 null 이다', async () => {
    await expect(getProductSlugMovedTo('coat')).resolves.toBeNull();
  });

  it('내려간 상품으로는 넘기지 않는다 — 404 를 두 번 거치게 할 뿐이다', async () => {
    await getProductSlugMovedTo('coat');

    const where = db.productSlug.findFirst.mock.calls[0]![0].where as {
      slug: string;
      product: Record<string, unknown>;
    };
    expect(where.slug).toBe('coat');
    // 매대 조건은 거르는 조건이지 고르는 필드가 아니다
    expect(where.product).toHaveProperty('deletedAt');
    expect(where.product).toHaveProperty('brand');
  });
});

describe('사이트맵에 넣을 갈래', () => {
  const category = (slug: string, own: number, children: number[]) => ({
    slug,
    _count: { products: own },
    children: children.map((n) => ({ _count: { products: n } })),
  });

  it('자기 상품이 있으면 넣는다', async () => {
    db.category.findMany.mockResolvedValue([category('outer-coat', 3, [])]);

    await expect(getIndexableCategorySlugs()).resolves.toEqual(['outer-coat']);
  });

  it('자식에게만 있어도 넣는다 — 상품은 잎 갈래에 달린다', async () => {
    db.category.findMany.mockResolvedValue([category('outer', 0, [2, 0])]);

    await expect(getIndexableCategorySlugs()).resolves.toEqual(['outer']);
  });

  it('자기도 자식도 없으면 뺀다 — 들어오면 빈 화면인 주소를 만들지 않는다', async () => {
    db.category.findMany.mockResolvedValue([
      category('outer', 0, [0]),
      category('bag', 1, []),
    ]);

    await expect(getIndexableCategorySlugs()).resolves.toEqual(['bag']);
  });
});

describe('카테고리 트리', () => {
  it('부모와 자식을 함께 준다', async () => {
    db.category.findUnique.mockResolvedValue({
      id: 'c-1', name: '코트', slug: 'outer-coat',
      parent: { name: '아웃터', slug: 'outer' },
      children: [],
    });

    await expect(getCategoryWithChildren('outer-coat')).resolves.toMatchObject({
      slug: 'outer-coat',
      parent: { slug: 'outer' },
    });
  });

  it('맨 위 갈래만 따로 묻는다 — 부모가 없는 것들이다', async () => {
    db.category.findMany.mockResolvedValue([{ slug: 'outer', name: '아웃터' }]);

    await expect(getTopCategories()).resolves.toEqual([{ slug: 'outer', name: '아웃터' }]);
    expect(db.category.findMany.mock.calls[0]![0].where).toMatchObject({ parentId: null });
  });
});

/**
 * **예약 할인(타임세일)의 "언제까지".**
 *
 * 창을 그대로 내려보내고 화면이 판정하게 두면 그 판정이 두 곳에 생긴다. 그래서 질의가
 * **지금 열려 있고 끝이 정해져 있을 때만** 그 시각을 싣는다.
 *
 * 시작 시각은 내려보내지 않는다 — 손님에게 "곧 할인합니다" 는 지금 살 이유를 깎는 말이고,
 * 끝나지 않는 할인은 "기간 한정" 이 아니다.
 */
describe('예약 할인의 끝 시각', () => {
  const START = new Date(Date.now() - 60 * 60 * 1000);
  const END = new Date(Date.now() + 3 * 60 * 60 * 1000);

  it('열린 세일은 끝 시각을 싣고 값도 할인가다', async () => {
    db.product.findFirst.mockResolvedValue(
      row({ salePrice: 140_000, saleStartsAt: START, saleEndsAt: END }),
    );

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.saleEndsAt).toBe(END.toISOString());
    expect(detail?.price).toBe(140_000);
    expect(detail?.discountPercent).toBe(30);
  });

  it('아직 시작 안 한 세일은 아무 말도 하지 않는다 — 값도 정가다', async () => {
    const later = new Date(Date.now() + 24 * 60 * 60 * 1000);
    db.product.findFirst.mockResolvedValue(
      row({ salePrice: 140_000, saleStartsAt: later, saleEndsAt: new Date(later.getTime() + 3_600_000) }),
    );

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.saleEndsAt, '곧 할인한다고 미리 알리면 지금 살 이유가 깎인다').toBeNull();
    expect(detail?.price).toBe(200_000);
  });

  it('끝난 세일은 아무 말도 하지 않는다 — 값도 정가다', async () => {
    db.product.findFirst.mockResolvedValue(
      row({
        salePrice: 140_000,
        saleStartsAt: new Date(Date.now() - 48 * 60 * 60 * 1000),
        saleEndsAt: new Date(Date.now() - 60 * 1000),
      }),
    );

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.saleEndsAt).toBeNull();
    expect(detail?.price).toBe(200_000);
  });

  it('끝이 없는 할인은 "기간 한정" 이 아니다', async () => {
    db.product.findFirst.mockResolvedValue(
      row({ salePrice: 140_000, saleStartsAt: START, saleEndsAt: null }),
    );

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.saleEndsAt).toBeNull();
    // 값은 할인가다 — 할인은 걸려 있고 끝이 없을 뿐이다
    expect(detail?.price).toBe(140_000);
  });

  it('창이 없는 보통 할인도 아무 말도 하지 않는다', async () => {
    db.product.findFirst.mockResolvedValue(row({ salePrice: 140_000 }));

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.saleEndsAt).toBeNull();
    expect(detail?.price).toBe(140_000);
  });
});

/**
 * **한도는 담기 전에 알려 준다.** 장바구니에서야 "수량을 줄였습니다" 를 보면 손님은 이미 고르고
 * 누른 뒤다.
 *
 * **사람마다 다른 값은 싣지 않는다.** 이 읽기는 캐시를 지나므로 "남은 몫" 을 실으면 남의 몫을
 * 보여 주게 된다 — 내 몫 이야기는 장바구니가 한다(거기서 이미 산 수량을 센다).
 */
describe('구매 수량 한도', () => {
  it('적어 둔 한도를 그대로 싣는다', async () => {
    db.product.findFirst.mockResolvedValue(row({ maxPerOrder: 2, maxPerUser: 3 }));

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.maxPerOrder).toBe(2);
    expect(detail?.maxPerUser).toBe(3);
  });

  it('한도가 없으면 null 이다', async () => {
    db.product.findFirst.mockResolvedValue(row());

    const detail = await getProductBySlug('wool-coat');

    expect(detail?.maxPerOrder).toBeNull();
    expect(detail?.maxPerUser).toBeNull();
  });

  it('한도 칸을 읽는다 — 흉내는 select 를 무시하니 직접 못 박는다', async () => {
    await getProductBySlug('wool-coat');

    const select = db.product.findFirst.mock.calls[0]?.[0].select;
    expect(select.maxPerOrder).toBe(true);
    expect(select.maxPerUser).toBe(true);
  });
});
