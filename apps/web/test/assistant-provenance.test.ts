import { describe, it, expect } from 'vitest';
import { createProvenance } from '~/lib/assistant/provenance';

/**
 * 출처 모음 — **제안 카드는 이번에 조회한 것으로만 생긴다.**
 *
 * 도우미의 안전장치 셋이 전부 이 모음을 읽는다: 담기는 조회한 옵션에만, 재입고 알림은 품절인
 * 옵션에만, 쿠폰 받기는 조회한 쿠폰에만(tools 의 `NOT_FETCHED`). 모델이 지어낸 상품, 대화
 * 기록에만 나온 상품, 손님이 보낸 장바구니의 id 는 여기 들어오지 않으므로 **그것들로는 단추가
 * 생길 수 없다.**
 *
 * **그 가드들은 재어져 있었지만 모음 자체는 이름 있는 검사가 없었다** — 못 찾았을 때 null 을
 * 주는 갈래가 한 번도 안 돌았다(커버리지가 가리켰다). 그 갈래가 `undefined` 를 주기 시작하면
 * 가드의 `if (!variant)` 는 그대로 통과하지만, 그 뒤에서 `variant.product` 를 읽는 자리가
 * 터진다 — 손잡이 안의 예외라 검사 실패로도 안 보인다.
 */
const hit = (slug: string) => ({
  productId: `p-${slug}`, slug, name: '울 코트', brand: 'MOOR', price: 90_000,
  listPrice: 120_000, discountPercent: 25, rating: 4.5, reviewCount: 12, soldOut: false,
});

const info = (slug: string) => ({
  ...hit(slug),
  description: '설명',
  options: [
    { variantId: 'v-m', label: 'M', stock: 3, price: 90_000 },
    { variantId: 'v-l', label: 'L', stock: 0, price: 90_000 },
  ],
  shipping: { baseFee: 3_000, freeThreshold: 50_000 },
});

describe('출처 모음', () => {
  it('검색으로 들어온 상품은 slug 로 찾히고, 안 들어온 것은 null', () => {
    const p = createProvenance();
    p.addProducts([hit('item-1')]);

    expect(p.product('item-1')).toMatchObject({ slug: 'item-1', price: 90_000 });
    expect(p.product('지어낸-상품'), '조회하지 않은 상품으로 카드가 생길 수 있다').toBeNull();
  });

  it('상세를 조회하면 옵션이 variantId 로 들어오고 재고 유무가 함께 실린다', () => {
    const p = createProvenance();
    p.addProduct(info('item-1'));

    // 담기 가드가 읽는 두 값이다 — 품절이면 재입고 알림을 권해야 한다
    expect(p.variantOf('v-m')).toMatchObject({ inStock: true, label: 'M' });
    expect(p.variantOf('v-l')).toMatchObject({ inStock: false, label: 'L' });
    expect(p.variantOf('v-m')!.product.slug, '옵션이 어느 상품의 것인지 잃었다').toBe('item-1');
  });

  it('조회하지 않은 옵션은 null — 모델이 아무 id 나 적어도 단추가 안 생긴다', () => {
    const p = createProvenance();
    p.addProduct(info('item-1'));
    expect(p.variantOf('v-지어냄')).toBeNull();
  });

  it('조회하지 않은 쿠폰은 null', () => {
    const p = createProvenance();
    p.addCoupons([{ couponId: 'c1', name: '첫 구매', discountText: '10%', minimumOrder: 0, endsAt: null, remaining: 5, claimed: false }]);

    expect(p.coupon('c1')).toMatchObject({ couponId: 'c1', claimed: false });
    expect(p.coupon('c-지어냄')).toBeNull();
  });

  it('검색 결과로는 옵션이 생기지 않는다 — 담기는 상세를 조회한 뒤에만', () => {
    /*
     * 검색은 상품 줄만 돌려준다(ProductHit 에 옵션이 없다). 그래서 검색만 하고 담기를 권하는
     * 길은 막혀 있다 — 재고를 모르는 채 담으라고 말하지 않기 위해서다.
     */
    const p = createProvenance();
    p.addProducts([hit('item-1')]);
    expect(p.variantOf('v-m')).toBeNull();
  });
});
