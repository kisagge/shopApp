import 'server-only';
import { prisma } from '@shop/db';
import { withScopeLock } from '~/lib/db/scope-lock';
import {
  canManageProduct, merchantScope, imageObjectKey,
  defaultAlt, resequence, ImageError, MAX_IMAGES_PER_PRODUCT,
  type Actor,
} from '@shop/core';
import { replaceImage, discardImageKeys } from '~/lib/images/upload-files';
import { ProductError } from './manage-product';

/**
 * 상품 이미지 관리.
 *
 * 저장소와 DB 두 곳에 쓰는 일이라 **어긋나는 순간**을 정해 둬야 한다.
 * 여기서는 저장소 먼저, DB 나중이다. 그러면 최악의 경우 아무도 참조하지 않는
 * 객체가 남는데, 반대 순서로 하면 DB 가 없는 이미지를 가리켜 화면이 깨진다.
 * 고아 객체는 조용하고, 깨진 이미지는 고객에게 보인다.
 */

export interface ProductImageRow {
  readonly id: string;
  readonly url: string;
  readonly alt: string;
  readonly sortOrder: number;
}

async function loadProduct(actor: Actor, productId: string) {
  const scope = merchantScope(actor);
  if (scope === undefined) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  const product = await prisma.product.findFirst({
    where: {
      id: productId,
      deletedAt: null,
      ...(scope ? { brand: { merchantId: scope } } : {}),
    },
    select: {
      id: true, name: true,
      brand: { select: { name: true, merchantId: true } },
      _count: { select: { images: true } },
    },
  });
  if (!product) throw new ProductError('PRODUCT_NOT_FOUND', 404);
  if (!canManageProduct(actor, { merchantId: product.brand.merchantId })) {
    throw new ProductError('BRAND_NOT_ALLOWED', 403);
  }
  return product;
}

export async function addProductImage(
  actor: Actor,
  productId: string,
  file: { bytes: Uint8Array; declaredType: string },
  alt?: string,
): Promise<ProductImageRow> {
  const product = await loadProduct(actor, productId);

  /*
   * **먼저 싸게 거절한다.** 이미 꽉 찼으면 올리지도 않는다 — 올린 뒤에 거절하면 그 파일은
   * 되돌리기로 지워야 하는 쓰레기가 된다. 진짜 판정은 아래 자물쇠 안에서 한 번 더 한다.
   */
  if (product._count.images >= MAX_IMAGES_PER_PRODUCT) {
    throw new ImageError('TOO_MANY_IMAGES');
  }

  /*
   * 검사·다듬기(촬영 위치 제거)·키 만들기·되돌리기는 브랜드 로고·배너·기획전과 같은 길이다.
   * 파일 이름은 키에 쓰지 않는다 — 경로 탈출과 덮어쓰기가 전부 거기서 나온다.
   */
  return replaceImage({
    file,
    keyFor: (contentType, token) => imageObjectKey({ productId, contentType, token }),
    tag: 'product-image',
    // 더하는 것이라 갈아 끼울 옛 파일이 없다
    previousKey: null,
    /*
     * **자리 번호는 쓰는 순간에 센다.** 올리기 전에 세어 두면 둘을 잇달아 올릴 때 **같은 번호**를
     * 받는다 — 순서가 정해지지 않아 대표 사진이 올릴 때마다 바뀌고, 기본 대체 텍스트의 "n번째"
     * 도 둘 다 같은 수를 적는다. 상한도 여기서 한 번 더 본다(위의 것은 싸게 거절하려는 것이다).
     *
     * **올리기는 자물쇠 밖에서 끝난다.** 바깥일을 트랜잭션 안에 두면 그동안 연결을 쥐고 있게
     * 된다 — 여기 들어오는 것은 이미 올라간 파일의 주소뿐이다.
     */
    write: ({ url, key, blurDataUrl }) =>
      withScopeLock(`product-image:${productId}`, async (tx) => {
        const taken = await tx.productImage.count({ where: { productId } });
        if (taken >= MAX_IMAGES_PER_PRODUCT) throw new ImageError('TOO_MANY_IMAGES');

        return tx.productImage.create({
          data: {
            productId,
            url,
            storageKey: key,
            blurDataUrl,
            sortOrder: taken,
            alt:
              alt?.trim() ||
              defaultAlt({
                brandName: product.brand.name,
                productName: product.name,
                index: taken,
              }),
          },
          select: { id: true, url: true, alt: true, sortOrder: true },
        });
      }),
  });
}

