import { describe, it, expect, vi, beforeEach } from 'vitest';
import { isOnDisplay, PRODUCT_STATUS } from '@shop/core';

const db = vi.hoisted(() => ({
  product: { findFirst: vi.fn<(...a: any[]) => any>() },
  wishlistItem: {
    count: vi.fn<(...a: any[]) => any>(),
    upsert: vi.fn<(...a: any[]) => any>(),
    deleteMany: vi.fn<(...a: any[]) => any>(),
    findMany: vi.fn<(...a: any[]) => any>(),
  },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const {
  addToWishlist, removeFromWishlist, getWishlist, getWishlistedIds, MAX_WISHLIST_ITEMS,
  countUnbuyableWishlist, isUnbuyable,
} = await import('~/lib/wishlist/wishlist');

const USER = 'u-1';
const P = 'cmtgrsyc8000hx9oh6tozfnvx';

const row = (over: Record<string, unknown> = {}) => ({
  createdAt: new Date('2026-09-01'),
  product: {
    id: P, slug: 'coat', name: '코트', status: 'ACTIVE',
    listPrice: 413_000, salePrice: 289_000,
    deletedAt: null, publishedAt: new Date('2026-07-01'),
    brand: { name: 'STUDIO NOON', merchant: { status: 'APPROVED' } },
    images: [{ url: 'https://x/i.png', alt: '코트' }],
    variants: [{ stock: 3 }],
    ...over,
  },
});

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findFirst.mockResolvedValue({ id: P });
  db.wishlistItem.count.mockResolvedValue(0);
  db.wishlistItem.findMany.mockResolvedValue([]);
});

describe('넣기', () => {
  it('없는 상품은 404', async () => {
    db.product.findFirst.mockResolvedValue(null);
    await expect(addToWishlist(USER, P)).rejects.toMatchObject({
      code: 'PRODUCT_NOT_FOUND', status: 404,
    });
    expect(db.wishlistItem.upsert).not.toHaveBeenCalled();
  });

  it('삭제된 상품도 넣을 수 없다', async () => {
    db.product.findFirst.mockResolvedValue(null);
    await expect(addToWishlist(USER, P)).rejects.toThrow();
    expect(db.product.findFirst.mock.calls[0]?.[0].where.deletedAt).toBeNull();
  });

  it('이미 있으면 조용히 넘어간다 — 원하던 상태다', async () => {
    // "이미 찜했습니다" 는 오류가 아니다
    await addToWishlist(USER, P);
    const args = db.wishlistItem.upsert.mock.calls[0]?.[0];
    expect(args.where).toEqual({ userId_productId: { userId: USER, productId: P } });
    expect(args.update).toEqual({});
  });

  it('여러 번 넣어도 결과가 같다', async () => {
    await addToWishlist(USER, P);
    await addToWishlist(USER, P);
    // upsert 라 행이 늘지 않는다
    expect(db.wishlistItem.upsert).toHaveBeenCalledTimes(2);
    expect(db.wishlistItem.upsert.mock.calls.every((c) => c[0].update !== undefined)).toBe(true);
  });

  it('상한을 넘으면 거절한다', async () => {
    db.wishlistItem.count.mockResolvedValue(MAX_WISHLIST_ITEMS);
    await expect(addToWishlist(USER, P)).rejects.toMatchObject({ code: 'TOO_MANY', status: 409 });
  });
});

describe('빼기', () => {
  it('없어도 성공한다 — 원하던 상태다', async () => {
    db.wishlistItem.deleteMany.mockResolvedValue({ count: 0 });
    await expect(removeFromWishlist(USER, P)).resolves.toBeUndefined();
  });

  it('내 것만 지운다', async () => {
    db.wishlistItem.deleteMany.mockResolvedValue({ count: 1 });
    await removeFromWishlist(USER, P);
    expect(db.wishlistItem.deleteMany.mock.calls[0]?.[0].where)
      .toEqual({ userId: USER, productId: P });
  });
});

describe('목록', () => {
  it('할인가를 판매가로 쓴다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row()]);
    const [item] = await getWishlist(USER);
    expect(item).toMatchObject({ price: 289_000, listPrice: 413_000, brand: 'STUDIO NOON' });
  });

  it('할인이 없으면 정가다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row({ salePrice: null })]);
    expect((await getWishlist(USER))[0]?.price).toBe(413_000);
  });

  it('재고가 다 없으면 품절로 표시한다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row({ variants: [{ stock: 0 }] })]);
    expect((await getWishlist(USER))[0]?.soldOut).toBe(true);
  });

  it.each([
    ['삭제됨', { deletedAt: new Date() }],
    ['미게시', { publishedAt: null }],
    ['숨김', { status: 'HIDDEN' }],
    ['작성 중', { status: 'DRAFT' }],
    /*
     * **검수 대기가 빠져 있었다.** 조건을 여기서 손으로 적어서, 가맹점이 상품을 고치려고 검수 대기로
     * 내린 사이에 찜 목록은 멀쩡한 카드를 그렸다 — 누르면 매대 조회가 걸러 404 다.
     */
    ['검수 대기', { status: 'PENDING_REVIEW' }],
  ])('%s 상품은 판매 종료로 표시한다', async (_l, over) => {
    // 목록에서 지우지 않는다 — 조용히 사라지면 자기가 찜을 지운 줄 안다
    db.wishlistItem.findMany.mockResolvedValue([row(over)]);
    const [item] = await getWishlist(USER);
    expect(item?.unavailable).toBe(true);
    expect(item?.name).toBe('코트');
  });

  it('품절은 판매 종료가 아니다 — 매대에는 그대로 서 있다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row({ status: 'SOLD_OUT' })]);
    expect((await getWishlist(USER))[0]?.unavailable).toBe(false);
  });

  /**
   * **상태마다 매대와 같은 답을 내는가.**
   *
   * 이 판단을 손으로 적으면 한 칸이 빠진다(실제로 검수 대기가 빠져 있었다). 판단은 core 한 곳에
   * 있고, 여기서는 그것과 **모든 상태에서** 같은 답을 내는지 맞춰 본다 — 새 상태가 생겨도 걸린다.
   */
  it('매대에 서 있는가는 core 와 같은 답이다', async () => {
    for (const status of PRODUCT_STATUS) {
      db.wishlistItem.findMany.mockResolvedValue([row({ status })]);
      const [item] = await getWishlist(USER);

      expect(item?.unavailable, status).toBe(
        !isOnDisplay({
          deletedAt: null,
          publishedAt: new Date('2026-07-01'),
          status,
          merchantStatus: 'APPROVED',
        }),
      );
    }
  });

  it('가맹점이 정지되면 판매 종료다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      row({ brand: { name: 'MOOR', merchant: { status: 'SUSPENDED' } } }),
    ]);
    expect((await getWishlist(USER))[0]?.unavailable).toBe(true);
  });

  it('자사 브랜드는 가맹점이 없어도 정상이다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      row({ brand: { name: 'PLAIN LABEL', merchant: null } }),
    ]);
    expect((await getWishlist(USER))[0]?.unavailable).toBe(false);
  });
});

