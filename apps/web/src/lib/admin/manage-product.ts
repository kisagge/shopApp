import 'server-only';
import { prisma } from '@shop/db';
import {
  canManageProduct, merchantScope, becameAvailable, leftLowStock, hasPermission,
  needsPublishPermission, isVisibleStatus, needsReturnAddressFor, PUBLISH_PERMISSION,
  type Actor, type ProductStatus,
  searchTextFor, sellingPriceOf, isSlugTaken,
} from '@shop/core';
import { notifyRestocked } from '~/lib/restock/notify';
import { clearLowStockDone } from '~/lib/notifications/low-stock';
import { hasReturnAddress, ownersWithReturnAddress } from '~/lib/orders/return-address';
import { notifyProductReviewed } from '~/lib/notifications/product-review';
import { recordAudit } from '~/lib/audit';
import {
  PRODUCT_ERROR_MESSAGE,
  type CreateProductInput, type UpdateProductInput, type UpdateStockInput,
  type ProductErrorCode,
} from '@shop/contract';

/**
 * 가격 세 값을 한 번에 만든다.
 *
 * sellingPrice 는 salePrice ?? listPrice 인 파생값인데, 정렬과 범위 필터
 * 때문에 컬럼으로 저장한다. **가격을 바꾸는 모든 경로가 이 함수를 거쳐야**
 * 값이 어긋나지 않는다. 따로 계산해 쓰지 말 것.
 */
/**
 * 이 주소를 쓸 수 있는가.
 *
 * **지금 쓰는 주소만 보면 모자란다.** 남이 버리고 간 주소를 새로 집어 가면
 * 그 주소가 한쪽에서는 새 주인을 가리키고 다른 쪽에서는 옛 주인으로 넘긴다.
 * 만들 때와 고칠 때가 같은 규칙을 쓰도록 한 곳에 둔다.
 */
export async function slugTaken(slug: string, selfId?: string): Promise<boolean> {
  const [live, history] = await Promise.all([
    prisma.product.findUnique({ where: { slug }, select: { id: true } }),
    prisma.productSlug.findUnique({ where: { slug }, select: { productId: true } }),
  ]);
  return isSlugTaken({
    liveOwnerId: live?.id ?? null,
    historyOwnerId: history?.productId ?? null,
    selfId,
  });
}

/**
 * 가격 넷을 함께 쓴다 — 정가·할인가·창 둘. 그리고 색인용 파생값.
 *
 * **`sellingPrice` 는 지금 시각의 답이다.** 예약 할인이 생기면서 이 칸은 쓰기 없이도 낡는다
 * (창이 열리거나 닫히는 순간). 경계에서 뒤집는 것은 배치가 하고, 돈의 진실은 언제나
 * `sellingPriceOf(product, now)` 다 — 이 칸은 정렬·범위 필터용 색인이다.
 */
function priceFields(input: {
  listPrice: number;
  salePrice: number | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
}) {
  return {
    listPrice: input.listPrice,
    salePrice: input.salePrice,
    saleStartsAt: input.saleStartsAt,
    saleEndsAt: input.saleEndsAt,
    // 파생 규칙은 core 에 있다 — 시드도 같은 것을 쓴다
    sellingPrice: sellingPriceOf(input, new Date()),
  };
}

/** ISO 글자(계약이 받는 모양)를 날짜로. 빈 값은 null 이다 */
const asDate = (value: string | null | undefined): Date | null =>
  value === null || value === undefined ? null : new Date(value);

/**
 * **창이 있으면 할인가가 있어야 한다.** 합친 뒤에야 알 수 있어서 여기서 본다 — 계약은 보낸 것만
 * 보므로, 창만 보내고 할인가를 안 보낸 부분 수정은 거기서 판단할 수 없다. 할인가 없는 창은
 * 아무 일도 하지 않으면서 "할인 예약됨" 처럼 보이는 상태다.
 */
