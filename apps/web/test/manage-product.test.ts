import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';
import { createProductSchema, updateProductSchema } from '@shop/contract';

const db = vi.hoisted(() => ({
  brand: {
    findUnique: vi.fn<(...a: any[]) => any>(),
    findUniqueOrThrow: vi.fn<(...a: any[]) => any>(),
    findMany: vi.fn<(...a: any[]) => any>(),
  },
  category: { findUnique: vi.fn<(...a: any[]) => any>(), findMany: vi.fn<(...a: any[]) => any>() },
  product: { findUnique: vi.fn<(...a: any[]) => any>(), findFirst: vi.fn<(...a: any[]) => any>(), create: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>() },
  productVariant: { findMany: vi.fn<(...a: any[]) => any>(), findUnique: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>(), updateMany: vi.fn<(...a: any[]) => any>(), create: vi.fn<(...a: any[]) => any>() },
  productSlug: {
    findUnique: vi.fn<(...a: any[]) => any>(),
    upsert: vi.fn<(...a: any[]) => any>(),
    deleteMany: vi.fn<(...a: any[]) => any>(),
  },
  // 돌려받을 곳이 있어야 팔 수 있다 — 매대로 가는 길목마다 묻는다
  returnAddress: { findMany: vi.fn<(...a: any[]) => any>() },
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('@shop/db', () => ({ prisma: db }));

/*
 * 검수 결과 알림은 갈아 끼운다. 여기서 볼 것은 **부르는가** 이지 누구에게
 * 닿는가가 아니다 — 받는 사람을 고르는 일은 product-review-notice 검사가 본다.
 */
const notifyProductReviewed = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/notifications/product-review', () => ({ notifyProductReviewed }));

/* 재고 부족 알림을 닫는 일도 같다 — 여기서 볼 것은 **언제 부르는가** 다(닫을 수 있는지는 그쪽이 본다) */
const clearLowStockDone = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/notifications/low-stock', () => ({ clearLowStockDone }));

/* 재입고 알림도 갈아 끼운다 — 여기서 볼 것은 **그것이 터져도 재고가 남는가** 다 */
const notifyRestocked = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/restock/notify', () => ({ notifyRestocked }));

const {
  createProduct, updateProduct, updateStock, createVariant, getProductFormOptions,
  reviewProduct,
} = await import('~/lib/admin/manage-product');

const admin: Actor = { id: 'u-admin', role: 'ADMIN', merchantId: null };
const merchantA: Actor = { id: 'u-a', role: 'MERCHANT', merchantId: 'm-a' };
const merchantB: Actor = { id: 'u-b', role: 'MERCHANT', merchantId: 'm-b' };
const customer: Actor = { id: 'u-c', role: 'CUSTOMER', merchantId: null };

/**
 * 입력은 반드시 계약을 통과시켜 만든다. 서비스에 생 객체를 바로 넣으면
 * 스키마가 값을 덧붙이거나 지우는 사고를 테스트가 못 본다.
 */
const input = createProductSchema.parse({
  slug: 'oat-coat', name: '오트 코트',
  brandId: 'clh1abc2300000000000000000', categoryId: 'clh1abc2300000000000000001',
  listPrice: 413_000, salePrice: 289_000, status: 'ACTIVE',
  // 예약 할인의 창 — 흉내도 진짜 select 와 같은 칸을 담는다(없으면 undefined 가 null 자리를 메운다)
  saleStartsAt: null, saleEndsAt: null,
});
const patch = (raw: unknown) => updateProductSchema.parse(raw);

/**
 * 가맹점이 실제로 보낼 수 있는 입력.
 *
 * 가맹점에게는 product:publish 가 없어서 ACTIVE 로는 등록할 수 없다.
 * 브랜드 범위나 가격 계산을 보는 테스트에 게시 권한을 섞지 않는다.
 */
const draftInput = createProductSchema.parse({
  slug: 'oat-coat', name: '오트 코트',
  brandId: 'clh1abc2300000000000000000', categoryId: 'clh1abc2300000000000000001',
  listPrice: 413_000, salePrice: 289_000, status: 'DRAFT',
  // 예약 할인의 창 — 흉내도 진짜 select 와 같은 칸을 담는다(없으면 undefined 가 null 자리를 메운다)
  saleStartsAt: null, saleEndsAt: null,
});

const existing = {
  id: 'p-1', slug: 'oat-coat', name: '오트 코트', description: '',
  listPrice: 413_000, salePrice: 289_000, status: 'ACTIVE',
  // 예약 할인의 창 — 흉내도 진짜 select 와 같은 칸을 담는다(없으면 undefined 가 null 자리를 메운다)
  saleStartsAt: null, saleEndsAt: null,
  brandId: 'clh1abc2300000000000000000', categoryId: 'clh1abc2300000000000000001',
  publishedAt: new Date('2026-01-01'),
  brand: { merchantId: 'm-a' },
};

beforeEach(() => {
  vi.clearAllMocks();
  db.brand.findUnique.mockResolvedValue({ merchantId: 'm-a', name: 'MOOR' });
  // 기본값은 "등록돼 있다" — 반품지가 없는 경우는 그 검사에서 따로 비운다
  db.returnAddress.findMany.mockResolvedValue([{ merchantId: 'm-a' }]);
  db.brand.findUniqueOrThrow.mockResolvedValue({ name: 'MOOR' });
  db.category.findUnique.mockResolvedValue({ id: 'c-1' });
  db.product.findUnique.mockResolvedValue(null);
  db.product.findFirst.mockResolvedValue(existing);
  db.product.create.mockResolvedValue({ id: 'p-new', slug: input.slug, name: input.name, status: 'ACTIVE' });
  db.product.update.mockImplementation(({ data }: { data: unknown }) => Promise.resolve({ id: 'p-1', ...(data as object) }));
  db.productSlug.findUnique.mockResolvedValue(null);
  db.productSlug.upsert.mockResolvedValue({});
  db.productSlug.deleteMany.mockResolvedValue({ count: 0 });
  db.productVariant.updateMany.mockResolvedValue({ count: 1 });
  /*
   * 인자로 함수가 오면 트랜잭션 안에서 실제로 돌린다. 배열이면 예전처럼
   * 목록으로 받는다 — 두 형태를 다 쓰고 있고, 흉내가 한쪽만 알면 검사가
   * 진짜와 다른 것을 본다.
   */
  db.$transaction.mockImplementation(async (arg: unknown) =>
    typeof arg === 'function' ? (arg as (tx: unknown) => unknown)(db) : [],
  );
});

describe('상품 등록 — 브랜드 소유 검증', () => {
  it('자기 브랜드에는 등록할 수 있다', async () => {
    await expect(createProduct(merchantA, draftInput)).resolves.toMatchObject({ id: 'p-new' });
  });

  it('남의 브랜드에는 등록할 수 없다', async () => {
    await expect(createProduct(merchantB, input)).rejects.toMatchObject({
      code: 'BRAND_NOT_ALLOWED', status: 403,
    });
    expect(db.product.create).not.toHaveBeenCalled();
  });

  it('관리자는 어느 브랜드에도 등록할 수 있다', async () => {
    await expect(createProduct(admin, input)).resolves.toBeDefined();
  });

  it('고객은 product:write 가 없다', async () => {
    await expect(createProduct(customer, input)).rejects.toMatchObject({ code: 'BRAND_NOT_ALLOWED' });
  });

  it('없는 브랜드 id 로도 뚫리지 않는다', async () => {
    db.brand.findUnique.mockResolvedValue(null);
    await expect(createProduct(admin, input)).rejects.toMatchObject({ code: 'BRAND_NOT_ALLOWED' });
  });

  it('슬러그가 겹치면 거절한다', async () => {
    db.product.findUnique.mockResolvedValue({ id: 'p-other' });
    await expect(createProduct(merchantA, input)).rejects.toMatchObject({
      code: 'SLUG_TAKEN', status: 409,
    });
  });

  it('없는 카테고리는 거절한다', async () => {
    db.category.findUnique.mockResolvedValue(null);
    await expect(createProduct(merchantA, input)).rejects.toMatchObject({ code: 'CATEGORY_NOT_FOUND' });
  });

  it('DRAFT 로 등록하면 게시 시각을 찍지 않는다', async () => {
    await createProduct(merchantA, { ...input, status: 'DRAFT' });
    expect(db.product.create.mock.calls[0]?.[0].data.publishedAt).toBeNull();
  });

  it('ACTIVE 로 등록하면 게시 시각을 찍는다', async () => {
    await createProduct(admin, input);
    expect(db.product.create.mock.calls[0]?.[0].data.publishedAt).toBeInstanceOf(Date);
  });
});

describe('상품 수정', () => {
  it('남의 상품은 조회 단계에서 걸린다', async () => {
    // merchantScope 가 where 에 들어가 findFirst 가 null 을 준다
    db.product.findFirst.mockResolvedValue(null);
    await expect(updateProduct(merchantB, 'p-1', patch({ name: '바꾼 이름' }))).rejects.toMatchObject({
      code: 'PRODUCT_NOT_FOUND', status: 404,
    });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('가맹점 조회에는 브랜드 범위가 where 에 들어간다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ name: '바꾼 이름' }));
    expect(db.product.findFirst.mock.calls[0]?.[0].where).toMatchObject({
      brand: { merchantId: 'm-a' },
    });
  });

  it('관리자 조회에는 브랜드 범위가 없다', async () => {
    await updateProduct(admin, 'p-1', patch({ name: '바꾼 이름' }));
    expect(db.product.findFirst.mock.calls[0]?.[0].where.brand).toBeUndefined();
  });

  it('남의 브랜드로 옮길 수 없다', async () => {
    db.brand.findUnique.mockResolvedValue({ merchantId: 'm-b' });
    await expect(updateProduct(merchantA, 'p-1', patch({ brandId: 'clh1abc2300000000000000009' }))).rejects.toMatchObject({
      code: 'BRAND_NOT_ALLOWED', status: 403,
    });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('이미 게시된 상품을 다시 공개해도 게시 시각을 덮어쓰지 않는다', async () => {
    await updateProduct(admin, 'p-1', patch({ status: 'ACTIVE' }));
    expect(db.product.update.mock.calls[0]?.[0].data.publishedAt).toBeUndefined();
  });

  it('처음 공개할 때는 게시 시각을 찍는다', async () => {
    db.product.findFirst.mockResolvedValue({ ...existing, publishedAt: null, status: 'DRAFT' });
    await updateProduct(admin, 'p-1', patch({ status: 'ACTIVE' }));
    expect(db.product.update.mock.calls[0]?.[0].data.publishedAt).toBeInstanceOf(Date);
  });

  it('보내지 않은 필드는 건드리지 않는다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ name: '바꾼 이름' }));
    // 계약을 통과한 입력이라도 관련 없는 필드는 실리지 않아야 한다.
    // searchText 는 이름에서 파생되므로 함께 바뀌는 것이 맞다.
    expect(Object.keys(db.product.update.mock.calls[0]?.[0].data).sort())
      .toEqual(['name', 'searchText']);
  });

  it('변경 전 값을 감사 로그용으로 함께 돌려준다', async () => {
    const { before } = await updateProduct(merchantA, 'p-1', patch({ listPrice: 400_000 }));
    expect(before.listPrice).toBe(413_000);
  });
});

describe('재고 조정', () => {
  const variants = [
    { variantId: 'v-1', stock: 12 },
    { variantId: 'v-2', stock: 0 },
  ];

  it('내 상품의 옵션 재고를 덮어쓴다', async () => {
    db.productVariant.findMany.mockResolvedValue([
      { id: 'v-1', sku: 'A-1', stock: 3 },
      { id: 'v-2', sku: 'A-2', stock: 5 },
    ]);
    const result = await updateStock(merchantA, 'p-1', { variants });
    expect(result.after).toEqual([
      { sku: 'A-1', stock: 12 },
      { sku: 'A-2', stock: 0 },
    ]);
    expect(db.$transaction).toHaveBeenCalledOnce();
    // 읽은 값을 주지 않았으면 덮어쓴다 — 실사 결과를 그대로 넣는 경우다
    expect(db.productVariant.updateMany).toHaveBeenCalledWith({ where: { id: 'v-1' }, data: { stock: 12 } });
  });

  it('읽은 값을 주면 지금도 그 값일 때만 쓴다', async () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 3 }]);

    await updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 12, expectedStock: 3 }] });

    expect(db.productVariant.updateMany).toHaveBeenCalledWith({ where: { id: 'v-1', stock: 3 }, data: { stock: 12 } });
  });

  it('그사이 재고가 바뀌었으면 쓰지 않고 알린다 — 읽은 뒤 팔린 수량을 지우지 않는다', async () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 3 }]);
    db.productVariant.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 12, expectedStock: 5 }] }),
    ).rejects.toMatchObject({ code: 'STOCK_CHANGED', status: 409 });
  });

  /**
   * **채웠으니 "재고가 부족하다" 는 끝난 일이다.**
   *
   * 기준 위로 올라온 옵션이 있을 때만 묻는다 — 10을 8로 고치는 평범한 수정에는 애초에 닫을 알림이 없고,
   * 그때마다 묻는 것은 재고 화면을 쓸 때마다 조회가 두 번 더 도는 일이다.
   */
  it('기준 위로 채우면 그 가게의 재고 알림을 닫으러 간다', async () => {
    db.productVariant.findMany.mockResolvedValue([
      { id: 'v-1', sku: 'A-1', stock: 3 },
      { id: 'v-2', sku: 'A-2', stock: 5 },
    ]);

    await updateStock(merchantA, 'p-1', { variants });

    expect(clearLowStockDone).toHaveBeenCalledWith('m-a');
  });

  it('기준 아래에서 조금 채운 것은 묻지 않는다 — 여전히 할 일이다', async () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 1 }]);

    await updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 4 }] });

    expect(clearLowStockDone).not.toHaveBeenCalled();
  });

  it('줄이는 수정에는 닫을 알림이 없다', async () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 30 }]);

    await updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 20 }] });

    expect(clearLowStockDone).not.toHaveBeenCalled();
  });

  it('남의 상품 옵션 id 를 끼워 넣으면 통째로 거절한다', async () => {
    // 두 개를 보냈는데 이 상품 소유로 확인된 것은 하나뿐
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 3 }]);
    await expect(updateStock(merchantA, 'p-1', { variants })).rejects.toMatchObject({
      code: 'PRODUCT_NOT_FOUND',
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('남의 상품이면 조회에서 걸린다', async () => {
    db.product.findFirst.mockResolvedValue(null);
    await expect(updateStock(merchantB, 'p-1', { variants })).rejects.toMatchObject({
      code: 'PRODUCT_NOT_FOUND',
    });
  });
});