describe('찜 여부 일괄 조회', () => {
  it('목록 화면이 카드마다 묻지 않도록 한 번에 가져온다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([{ productId: P }]);
    const ids = await getWishlistedIds(USER, [P, 'other']);
    expect(ids.has(P)).toBe(true);
    expect(ids.has('other')).toBe(false);
    expect(db.wishlistItem.findMany).toHaveBeenCalledOnce();
  });

  it('빈 목록이면 조회하지 않는다', async () => {
    expect((await getWishlistedIds(USER, [])).size).toBe(0);
    expect(db.wishlistItem.findMany).not.toHaveBeenCalled();
  });
});

/**
 * **찜하는 순간의 파는 값을 적어 둔다** — 가격 인하 알림의 기준이다.
 *
 * 안 적으면 그 줄은 기준이 없어, 배치가 **첫 판에 조용히 기준만 잡는다** — 그 사이의 인하는
 * 영영 못 듣는다. 이미 찜한 줄의 기준은 건드리지 않는다: 다시 찜하기를 눌렀다고 지금 값으로
 * 올리면, 값이 내린 뒤에 누른 사람이 그 인하를 못 듣는다.
 */
describe('가격 인하의 기준값', () => {
  it('찜할 때 지금 파는 값을 적는다', async () => {
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', listPrice: 129_000, salePrice: 100_000, saleStartsAt: null, saleEndsAt: null,
    });

    await addToWishlist('u-1', 'p-1');

    /*
     * **기준이 둘이다.** `wishedPrice` 는 화면이 "찜한 뒤 N% 내렸어요" 를 말하는 기준이라 안
     * 움직이고, `noticedPrice` 는 알림이 "지난번 알려 준 값" 을 재는 기준이라 알릴 때마다
     * 움직인다. 처음에는 둘 다 같은 값이다.
     */
    expect(db.wishlistItem.upsert.mock.calls[0]?.[0].create).toEqual({
      userId: 'u-1', productId: 'p-1', wishedPrice: 100_000, noticedPrice: 100_000,
    });
  });

  it('예약 세일이 아직 안 열렸으면 정가를 적는다 — 창을 안 읽으면 세일가를 적는다', async () => {
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', listPrice: 129_000, salePrice: 100_000,
      saleStartsAt: new Date('2099-01-01T00:00:00Z'), saleEndsAt: null,
    });

    await addToWishlist('u-1', 'p-1');

    expect(db.wishlistItem.upsert.mock.calls[0]?.[0].create).toMatchObject({
      wishedPrice: 129_000, noticedPrice: 129_000,
    });
  });

  it('이미 찜한 줄의 기준은 건드리지 않는다', async () => {
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', listPrice: 129_000, salePrice: null, saleStartsAt: null, saleEndsAt: null,
    });

    await addToWishlist('u-1', 'p-1');

    expect(db.wishlistItem.upsert.mock.calls[0]?.[0].update, '다시 누르면 기준이 올라간다').toEqual({});
  });
});

