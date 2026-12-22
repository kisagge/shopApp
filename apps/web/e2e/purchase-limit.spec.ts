import { test, expect } from '@playwright/test';
import { RACE_PRODUCT, STATE_FILE, addProductToCart, payWithCard, ready } from './state';

/**
 * **1인 누적 구매 한도 — 다 쓰면 못 사고, 돌려주면 몫이 돌아온다.**
 *
 * 규칙(깎기·세는 축·알림)은 단위 검사가 본다. 여기서 보는 것은 **사람이 밟는 길**이다: 한도가
 * 적힌 상품을 한도만큼 사면 그 화면이 "다 샀습니다" 로 바뀌고 담기 단추가 사라지는가, 그리고
 * **취소하면 되돌아오는가**.
 *
 * 마지막 한 걸음이 이 기능의 핵심이다. 이미 산 수량은 `OrderItem.canceledAt` 이 없는 줄만 세므로
 * 물건이 돌아오면 그 몫도 돌아와야 한다 — 그 약속이 깨지면 손님은 **환불받고도 다시 못 산다**.
 *
 * 자기 손님(limitBuyer)과 자기 상품(RACE_PRODUCT.purchaseLimit)을 쓰고, 만든 주문은 스스로
 * 되돌린다 — 그래서 몇 번을 돌려도 같은 자리에서 시작한다.
 */

/**
 * 장바구니를 쥐는 명세는 **한 번에 하나씩** 돈다 — 같은 계정의 장바구니를 둘이 동시에 쓰면
 * 한쪽이 담은 것을 다른 쪽이 지운다(cart-isolation 이 이 선언을 지킨다).
 */
test.describe.configure({ mode: 'serial' });

test.use({ storageState: STATE_FILE.limitBuyer });

/** 이 상품은 1회 한도가 없고 누적만 2개다 — 한 주문으로 한도에 닿는다 */
const LIMIT = 2;
const USED_UP = '이 상품의 구매 가능 수량을 모두 사용했습니다';

test('한도를 다 쓰면 못 사고, 취소하면 몫이 돌아온다', async ({ page }) => {
  test.setTimeout(120_000);

  // ── 아직 산 적이 없다: 한도만 적혀 있고 담을 수 있다
  const variantId = await addProductToCart(page, RACE_PRODUCT.purchaseLimit);
  expect(variantId, '담을 수 있는 옵션이 없다').not.toBeNull();
  await expect(page.getByText(`1인 ${LIMIT}개 한정`)).toBeVisible();
  await expect(page.getByText(USED_UP)).toHaveCount(0);

  // ── 한도만큼 산다. 수량은 장바구니에 직접 적는다(단추를 세 번 누르는 것과 같은 결과다)
  await page.request.put('/api/cart', {
    data: { lines: [{ variantId, quantity: LIMIT, selected: true }] },
  });
  const orderNo = await payWithCard(page);

  try {
    // ── 다 샀다: 담기 대신 그 말을 하고, 품절이 아니므로 재입고 알림도 내밀지 않는다
    await page.goto(`/product/${RACE_PRODUCT.purchaseLimit}`);
    await ready(page);
    await expect(page.getByText(USED_UP)).toBeVisible();
    await expect(page.getByRole('button', { name: /장바구니/ })).toHaveCount(0);
    await expect(page.getByRole('button', { name: /재입고/ })).toHaveCount(0);
  } finally {
    await page.request.post(`/api/orders/${orderNo}/cancel`, {
      data: { reason: '검사가 만든 주문을 되돌립니다' },
    });
  }

  // ── 물건이 돌아왔으니 몫도 돌아온다
  await page.goto(`/product/${RACE_PRODUCT.purchaseLimit}`);
  await ready(page);
  await expect(page.getByText(USED_UP), '환불받고도 다시 못 산다').toHaveCount(0);
  await expect(page.getByRole('button', { name: /장바구니/ }).first()).toBeVisible();
});
