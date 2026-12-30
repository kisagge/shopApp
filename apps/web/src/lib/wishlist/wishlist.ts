import 'server-only';
import { prisma } from '@shop/db';
import {
  isOnDisplay, priceDropPercent, sellingPriceOf,
  type MerchantStatus, type ProductStatus,
} from '@shop/core';

/**
 * 찜.
 *
 * 옵션이 아니라 **상품 단위**로 담는다. 찜은 "이 물건이 마음에 든다" 는
 * 표시이지 "이 사이즈를 사겠다" 는 결정이 아니다. 사이즈는 살 때 고르면 된다.
 *
 * 추가·삭제를 토글 하나로 두지 않고 나눈 이유: 토글은 같은 요청이 두 번
 * 가면 원래대로 돌아간다. 연타나 재시도에서 실제로 일어나는 일이고,
 * 그러면 화면과 서버가 어긋난다. 넣기와 빼기는 **몇 번을 해도 결과가 같다.**
 */

export const MAX_WISHLIST_ITEMS = 200;

export interface WishlistProduct {
  readonly productId: string;
  readonly slug: string;
  readonly name: string;
  readonly brand: string;
  readonly price: number;
  readonly listPrice: number;
  readonly imageUrl: string | null;
  readonly imageAlt: string | null;
  readonly soldOut: boolean;
  /** 판매가 내려간 상품. 목록에서 지우지 않고 표시만 한다 */
  readonly unavailable: boolean;
  /**
   * **찜한 뒤 몇 % 내렸는가.** 안 내렸으면 0.
   *
   * 기준은 찜할 때의 값(`wishedPrice`)이다 — 알림의 기준으로 재면 배치가 돈 뒤 사라져서, 알림을
   * 받고 들어온 사람에게 아무것도 안 보인다. 이 기능보다 먼저 찜한 줄은 기준이 없어 0 이다.
   */
  readonly droppedPercent: number;
  readonly addedAt: Date;
}

export class WishlistError extends Error {
  readonly vars = { max: MAX_WISHLIST_ITEMS } as const;

  constructor(readonly code: 'PRODUCT_NOT_FOUND' | 'TOO_MANY', readonly status: number) {
    super(code === 'TOO_MANY' ? 'err.wishlist.tooMany' : 'err.product.notFound');
    this.name = 'WishlistError';
  }
}

/**
 * **지금 못 사는가** — 품절이거나 매대에서 내려갔다.
 *
 * 줄은 둘을 나눠 적는다(기다리면 풀리는지가 다르다). 하나로 묶는 것은 **거를 때와 셀 때**다:
 * 손님의 질문이 "지금 못 사는 게 뭐지" 하나이기 때문이다.
 *
 * **판정을 두 벌로 두지 않는다.** 목록이 거르는 것과 마이페이지 뱃지가 세는 것이 다른 답을 내면,
 * 뱃지에 3 이 떠서 들어갔는데 아무것도 없는 화면을 만난다 — 리뷰 뱃지에서 이미 겪어 그쪽은
 * 조건을 목록에서 가져오게 해 두었다.
 */
export const isUnbuyable = (item: { readonly soldOut: boolean; readonly unavailable: boolean }): boolean =>
  item.soldOut || item.unavailable;

/** 상품 한 줄에서 "살 수 있는가" 에 필요한 칸만 */
const BUYABLE_SELECT = {
  status: true, deletedAt: true, publishedAt: true,
  brand: { select: { merchant: { select: { status: true } } } },
  variants: { where: { isActive: true }, select: { stock: true } },
} as const;

type BuyableRow = {
  status: ProductStatus;
  deletedAt: Date | null;
  publishedAt: Date | null;
  brand: { merchant: { status: MerchantStatus } | null };
  variants: { stock: number }[];
};

/** 그 칸들로 두 표시를 낸다 — 목록과 셈이 같은 함수를 쓴다 */
function buyabilityOf(p: BuyableRow): { soldOut: boolean; unavailable: boolean } {
  return {
    /*
     * **살 수 있는 옵션이 하나도 없으면 품절이다.**
     *
     * 전에는 `variants.length > 0` 을 앞에 두어, 파는 옵션이 **아예 없는** 상품은 품절로도
     * 판매중지로도 안 셌다 — 목록에서 멀쩡해 보이는데 눌러 들어가면 담을 것이 없다. 돌연변이가
     * 그 가지를 짚었고(아무 검사도 안 졌다), 비어 있는 것을 "다 품절" 로 읽는 쪽이 참이다.
     */
    soldOut: p.variants.every((v) => v.stock <= 0),
    unavailable: !isOnDisplay({
      deletedAt: p.deletedAt,
      publishedAt: p.publishedAt,
      status: p.status,
      // 자사 브랜드면 승인을 물을 상대가 없다
      merchantStatus: p.brand.merchant?.status ?? null,
    }),
  };
}

/**
 * **지금 못 사는 찜이 몇인가** — 마이페이지 뱃지가 쓴다.
 *
 * 목록과 같은 판정을 쓰고(`buyabilityOf`), 같은 상한까지만 센다. 셈을 SQL 로 내리면 매대 판정을
 * 두 벌로 적게 된다 — core 의 `isOnDisplay` 가 가맹점 상태까지 보는데 그 조건을 SQL 에 옮겨
 * 적으면 한쪽만 고쳐지는 날이 온다.
 */
export async function countUnbuyableWishlist(userId: string): Promise<number> {
  const rows = await prisma.wishlistItem.findMany({
    where: { userId },
    take: MAX_WISHLIST_ITEMS,
    select: { product: { select: BUYABLE_SELECT } },
  });
  return rows.filter((row) => isUnbuyable(buyabilityOf(row.product))).length;
}

