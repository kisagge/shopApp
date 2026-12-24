import 'server-only';
import { prisma } from '@shop/db';
import { hasValidWindow } from '@shop/core';
import { withScopeLock } from '~/lib/db/scope-lock';
import {
  assertPermission, resequence, imageObjectKey,
  publishStatus, isOnDisplay, MAX_COLLECTION_ITEMS, isSlugTaken,
  type Actor, type PublishStatus, type BannerTone,
} from '@shop/core';
import {
  COLLECTION_ERROR_MESSAGE,
  type CollectionErrorCode,
  type CreateCollectionInput,
  type UpdateCollectionInput,
} from '@shop/contract';
import { replaceImage, discardImageKeys } from '~/lib/images/upload-files';

export class CollectionError extends Error {
  constructor(readonly code: CollectionErrorCode, readonly status = 404) {
    super(COLLECTION_ERROR_MESSAGE[code]);
    this.name = 'CollectionError';
  }
}

export interface CollectionRow {
  readonly id: string;
  readonly slug: string;
  readonly title: string;
  readonly subtitle: string | null;
  readonly description: string | null;
  readonly imageUrl: string | null;
  readonly imageAlt: string | null;
  readonly tone: BannerTone;
  readonly sortOrder: number;
  readonly isActive: boolean;
  readonly startsAt: Date | null;
  readonly endsAt: Date | null;
  readonly status: PublishStatus;
  readonly itemCount: number;
}

const select = {
  id: true, slug: true, title: true, subtitle: true, description: true,
  imageUrl: true, imageAlt: true, tone: true, sortOrder: true,
  isActive: true, startsAt: true, endsAt: true,
  _count: { select: { items: true } },
} as const;

type Raw = {
  id: string; slug: string; title: string; subtitle: string | null;
  description: string | null; imageUrl: string | null; imageAlt: string | null;
  tone: string; sortOrder: number; isActive: boolean;
  startsAt: Date | null; endsAt: Date | null;
  _count: { items: number };
};

const toRow = (c: Raw, now: Date): CollectionRow => ({
  id: c.id, slug: c.slug, title: c.title, subtitle: c.subtitle,
  description: c.description, imageUrl: c.imageUrl, imageAlt: c.imageAlt,
  tone: c.tone as BannerTone, sortOrder: c.sortOrder, isActive: c.isActive,
  startsAt: c.startsAt, endsAt: c.endsAt,
  status: publishStatus(c, now),
  itemCount: c._count.items,
});

/** 어드민 목록 — 꺼져 있거나 끝난 것도 보여 준다. 안 보이면 고칠 수 없다. */
export async function getAdminCollections(
  actor: Actor,
  now = new Date(),
): Promise<CollectionRow[]> {
  assertPermission(actor, 'collection:read');
  const rows = await prisma.collection.findMany({ orderBy: { sortOrder: 'asc' }, select });
  return rows.map((c) => toRow(c, now));
}

export interface CollectionItemRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly brandName: string;
  readonly imageUrl: string | null;
  /**
   * 지금 매대에 서 있는가.
   *
   * **담긴 채로 내려간 상품을 어드민에서는 감추지 않는다.** 손님 화면에서만
   * 빠지면 운영자는 왜 기획전이 짧아졌는지 알 수 없다.
   */
  readonly onDisplay: boolean;
}

export async function getCollectionItems(
  actor: Actor,
  collectionId: string,
): Promise<CollectionItemRow[]> {
  const byCollection = await getCollectionItemsFor(actor, [collectionId]);
  return byCollection.get(collectionId) ?? [];
}

/**
 * 여러 기획전의 담긴 상품을 **한 번에** 읽는다.
 *
 * 어드민 목록은 기획전마다 이것을 따로 불렀다 — 둘일 때는 티가 안 나지만
 * 늘면 그대로 늘고, 화면이 열릴 때마다 그만큼 왕복한다. 하나로 읽고 코드에서
 * 나눈다.
 */
export async function getCollectionItemsFor(
  actor: Actor,
  collectionIds: readonly string[],
): Promise<Map<string, CollectionItemRow[]>> {
  assertPermission(actor, 'collection:read');

  const byCollection = new Map<string, CollectionItemRow[]>();
  for (const id of collectionIds) byCollection.set(id, []);
  if (collectionIds.length === 0) return byCollection;

  const rows = await prisma.collectionItem.findMany({
    where: { collectionId: { in: [...collectionIds] } },
    // 기획전끼리도 순서를 지켜 담아야 아래에서 그대로 밀어 넣을 수 있다
    orderBy: [{ collectionId: 'asc' }, { sortOrder: 'asc' }],
    select: {
      collectionId: true,
      product: {
        select: {
          id: true, slug: true, name: true, deletedAt: true, publishedAt: true, status: true,
          brand: { select: { name: true, merchant: { select: { status: true } } } },
          images: { select: { url: true }, orderBy: { sortOrder: 'asc' }, take: 1 },
        },
      },
    },
  });

  for (const { collectionId, product: p } of rows) {
    byCollection.get(collectionId)?.push({
      id: p.id,
      slug: p.slug,
      name: p.name,
      brandName: p.brand.name,
      imageUrl: p.images[0]?.url ?? null,
      onDisplay: isOnDisplay({
        deletedAt: p.deletedAt,
        publishedAt: p.publishedAt,
        status: p.status,
        merchantStatus: p.brand.merchant?.status ?? null,
      }),
    });
  }

  return byCollection;
}


