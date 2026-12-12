import { describe, it, expect, vi, beforeEach } from 'vitest';

const db = vi.hoisted(() => ({
  product: {
    findMany: vi.fn<(...a: any[]) => any>(),
    update: vi.fn<(...a: any[]) => any>(() => Promise.resolve({})),
  },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { flipStaleSalePrices } = await import('~/lib/catalog/sale-window');

const NOW = new Date('2026-12-22T12:00:00+09:00');
const START = new Date('2026-12-20T00:00:00+09:00');
const END = new Date('2026-12-25T00:00:00+09:00');

const product = (over: Record<string, unknown> = {}) => ({
  id: 'p-1', listPrice: 100_000, salePrice: 70_000, sellingPrice: 100_000,
  saleStartsAt: START, saleEndsAt: END, ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.product.findMany.mockResolvedValue([]);
});

/**
 * **색인 칸은 쓰기 없이도 낡는다.**
 *
 * 파는 가격의 진실은 창으로 판정하지만(`sellingPriceOf`), 정렬과 범위 필터는 저장된 칸을 쓴다.
 * 그래서 경계에서 이 배치가 칸을 뒤집는다 — 돌지 않으면 끝난 세일의 상품이 "10만원 이하" 칩에
 * 계속 걸리고, 막 시작한 세일은 그 칩에서 빠져 있다.
 */
describe('예약 할인 경계 배치', () => {
  it('창이 적힌 상품만 살펴본다 — 창이 없으면 시간이 지나도 낡지 않는다', async () => {
    await flipStaleSalePrices(NOW);

    expect(db.product.findMany.mock.calls[0]?.[0].where).toEqual({
      OR: [{ saleStartsAt: { not: null } }, { saleEndsAt: { not: null } }],
    });
  });

  it('열린 세일인데 칸이 정가면 할인가로 바꾼다', async () => {
    db.product.findMany.mockResolvedValue([product({ sellingPrice: 100_000 })]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update).toHaveBeenCalledWith({ where: { id: 'p-1' }, data: { sellingPrice: 70_000 } });
    expect(result.opened).toEqual(['p-1']);
    expect(result.closed).toEqual([]);
  });

  it('끝난 세일인데 칸이 할인가면 정가로 되돌린다', async () => {
    db.product.findMany.mockResolvedValue([
      product({ sellingPrice: 70_000, saleEndsAt: new Date('2026-12-21T00:00:00+09:00') }),
    ]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update).toHaveBeenCalledWith({ where: { id: 'p-1' }, data: { sellingPrice: 100_000 } });
    expect(result.closed).toEqual(['p-1']);
  });

  it('아직 시작 안 한 세일은 정가로 둔다', async () => {
    db.product.findMany.mockResolvedValue([
      product({ sellingPrice: 70_000, saleStartsAt: new Date('2026-12-24T00:00:00+09:00') }),
    ]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update.mock.calls[0]?.[0].data).toEqual({ sellingPrice: 100_000 });
    expect(result.closed).toEqual(['p-1']);
  });

  it('이미 맞는 칸은 건드리지 않는다 — 몇 번을 돌려도 같다', async () => {
    db.product.findMany.mockResolvedValue([product({ sellingPrice: 70_000 })]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update).not.toHaveBeenCalled();
    expect(result).toMatchObject({ opened: [], closed: [], checked: 1 });
  });

  /**
   * **값 없는 창은 창이 아니다.** 할인가가 비어 있으면 정가로 판다 — 쓰기 경로가 그런 상태를
   * 막지만(창이 있으면 할인가 필수), 옛 자료가 남아 있어도 배치가 정가로 되돌린다.
   */
  it('할인가가 없는 창은 정가로 되돌린다', async () => {
    db.product.findMany.mockResolvedValue([product({ salePrice: null, sellingPrice: 70_000 })]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update.mock.calls[0]?.[0].data).toEqual({ sellingPrice: 100_000 });
    expect(result.closed).toEqual(['p-1']);
  });

  it('여러 상품을 차례로 쓴다 — 나란히 돌리면 반쯤 적힌 채 남는다', async () => {
    db.product.findMany.mockResolvedValue([
      product({ id: 'a', sellingPrice: 100_000 }),
      product({ id: 'b', sellingPrice: 100_000 }),
    ]);

    const result = await flipStaleSalePrices(NOW);

    expect(db.product.update).toHaveBeenCalledTimes(2);
    expect(result.opened).toEqual(['a', 'b']);
  });
});
