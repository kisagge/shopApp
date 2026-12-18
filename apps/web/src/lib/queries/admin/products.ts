import 'server-only';
import { prisma } from '@shop/db';
import { won, type Actor, type Won, type ProductStatus, type ProductArchiver, type StockLevel,
  type SaleState, offsetOf, saleStateOf, stockLevel, STOCK_LEVEL_RANGE, VISIBLE_STATUS,
} from '@shop/core';
import {
  assertAdminQuery, scopeOf, PAGE_SIZE, MAX_PAGE_SIZE, type Paged,
} from './scope';
import { clampToLastPage } from '../paged';

// ── 상품 ──────────────────────────────────────────────────────

export interface AttentionOption {
  /** 옵션 조합 이름 — "오트밀 / M" */
  readonly label: string;
  readonly stock: number;
  readonly level: Exclude<StockLevel, 'OK'>;
  /** 이 옵션의 재입고를 기다리는 사람 수 */
  readonly waiting: number;
}

export interface AdminProductRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly brandName: string;
  readonly categoryName: string;
  readonly listPrice: Won;
  readonly salePrice: Won | null;
  /**
   * 예약 할인의 지금 자리 — `none`·`scheduled`·`live`·`ended`.
   *
   * 판정은 코어가 한다(`saleStateOf`). **끝난 세일이 남아 있는 것**이 실제 위험이라, 목록이
   * 그것을 말해 주지 않으면 아무도 안 지운다.
   */
  readonly saleState: SaleState;
  /**
   * 세일 창 그대로 — **줄이 판매가를 셈하는 데 쓴다**.
   *
   * 싣지 않았더니 목록 화면의 `sellingPriceOf(p, now)` 가 창을 못 보고, 예약 세일과 끝난 세일을
   * 전부 할인가로 적었다. 바로 옆 뱃지는 "할인 기간 지남" 이라고 말하는데 값은 할인가였다.
   */
  readonly saleStartsAt: Date | null;
  readonly saleEndsAt: Date | null;
  /**
   * 구매 수량 한도 — 한 주문에, 한 계정이 통틀어. null 이면 한도가 없다.
   *
   * **세일은 스스로 끝나지만 한도는 남는다.** 한정 판매가 끝난 뒤에도 "1인 1개" 가 그대로면
   * 팔리지 않는 이유가 아무 데도 안 적힌다 — 줄이 말해 주지 않으면 아무도 안 지운다.
   */
  readonly maxPerOrder: number | null;
  readonly maxPerUser: number | null;
  readonly status: string;
  readonly totalStock: number;
  /**
   * 손이 필요한 **옵션들** — 품절·임박인 것만, 급한 것부터.
   *
   * **합계만 적혀 있었다.** 옵션이 여덟인 상품에서 하나가 품절이면 합계는 멀쩡해서 줄에 아무
   * 표시도 없었다 — 품절 숫자를 눌러 들어온 목록에서 **그 줄이 왜 거기 있는지** 알 수 없다.
   * 조건은 조회가 쓰는 것과 같다(stockAttentionWhere = 옵션 하나라도 걸리면 그 상품이 뜬다).
   *
   * 기다리는 사람도 옵션마다 센다: 0 인 옵션 둘 중 하나는 열두 명이 기다리고 하나는 아무도
   * 안 기다린다 — 무엇을 먼저 채울지는 그것으로 정한다.
   */
  readonly stockAttention: readonly AttentionOption[];
  /**
   * 이 상품의 재입고를 기다리는 사람 수.
   *
   * **아무도 세지 않던 값이다.** 손님이 품절 옵션에 알림을 걸면 행이 쌓이고
   * `@@index([variantId, notifiedAt])` 까지 만들어 두었는데, 파는 쪽에서는
   * 그것을 볼 창구가 없었다 — 무엇을 먼저 채울지 정하는 사람에게 가장 직접적인
   * 숫자인데도. 이미 알림을 받은 건은 빼고 센다. 그건 기다리는 상태가 아니다.
   */
  readonly waitingRestock: number;
  readonly createdAt: Date;
  /** 검수를 요청한 시각. 대기줄 정렬에 쓴다. */
  readonly reviewRequestedAt: Date | null;
  readonly publishRejection: string | null;
  /** 보관한 때와 보관한 쪽. 보관함에서만 채워진다 */
  readonly archivedAt: Date | null;
  readonly archivedBy: ProductArchiver | null;
}

