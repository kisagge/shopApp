// @vitest-environment jsdom
import { render, screen, within } from './render';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { formatMoney } from '@shop/i18n';
import type { AssistantCard } from '~/lib/assistant/cards';
import type { ProductHit } from '~/lib/assistant/port';

/**
 * 도우미 카드. 제안 카드의 단추는 **기존 화면이 쓰던 길**을 부른다 — 담기는 장바구니 스토어,
 * 찜·쿠폰·재입고는 기존 창구. 모델은 결과를 모른다.
 */

vi.mock('next/navigation', () => ({ usePathname: () => '/', useRouter: () => ({ refresh: vi.fn() }) }));

const { AssistantCardView } = await import('~/components/assistant/assistant-cards');
const { useCartStore } = await import('~/stores/cart');

const hit: ProductHit = {
  productId: 'p1', slug: 'wool-coat', name: '울 코트', brand: 'MOOR', price: 129_000, listPrice: 159_000,
  discountPercent: 18, rating: 4.6, reviewCount: 32, soldOut: false,
};

const fetchMock = vi.fn<(...a: any[]) => any>();

beforeEach(() => {
  vi.clearAllMocks();
  useCartStore.setState({ items: [] });
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

const show = (card: AssistantCard) => render(<AssistantCardView card={card} />);

describe('상품 카드', () => {
  it('상품마다 article, 상품 화면 링크, 기존 형식의 가격', () => {
    show({ kind: 'products', items: [hit, { ...hit, productId: 'p2', slug: 'knit', name: '니트', soldOut: true }] });
    const articles = screen.getAllByRole('article');
    expect(articles).toHaveLength(2);
    expect(within(articles[0]!).getByRole('link', { name: /울 코트/ })).toHaveAttribute('href', '/product/wool-coat');
    expect(within(articles[0]!).getByText(formatMoney('ko', 129_000))).toBeInTheDocument();
    expect(within(articles[1]!).getByText('품절')).toBeInTheDocument();
  });
});

describe('제안 카드', () => {
  it('담기: 그 옵션으로 장바구니 스토어에 담는다', async () => {
    show({ kind: 'suggestion', action: { action: 'add_to_cart', product: hit, variantId: 'v-m', optionLabel: 'M' }, reason: 'M 재고가 있어요' });
    expect(screen.getByText('M 재고가 있어요')).toBeInTheDocument();
    await userEvent.click(screen.getByRole('button', { name: '장바구니에 담기' }));

    expect(useCartStore.getState().items).toEqual([expect.objectContaining({
      variantId: 'v-m', productId: 'p1', productName: '울 코트', brand: 'MOOR', optionLabel: 'M',
      listPrice: 159_000, salePrice: 129_000, quantity: 1,
    })]);
    expect(screen.getByRole('button', { name: '장바구니에 담기' })).toBeDisabled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('옵션을 안 골랐으면 상품 화면으로 보낸다', () => {
    show({ kind: 'suggestion', action: { action: 'add_to_cart', product: hit, variantId: null, optionLabel: null }, reason: '옵션을 골라요' });
    expect(screen.getByRole('link', { name: '옵션 고르러 가기' })).toHaveAttribute('href', '/product/wool-coat');
    expect(screen.queryByRole('button', { name: '장바구니에 담기' })).toBeNull();
  });

  it('찜: PUT /api/wishlist/<productId>', async () => {
    show({ kind: 'suggestion', action: { action: 'wishlist', product: hit }, reason: '선물' });
    await userEvent.click(screen.getByRole('button', { name: '찜하기' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/wishlist/p1', expect.objectContaining({ method: 'PUT' }));
  });

  it('쿠폰 받기: POST /api/coupons/<id>/download', async () => {
    show({
      kind: 'suggestion',
      action: { action: 'claim_coupon', coupon: { couponId: 'c1', name: '첫 구매', discountText: '3,000원 할인', minimumOrder: 0, endsAt: null, remaining: null, claimed: false } },
      reason: '할인',
    });
    await userEvent.click(screen.getByRole('button', { name: '쿠폰 받기' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/coupons/c1/download', expect.objectContaining({ method: 'POST' }));
  });

  it('재입고 알림: PUT /api/restock/<variantId>', async () => {
    show({ kind: 'suggestion', action: { action: 'restock', product: hit, variantId: 'v-l' }, reason: 'L 기다림' });
    await userEvent.click(screen.getByRole('button', { name: '재입고 알림 받기' }));
    expect(fetchMock).toHaveBeenCalledWith('/api/restock/v-l', expect.objectContaining({ method: 'PUT' }));
  });

  it('실패하면 서버가 한 말을 알린다', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'TOO_MANY', message: '찜은 200개까지입니다.' }), { status: 409 }));
    show({ kind: 'suggestion', action: { action: 'wishlist', product: hit }, reason: '선물' });
    await userEvent.click(screen.getByRole('button', { name: '찜하기' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('찜은 200개까지입니다.');
    expect(screen.getByRole('button', { name: '찜하기' })).toBeEnabled();
  });
});

describe('견적·주문 카드', () => {
  it('견적: 결제 예정액', () => {
    show({ kind: 'quote', quote: { lines: [], couponName: '첫 구매', couponDiscount: 3_000, shippingFee: 0, payable: 47_000 } });
    expect(screen.getByText(formatMoney('ko', 47_000))).toBeInTheDocument();
  });

  it('주문: 배송 조회 링크는 새 창 표시와 함께', () => {
    show({
      kind: 'order',
      order: { orderNo: '20261201-1234567', status: 'SHIPPED', placedAt: '2026-12-01T00:00:00Z', items: [], payable: 50_000, carrier: 'CJ', trackingNumber: '1', trackingUrl: 'https://track/1' },
    });
    expect(screen.getByRole('link', { name: /배송 조회/ })).toHaveAttribute('href', 'https://track/1');
  });
});
