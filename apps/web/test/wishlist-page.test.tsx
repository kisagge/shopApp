// @vitest-environment jsdom
import { render, screen, within } from './render';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTranslator } from '@shop/i18n/all';

/**
 * 찜 목록 — **내린 것만 모아 본다.**
 *
 * 알림은 한 번 가고 지나간다. 그 알림을 받고 들어온 사람이 쉰 줄 가운데에서 어느 것이 내렸는지
 * 눈으로 찾아야 했다 — 목록이 표시는 하는데 **모아 주지는 않았다.**
 */

const redirect = vi.hoisted(() => vi.fn((url: string) => { throw new Error(`REDIRECT ${url}`); }));
// 찜 단추가 바꾼 뒤 화면을 새로 고친다 — 그 자리가 없으면 목록이 통째로 안 그려진다
vi.mock('next/navigation', () => ({ redirect, useRouter: () => ({ refresh: vi.fn() }) }));

const getViewer = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/viewer', () => ({ getViewer }));

const getWishlist = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/wishlist/wishlist', () => ({ getWishlist }));
vi.mock('~/lib/i18n/server', () => ({
  getT: () => Promise.resolve(createTranslator('ko')),
  getLocale: () => Promise.resolve('ko'),
}));

const Page = (await import('~/app/(shop)/mypage/wishlist/page')).default;

const wish = (name: string, droppedPercent = 0) => ({
  productId: `p-${name}`, slug: name, name, brand: '무어',
  price: 100_000, listPrice: 120_000, imageUrl: null, imageAlt: null,
  soldOut: false, unavailable: false, droppedPercent,
  addedAt: new Date('2026-12-01T00:00:00Z'),
});

const open = (params: Record<string, string> = {}) =>
  Page({ searchParams: Promise.resolve(params) }).then(render);

beforeEach(() => {
  vi.clearAllMocks();
  getViewer.mockResolvedValue({ id: 'u-1', role: 'CUSTOMER', merchantId: null, name: '손' });
  getWishlist.mockResolvedValue([wish('울 코트', 12), wish('린넨 셔츠'), wish('니트', 5)]);
});

describe('찜 목록 — 내린 것만 보기', () => {
  it('거르지 않으면 전부 보인다', async () => {
    await open();

    expect(screen.getAllByRole('listitem').some((li) => within(li).queryByText('린넨 셔츠'))).toBe(true);
  });

  it('내린 것만 고르면 안 내린 줄은 빠진다', async () => {
    await open({ dropped: '1' });

    expect(screen.queryByText('린넨 셔츠'), '안 내린 줄이 남았다').toBeNull();
    expect(screen.getByText('울 코트')).toBeTruthy();
    expect(screen.getByText('니트')).toBeTruthy();
  });

  it('탭에 내린 줄의 수를 적는다 — 거르는 중에도 전체 수를 센다', async () => {
    await open({ dropped: '1' });

    expect(screen.getByRole('link', { name: '내린 것 2' })).toBeTruthy();
  });

  it('지금 보는 탭을 말한다 — 굵게만 그리면 눈으로만 보인다', async () => {
    await open({ dropped: '1' });

    const nav = screen.getByRole('navigation', { name: '찜 거르기' });
    expect(within(nav).getByRole('link', { current: 'page' })).toHaveTextContent('내린 것 2');
  });

  it('내린 것이 없으면 탭을 두지 않는다 — 눌러도 빈 목록이다', async () => {
    getWishlist.mockResolvedValue([wish('린넨 셔츠')]);

    await open();

    expect(screen.queryByRole('navigation', { name: '찜 거르기' })).toBeNull();
  });

  /** 주소를 손으로 적어 들어올 수 있다 — 그때는 돌아갈 길이 있어야 한다 */
  it('내린 것이 없는데 거르는 주소로 들어오면 그렇게 말하고 길을 준다', async () => {
    getWishlist.mockResolvedValue([wish('린넨 셔츠')]);

    await open({ dropped: '1' });

    expect(screen.getByText('값이 내린 상품이 없습니다')).toBeTruthy();
    expect(screen.getByRole('navigation', { name: '찜 거르기' })).toBeTruthy();
    expect(screen.queryByText('찜한 상품이 없습니다'), '찜이 비었다고 잘못 말한다').toBeNull();
  });

  it('알 수 없는 값은 거르지 않는다 — 주소를 만져 본 사람에게 오류 화면은 과하다', async () => {
    await open({ dropped: '아무거나' });

    expect(screen.getByText('린넨 셔츠')).toBeTruthy();
  });
});