/** 상품과 같은 규칙이다 — 기록에 남은 주소도 남의 것이면 못 쓴다. */
/** 만들 때는 자물쇠 안에서 묻는다 — 그래야 둘이 같은 주소로 동시에 들어와도 한쪽만 통과한다 */
async function slugTaken(
  slug: string,
  selfId?: string,
  db: Pick<typeof prisma, 'collection' | 'collectionSlug'> = prisma,
): Promise<boolean> {
  const [live, history] = await Promise.all([
    db.collection.findUnique({ where: { slug }, select: { id: true } }),
    db.collectionSlug.findUnique({ where: { slug }, select: { collectionId: true } }),
  ]);
  return isSlugTaken({
    liveOwnerId: live?.id ?? null,
    historyOwnerId: history?.collectionId ?? null,
    selfId,
  });
}

export async function createCollection(
  actor: Actor,
  input: CreateCollectionInput,
): Promise<CollectionRow> {
  assertPermission(actor, 'collection:write');

  /*
   * **자리 번호를 셈에서 뽑는다** — 배너와 같은 모양이다. 세는 것이 쓰기와 같은 트랜잭션 안에
   * 있어야, 둘을 동시에 만들어도 **같은 자리 번호**를 갖지 않는다(그러면 기획전 순서가 둘 중
   * 어느 쪽인지 정해지지 않아 볼 때마다 바뀐다).
   *
   * **주소(slug) 판정도 같이 들어온다.** 밖에서 보면 둘이 같은 주소로 동시에 들어올 때 둘 다
   * "비었다" 를 보고, 그다음은 DB 의 유니크가 막아 **500** 이 된다 — 운영자는 "이미 쓰는
   * 주소입니다"(409) 대신 알 수 없는 오류를 받는다.
   */
  const created = await withScopeLock('collection', async (tx) => {
    if (await slugTaken(input.slug, undefined, tx)) throw new CollectionError('SLUG_TAKEN', 409);

    return tx.collection.create({
      data: { ...input, sortOrder: await tx.collection.count() },
      select,
    });
  });
  return toRow(created, new Date());
}

export async function updateCollection(
  actor: Actor,
  collectionId: string,
  input: UpdateCollectionInput,
): Promise<{ before: CollectionRow; after: CollectionRow }> {
  assertPermission(actor, 'collection:write');
  const now = new Date();

  const before = await prisma.collection.findUnique({ where: { id: collectionId }, select });
  if (!before) throw new CollectionError('COLLECTION_NOT_FOUND', 404);

  const renaming = input.slug !== undefined && input.slug !== before.slug;
  if (renaming && (await slugTaken(input.slug!, collectionId))) {
    throw new CollectionError('SLUG_TAKEN', 409);
  }

  /*
   * **합친 값으로 창을 다시 본다.** 계약은 **보낸 것만** 본다 — 끝 시각만 보낸 수정은 저장된
   * 시작 시각을 모른다. 뒤집힌 창은 오류를 내지 않고 **기획전을 조용히 안 열리게** 만든다
   * (배너·상품의 세일 창이 같은 함정이었다). 규칙은 한 곳에 있다 — 계약과 여기가 같은 것을 본다.
   */
  if (
    !hasValidWindow({
      startsAt: input.startsAt !== undefined ? input.startsAt : before.startsAt,
      endsAt: input.endsAt !== undefined ? input.endsAt : before.endsAt,
    })
  ) {
    throw new CollectionError('WINDOW_INVALID', 400);
  }

  // 보내지 않은 필드는 키 자체를 빼서 넘긴다 — "지우려는 null" 과
  // "안 보낸 undefined" 를 구분해야 한다.
  const data = Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  );

  // 상품에서와 같은 이유로 옛 주소 기록과 수정을 함께 묶는다
  const after = await prisma.$transaction(async (tx) => {
    const updated = await tx.collection.update({ where: { id: collectionId }, data, select });

    if (renaming) {
      await tx.collectionSlug.upsert({
        where: { slug: before.slug },
        create: { slug: before.slug, collectionId },
        update: { collectionId },
      });
      await tx.collectionSlug.deleteMany({ where: { slug: input.slug! } });
    }

    return updated;
  });

  return { before: toRow(before, now), after: toRow(after, now) };
}