/** 목록에서 재고로 거를 때 쓰는 칸. 넉넉(OK)은 거를 까닭이 없다 */
export type StockAttention = Exclude<StockLevel, 'OK'>;

/**
 * **품절·임박 상품** 의 조회 조건 — 대시보드의 숫자와 상품 목록의 탭이 이것 하나를 쓴다.
 *
 * 따로 적었을 때는 대시보드가 옵션을, 목록이 상품을 셌다. "품절 임박 12" 를 눌러
 * 들어가면 필터 없는 전체 목록이 열렸고, 거기서 12 를 찾을 길이 없었다. 숫자를 보여
 * 주는 곳과 눌러서 도착하는 곳이 **같은 조건**이어야 그 숫자가 뜻이 있다.
 *
 * · 옵션 하나라도 그 칸이면 그 상품을 센다 — M 이 품절이면 L 이 남아도 채울 일이다
 * · 판매를 멈춘 옵션(isActive)은 보지 않는다 — 팔지 않는 것의 재고는 급하지 않다
 * · 매대에 오른 상품만(VISIBLE_STATUS) — 작성 중·숨긴 상품의 품절은 할 일이 아니다
 * · 보관한 상품은 뺀다
 */
/**
 * 예약 할인이 **적힌** 상품 — 상태는 묻지 않는다.
 *
 * **창 판정을 SQL 로 옮겨 적지 않는다.** `지금 열린 것만` 을 DB 에 물으려면 시각 비교 세 줄을
 * 여기 다시 적어야 하고, 그 순간 규칙이 둘이 된다(코어의 `saleIsOn`). 대신 거칠게 모아 오고
 * 상태는 코어가 판정한다 — 경계 배치가 쓰는 조건과 같다.
 */
export function saleWindowWhere() {
  return { OR: [{ saleStartsAt: { not: null } }, { saleEndsAt: { not: null } }] };
}

/**
 * 구매 수량 한도가 **적힌** 상품 — 상태는 묻지 않는다.
 *
 * 세일은 끝나면 값이 제자리로 돌아오지만 **한도는 걸어 둔 채로 남는다.** 한정 판매가 끝난 뒤에도
 * "1인 1개" 가 그대로면 팔리지 않는 이유를 아무도 모른다 — 그래서 한 자리에 모아 본다.
 */
export function purchaseLimitWhere() {
  return { OR: [{ maxPerOrder: { not: null } }, { maxPerUser: { not: null } }] };
}

export function stockAttentionWhere(level: StockAttention, merchantId: string | null) {
  return {
    deletedAt: null,
    status: { in: [...VISIBLE_STATUS] },
    variants: { some: { isActive: true, stock: STOCK_LEVEL_RANGE[level] } },
    ...(merchantId ? { brand: { merchantId } } : {}),
  };
}