describe('옵션 추가', () => {
  it('SKU 가 겹치면 거절한다', async () => {
    db.productVariant.findUnique.mockResolvedValue({ id: 'v-x' });
    await expect(
      createVariant(merchantA, 'p-1', { sku: 'A-1', optionLabel: '오트밀 / M', stock: 3 }),
    ).rejects.toMatchObject({ code: 'SKU_TAKEN', status: 409 });
  });

  it('남의 상품에는 옵션을 붙일 수 없다', async () => {
    db.product.findFirst.mockResolvedValue(null);
    await expect(
      createVariant(merchantB, 'p-1', { sku: 'B-1', optionLabel: 'M', stock: 0 }),
    ).rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND' });
    expect(db.productVariant.create).not.toHaveBeenCalled();
  });

  it('optionLabel 은 스키마의 label 컬럼으로 들어간다', async () => {
    db.productVariant.findUnique.mockResolvedValue(null);
    db.productVariant.create.mockResolvedValue({ id: 'v-9', sku: 'A-9', label: 'M', stock: 2 });
    await createVariant(merchantA, 'p-1', { sku: 'A-9', optionLabel: 'M', stock: 2 });
    expect(db.productVariant.create.mock.calls[0]?.[0].data.label).toBe('M');
  });
});

describe('폼 선택지', () => {
  beforeEach(() => {
    db.brand.findMany.mockResolvedValue([{ id: 'b-a', name: 'MOOR', merchantId: 'm-a' }]);
    db.category.findMany.mockResolvedValue([
      { id: 'c-1', name: '코트', parent: { name: '아우터' } },
      { id: 'c-2', name: '가방', parent: null },
    ]);
  });

  it('가맹점에게는 자기 브랜드만 준다', async () => {
    await getProductFormOptions(merchantA);
    expect(db.brand.findMany.mock.calls[0]?.[0].where).toEqual({ merchantId: 'm-a' });
  });

  it('관리자에게는 전체 브랜드를 준다', async () => {
    await getProductFormOptions(admin);
    expect(db.brand.findMany.mock.calls[0]?.[0].where).toEqual({});
  });

  it('카테고리는 말단만, 상위 이름을 붙여 준다', async () => {
    const options = await getProductFormOptions(admin);
    expect(db.category.findMany.mock.calls[0]?.[0].where).toEqual({ children: { none: {} } });
    expect(options.categories).toEqual([
      { id: 'c-1', label: '아우터 > 코트' },
      { id: 'c-2', label: '가방' },
    ]);
  });
});