/** 찜에 넣는다. 이미 있으면 아무 일도 없다. */
export async function addToWishlist(userId: string, productId: string): Promise<void> {
  const product = await prisma.product.findFirst({
    where: { id: productId, deletedAt: null },
    /*
     * **찜하는 순간의 파는 값을 적어 둔다** — 가격 인하 알림의 기준이다. 창을 함께 읽는 까닭은
     * 예약 세일 때문이다: 안 읽으면 `sellingPriceOf` 가 '창 없음' 으로 보고 **아직 시작도 안 한
     * 세일가**를 기준으로 적어, 세일이 실제로 열려도 "안 내렸다" 가 된다.
     */
    select: { id: true, listPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true },
  });
  if (!product) throw new WishlistError('PRODUCT_NOT_FOUND', 404);

  const count = await prisma.wishlistItem.count({ where: { userId } });
  if (count >= MAX_WISHLIST_ITEMS) throw new WishlistError('TOO_MANY', 409);

  // 유니크 제약이 중복을 막는다. 이미 있으면 조용히 넘어간다 —
  // "이미 찜했습니다" 는 오류가 아니라 원하던 상태다.
  /*
   * **이미 찜한 줄의 기준은 건드리지 않는다.** 다시 찜하기를 눌렀다고 기준을 지금 값으로
   * 올리면, 값이 내린 뒤에 누른 사람은 그 인하를 영영 못 듣는다.
   */
  const price = sellingPriceOf(product, new Date());

  await prisma.wishlistItem.upsert({
    where: { userId_productId: { userId, productId } },
    update: {},
    create: {
      userId, productId,
      /*
       * **기준이 둘이다.** `wishedPrice` 는 화면이 "찜한 뒤 N% 내렸어요" 를 말하는 기준이라 한 번
       * 적고 안 움직이고, `noticedPrice` 는 알림이 "지난번 알려 준 값" 을 재는 기준이라 알릴
       * 때마다 움직인다. 처음에는 둘 다 같은 값이다.
       */
      wishedPrice: price,
      noticedPrice: price,
    },
  });
}

/** 찜에서 뺀다. 없어도 아무 일도 없다. */
export async function removeFromWishlist(userId: string, productId: string): Promise<void> {
  await prisma.wishlistItem.deleteMany({ where: { userId, productId } });
}

/**
 * 찜 목록.
 *
 * 판매가 내려간 상품도 지우지 않고 표시만 바꾼다. 조용히 사라지면
 * 사용자는 자기가 찜을 지운 줄 안다.
 *
 * **매대에 서 있는가는 core 가 판단한다**(isOnDisplay). 여기서 손으로 적어 두었더니 한 칸이 빠져
 * 있었다 — 검수 대기(PENDING_REVIEW)를 "살 수 있음" 으로 읽어서, 가맹점이 고치려고 상품을 내린
 * 사이에 찜 목록은 멀쩡한 카드를 그렸다. 누르면 매대 조회가 걸러 404 다. 바로 그 어긋남 때문에
 * 판단을 한 곳으로 모은 것이다(core 주석: 셋이 각자 적었더니 하나가 다른 답을 냈다).
 */
export async function getWishlist(userId: string): Promise<WishlistProduct[]> {
  const now = new Date();
  const rows = await prisma.wishlistItem.findMany({
    where: { userId },
    orderBy: { createdAt: 'desc' },
    take: MAX_WISHLIST_ITEMS,
    select: {
      createdAt: true,
      // 화면이 "찜한 뒤 N% 내렸어요" 를 말하는 기준 — 안 읽으면 모든 줄이 0 이 된다
      wishedPrice: true,
      product: {
        select: {
          id: true, slug: true, name: true, status: true,
          listPrice: true, salePrice: true, deletedAt: true, publishedAt: true,
          // 창을 안 읽으면 `saleIsOn` 이 '창 없음' 으로 보고 예약 세일을 늘 적용한다
          saleStartsAt: true, saleEndsAt: true,
          brand: { select: { name: true, merchant: { select: { status: true } } } },
          images: { select: { url: true, alt: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
          variants: { where: { isActive: true }, select: { stock: true } },
        },
      },
    },
  });

  return rows.map((row) => {
    const p = row.product;
    const image = p.images[0];
    const price = sellingPriceOf(p, now);
    return {
      productId: p.id,
      slug: p.slug,
      name: p.name,
      brand: p.brand.name,
      price,
      // 찜한 뒤 내린 몫. 기준이 없는 옛 줄은 0 이다 — 판정은 코어가 한다
      droppedPercent: row.wishedPrice === null ? 0 : priceDropPercent(row.wishedPrice, price),
      listPrice: p.listPrice,
      imageUrl: image?.url ?? null,
      imageAlt: image?.alt ?? null,
      ...buyabilityOf(p),
      addedAt: row.createdAt,
    };
  });
}

/**
 * 이 사용자가 찜한 상품 id 들.
 *
 * 목록 화면이 카드마다 따로 물어보면 상품 수만큼 쿼리가 나간다.
 * 한 번에 받아 두고 카드는 그 집합만 본다.
 */
export async function getWishlistedIds(
  userId: string,
  productIds: readonly string[],
): Promise<Set<string>> {
  if (productIds.length === 0) return new Set();
  const rows = await prisma.wishlistItem.findMany({
    where: { userId, productId: { in: [...productIds] } },
    select: { productId: true },
  });
  return new Set(rows.map((r) => r.productId));
}
