import { cache } from 'react';
import 'server-only';
import { cachedRead, TAG, TTL } from '~/lib/cache';
import { prisma } from '@shop/db';
import { discountRateOf, isLimitedTimeSale, sellingPriceOf, won, type Won } from '@shop/core';
import {
  onDisplay, sellableBrand, listSelect, toListItem, type ProductListItem,
} from './shelf';

/**
 * 홈 화면 — 많이 팔린 순.
 *
 * **행만 캐싱하고 화면 값은 매번 만든다.** toListItem 은 `now` 를 받아
 * "신상품" 여부를 정하는데, 그 결과까지 캐싱하면 캐시가 만들어진 시각에
 * 신상품이던 것이 계속 신상품으로 남는다.
 */
const featuredRows = cachedRead(
  (limit: number) =>
    prisma.product.findMany({
      where: { ...onDisplay(), brand: sellableBrand() },
      orderBy: [{ soldCount: 'desc' }, { publishedAt: 'desc' }],
      take: limit,
      select: listSelect,
    }),
  { key: ['featured-products'], tags: [TAG.catalog], revalidate: TTL.catalog },
);

export async function getFeaturedProducts(limit = 8): Promise<ProductListItem[]> {
  const rows = await featuredRows(limit);
  const now = Date.now();
  return rows.map((r) => toListItem(r, now));
}

/**
 * 헤더 내비게이션용 최상위 카테고리.
 *
 * **감싸개가 둘이고 하는 일이 다르다.**
 *
 * `cache` 는 한 요청 안의 중복만 막는다 — 헤더와 푸터가 같은 목록을 쓰므로,
 * 없으면 모든 화면이 같은 질의를 두 번 던진다. 그런데 **요청 사이에는 남지
 * 않는다.** 처음에는 이것만 감싸 두었고, 그래서 **모든 첫 요청이 이 질의로
 * DB 를 깨웠다.**
 *
 * 레이아웃에 있는 질의라 어느 화면을 열든 지나간다. 운영에서 재 보니 자는
 * DB 를 깨우는 데 1.5초가 들었고, 카탈로그 캐시를 한 시간으로 늘린 뒤에도
 * 홈이 3.7초였던 것이 이 자리 때문이었다 — 상품 상세는 0.3초로 떨어졌는데
 * 홈만 그대로였고, 그 뒤에 연 화면들이 빨라진 것이 단서였다.
 *
 * 그래서 `cachedRead` 로 한 겹 더 감싼다. 카테고리는 시드로 들어가고 고치는
 * 창구가 없어서 거의 바뀌지 않는다 — 캐시에 올리지 못할 이유가 없다.
 */
const topCategoryRows = cachedRead(
  async (): Promise<{ slug: string; name: string }[]> =>
    prisma.category.findMany({
      where: { parentId: null },
      orderBy: { sortOrder: 'asc' },
      select: { slug: true, name: true },
    }),
  { key: ['top-categories'], tags: [TAG.catalog], revalidate: TTL.catalog },
);

export const getTopCategories = cache(topCategoryRows);

/**
 * slug 목록으로 상품을 가져온다. 최근 본 상품이 쓴다.
 *
 * **캐싱하지 않는다.** 열쇠가 사람마다 다른 조합이라 캐시가 거의 맞지 않고,
 * 맞지 않는 캐시는 메모리만 먹는다.
 *
 * **보이는 상품 조건을 그대로 건다.** 어제 본 상품이 오늘 내려갔다면 오늘은
 * 보이지 않아야 한다 — 최근 본 목록이 숨긴 상품으로 들어가는 뒷문이 되면,
 * 상세 화면에 조건을 건 뜻이 없어진다.
 *
 * 준 순서대로 돌려준다. DB 는 순서를 지켜 주지 않는데, 이 목록에서는
 * **순서 자체가 내용이다** — 방금 본 것이 앞에 와야 한다.
 */
export async function getProductsBySlugs(
  slugs: readonly string[],
): Promise<ProductListItem[]> {
  if (slugs.length === 0) return [];

  const rows = await prisma.product.findMany({
    where: { slug: { in: [...slugs] }, ...onDisplay(), brand: sellableBrand() },
    select: listSelect,
  });

  const now = Date.now();
  const bySlug = new Map(rows.map((r) => [r.slug, toListItem(r, now)]));
  // 내려간 상품은 지도에 없으므로 자연히 빠진다
  return slugs.flatMap((slug) => {
    const item = bySlug.get(slug);
    return item ? [item] : [];
  });
}