describe('파생 컬럼 — 정렬과 검색을 위해 저장하는 값', () => {
  beforeEach(() => {
    db.brand.findUnique.mockResolvedValue({ merchantId: 'm-a', name: 'MOOR' });
  });

  it('등록 시 판매가를 함께 저장한다', async () => {
    // Prisma 는 COALESCE 로 정렬할 수 없어 파생값을 컬럼으로 둔다
    await createProduct(merchantA, draftInput);
    expect(db.product.create.mock.calls[0]?.[0].data.sellingPrice).toBe(289_000);
  });

  it('할인이 없으면 정가가 판매가다', async () => {
    await createProduct(merchantA, { ...draftInput, salePrice: null });
    expect(db.product.create.mock.calls[0]?.[0].data.sellingPrice).toBe(413_000);
  });

  it('등록 시 검색 문자열을 소문자로 만든다', async () => {
    await createProduct(merchantA, { ...draftInput, name: '오트 코트' });
    expect(db.product.create.mock.calls[0]?.[0].data.searchText).toBe('오트 코트 moor');
  });

  it('정가만 바꿔도 판매가를 다시 계산한다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ listPrice: 500_000 }));
    const data = db.product.update.mock.calls[0]?.[0].data;
    // 기존 salePrice(289,000) 가 유지되므로 판매가도 그대로여야 한다
    expect(data.sellingPrice).toBe(289_000);
    expect(data.listPrice).toBe(500_000);
  });

  it('1회 구매 한도를 저장한다 — 재고와 다른 칸이다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ maxPerOrder: 3 }));
    expect(db.product.update.mock.calls[0]?.[0].data.maxPerOrder).toBe(3);
  });

  /**
   * **할인가가 정가보다 크면 안 된다 — 합친 뒤에야 알 수 있다.**
   *
   * 계약에도 그 규칙이 있지만 **보낸 것만** 본다 — 할인가만 보낸 부분 수정은 정가를 모르니
   * 거기서 판단할 수 없다. 그래서 통과했고 `sellingPrice` 가 정가보다 높아져 **정가보다 비싸게
   * 팔렸다.** 창 규칙("창이 있으면 할인가가 있어야 한다")의 바로 옆자리다.
   */
  it('할인가만 보내도 정가보다 크면 거절한다', async () => {
    await expect(updateProduct(merchantA, 'p-1', patch({ salePrice: 999_999 })))
      .rejects.toMatchObject({ code: 'SALE_PRICE_ABOVE_LIST' });
    expect(db.product.update, '정가보다 비싼 값이 저장됐다').not.toHaveBeenCalled();
  });

  it('정가를 함께 올리면 통과한다 — 합친 값으로 본다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ listPrice: 1_000_000, salePrice: 999_999 }));

    expect(db.product.update.mock.calls[0]?.[0].data.sellingPrice).toBe(999_999);
  });

  it('정가와 같으면 통과한다 — 할인 없는 상태를 그렇게 적는 가게가 있다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ salePrice: 413_000 }));

    expect(db.product.update.mock.calls[0]?.[0].data.sellingPrice).toBe(413_000);
  });

  it('1인 누적 한도도 저장한다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ maxPerUser: 4 }));
    expect(db.product.update.mock.calls[0]?.[0].data.maxPerUser).toBe(4);
  });

  it('한도를 null 로 보내면 지운다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ maxPerOrder: null }));
    expect(db.product.update.mock.calls[0]?.[0].data.maxPerOrder).toBeNull();
  });

  it('할인을 없애면 판매가가 정가로 돌아간다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ salePrice: null }));
    expect(db.product.update.mock.calls[0]?.[0].data.sellingPrice).toBe(413_000);
  });

  /**
   * **예약 할인(타임세일).** 창은 "언제" 고 `salePrice` 는 "얼마에" 다.
   *
   * 색인 칸(`sellingPrice`)은 **지금 시각의 답**이다 — 아직 시작 안 한 세일은 정가로, 지금
   * 열린 세일은 할인가로 적힌다. 경계에서 뒤집는 것은 배치가 한다.
   */
  it('아직 시작 안 한 세일은 색인 칸이 정가다', async () => {
    const later = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await updateProduct(merchantA, 'p-1', patch({ saleStartsAt: later }));

    const data = db.product.update.mock.calls[0]?.[0].data;
    expect(data.sellingPrice, '예약만 했는데 벌써 할인가로 팔린다').toBe(413_000);
    expect(data.saleStartsAt).toEqual(new Date(later));
  });

  it('지금 열린 세일은 색인 칸이 할인가다', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    await updateProduct(merchantA, 'p-1', patch({ saleStartsAt: past }));

    expect(db.product.update.mock.calls[0]?.[0].data.sellingPrice).toBe(289_000);
  });

  it('창만 보내도 가격 칸 넷을 함께 다시 쓴다', async () => {
    const past = new Date(Date.now() - 60_000).toISOString();
    await updateProduct(merchantA, 'p-1', patch({ saleEndsAt: past }));

    const data = db.product.update.mock.calls[0]?.[0].data;
    // 이미 끝난 세일이므로 정가로 돌아간다 — 창만 보냈는데 색인이 안 바뀌면 그 상품은 계속 할인가다
    expect(data.sellingPrice).toBe(413_000);
    expect(data.saleEndsAt).toEqual(new Date(past));
  });

  /**
   * **합친 뒤에야 알 수 있는 어긋남.** 계약은 보낸 것만 본다 — 창만 보내고 판매가를 안 보낸
   * 요청은 저장된 값과 합쳐야 판단할 수 있다. 할인가 없는 창은 아무 일도 하지 않으면서
   * "할인 예약됨" 처럼 보이는 상태다.
   */
  it('판매가를 지우면서 창을 남기면 거절한다', async () => {
    db.product.findFirst.mockResolvedValue({ ...existing, saleStartsAt: new Date('2026-12-20T00:00:00+09:00') });

    await expect(updateProduct(merchantA, 'p-1', patch({ salePrice: null }))).rejects.toMatchObject({
      code: 'SALE_WINDOW_INVALID',
    });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('종료가 시작보다 앞인 창은 거절한다 — 저장된 시작과 합쳐서 본다', async () => {
    db.product.findFirst.mockResolvedValue({ ...existing, saleStartsAt: new Date('2026-12-20T00:00:00+09:00') });

    await expect(
      updateProduct(merchantA, 'p-1', patch({ saleEndsAt: '2026-12-19T00:00:00+09:00' })),
    ).rejects.toMatchObject({ code: 'SALE_WINDOW_INVALID' });
  });

  it('이름을 바꾸면 검색 문자열도 바꾼다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ name: '새 이름' }));
    expect(db.product.update.mock.calls[0]?.[0].data.searchText).toBe('새 이름 moor');
  });

  it('이름도 브랜드도 그대로면 검색 문자열을 건드리지 않는다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ status: 'HIDDEN' }));
    expect(db.product.update.mock.calls[0]?.[0].data.searchText).toBeUndefined();
  });

  it('가격을 안 바꾸면 판매가도 건드리지 않는다', async () => {
    await updateProduct(merchantA, 'p-1', patch({ name: '새 이름' }));
    expect(db.product.update.mock.calls[0]?.[0].data.sellingPrice).toBeUndefined();
  });
});