function assertSaleWindow(merged: {
  listPrice: number;
  salePrice: number | null;
  saleStartsAt: Date | null;
  saleEndsAt: Date | null;
}): void {
  /*
   * **할인가가 정가보다 크면 안 된다 — 이것도 합친 뒤에야 알 수 있다.**
   *
   * 계약에는 그 규칙이 있지만(createProductSchema 의 priceRule) **보낸 것만** 본다 — 할인가만
   * 보낸 부분 수정은 정가를 모르니 거기서 판단할 수 없다. 그래서 통과했고, `sellingPrice` 가
   * 정가보다 높아져 **정가보다 비싸게 팔렸다.** 창 규칙의 바로 옆자리인데 한쪽만 막혀 있었다.
   */
  if (merged.salePrice !== null && merged.salePrice > merged.listPrice) {
    throw new ProductError('SALE_PRICE_ABOVE_LIST', 400);
  }

  const hasWindow = merged.saleStartsAt !== null || merged.saleEndsAt !== null;
  if (hasWindow && merged.salePrice === null) throw new ProductError('SALE_WINDOW_INVALID', 400);
  if (
    merged.saleStartsAt !== null &&
    merged.saleEndsAt !== null &&
    merged.saleEndsAt.getTime() <= merged.saleStartsAt.getTime()
  ) {
    throw new ProductError('SALE_WINDOW_INVALID', 400);
  }
}

// 검색 대상 문자열을 만드는 규칙은 core 에 있다 — 시드도 같은 것을 쓴다
export { searchTextFor };

export class ProductError extends Error {
  constructor(readonly code: ProductErrorCode, readonly status = 409) {
    super(PRODUCT_ERROR_MESSAGE[code]);
    this.name = 'ProductError';
  }
}

/**
 * 이 브랜드에 상품을 등록·수정할 수 있는가.
 *
 * **권한만 보면 안 된다.** 가맹점은 product:write 를 갖고 있지만 남의 브랜드는
 * 건드릴 수 없다. core 의 canManageProduct 가 두 층을 함께 본다.
 */
async function assertBrandAllowed(
  actor: Actor,
  brandId: string,
): Promise<{ name: string; merchantId: string | null }> {
  const brand = await prisma.brand.findUnique({
    where: { id: brandId },
    // 이름도 함께 가져온다 — searchText 를 만들 때 필요하다
    select: { merchantId: true, name: true },
  });
  if (!brand) throw new ProductError('BRAND_NOT_ALLOWED', 403);
  if (!canManageProduct(actor, { merchantId: brand.merchantId })) {
    throw new ProductError('BRAND_NOT_ALLOWED', 403);
  }
  // 판매처도 함께 돌려준다 — 돌려받을 곳(반품지)이 있는지 묻는 자리가 쓴다
  return { name: brand.name, merchantId: brand.merchantId };
}

/**
 * 매대에 올릴 수 있는 사람인가.
 *
 * `product:publish` 는 권한 표에만 있고 **어디서도 검사하지 않았다.**
 * 그래서 상품을 쓸 수 있는 사람은 누구나 그대로 매대에 올릴 수 있었다.
 *
 * 판단은 core 가 한다 — 무엇이 "게시" 인지(어떤 상태가 매대에 보이는지)는
 * 정책이고, 여기서 다시 적으면 스토어프론트 조회와 어긋난다.
 */
function assertCanPublish(
  actor: Actor,
  to: ProductStatus | undefined,
  publishedAt: Date | null,
): void {
  if (to === undefined) return;
  if (!needsPublishPermission({ to, publishedAt })) return;
  if (!hasPermission(actor, PUBLISH_PERMISSION)) {
    throw new ProductError('PUBLISH_NOT_ALLOWED', 403);
  }
}

/**
 * **돌려받을 곳이 있어야 팔 수 있다.**
 *
 * 반품지가 없는 판매처의 상품도 매대에 올라갔다. 팔리고 나서 손님이 반품을 신청하면 그제서야 드러나는데
 * (승인을 누르려다 막힌다), 그때는 물건이 이미 손님 집에 있고 신청은 대기열에 갇힌다.
 *
 * **올라가는 길목에서만 묻는다**(core needsReturnAddressFor) — 이미 팔고 있는 상품의 설명을 고치는 일까지
 * 막으면 그건 이 규칙이 막으려던 일이 아니다.
 */