// ── 상세 ──────────────────────────────────────────────────────

export interface ProductOptionValue {
  readonly id: string;
  readonly value: string;
  readonly swatchHex: string | null;
}

export interface ProductOptionGroup {
  readonly id: string;
  readonly name: string;
  readonly values: readonly ProductOptionValue[];
}

export interface ProductVariantView {
  readonly id: string;
  readonly sku: string;
  readonly label: string;
  readonly stock: number;
  /** 이 변형을 고르는 데 필요한 옵션 값 id 들 */
  readonly optionValueIds: readonly string[];
  readonly price: Won;
}

export interface ProductDetail {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly brand: string;
  readonly brandSlug: string;
  /** 쿠폰 대상(브랜드·카테고리) 판정에 쓴다 */
  readonly brandId: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly categorySlug: string;
  readonly listPrice: Won;
  readonly price: Won;
  readonly discountPercent: number;
  /**
   * 구매 수량 한도 — 한 주문에, 그리고 한 계정이 통틀어. null 이면 한도가 없다.
   *
   * **사람마다 다른 값은 여기 싣지 않는다.** "남은 몫 1개" 를 넣으려면 이 읽기가 계정을 알아야
   * 하는데 그러면 캐시가 남의 값을 보여 준다(`cachedRead`). 상세는 한도 자체를 말하고, 내 몫
   * 이야기는 장바구니가 한다 — 거기서는 이미 산 수량을 세고 있다.
   */
  readonly maxPerOrder: number | null;
  readonly maxPerUser: number | null;
  /**
   * 예약 할인이 **지금 열려 있고 끝이 정해져 있을 때만** 그 시각(ISO). 아니면 null.
   *
   * 시작 시각은 내려보내지 않는다 — 손님에게 "곧 할인합니다" 는 지금 살 이유를 깎는 말이고,
   * 끝나지 않는 할인은 "기간 한정" 이 아니다. 창을 그대로 내려보내고 화면이 판정하게 두면
   * **그 판정이 두 곳에 생긴다.**
   */
  readonly saleEndsAt: string | null;
  readonly rating: number | undefined;
  readonly reviewCount: number;
  readonly soldOut: boolean;
  readonly optionGroups: readonly ProductOptionGroup[];
  readonly variants: readonly ProductVariantView[];
  readonly images: readonly {
    url: string;
    alt: string;
    blurDataUrl: string | null;
    /** 우리가 찍지 않은 사진의 출처. 없으면 표기하지 않는다. */
    credit: string | null;
    creditUrl: string | null;
  }[];
}

const productRow = cachedRead(
  (slug: string) =>
    prisma.product.findFirst({
    where: {
      slug, ...onDisplay(),
      brand: sellableBrand(),
    },
    select: {
      id: true, slug: true, name: true, description: true, brandId: true, categoryId: true,
      listPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true,
      // 담기 전에 알려 준다 — 사람마다 다른 '남은 몫' 은 싣지 않는다(이 읽기는 캐시를 지난다)
      maxPerOrder: true, maxPerUser: true,
      ratingSum: true, reviewCount: true,
      brand: { select: { name: true, slug: true } },
      category: { select: { name: true, slug: true } },
      images: {
        select: { url: true, alt: true, blurDataUrl: true, credit: true, creditUrl: true },
        orderBy: { sortOrder: 'asc' },
      },
      optionGroups: {
        orderBy: { sortOrder: 'asc' },
        select: {
          id: true, name: true,
          values: {
            orderBy: { sortOrder: 'asc' },
            select: { id: true, value: true, swatchHex: true },
          },
        },
      },
      variants: {
        where: { isActive: true },
        select: {
          id: true, sku: true, label: true, stock: true, priceOverride: true,
          optionValues: { select: { id: true } },
        },
      },
    },
  }),
  { key: ['product-detail'], tags: [TAG.catalog], revalidate: TTL.catalog },
);

/**
 * 상품 상세.
 *
 * 행 읽기만 캐싱한다. 이 함수는 **사용자와 무관한 값만** 돌려주므로 캐싱해도
 * 안전하다 — 찜 여부·내 리뷰인지·알림 신청 여부는 화면이 따로 읽고, 그것들은
 * 캐시에 들어가지 않는다.
 *
 * 재고는 최대 TTL 만큼 늦는다. 목록에서 잠깐 늦게 품절로 바뀔 뿐이고,
 * 주문을 만들 때 서버가 재고를 다시 보므로 초과 판매로 이어지지 않는다.
 */