describe('게시 권한', () => {
  it('가맹점은 상품을 곧바로 매대에 올릴 수 없다', async () => {
    /*
     * product:publish 는 권한 표에만 있고 어디서도 검사하지 않았다. 게다가
     * 가맹점도 그 권한을 갖고 있어서, 검사를 넣어도 아무것도 달라지지
     * 않았다 — 구분하지 않는 권한은 없는 권한과 같다.
     */
    await expect(createProduct(merchantA, input)).rejects.toMatchObject({
      code: 'PUBLISH_NOT_ALLOWED', status: 403,
    });
    expect(db.product.create).not.toHaveBeenCalled();
  });

  it('품절도 매대에 보이는 상태라 막는다', async () => {
    await expect(
      createProduct(merchantA, { ...input, status: 'SOLD_OUT' }),
    ).rejects.toMatchObject({ code: 'PUBLISH_NOT_ALLOWED' });
  });

  it('검수 대기로는 등록할 수 있다 — 요청할 길은 열어 둔다', async () => {
    await createProduct(merchantA, { ...input, status: 'PENDING_REVIEW' });

    const data = db.product.create.mock.calls[0]![0].data;
    expect(data.status).toBe('PENDING_REVIEW');
    // 매대에 보이지 않으므로 게시 시각은 찍지 않는다
    expect(data.publishedAt).toBeNull();
    expect(data.reviewRequestedAt).toBeInstanceOf(Date);
  });

  it('검수 대기로 저장해도 게시 도장이 찍히지 않는다', async () => {
    /*
     * "DRAFT 가 아니면 찍는다" 로 두면 여기서 publishedAt 이 생기고, 그러면
     * 검수를 통과한 상품으로 보여서 가맹점이 스스로 판매중으로 올릴 수 있다.
     */
    db.product.findFirst.mockResolvedValue({ ...existing, publishedAt: null });
    await updateProduct(merchantA, 'p-1', patch({ status: 'PENDING_REVIEW' }));

    expect(db.product.update.mock.calls[0]![0].data.publishedAt).toBeUndefined();
  });

  it('숨김으로 내리는 것은 막지 않는다', async () => {
    // 자기 상품을 못 내리면 곤란하다. 내리는 것은 매대에 올리는 것이 아니다.
    db.product.findFirst.mockResolvedValue({ ...existing, publishedAt: null });
    await expect(
      updateProduct(merchantA, 'p-1', patch({ status: 'HIDDEN' })),
    ).resolves.toBeDefined();
  });

  it('한 번 게시된 상품은 가맹점이 다시 올릴 수 있다', async () => {
    /*
     * 심사는 최초 한 번이다. 매번 막으면 품절 처리나 사진 교체 때마다
     * 운영진을 기다려야 한다 — 검수가 아니라 발목이다.
     */
    db.product.findFirst.mockResolvedValue({ ...existing, publishedAt: new Date('2026-01-01') });

    await expect(
      updateProduct(merchantA, 'p-1', patch({ status: 'ACTIVE' })),
    ).resolves.toBeDefined();
  });

  it('운영진은 곧바로 올릴 수 있다', async () => {
    await expect(createProduct(admin, input)).resolves.toBeDefined();
  });
});