async function assertReturnAddress(
  merchantId: string | null,
  move: { from: ProductStatus; to: ProductStatus | undefined },
): Promise<void> {
  if (!needsReturnAddressFor(move)) return;
  if (await hasReturnAddress(merchantId)) return;
  throw new ProductError('RETURN_ADDRESS_REQUIRED', 409);
}

export async function createProduct(actor: Actor, input: CreateProductInput) {
  const brand = await assertBrandAllowed(actor, input.brandId);

  const category = await prisma.category.findUnique({
    where: { id: input.categoryId }, select: { id: true },
  });
  if (!category) throw new ProductError('CATEGORY_NOT_FOUND', 400);

  if (await slugTaken(input.slug)) throw new ProductError('SLUG_TAKEN', 409);

  /** 등록은 보낸 값이 전부다 — 합칠 것이 없다 */
  const fresh = {
    listPrice: input.listPrice,
    salePrice: input.salePrice,
    saleStartsAt: asDate(input.saleStartsAt),
    saleEndsAt: asDate(input.saleEndsAt),
  };
  assertSaleWindow(fresh);

  // 새 상품은 게시된 적이 없다. 곧바로 매대 상태로 만들려면 권한이 필요하다.
  assertCanPublish(actor, input.status, null);
  // 그리고 돌려받을 곳이 있어야 한다 — 새 상품은 아무 데도 올라가 있지 않은 자리에서 출발한다
  await assertReturnAddress(brand.merchantId, { from: 'DRAFT', to: input.status });

  return prisma.product.create({
    data: {
      slug: input.slug,
      name: input.name,
      description: input.description,
      brandId: input.brandId,
      categoryId: input.categoryId,
      maxPerOrder: input.maxPerOrder,
      maxPerUser: input.maxPerUser,
      ...priceFields(fresh),
      searchText: searchTextFor({ name: input.name, brandName: brand.name }),
      status: input.status,
      /*
       * 게시 시각은 **매대에 보이는 상태일 때만** 찍는다.
       *
       * "DRAFT 가 아니면" 으로 두면 HIDDEN 이나 검수 대기에도 찍힌다. 그건
       * 원래도 어긋난 값이었지만, 이제는 구멍이 된다 — publishedAt 이 있으면
       * 검수를 통과한 상품으로 보므로, 가맹점이 검수 대기로 한 번 저장한 뒤
       * 스스로 판매중으로 올릴 수 있게 된다.
       */
      publishedAt: isVisibleStatus(input.status) ? new Date() : null,
      // 검수를 요청한 시각. 대기줄을 오래된 순으로 꺼내는 데 쓴다.
      reviewRequestedAt: input.status === 'PENDING_REVIEW' ? new Date() : null,
    },
    select: { id: true, slug: true, name: true, status: true },
  });
}

/** 감사 로그에 남길 변경 전 상태 */
async function loadProductForAudit(actor: Actor, productId: string) {
  const scope = merchantScope(actor);
  if (scope === undefined) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  const product = await prisma.product.findFirst({
    where: {
      id: productId,
      deletedAt: null,
      ...(scope ? { brand: { merchantId: scope } } : {}),
    },
    select: {
      id: true, slug: true, name: true, description: true,
      listPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true, status: true,
      brandId: true, categoryId: true, publishedAt: true,
      brand: { select: { merchantId: true } },
    },
  });
  if (!product) throw new ProductError('PRODUCT_NOT_FOUND', 404);
  return product;
}