export async function deleteCollection(actor: Actor, collectionId: string): Promise<void> {
  assertPermission(actor, 'collection:write');

  const collection = await prisma.collection.findUnique({
    where: { id: collectionId },
    select: { id: true, storageKey: true },
  });
  if (!collection) throw new CollectionError('COLLECTION_NOT_FOUND', 404);

  // 담긴 줄은 관계가 지운다(onDelete: Cascade) — 상품 자체는 건드리지 않는다
  await prisma.collection.delete({ where: { id: collection.id } });
  await resequenceCollections();

  // 배너와 같은 판단 — 화면에서 사라지는 것이 우선이고, 남은 파일은 로그로만 남는다
  if (collection.storageKey) await discardImageKeys([collection.storageKey], 'collections');
}

/**
 * 담긴 상품을 통째로 새로 쓴다.
 *
 * 하나씩 넣고 빼면 순서를 바꿀 때마다 요청이 여러 번 나가고, 중간에 하나가
 * 실패하면 화면과 저장된 순서가 갈라진다. **보낸 순서가 곧 진열 순서다.**
 */
export async function setCollectionItems(
  actor: Actor,
  collectionId: string,
  productIds: readonly string[],
): Promise<CollectionRow> {
  assertPermission(actor, 'collection:write');

  const collection = await prisma.collection.findUnique({
    where: { id: collectionId },
    select: { id: true },
  });
  if (!collection) throw new CollectionError('COLLECTION_NOT_FOUND', 404);

  if (productIds.length > MAX_COLLECTION_ITEMS) {
    throw new CollectionError('PRODUCT_NOT_FOUND', 400);
  }

  if (productIds.length > 0) {
    /*
     * **없는 상품이 섞이면 통째로 거절한다.** 조용히 빼고 저장하면 운영자는
     * 담았다고 생각하는데 화면에는 없는 상태가 되고, 그건 저장이 실패한 것보다
     * 알아채기 어렵다. 내려간 상품은 받는다 — 다시 올릴 예정으로 미리 담아
     * 두는 것이 정상적인 편집이다.
     */
    const found = await prisma.product.count({
      where: { id: { in: [...productIds] }, deletedAt: null },
    });
    if (found !== productIds.length) throw new CollectionError('PRODUCT_NOT_FOUND', 400);
  }

  await prisma.$transaction([
    prisma.collectionItem.deleteMany({ where: { collectionId } }),
    ...(productIds.length === 0
      ? []
      : [
          prisma.collectionItem.createMany({
            data: productIds.map((productId, sortOrder) => ({
              collectionId, productId, sortOrder,
            })),
          }),
        ]),
  ]);

  const after = await prisma.collection.findUniqueOrThrow({ where: { id: collectionId }, select });
  return toRow(after, new Date());
}

export async function reorderCollections(
  actor: Actor,
  orderedIds: readonly string[],
): Promise<CollectionRow[]> {
  assertPermission(actor, 'collection:write');

  const owned = await prisma.collection.findMany({ select: { id: true } });
  const ids = new Set(owned.map((o) => o.id));
  if (orderedIds.length !== owned.length || !orderedIds.every((id) => ids.has(id))) {
    throw new CollectionError('COLLECTION_NOT_FOUND', 404);
  }

  await prisma.$transaction(
    resequence(orderedIds).map(({ item, sortOrder }) =>
      prisma.collection.update({ where: { id: item }, data: { sortOrder } }),
    ),
  );

  return getAdminCollections(actor);
}

/** 배경 이미지 교체. 배너와 같은 검증·순서를 쓴다. */
export async function setCollectionImage(
  actor: Actor,
  collectionId: string,
  file: { bytes: Uint8Array; declaredType: string },
  alt: string,
): Promise<CollectionRow> {
  assertPermission(actor, 'collection:write');

  const before = await prisma.collection.findUnique({
    where: { id: collectionId },
    select: { id: true, storageKey: true },
  });
  if (!before) throw new CollectionError('COLLECTION_NOT_FOUND', 404);

  const after = await replaceImage({
    file,
    // 상품과 같은 접두사를 쓴다 — 버킷 정책이 products/ 만 공개하기 때문이다
    keyFor: (contentType, token) =>
      imageObjectKey({ productId: `collection-${collectionId}`, contentType, token }),
    tag: 'collections',
    previousKey: before.storageKey,
    write: ({ url, key, blurDataUrl }) =>
      prisma.collection.update({
        where: { id: collectionId },
        data: { imageUrl: url, storageKey: key, blurDataUrl, imageAlt: alt.trim() || null },
        select,
      }),
  });

  return toRow(after, new Date());
}

async function resequenceCollections(): Promise<void> {
  const rows = await prisma.collection.findMany({
    orderBy: { sortOrder: 'asc' },
    select: { id: true, sortOrder: true },
  });
  const fixes = resequence(rows).filter(({ item, sortOrder }) => item.sortOrder !== sortOrder);
  if (fixes.length === 0) return;
  await prisma.$transaction(
    fixes.map(({ item, sortOrder }) =>
      prisma.collection.update({ where: { id: item.id }, data: { sortOrder } }),
    ),
  );
}
