import { test, expect } from '@playwright/test';
import { ready } from './state';

/**
 * 예약 할인(타임세일)이 **손님 화면에 보이는가.**
 *
 * 값이 맞는지는 다른 자리가 본다 — 창 판정은 `@shop/core` 의 단위 검사가, 보인 값이 청구되는지는
 * `checkout-total` 이 본다. 시드의 타임세일 상품은 하필 `cart-lines` 가 쓰는 그 상품이라, 담고
 * 고치고 결제하는 길도 이미 **창이 걸린 상품을 지난다.**
 *
 * 여기서 보는 것은 **말이 나오는가** 다. 가격만 깎여 있고 "언제까지" 가 없으면 손님은 그것이
 * 기간 한정인 줄 모른다 — 그 말이 없으면 이 기능은 운영진만 아는 기능이다.
 *
 * **남은 시간을 세는 시계는 두지 않았다.** 손님 시계가 틀리면 "3시간 남음" 이 거짓이 되고, 1초마다
 * 다시 그리는 조각이 상세에 하나 더 붙는다. 서버가 정한 그 시각을 보여 주는 편이 정확하고, 읽어
 * 주는 기계에도 낫다.
 */

/** 시드가 지금 열려 있는 세일을 걸어 둔 상품 — 사흘 뒤 끝난다 */
const SALE_PRODUCT = 'cotton-twill-wide-pants';

test('타임세일 상품은 끝나는 시각을 말한다', async ({ page }) => {
  await page.goto(`/product/${SALE_PRODUCT}`);
  await ready(page);

  const until = page.getByText(/기간 한정/);
  await expect(until, '가격만 깎이고 "기간 한정" 이라는 말이 없다').toBeVisible();
  // 날짜와 시각이 함께 적혀 있어야 한다 — "오늘까지" 같은 말은 어느 시각인지 알려 주지 않는다
  await expect(until).toContainText(/\d{1,2}월|\d{4}/);
  await expect(until).toContainText(/\d{1,2}:\d{2}/);
});

test('정가는 취소선으로 함께 보여 준다 — 얼마나 싼지가 할인의 내용이다', async ({ page }) => {
  await page.goto(`/product/${SALE_PRODUCT}`);
  await ready(page);

  // 할인율 배지와 취소선 정가가 함께 나온다(Price 조각의 약속)
  await expect(page.getByText(/%$/).first()).toBeVisible();
  const struck = page.locator('s, del').first();
  await expect(struck, '정가가 취소선으로 안 보인다').toBeVisible();
});

test('세일이 없는 상품은 아무 말도 하지 않는다', async ({ page }) => {
  // 이 코트는 할인가가 있지만 창이 없다 — 할인은 걸려 있고 "기간 한정" 은 아니다
  await page.goto('/product/oversized-wool-coat');
  await ready(page);

  await expect(page.getByText(/기간 한정/)).toHaveCount(0);
});

test('목록 카드에도 기간 한정이 붙는다 — 둘러보다 발견한다', async ({ page }) => {
  /*
   * 상세까지 들어가야 알 수 있으면 **들어갈 이유를 만들지 못한다.** 카드의 할인율 뱃지는
   * 읽어 주지 않지만(가격이 이미 읽어 준다) 이 뱃지는 읽어 준다 — 가격에도 이름에도 없는 말이다.
   */
  await page.goto('/category/pants-wide');
  await ready(page);

  const card = page.getByRole('link', { name: /코튼 트윌 와이드 팬츠/ }).first();
  await expect(card).toBeVisible();
  await expect(card.getByText('기간 한정'), '목록에서는 기간 한정인 줄 모른다').toBeVisible();
});

/**
 * **한정 수량은 담기 전에 보인다.**
 *
 * 장바구니에서야 "수량을 줄였습니다" 를 보면 손님은 이미 고르고 누른 뒤다. 시드의 한정 상품
 * (머플러)은 1회 2개·1인 3개다.
 */
test('한정 수량 상품은 상세에서 한도를 말한다', async ({ page }) => {
  await page.goto('/product/cable-knit-muffler');
  await ready(page);

  await expect(page.getByText(/1인 3개 한정/), '담기 전에는 한도를 알 수 없다').toBeVisible();
  await expect(page.getByText(/1회 2개까지/)).toBeVisible();
});

test('한도가 없는 상품은 아무 말도 하지 않는다', async ({ page }) => {
  await page.goto('/product/oversized-wool-coat');
  await ready(page);

  // 화면 전체의 "한정" 을 세면 안 된다 — 기간 한정 세일도 그 말을 쓴다. 한도 문구만 센다
  await expect(page.getByText(/1인 \d+개 한정/)).toHaveCount(0);
  await expect(page.getByText(/1회 \d+개까지/)).toHaveCount(0);
});

/**
 * **매대에서 바로 보인다.** 한도가 걸린 물건을 담아 보고서야 아는 것은 늦다. 시드의 머플러가
 * 1회 2개·1인 3개다.
 */
test('한정 수량 상품은 목록 카드에도 "수량 한정" 이 붙는다', async ({ page }) => {
  await page.goto('/search?q=머플러');
  await ready(page);

  const card = page.getByRole('link', { name: /케이블 니트 머플러/ }).first();
  await expect(card).toContainText('수량 한정');
});