export async function updateProduct(
  actor: Actor,
  productId: string,
  input: UpdateProductInput,
) {
  const before = await loadProductForAudit(actor, productId);

  if (!canManageProduct(actor, { merchantId: before.brand.merchantId })) {
    throw new ProductError('BRAND_NOT_ALLOWED', 403);
  }
  // 브랜드를 옮기는 경우 **옮겨 갈 브랜드도** 확인해야 한다.
  // 그러지 않으면 자기 브랜드 상품을 남의 브랜드로 밀어 넣을 수 있다.
  let brandName: string | null = null;
  /** 브랜드를 옮기는 중이면 옮겨 갈 판매처. 그러지 않으면 지금 판매처다 */
  let owner: string | null = before.brand.merchantId;
  if (input.brandId && input.brandId !== before.brandId) {
    const moving = await assertBrandAllowed(actor, input.brandId);
    brandName = moving.name;
    owner = moving.merchantId;
  }

  // 이름이나 브랜드가 바뀌면 검색 문자열을 다시 만든다.
  // 바뀌지 않은 쪽은 지금 값을 그대로 읽어 와야 한다.
  const nameChanged = input.name !== undefined && input.name !== before.name;
  const brandChanged = brandName !== null;
  if (nameChanged || brandChanged) {
    brandName ??= (
      await prisma.brand.findUniqueOrThrow({
        where: { id: before.brandId },
        select: { name: true },
      })
    ).name;
  }

  const renaming = Boolean(input.slug) && input.slug !== before.slug;
  if (renaming && (await slugTaken(input.slug!, productId))) {
    throw new ProductError('SLUG_TAKEN', 409);
  }

  /*
   * **창은 저장된 값과 합쳐서 본다.** 창만 보내고 할인가는 안 보낸 부분 수정이 있어서, 계약은
   * 그것을 판단할 수 없다(보낸 것만 본다).
   */
  const merged = {
    listPrice: input.listPrice ?? before.listPrice,
    salePrice: input.salePrice !== undefined ? input.salePrice : before.salePrice,
    /*
     * **읽히지 않은 칸은 "창 없음" 이다.** 타입으로는 `Date | null` 인데 흉내가 그 칸을 빼면
     * `undefined` 가 들어와 `.getTime()` 에서 터졌다(검사 두 파일이 그 모양이었다). 창이 없는
     * 행과 칸을 안 읽은 행은 여기서 같게 본다 — 날것의 TypeError 보다 낫다.
     */
    saleStartsAt: input.saleStartsAt !== undefined ? asDate(input.saleStartsAt) : (before.saleStartsAt ?? null),
    saleEndsAt: input.saleEndsAt !== undefined ? asDate(input.saleEndsAt) : (before.saleEndsAt ?? null),
  };
  assertSaleWindow(merged);

  assertCanPublish(actor, input.status, before.publishedAt);
  // 옮겨 가는 중이면 **옮겨 갈** 판매처의 반품지를 본다 — 거기로 돌아올 물건이다
  await assertReturnAddress(owner, { from: before.status, to: input.status });

  // 같은 이유로 여기서도 "DRAFT 가 아니면" 이 아니라 "매대에 보이면" 이다
  const goingPublic = input.status !== undefined && isVisibleStatus(input.status);

  /*
   * **옛 주소를 기록하는 것과 이름을 바꾸는 것은 함께 일어나야 한다.**
   *
   * 따로 두면 하나만 성공했을 때 링크가 죽거나(기록 실패), 살아 있는 주소가
   * 옛 주소로 기록된다(수정 실패). 둘 다 조용한 고장이라 트랜잭션으로 묶는다.
   *
   * 되돌아온 주소는 기록에서 지운다 — a → b → a 로 돌아왔으면 a 는 이제 지금
   * 주소이고, 기록에 남겨 두면 자기 자신으로 넘기는 고리가 된다.
   */
  const after = await prisma.$transaction(async (tx) => {
    const updated = await tx.product.update({
    where: { id: productId },
    data: {
      ...(input.slug !== undefined ? { slug: input.slug } : {}),
      ...(input.name !== undefined ? { name: input.name } : {}),
      ...(input.description !== undefined ? { description: input.description } : {}),
      ...(input.brandId !== undefined ? { brandId: input.brandId } : {}),
      ...(input.categoryId !== undefined ? { categoryId: input.categoryId } : {}),
      ...(input.maxPerOrder !== undefined ? { maxPerOrder: input.maxPerOrder } : {}),
      ...(input.maxPerUser !== undefined ? { maxPerUser: input.maxPerUser } : {}),
      // 둘 중 하나만 바뀌어도 판매가가 달라지므로 셋을 함께 다시 쓴다.
      // 보내지 않은 쪽은 기존 값을 그대로 쓴다.
      // 넷 중 하나만 바뀌어도 파는 가격이 달라지므로 함께 다시 쓴다.
      // 보내지 않은 쪽은 기존 값을 그대로 쓴다.
      ...(input.listPrice !== undefined ||
      input.salePrice !== undefined ||
      input.saleStartsAt !== undefined ||
      input.saleEndsAt !== undefined
        ? priceFields(merged)
        : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(nameChanged || brandChanged
        ? { searchText: searchTextFor({ name: input.name ?? before.name, brandName: brandName! }) }
        : {}),
      // 처음 공개할 때만 게시 시각을 찍는다. 다시 공개할 때 덮어쓰면
      // "신상품" 판정이 되살아난다.
      ...(goingPublic && before.publishedAt === null ? { publishedAt: new Date() } : {}),
      /*
       * 검수를 다시 요청하면 시각을 새로 찍고 **지난 반려 사유를 지운다.**
       * 남겨 두면 고쳐서 다시 올린 상품에 옛 반려 사유가 붙어 있어, 가맹점도
       * 운영진도 지금 상태인 줄 안다.
       */
      ...(input.status === 'PENDING_REVIEW'
        ? { reviewRequestedAt: new Date(), publishRejection: null }
        : {}),
    },
    select: {
      id: true, slug: true, name: true, description: true,
      listPrice: true, salePrice: true, saleStartsAt: true, saleEndsAt: true,
      status: true, brandId: true, categoryId: true,
    },
    });

    if (renaming) {
      await tx.productSlug.upsert({
        where: { slug: before.slug },
        create: { slug: before.slug, productId },
        update: { productId },
      });
      await tx.productSlug.deleteMany({ where: { slug: input.slug! } });
    }

    return updated;
  });

  return { before, after };
}

/**
 * 재고 조정.
 *
 * 주문의 재고 차감과 달리 여기서는 **덮어쓴다** — 실사 결과를 반영하는
 * 동작이라 증감이 아니라 절대값이 맞다. 읽은 뒤 팔린 수량을 지우지 않도록,
 * 읽은 값(expectedStock)을 주면 그 값일 때만 쓴다.
 */
export async function updateStock(actor: Actor, productId: string, input: UpdateStockInput) {
  const before = await loadProductForAudit(actor, productId);
  if (!canManageProduct(actor, { merchantId: before.brand.merchantId })) {
    throw new ProductError('BRAND_NOT_ALLOWED', 403);
  }

  const ids = input.variants.map((v) => v.variantId);
  const owned = await prisma.productVariant.findMany({
    where: { id: { in: ids }, productId },
    select: { id: true, sku: true, stock: true },
  });
  // 남의 상품 변형 id 를 끼워 넣어 재고를 조작할 수 없게 한다
  if (owned.length !== ids.length) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  /*
   * **읽은 값을 주면 그 값일 때만 쓴다.** 덮어쓰기라 읽은 뒤 팔린 수량이 사라질 수 있다 — 재고 표를
   * 열어 두고 한참 뒤 저장하거나, 내려받은 파일을 나중에 올리면 그렇다. 한 줄이라도 어긋나면 이
   * 상품의 변경을 통째로 되돌린다 — 반만 들어가면 무엇이 적용됐는지 알 수 없다.
   */
  await prisma.$transaction(async (tx) => {
    for (const v of input.variants) {
      const { count } = await tx.productVariant.updateMany({
        where: { id: v.variantId, ...(v.expectedStock === undefined ? {} : { stock: v.expectedStock }) },
        data: { stock: v.stock, ...(v.isActive === undefined ? {} : { isActive: v.isActive }) },
      });
      if (count === 0) throw new ProductError('STOCK_CHANGED', 409);
    }
  });

  /**
   * 재입고 알림.
   *
   * **없다가 생긴 것만** 고른다. "재고가 0보다 크다" 로 판단하면 10에서
   * 8로 줄이는 평범한 수정에도 알림이 나간다.
   *
   * 트랜잭션 밖에서 부르고 실패해도 삼킨다. 재고는 팔기 위한 값이고
   * 알림은 곁다리다 — 알림이 안 나갔다고 재고 수정이 되돌아가면 안 된다.
   */
  const restocked = input.variants
    .filter((v) => {
      const was = owned.find((o) => o.id === v.variantId);
      return was !== undefined && becameAvailable(was.stock, v.stock);
    })
    .map((v) => v.variantId);

  if (restocked.length > 0) {
    try {
      await notifyRestocked(restocked);
    } catch (error) {
      console.error('[restock] 알림 실패', { variantIds: restocked }, error);
    }
  }

  /*
   * **채웠으니 "재고가 부족하다" 는 끝난 일이다.**
   *
   * 기준 위로 올라온 옵션이 있을 때만 묻는다(core leftLowStock) — 10을 8로 고치는 평범한 수정에는
   * 애초에 닫을 알림이 없다. 닫을 수 있는지(그 가게에 남은 재고 할 일이 없는지)는 그쪽이 본다.
   */
  const refilled = input.variants.some((v) => {
    const was = owned.find((o) => o.id === v.variantId);
    return was !== undefined && leftLowStock(was.stock, v.stock);
  });
  if (refilled) await clearLowStockDone(before.brand.merchantId);

  return {
    before: owned.map((o) => ({ sku: o.sku, stock: o.stock })),
    after: input.variants.map((v) => ({
      sku: owned.find((o) => o.id === v.variantId)?.sku ?? v.variantId,
      stock: v.stock,
    })),
  };
}

/**
 * 재고 수정 + 감사 로그.
 *
 * **상품 화면의 재고 수정과 일괄 수정이 이것 하나를 쓴다.** 감사 로그를 창구에서 남기면 일괄 창구를
 * 만들 때 그 줄을 옮겨 적어야 하고, 빠뜨리면 수백 개 옵션의 재고가 **누가 바꿨는지 모르게** 바뀐다.
 * 송장 일괄 등록이 registerShipmentAudited 를 쓰는 것과 같은 이유다.
 */
export async function updateStockAudited(
  actor: Actor,
  productId: string,
  input: UpdateStockInput,
  request: Request,
) {
  const result = await updateStock(actor, productId, input);
  await recordAudit({
    actor,
    action: 'product.stock',
    targetType: 'product',
    targetId: productId,
    before: { variants: result.before },
    after: { variants: result.after },
    request,
  });
  return result;
}

/** 상품 등록 폼이 쓰는 선택지. 가맹점에게는 자기 브랜드만 준다. */
export async function getProductFormOptions(actor: Actor) {
  const scope = merchantScope(actor);
  if (scope === undefined) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  const [brands, categories] = await Promise.all([
    prisma.brand.findMany({
      where: scope ? { merchantId: scope } : {},
      orderBy: { name: 'asc' },
      // 판매처까지 — 그 판매처에 반품지가 있어야 이 브랜드 상품을 매대에 올릴 수 있다
      select: { id: true, name: true, merchantId: true },
    }),
    prisma.category.findMany({
      // 상품은 말단 카테고리에만 붙인다. 상위에 붙이면 목록 필터가 어긋난다.
      where: { children: { none: {} } },
      /*
       * **머리 메뉴와 같은 순서로 세운다.** slug 로 줄 세우고 있어서 운영자가 정한
       * 순서(sortOrder)가 이 목록에서만 뒤집혀 있었다 — 매대에서는 코트·패딩·자켓인데
       * 폼에서는 영문 주소 순이었다. 이제 순서를 고칠 수 있게 되었으니 더 그렇다.
       */
      orderBy: [{ sortOrder: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, parent: { select: { name: true } } },
    }),
  ]);

  /*
   * **고를 수 없는 것은 감춘다.** 반품지가 없는 브랜드를 고르면 폼이 매대 상태를 내놓지 않는다 — 서버도
   * 같은 검사를 하지만(assertReturnAddress), 눌러 본 뒤에야 안 된다는 것을 아는 것은 안내가 아니다.
   */
  const withAddress = await ownersWithReturnAddress(brands.map((b) => b.merchantId));

  return {
    brands: brands.map((b) => ({
      id: b.id,
      name: b.name,
      merchantId: b.merchantId,
      canSell: withAddress.has(b.merchantId),
    })),
    categories: categories.map((c) => ({
      id: c.id,
      label: c.parent ? `${c.parent.name} > ${c.name}` : c.name,
    })),
  };
}

/** 옵션 추가. 옵션이 없는 상품은 장바구니에 담을 수 없으므로 등록 직후 필요하다. */
export async function createVariant(
  actor: Actor,
  productId: string,
  input: { sku: string; optionLabel: string; stock: number },
) {
  const product = await loadProductForAudit(actor, productId);
  if (!canManageProduct(actor, { merchantId: product.brand.merchantId })) {
    throw new ProductError('BRAND_NOT_ALLOWED', 403);
  }

  const taken = await prisma.productVariant.findUnique({
    where: { sku: input.sku }, select: { id: true },
  });
  if (taken) throw new ProductError('SKU_TAKEN', 409);

  return prisma.productVariant.create({
    data: {
      productId,
      sku: input.sku,
      label: input.optionLabel,
      stock: input.stock,
    },
    select: { id: true, sku: true, label: true, stock: true },
  });
}

/**
 * 게시 검수 처리.
 *
 * 운영진이 대기줄의 상품을 매대에 올리거나 되돌린다. 상태를 그냥 고치는
 * 것과 나눠 둔 이유는 **되돌릴 때 사유가 필요하기 때문**이다 — 이유 없이
 * DRAFT 로 내려보내면 가맹점은 무엇을 고쳐야 할지 알 수 없고, 그대로 다시
 * 올려서 같은 일이 반복된다.
 */
export async function reviewProduct(
  actor: Actor,
  productId: string,
  input: { approve: boolean; reason?: string | null },
) {
  if (!hasPermission(actor, PUBLISH_PERMISSION)) {
    throw new ProductError('PUBLISH_NOT_ALLOWED', 403);
  }

  const before = await prisma.product.findFirst({
    where: { id: productId, deletedAt: null },
    // 판매처까지 읽는다 — 돌려받을 곳이 있는지 물어야 한다
    select: { id: true, name: true, status: true, publishedAt: true, brand: { select: { merchantId: true } } },
  });
  if (!before) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  // 대기줄에 없는 상품을 처리하면 다른 운영자가 이미 본 것을 두 번 처리한다
  if (before.status !== 'PENDING_REVIEW') throw new ProductError('NOT_AWAITING_REVIEW', 409);

  const reason = input.reason?.trim() ?? '';
  if (!input.approve && reason.length === 0) {
    throw new ProductError('REJECT_REASON_REQUIRED', 400);
  }

  /*
   * **승인은 곧 매대다 — 여기서 한 번 더 묻는다.**
   *
   * 검수를 요청할 때 이미 막는데(가맹점이 스스로 고칠 수 있는 자리다), 이 규칙이 생기기 전에 줄을 선
   * 상품들은 그 문을 지나지 않았다. 그것까지 그냥 올리면 규칙이 새 상품에만 적용되는 셈이 된다.
   *
   * 반려는 묻지 않는다 — 매대로 가는 길이 아니다.
   */
  if (input.approve) {
    await assertReturnAddress(before.brand.merchantId, { from: 'DRAFT', to: 'ACTIVE' });
  }

  const after = await prisma.product.update({
    where: { id: productId },
    data: input.approve
      ? {
          status: 'ACTIVE',
          reviewRequestedAt: null,
          publishRejection: null,
          // 최초 게시에만 찍는다. 두 번째부터는 검수를 다시 받지 않는다.
          ...(before.publishedAt === null ? { publishedAt: new Date() } : {}),
        }
      : { status: 'DRAFT', reviewRequestedAt: null, publishRejection: reason },
    select: { id: true, name: true, status: true, publishRejection: true },
  });

  /*
   * **고친 뒤에 알린다.** 알림이 실패해도 검수는 끝난 것이고, 되돌릴 일이
   * 아니다(함수 스스로 삼킨다). 재입고 알림을 재고 트랜잭션 밖에서 부르는
   * 것과 같은 자리다.
   */
  await notifyProductReviewed({
    productId: after.id,
    productName: after.name,
    approved: input.approve,
    reason,
  });

  return { before, after };
}