describe('게시 검수 처리', () => {
  beforeEach(() => {
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'PENDING_REVIEW', publishedAt: null,
      brand: { merchantId: 'm-a' },
    });
    db.product.update.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'ACTIVE', publishRejection: null,
    });
  });

  it('가맹점은 검수를 처리할 수 없다', async () => {
    await expect(reviewProduct(merchantA, 'p-1', { approve: true })).rejects.toMatchObject({
      code: 'PUBLISH_NOT_ALLOWED', status: 403,
    });
  });

  it('승인하면 판매중으로 올리고 게시 시각을 찍는다', async () => {
    await reviewProduct(admin, 'p-1', { approve: true });

    const data = db.product.update.mock.calls[0]![0].data;
    expect(data.status).toBe('ACTIVE');
    expect(data.publishedAt).toBeInstanceOf(Date);
    expect(data.reviewRequestedAt).toBeNull();
  });

  it('이미 게시된 적이 있으면 시각을 덮어쓰지 않는다', async () => {
    // 덮어쓰면 "신상품" 판정이 되살아난다
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'PENDING_REVIEW', publishedAt: new Date('2026-01-01'),
      brand: { merchantId: 'm-a' },
    });

    await reviewProduct(admin, 'p-1', { approve: true });

    expect(db.product.update.mock.calls[0]![0].data.publishedAt).toBeUndefined();
  });

  it('반려에는 사유가 있어야 한다', async () => {
    // 이유 없이 되돌리면 가맹점은 무엇을 고쳐야 할지 모른다
    await expect(
      reviewProduct(admin, 'p-1', { approve: false, reason: '   ' }),
    ).rejects.toMatchObject({ code: 'REJECT_REASON_REQUIRED', status: 400 });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('반려하면 작성 중으로 되돌리고 사유를 남긴다', async () => {
    await reviewProduct(admin, 'p-1', { approve: false, reason: '사진이 흐립니다' });

    const data = db.product.update.mock.calls[0]![0].data;
    expect(data.status).toBe('DRAFT');
    expect(data.publishRejection).toBe('사진이 흐립니다');
  });

  it('승인하면 올린 쪽에 알린다 — 안 알리면 며칠째 대기줄인 줄 안다', async () => {
    await reviewProduct(admin, 'p-1', { approve: true });

    expect(notifyProductReviewed).toHaveBeenCalledWith(
      expect.objectContaining({ productId: 'p-1', approved: true }),
    );
  });

  it('반려하면 사유를 실어 알린다', async () => {
    /*
     * **사유는 진작 받고 있었는데 닿지 않았다.** 상품 행에 적어 두기만 해서,
     * 가맹점은 자기 상품을 다시 열어 봐야 그것을 봤다. 검수는 며칠 걸리는
     * 일이라 다시 열어 볼 이유가 없다.
     */
    await reviewProduct(admin, 'p-1', { approve: false, reason: '사진이 흐립니다' });

    expect(notifyProductReviewed).toHaveBeenCalledWith(
      expect.objectContaining({ approved: false, reason: '사진이 흐립니다' }),
    );
  });

  it('처리하지 못한 검수는 알리지 않는다', async () => {
    // 대기줄에 없는 상품 — 아무 일도 일어나지 않았는데 알림이 가면 안 된다
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'ACTIVE', publishedAt: new Date(),
    });

    await expect(reviewProduct(admin, 'p-1', { approve: true })).rejects.toThrow();
    expect(notifyProductReviewed).not.toHaveBeenCalled();
  });

  it('사유 없는 반려도 알리지 않는다', async () => {
    await expect(
      reviewProduct(admin, 'p-1', { approve: false, reason: '  ' }),
    ).rejects.toThrow();
    expect(notifyProductReviewed).not.toHaveBeenCalled();
  });

  it('대기줄에 없는 상품은 처리하지 않는다', async () => {
    // 다른 운영자가 이미 본 것을 두 번 처리하게 된다
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'ACTIVE', publishedAt: new Date(),
    });

    await expect(reviewProduct(admin, 'p-1', { approve: true })).rejects.toMatchObject({
      code: 'NOT_AWAITING_REVIEW', status: 409,
    });
  });

  it('다시 요청하면 지난 반려 사유를 지운다', async () => {
    // 고쳐서 다시 올린 상품에 옛 사유가 붙어 있으면 지금 상태인 줄 안다
    db.product.findFirst.mockResolvedValue({
      ...existing, publishedAt: null, publishRejection: '사진이 흐립니다',
    });

    await updateProduct(merchantA, 'p-1', patch({ status: 'PENDING_REVIEW' }));

    expect(db.product.update.mock.calls[0]![0].data.publishRejection).toBeNull();
  });
});