export async function getProductBySlug(slug: string): Promise<ProductDetail | null> {
  // 예약 할인은 시간이 지나면 쓰기 없이도 바뀐다 — 이 읽기의 '지금' 을 한 번 정해 쓴다
  const now = new Date();
  const p = await productRow(slug);
  if (!p) return null;

  const listPrice = won(p.listPrice);
  const price = won(sellingPriceOf(p, now));
  /*
   * **읽기가 캐시를 지난다**(`cachedRead`). 세일이 TTL 안에 끝나면 그 사이에는 끝난 세일의
   * 배지가 남을 수 있다 — 가격도 같은 창에서 같은 값을 쓰므로 **화면 안에서는 어긋나지 않고**,
   * 돈은 주문 생성이 서버에서 다시 견적해 굳힌다.
   */
  // 캐시를 지나온 값은 글자다(`test/stubs/next-cache` 가 그 직렬화를 흉내 낸다) — 양쪽을 같게 다룬다
  const saleEndsAt =
    isLimitedTimeSale(p, now) && p.saleEndsAt != null ? new Date(p.saleEndsAt).toISOString() : null;

  return {
    id: p.id, slug: p.slug, name: p.name, description: p.description,
    brand: p.brand.name, brandSlug: p.brand.slug, brandId: p.brandId, categoryId: p.categoryId,
    categoryName: p.category.name, categorySlug: p.category.slug,
    listPrice,
    price,
    discountPercent: discountRateOf(listPrice, price),
    saleEndsAt,
    maxPerOrder: p.maxPerOrder,
    maxPerUser: p.maxPerUser,
    rating: p.reviewCount > 0 ? p.ratingSum / p.reviewCount : undefined,
    reviewCount: p.reviewCount,
    soldOut: p.variants.length > 0 && p.variants.every((v) => v.stock <= 0),
    optionGroups: p.optionGroups,
    variants: p.variants.map((v) => ({
      id: v.id, sku: v.sku, label: v.label, stock: v.stock,
      optionValueIds: v.optionValues.map((o) => o.id),
      // 옵션별 가격 차이가 있으면 그 값을, 없으면 상품 판매가를 쓴다
      price: v.priceOverride === null ? price : won(v.priceOverride),
    })),
    images: p.images,
  };
}

/** 상세 페이지의 정적 경로 생성에 쓴다 */
export async function getAllProductSlugs(): Promise<
  { slug: string; updatedAt: Date }[]
> {
  return prisma.product.findMany({
    where: onDisplay(),
    // 마지막으로 바뀐 때를 함께 준다. 사이트맵이 오늘 날짜를 전부에 찍으면
    // 매일 전부 바뀌었다고 말하는 셈이라, 크롤러가 그 값을 믿지 않게 된다.
    select: { slug: true, updatedAt: true },
  });
}

export interface CategoryBranch {
  readonly slug: string;
  readonly name: string;
  /** 이 갈래로 들어가면 보이는 상품 수 — 자기 것과 자식 것을 합한다 */
  readonly count: number;
}

export interface CategoryNode extends CategoryBranch {
  readonly children: readonly CategoryBranch[];
}

/**
 * 갈래 전체 — `/categories` 가 쓴다.
 *
 * **머리와 발은 최상위만 보여 준다.** 그래서 `아우터 > 코트` 같은 하위 갈래는 상품 화면의
 * 이동 경로나 검색으로 들어가야만 만난다 — 사이트맵에는 진작 넣어 두었으면서(아래
 * `getIndexableCategorySlugs`) 사람이 모아 볼 자리는 없었다.
 *
 * **상품이 없는 갈래는 뺀다.** 눌러서 들어갔더니 빈 화면인 길을 만들지 않는다 — 사이트맵이
 * 쓰는 규칙과 같다. 상품은 잎 갈래에 달리므로 자기 것과 자식 것을 함께 센다.
 */
export const getCategoryTree = cachedRead(
  async (): Promise<CategoryNode[]> => {
    const rows = await prisma.category.findMany({
      where: { parentId: null },
      orderBy: { sortOrder: 'asc' },
      select: {
        slug: true, name: true,
        _count: { select: { products: { where: onDisplay() } } },
        children: {
          orderBy: { sortOrder: 'asc' },
          select: {
            slug: true, name: true,
            _count: { select: { products: { where: onDisplay() } } },
          },
        },
      },
    });

    return rows
      .map((row) => {
        const children = row.children
          .filter((child) => child._count.products > 0)
          .map((child) => ({ slug: child.slug, name: child.name, count: child._count.products }));
        return {
          slug: row.slug,
          name: row.name,
          count: row._count.products + children.reduce((n, child) => n + child.count, 0),
          children,
        };
      })
      .filter((node) => node.count > 0);
  },
  { key: ['category-tree'], tags: [TAG.catalog], revalidate: TTL.catalog },
);