/**
 * **찜한 뒤 내린 몫을 목록이 말한다.**
 *
 * 알림은 한 번 가고 지나가지만 이 줄은 들어올 때마다 보인다. 기준은 **찜할 때의 값**이다 —
 * 알림의 기준(`noticedPrice`)은 알릴 때마다 움직여서, 그걸로 적으면 알림을 받고 들어온 사람에게
 * 뱃지가 안 보인다.
 */
describe('찜 목록의 가격 인하 표시', () => {
  const row = (over: Record<string, unknown> = {}) => ({
    createdAt: new Date('2026-12-01T00:00:00Z'),
    wishedPrice: 100_000,
    product: {
      id: 'p-1', slug: 'wool-coat', name: '울 코트', status: 'ACTIVE',
      listPrice: 129_000, salePrice: 80_000, deletedAt: null,
      publishedAt: new Date('2026-07-01T00:00:00Z'),
      saleStartsAt: null, saleEndsAt: null,
      brand: { name: 'MOOR', merchant: null },
      images: [], variants: [{ stock: 5 }],
    },
    ...over,
  });

  it('찜할 때보다 싸면 몇 % 인지 말한다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row()]);

    const items = await getWishlist('u-1');

    expect(items[0]?.droppedPercent).toBe(20);
  });

  it('안 내렸으면 0 이다 — 뱃지를 안 단다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      row({ product: { ...row().product, salePrice: 100_000 } }),
    ]);

    expect((await getWishlist('u-1'))[0]?.droppedPercent).toBe(0);
  });

  it('기준이 없는 옛 찜은 0 이다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row({ wishedPrice: null })]);

    expect((await getWishlist('u-1'))[0]?.droppedPercent).toBe(0);
  });

  it('기준 칸을 읽는다 — 흉내는 select 를 무시하니 직접 못 박는다', async () => {
    await getWishlist('u-1');

    expect(db.wishlistItem.findMany.mock.calls[0]?.[0].select.wishedPrice).toBe(true);
  });
});

/**
 * **뱃지가 세는 것과 목록이 거르는 것은 같아야 한다.**
 *
 * 마이페이지가 "못 사는 것 3" 이라고 적어 놓고 들어가면 아무것도 없는 화면 — 리뷰 뱃지에서 이미
 * 겪은 자리라 그쪽은 조건을 목록에서 가져오게 해 두었다. 여기서는 **같은 줄을 주고 두 길의 답이
 * 같은지**로 본다. "같아야 한다" 고 주석에 적어 두는 것으로는 다음 사람이 못 지킨다.
 */
describe('못 사는 찜 세기', () => {
  // `row` 의 덮어쓰기는 **product 안으로** 들어간다(바깥이 아니다)
  const soldOut = () => row({ variants: [{ stock: 0 }] });
  const hidden = () => row({ status: 'HIDDEN' });

  it('품절과 판매중지를 센다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row(), soldOut(), hidden()]);

    expect(await countUnbuyableWishlist(USER)).toBe(2);
  });

  it('목록이 거르는 수와 같다 — 뱃지를 누르면 그만큼 있어야 한다', async () => {
    const rows = [row(), soldOut(), hidden(), soldOut()];
    db.wishlistItem.findMany.mockResolvedValue(rows);

    const listed = (await getWishlist(USER)).filter(isUnbuyable).length;
    const counted = await countUnbuyableWishlist(USER);

    expect(counted, '뱃지와 목록이 다른 답을 낸다').toBe(listed);
    expect(listed, '둘 다 0 이면 아무것도 안 잰 것이다').toBeGreaterThan(0);
  });

  /**
   * **파는 옵션이 아예 없는 상품도 품절이다.**
   *
   * 전에는 그런 줄을 품절로도 판매중지로도 안 셌다 — 목록에서 멀쩡해 보이는데 눌러 들어가면
   * 담을 것이 없다. 돌연변이가 그 가지를 짚었고, 아무 검사도 지지 않았다.
   */
  it('살 수 있는 옵션이 하나도 없으면 센다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row({ variants: [] })]);

    expect(await countUnbuyableWishlist(USER)).toBe(1);
    expect((await getWishlist(USER))[0]?.soldOut, '목록은 멀쩡하다고 말한다').toBe(true);
  });

  it('살 수 있는 것만 있으면 0 이다 — 뱃지를 안 단다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([row(), row()]);

    expect(await countUnbuyableWishlist(USER)).toBe(0);
  });

  it('같은 상한까지만 읽는다 — 목록과 같은 몫을 본다', async () => {
    await countUnbuyableWishlist(USER);

    expect(db.wishlistItem.findMany.mock.calls.at(-1)?.[0]).toMatchObject({
      where: { userId: USER }, take: MAX_WISHLIST_ITEMS,
    });
  });
});