/**
 * **돌려받을 곳이 있어야 판다.**
 *
 * 반품지가 없는 판매처의 상품도 매대에 올라갔다. 팔리고 나서 손님이 반품을 신청하면 그제서야 드러나는데
 * (승인을 누르려다 막힌다), 그때는 물건이 이미 손님 집에 있고 신청은 대기열에 갇힌다 — 애초에 못 팔게 한다.
 */
describe('반품지 없이는 매대로 못 간다', () => {
  const noAddress = () => db.returnAddress.findMany.mockResolvedValue([]);

  it('반품지가 없으면 매대 상태로 등록할 수 없다', async () => {
    noAddress();

    await expect(createProduct(admin, input)).rejects.toMatchObject({
      code: 'RETURN_ADDRESS_REQUIRED', status: 409,
    });
    expect(db.product.create).not.toHaveBeenCalled();
  });

  it('작성 중으로는 등록할 수 있다 — 아무도 살 수 없는 상태다', async () => {
    noAddress();

    await createProduct(admin, createProductSchema.parse({ ...input, status: 'DRAFT' }));

    expect(db.product.create).toHaveBeenCalled();
  });

  /** 검수 요청에서 막는 것이 요점이다 — 막히는 사람과 고칠 수 있는 사람이 같아야 한다 */
  it('검수 요청도 막는다 — 승인만 하면 곧바로 매대다', async () => {
    noAddress();
    db.product.findFirst.mockResolvedValue({ ...existing, status: 'DRAFT', publishedAt: null });

    await expect(
      updateProduct(merchantA, 'p-1', patch({ status: 'PENDING_REVIEW' })),
    ).rejects.toMatchObject({ code: 'RETURN_ADDRESS_REQUIRED' });
  });

  it('이미 팔고 있는 상품은 고칠 수 있다 — 이 규칙이 막으려던 일이 아니다', async () => {
    noAddress();

    await updateProduct(merchantA, 'p-1', patch({ name: '오트 코트 2' }));

    expect(db.product.update).toHaveBeenCalled();
  });

  it('내리는 것도 막지 않는다', async () => {
    noAddress();

    await updateProduct(merchantA, 'p-1', patch({ status: 'HIDDEN' }));

    expect(db.product.update).toHaveBeenCalled();
  });

  /** 옮겨 간 가게로 물건이 돌아온다 — 떠나온 가게의 반품지는 상관이 없다 */
  it('브랜드를 옮기면 옮겨 갈 판매처의 반품지를 본다', async () => {
    db.product.findFirst.mockResolvedValue({ ...existing, status: 'HIDDEN' });
    db.brand.findUnique.mockResolvedValue({ merchantId: 'm-b', name: 'STUDIO NOON' });
    db.returnAddress.findMany.mockResolvedValue([{ merchantId: 'm-a' }]);

    await expect(
      updateProduct(admin, 'p-1', patch({ brandId: 'clh1abc2300000000000000009', status: 'ACTIVE' })),
    ).rejects.toMatchObject({ code: 'RETURN_ADDRESS_REQUIRED' });
  });

  /**
   * **이 규칙이 생기기 전에 줄을 선 상품**은 검수 요청의 문을 지나지 않았다. 그것까지 그냥 올리면
   * 규칙이 새 상품에만 적용되는 셈이다.
   */
  it('검수 승인 직전에 한 번 더 묻는다', async () => {
    noAddress();
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'PENDING_REVIEW', publishedAt: null,
      brand: { merchantId: 'm-a' },
    });

    await expect(reviewProduct(admin, 'p-1', { approve: true, reason: null })).rejects.toMatchObject({
      code: 'RETURN_ADDRESS_REQUIRED',
    });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it('반려는 묻지 않는다 — 매대로 가는 길이 아니다', async () => {
    noAddress();
    db.product.findFirst.mockResolvedValue({
      id: 'p-1', name: '오트 코트', status: 'PENDING_REVIEW', publishedAt: null,
      brand: { merchantId: 'm-a' },
    });
    db.product.update.mockResolvedValue({ id: 'p-1', name: '오트 코트', status: 'DRAFT', publishRejection: '사진이 흐립니다' });

    await reviewProduct(admin, 'p-1', { approve: false, reason: '사진이 흐립니다' });

    expect(db.product.update).toHaveBeenCalled();
  });

  it('폼은 브랜드마다 팔 수 있는지를 함께 준다 — 고를 수 없는 것을 감추려면 알아야 한다', async () => {
    db.brand.findMany.mockResolvedValue([
      { id: 'b-a', name: 'MOOR', merchantId: 'm-a' },
      { id: 'b-b', name: 'STUDIO NOON', merchantId: 'm-b' },
      { id: 'b-own', name: 'PLAIN', merchantId: null },
    ]);
    db.category.findMany.mockResolvedValue([]);
    // 자사(플랫폼) 반품지는 merchantId 가 null 인 줄이다
    db.returnAddress.findMany.mockResolvedValue([{ merchantId: 'm-a' }, { merchantId: null }]);

    const options = await getProductFormOptions(admin);

    expect(options.brands).toEqual([
      { id: 'b-a', name: 'MOOR', merchantId: 'm-a', canSell: true },
      { id: 'b-b', name: 'STUDIO NOON', merchantId: 'm-b', canSell: false },
      { id: 'b-own', name: 'PLAIN', merchantId: null, canSell: true },
    ]);
  });
});