export async function updateImageAlt(
  actor: Actor,
  productId: string,
  imageId: string,
  alt: string,
): Promise<ProductImageRow> {
  await loadProduct(actor, productId);

  const trimmed = alt.trim();
  // 빈 대체 텍스트를 허용하면 스크린리더에 아무것도 안 읽힌다.
  // 기본값이라도 넣게 하는 편이 낫다.
  if (trimmed.length === 0) throw new ImageError('ALT_REQUIRED');

  const result = await prisma.productImage.updateMany({
    // productId 를 함께 건다. 남의 상품 이미지 id 를 끼워 넣지 못하게.
    where: { id: imageId, productId },
    data: { alt: trimmed },
  });
  if (result.count === 0) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  const image = await prisma.productImage.findUniqueOrThrow({
    where: { id: imageId },
    select: { id: true, url: true, alt: true, sortOrder: true },
  });
  return image;
}

export async function deleteProductImage(
  actor: Actor,
  productId: string,
  imageId: string,
): Promise<{ remaining: readonly ProductImageRow[] }> {
  await loadProduct(actor, productId);

  const image = await prisma.productImage.findFirst({
    where: { id: imageId, productId },
    select: { id: true, storageKey: true },
  });
  if (!image) throw new ProductError('PRODUCT_NOT_FOUND', 404);

  await prisma.productImage.delete({ where: { id: image.id } });

  /*
   * **다른 상품이 같은 파일을 쓰면 파일은 남긴다.** 상품 복제는 사진을 새로 올리지 않고 같은 파일을 가리킨다 — 원본에서
   * 사진을 지웠더니 사본 사진이 깨지면 안 된다(duplicate-product). 마지막으로 쓰던 상품이 지울 때 파일도 지운다.
   */
  const stillUsed = image.storageKey
    ? await prisma.productImage.count({ where: { storageKey: image.storageKey } })
    : 0;

  // 저장소 삭제는 실패해도 넘어간다. 화면에서 사라지는 것이 우선이고,
  // 남은 객체는 눈에 보이는 피해가 없다. 반대로 DB 만 남기면 깨진 이미지가 뜬다.
  if (image.storageKey && stillUsed === 0) {
    await discardImageKeys([image.storageKey], 'images');
  }

  return { remaining: await resequenceImages(productId) };
}

export async function reorderProductImages(
  actor: Actor,
  productId: string,
  orderedIds: readonly string[],
): Promise<readonly ProductImageRow[]> {
  await loadProduct(actor, productId);

  const owned = await prisma.productImage.findMany({
    where: { productId },
    select: { id: true },
  });
  const ownedIds = new Set(owned.map((o) => o.id));

  // 개수가 같고 전부 이 상품 것이어야 한다. 일부만 보내면 나머지 순서가
  // 어떻게 되는지 정의되지 않는다.
  if (orderedIds.length !== owned.length || !orderedIds.every((id) => ownedIds.has(id))) {
    throw new ProductError('PRODUCT_NOT_FOUND', 404);
  }

  await prisma.$transaction(
    resequence(orderedIds).map(({ item, sortOrder }) =>
      prisma.productImage.update({ where: { id: item }, data: { sortOrder } }),
    ),
  );

  return listProductImages(productId);
}

/** 삭제 뒤 0,1,2… 로 다시 매긴다. 구멍이 남으면 대표 이미지 판정이 흔들린다. */
async function resequenceImages(productId: string): Promise<readonly ProductImageRow[]> {
  const rows = await prisma.productImage.findMany({
    where: { productId },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, url: true, alt: true, sortOrder: true },
  });

  const fixes = resequence(rows).filter(({ item, sortOrder }) => item.sortOrder !== sortOrder);
  if (fixes.length > 0) {
    await prisma.$transaction(
      fixes.map(({ item, sortOrder }) =>
        prisma.productImage.update({ where: { id: item.id }, data: { sortOrder } }),
      ),
    );
  }

  return resequence(rows).map(({ item, sortOrder }) => ({ ...item, sortOrder }));
}

export async function listProductImages(productId: string): Promise<readonly ProductImageRow[]> {
  return prisma.productImage.findMany({
    where: { productId },
    orderBy: { sortOrder: 'asc' },
    select: { id: true, url: true, alt: true, sortOrder: true },
  });
}