export async function getAdminProducts(
  actor: Actor,
  query: {
    page?: number;
    take?: number;
    status?: ProductStatus | undefined;
    /** 보관함을 본다. 상태 필터와 함께 쓰지 않는다 — 보관한 상품은 상태와 상관없이 한 곳에 모인다 */
    archived?: boolean;
    /** 품절·임박 옵션이 있는 상품만. 대시보드의 "처리가 필요한 일" 이 여기로 보낸다 */
    stock?: StockAttention | undefined;
    /**
     * 예약 할인이 **적힌** 상품만(상태는 묻지 않는다).
     *
     * 걸어 두고 잊는 것이 이 기능의 위험이라, 예약한 것을 한 자리에 모아 본다 — 끝난 것까지
     * 함께 나오는 것이 요점이다.
     */
    sale?: boolean;
    /**
     * 구매 수량 한도가 **적힌** 상품만(상태는 묻지 않는다).
     *
     * 세일과 달리 한도는 **스스로 끝나지 않는다** — 걸어 둔 것을 잊으면 팔리지 않는 이유가
     * 아무 데도 안 적힌다.
     */
    limit?: boolean;
  } = {},
): Promise<Paged<AdminProductRow> & {
  readonly awaitingReview: number;
  readonly archivedCount: number;
  readonly outOfStockCount: number;
  readonly lowStockCount: number;
}> {
  assertAdminQuery(actor, 'product:read');
  const scope = scopeOf(actor);
  const take = Math.min(query.take ?? PAGE_SIZE, MAX_PAGE_SIZE);

  const inScope = scope ? { brand: { merchantId: scope } } : {};
  const scoped = { deletedAt: null, ...inScope };
  const archivedWhere = { deletedAt: { not: null }, ...inScope };
  const where = query.archived
    ? archivedWhere
    : query.stock
      ? stockAttentionWhere(query.stock, scope)
      : query.sale
        ? { ...scoped, ...saleWindowWhere() }
        : query.limit
          ? { ...scoped, ...purchaseLimitWhere() }
          : { ...scoped, ...(query.status ? { status: query.status } : {}) };

  // 한 쪽을 읽는 동안의 '지금' 을 한 번 정한다 — 줄마다 다른 시각으로 판정하면 경계에서 갈린다
  const listedAt = new Date();
  const page = query.page ?? 1;
  const readAt = (at: number) =>
    prisma.product.findMany({
    where,
    /*
     * 검수 대기만 보고 있을 때는 **오래 기다린 것부터** 꺼낸다. 다른
     * 목록과 같은 최신순으로 두면 새로 들어온 요청이 계속 앞을 막는다.
     */
    orderBy: query.archived
      // 보관함은 최근에 넣은 것부터 — 잘못 넣은 것을 되돌리러 온 사람이 바로 찾는다
      ? [{ deletedAt: 'desc' as const }, { id: 'desc' as const }]
      : query.status === 'PENDING_REVIEW'
        ? [{ reviewRequestedAt: 'asc' as const }, { id: 'asc' as const }]
        : [{ createdAt: 'desc' as const }, { id: 'desc' as const }],
    take,
    skip: offsetOf(at, take),
    select: {
      id: true, slug: true, name: true, listPrice: true, salePrice: true,
      saleStartsAt: true, saleEndsAt: true,
      maxPerOrder: true, maxPerUser: true,
      status: true, createdAt: true, reviewRequestedAt: true, publishRejection: true,
      deletedAt: true, archivedBy: true,
      brand: { select: { name: true } },
      category: { select: { name: true } },
      variants: {
        select: {
          label: true,
          stock: true,
          // 기다리는 사람 수. 이미 알림을 받은 건(notifiedAt)은 끝난 건이라 뺀다
          _count: { select: { restockAlerts: { where: { notifiedAt: null } } } },
        },
        where: { isActive: true },
      },
    },
    });

  // 목록·전체 수·탭 숫자(대기·보관·품절·임박)는 서로 기다릴 이유가 없다 — 한 번에 묻는다
  const [first, total, awaitingReview, archivedCount, outOfStockCount, lowStockCount] = await Promise.all([
    readAt(page),
    prisma.product.count({ where }),
    // 탭에 붙는 숫자. 필터와 무관하게 범위 안의 대기·보관 건수를 센다.
    prisma.product.count({ where: { ...scoped, status: 'PENDING_REVIEW' } }),
    prisma.product.count({ where: archivedWhere }),
    prisma.product.count({ where: stockAttentionWhere('OUT', scope) }),
    prisma.product.count({ where: stockAttentionWhere('LOW', scope) }),
  ]);
  // 탭을 옮기면 쪽 수가 줄어든다 — 그때 빈 표 대신 마지막 쪽을 준다
  const rows = await clampToLastPage(first, { page, pageSize: take, total }, readAt);

  return {
    rows: rows.map((p) => ({
      id: p.id, slug: p.slug, name: p.name,
      brandName: p.brand.name, categoryName: p.category.name,
      listPrice: won(p.listPrice),
      salePrice: p.salePrice === null ? null : won(p.salePrice),
      saleState: saleStateOf(p, listedAt),
      saleStartsAt: p.saleStartsAt,
      saleEndsAt: p.saleEndsAt,
      maxPerOrder: p.maxPerOrder,
      maxPerUser: p.maxPerUser,
      status: p.status,
      totalStock: p.variants.reduce((s, v) => s + v.stock, 0),
      /*
       * **급한 것부터.** 품절이 임박보다 먼저고, 같은 급이면 남은 것이 적은 쪽, 그다음 이름 순
       * (볼 때마다 순서가 달라지면 비교할 수 없다). 줄에는 앞의 둘만 적으므로 순서가 곧 눈에
       * 들어오는 것이다 — 품절이 끝줄에 있으면 아무도 못 본다.
       */
      stockAttention: p.variants
        .map((v) => ({ label: v.label, stock: v.stock, level: stockLevel(v.stock), waiting: v._count.restockAlerts }))
        .filter((v): v is AttentionOption => v.level !== 'OK')
        .sort((a, b) =>
          Number(b.level === 'OUT') - Number(a.level === 'OUT') ||
          a.stock - b.stock ||
          a.label.localeCompare(b.label, 'ko')),
      waitingRestock: p.variants.reduce((s, v) => s + v._count.restockAlerts, 0),
      createdAt: p.createdAt,
      reviewRequestedAt: p.reviewRequestedAt,
      publishRejection: p.publishRejection,
      archivedAt: p.deletedAt,
      archivedBy: p.archivedBy,
    })),
    total,
    awaitingReview,
    archivedCount,
    outOfStockCount,
    lowStockCount,
  };
}