/**
 * **범위가 없는 사람은 상품을 못 본다.**
 *
 * `merchantScope` 는 운영진에게 `null`(전체), 소속 있는 가맹점에게 그 id, **그 밖에는
 * `undefined`** 를 준다 — 손님이거나 소속을 잃은 가맹점 계정이다. 그때 404 로 끊는다.
 *
 * 끊지 않으면 `where` 절에 범위가 안 붙어 **남의 상품이 그대로 조회된다.** 세 창구가 각자
 * 그 줄을 갖고 있고 셋 다 안 돈 줄이었다.
 */
describe('범위가 없는 사람', () => {
  const unlinked: Actor = { id: 'u-x', role: 'MERCHANT', merchantId: null };

  it.each([
    ['손님', customer],
    ['소속을 잃은 가맹점', unlinked],
  ])('%s 은 상품을 고칠 수 없다', async (_label, actor) => {
    await expect(updateProduct(actor, 'p-1', updateProductSchema.parse({ name: '새 이름' })))
      .rejects.toMatchObject({ name: 'ProductError', code: 'PRODUCT_NOT_FOUND', status: 404 });
    expect(db.product.update).not.toHaveBeenCalled();
  });

  it.each([
    ['손님', customer],
    ['소속을 잃은 가맹점', unlinked],
  ])('%s 에게는 등록 폼의 선택지도 주지 않는다', async (_label, actor) => {
    await expect(getProductFormOptions(actor))
      .rejects.toMatchObject({ code: 'PRODUCT_NOT_FOUND', status: 404 });
    expect(db.brand.findMany).not.toHaveBeenCalled();
  });
});