/**
 * 색인에 넣을 갈래.
 *
 * **하위 갈래도 넣는다.** 헤더가 쓰는 getTopCategories 를 그대로 쓰다가
 * 여덟 개가 빠져 있었다 — `/category/outer-coat` 같은 화면은 멀쩡히 열리고
 * noindex 도 없는데 사이트맵에만 없었다. 긴 꼬리 검색이 닿는 자리가 바로
 * 그 화면들이다.
 *
 * **상품이 없는 갈래는 뺀다.** 검색 결과에서 들어왔더니 빈 화면인 주소를
 * 만들지 않는 것 — 기획전을 넣을 때와 같은 규칙이다. 상품은 잎 갈래에
 * 달리므로 자기 것과 자식 것을 함께 센다.
 */
export const getIndexableCategorySlugs = cachedRead(
  async (): Promise<string[]> => {
    const rows = await prisma.category.findMany({
      orderBy: { sortOrder: 'asc' },
      select: {
        slug: true,
        _count: { select: { products: { where: onDisplay() } } },
        children: {
          select: { _count: { select: { products: { where: onDisplay() } } } },
        },
      },
    });
    return rows
      .filter(
        (c) => c._count.products + c.children.reduce((n, k) => n + k._count.products, 0) > 0,
      )
      .map((c) => c.slug);
  },
  { key: ['indexable-categories'], tags: [TAG.catalog], revalidate: TTL.catalog },
);

/**
 * 카테고리 트리 — 목록 페이지의 사이드바.
 *
 * **한 요청 안에서는 한 번만 읽는다.** 같은 화면이 제목(generateMetadata)과 본문에서
 * 각각 이 함수를 부르는데, 감싸 두지 않으면 같은 조회가 두 번 나간다 — 이 파일의
 * 다른 조회들은 진작 그렇게 하고 있었고 여기만 빠져 있었다.
 */
export const getCategoryWithChildren = cache(async (slug: string) => {
  return prisma.category.findUnique({
    where: { slug },
    select: {
      id: true, name: true, slug: true,
      parent: { select: { name: true, slug: true } },
      children: { select: { name: true, slug: true }, orderBy: { sortOrder: 'asc' } },
    },
  });
});

/**
 * 옛 주소로 들어왔을 때 갈 곳.
 *
 * **캐시를 거치지 않는다.** 이름을 바꾸면 무효화는 즉시 되지만, 무효화 **직전에 시작된** 다른 요청이
 * 옛 상품을 캐시에 다시 써 넣을 수 있다. 그러면 바꾼 직후 옛 주소가 넘어가지 않고 옛 상품 화면이
 * 200 으로 열린다. slug-history e2e 가 약 30판에 한 번 그렇게 졌고, 남겨 둔 기록(trace)에서 이름
 * 바꾸기가 끝나고 13ms 뒤 옛 주소가 옛 화면을 받은 것을 확인했다. 캐시 타이밍을 맞추려 하지 않고,
 * 주소가 옮겨졌는지는 늘 DB 에 묻는다 — slug 로 찾는 유일 인덱스 조회 하나다.
 *
 * **지금 주소보다 먼저 봐도 고리가 없다.** 이름을 바꿀 때 새 이름의 옛 기록을 지운다
 * (manage-product 의 productSlug.deleteMany). 그래서 한 주소가 지금 주소이면서 기록에도 남는 일이
 * 없고, a → b → a 로 돌아와도 a 가 자기 자신으로 넘기지 않는다.
 *
 * **매대 조건을 건다.** 내려간 상품으로 넘기면 404 를 두 번 거치게 할 뿐이다.
 */
export async function getProductSlugMovedTo(slug: string): Promise<string | null> {
  const row = await prisma.productSlug.findFirst({
    // 매대 조건은 거르는 조건이지 고르는 필드가 아니다
    where: { slug, product: { ...onDisplay(), brand: sellableBrand() } },
    select: { product: { select: { slug: true } } },
  });
  return row?.product.slug ?? null;
}