// ── 상품 상세 (수정 화면) ──────────────────────────────────────

export interface AdminProductDetail {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly brandId: string;
  readonly brandName: string;
  readonly categoryId: string;
  readonly categoryName: string;
  readonly listPrice: Won;
  readonly salePrice: Won | null;
  /** 한도 둘 — 빈 칸이면 null */
  readonly maxPerOrder: number | null;
  readonly maxPerUser: number | null;
  /** 예약 할인의 창 — 화면이 KST 입력으로 되돌린다 */
  readonly saleStartsAt: Date | null;
  readonly saleEndsAt: Date | null;
  readonly status: string;
  /** 지난 반려 사유. 고치는 화면에서 보여야 무엇을 고칠지 안다. */
  readonly publishRejection: string | null;
  readonly variants: readonly {
    readonly id: string;
    readonly sku: string;
    readonly optionLabel: string;
    readonly stock: number;
    readonly isActive: boolean;
    /** 이 옵션의 재입고를 기다리는 사람 수 — 얼마나 채울지 정하는 자리에 놓는다 */
    readonly waitingRestock: number;
  }[];
}

export async function getAdminProductDetail(
  actor: Actor,
  productId: string,
): Promise<AdminProductDetail | null> {
  assertAdminQuery(actor, 'product:read');
  const scope = scopeOf(actor);

  const p = await prisma.product.findFirst({
    where: {
      id: productId,
      deletedAt: null,
      ...(scope ? { brand: { merchantId: scope } } : {}),
    },
    select: {
      id: true, slug: true, name: true, description: true,
      listPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true,
      maxPerOrder: true, maxPerUser: true,
      status: true, publishRejection: true,
      brand: { select: { id: true, name: true } },
      category: { select: { id: true, name: true } },
      variants: {
        orderBy: { sku: 'asc' },
        select: {
          id: true, sku: true, label: true, stock: true, isActive: true,
          // 기다리는 사람. 이미 알림을 받은 건은 끝난 건이라 뺀다
          _count: { select: { restockAlerts: { where: { notifiedAt: null } } } },
        },
      },
    },
  });
  if (!p) return null;

  return {
    id: p.id, slug: p.slug, name: p.name, description: p.description,
    brandId: p.brand.id, brandName: p.brand.name,
    categoryId: p.category.id, categoryName: p.category.name,
    listPrice: won(p.listPrice),
    salePrice: p.salePrice === null ? null : won(p.salePrice),
    saleStartsAt: p.saleStartsAt,
    saleEndsAt: p.saleEndsAt,
    maxPerOrder: p.maxPerOrder,
    maxPerUser: p.maxPerUser,
    status: p.status,
    publishRejection: p.publishRejection,
    variants: p.variants.map((v) => ({
      id: v.id, sku: v.sku, optionLabel: v.label, stock: v.stock, isActive: v.isActive,
      waitingRestock: v._count.restockAlerts,
    })),
  };
}