/**
 * **브랜드 주인 확인은 두 번째 잠금이다.**
 *
 * 첫째 잠금은 조회의 `where` 절이다 — `loadProductForAudit` 이 가맹점의 범위를 붙여 읽으므로
 * 남의 상품은 **애초에 찾히지 않는다.** 그래서 이 세 줄(`canManageProduct`)은 지금 앱에서
 * 닿지 않고, 그것이 안 돈 까닭이다.
 *
 * 지우지 않는다. 조회에 범위를 빠뜨린 네 번째 창구가 생기는 날 이 줄이 받는다 — 그때
 * 막는 것은 **남의 상품 값과 재고를 고치는 일**이다. 두 잠금을 따로 못 박아 둔다: 둘이
 * 어긋나는 상황을 만들어 둘째가 실제로 무는지 본다.
 */
describe('브랜드 주인이 아니면', () => {
  /** 조회가 범위를 빠뜨렸다고 치고 — 남의 브랜드 상품이 돌아온 상태 */
  const foreign = () => db.product.findFirst.mockResolvedValue({
    id: 'p-1', slug: 'coat', name: '코트', description: '설명',
    listPrice: 100_000, salePrice: 90_000, status: 'ACTIVE',
    // 예약 할인의 창 — 흉내도 진짜 select 와 같은 칸을 담는다(없으면 undefined 가 null 자리를 메운다)
    saleStartsAt: null, saleEndsAt: null,
    brandId: 'b-b', categoryId: 'c-1', publishedAt: null,
    brand: { merchantId: 'm-b' },
  });

  it('상품을 고칠 수 없다', async () => {
    foreign();
    await expect(updateProduct(merchantA, 'p-1', updateProductSchema.parse({ name: '새 이름' })))
      .rejects.toMatchObject({ code: 'BRAND_NOT_ALLOWED', status: 403 });
  });

  it('재고를 고칠 수 없다', async () => {
    foreign();
    await expect(updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 1 }] }))
      .rejects.toMatchObject({ code: 'BRAND_NOT_ALLOWED', status: 403 });
    expect(db.productVariant.updateMany).not.toHaveBeenCalled();
  });

  it('옵션을 더할 수 없다', async () => {
    foreign();
    await expect(createVariant(merchantA, 'p-1', { sku: 'B-1', optionLabel: 'L', stock: 1 }))
      .rejects.toMatchObject({ code: 'BRAND_NOT_ALLOWED', status: 403 });
    expect(db.productVariant.create).not.toHaveBeenCalled();
  });
});

/**
 * **재입고 알림이 터져도 재고는 남는다.**
 *
 * 채운 재고를 쓴 뒤에 "다시 들어왔습니다" 를 보내러 간다. 그 발송이 실패했다고 **재고
 * 수정을 되돌리면** 운영자는 같은 일을 다시 해야 하고, 그동안 매대는 품절로 남는다 —
 * 알림을 못 받는 것보다 그쪽이 훨씬 나쁘다. 삼키되 흔적은 남긴다.
 */
describe('재입고 알림이 실패해도', () => {
  const restock = () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 0 }]);
    return updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 7 }] });
  };

  it('재고 수정은 그대로 남는다', async () => {
    notifyRestocked.mockRejectedValue(new Error('메일이 안 나갔다'));
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

    await expect(restock()).resolves.toMatchObject({ after: [{ sku: 'A-1', stock: 7 }] });

    expect(db.productVariant.updateMany).toHaveBeenCalledWith({ where: { id: 'v-1' }, data: { stock: 7 } });
    // 아무 데도 안 적으면 알림이 안 가는 것을 알 길이 없다
    expect(logged).toHaveBeenCalled();
    logged.mockRestore();
  });

  it('품절이던 것이 채워졌을 때만 부른다', async () => {
    db.productVariant.findMany.mockResolvedValue([{ id: 'v-1', sku: 'A-1', stock: 3 }]);
    await updateStock(merchantA, 'p-1', { variants: [{ variantId: 'v-1', stock: 7 }] });

    expect(notifyRestocked).not.toHaveBeenCalled();
  });
});

/**
 * **없는 상품은 검수할 수 없다.**
 *
 * 대기줄에서 누르는 사이에 상품이 지워질 수 있다(보관·삭제). 안 보면 프리즈마가 "레코드
 * 없음" 으로 터져 500 이 나가고, 운영자는 자기 권한 문제인지 알 수 없다.
 */
describe('검수할 상품이 없으면', () => {
  it('404 로 말한다', async () => {
    db.product.findFirst.mockResolvedValue(null);

    await expect(reviewProduct(admin, 'p-gone', { approve: true }))
      .rejects.toMatchObject({ name: 'ProductError', code: 'PRODUCT_NOT_FOUND', status: 404 });
    expect(notifyProductReviewed).not.toHaveBeenCalled();
  });
});
