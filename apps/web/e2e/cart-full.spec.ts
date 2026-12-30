import { test, expect } from '@playwright/test';
import { RACE_PRODUCT, ready } from './state';
import { MAX_CART_LINES } from '@shop/core';

/**
 * **장바구니가 가득 찼을 때 — 사람이 밟는 길.**
 *
 * 담는 쪽에는 줄 수 상한이 아예 없었다. 넘기면 견적과 저장이 창구에서 거절되는데 저장 실패는
 * 조용히 넘어가므로, 장바구니가 **그 브라우저에만** 남아 서버와 갈라졌다 — 누른 사람에게는
 * "아무 일도 안 일어난" 것으로 보인다. 규칙(자리 계산·보관함도 같은 수를 쓴다)은 단위 검사가
 * 본다. 여기서 보는 것은 **말해 주는가**다: 목록 위에 서 있는 상태와, 눌렀을 때의 거절.
 *
 * **비회원으로 본다.** 비회원 장바구니는 서버와 맞추지 않으므로(로그인한 사람만 저장한다) 쉰
 * 줄을 브라우저에 세워도 남의 판을 건드리지 않는다 — 계정도, 시드 상품 쉰 개도 필요 없다.
 * 줄의 옵션 id 가 가짜라 견적은 그 줄들을 "없는 상품" 으로 표시하지만, 여기서 보는 두 가지는
 * **줄 수**에만 달렸다.
 */

test.describe.configure({ mode: 'serial' });
// 로그인 상태를 물려받지 않는다 — 비회원 장바구니를 본다
test.use({ storageState: { cookies: [], origins: [] } });

test('가득 차면 목록이 말하고, 더 담으려 하면 거절한다', async ({ page }) => {
  // 쉰 줄을 세워 둔다. 스토어가 localStorage 에 쓰는 모양 그대로다(cart-lines 가 읽는 그 열쇠)
  await page.addInitScript(
    ([key, max]) => {
      const items = Array.from({ length: max }, (_, i) => ({
        /*
         * **id 모양을 맞춘다.** `seed-0` 같은 것을 넣었더니 견적 창구가 모양에서 거절한다
         * (`cuidSchema`) — 여기서 보는 둘은 줄 수에만 달렸지만, 화면이 괜히 오류 상태로
         * 서 있으면 다음 사람이 그 오류를 이 검사의 뜻으로 읽는다.
         */
        variantId: `clseed${`${i}`.padStart(18, '0')}`, productId: `clseedp${`${i}`.padStart(17, '0')}`,
        productName: `채운 줄 ${i}`,
        brand: '무어', optionLabel: 'M', listPrice: 10_000, salePrice: 10_000,
        imageUrl: null, blurDataUrl: null, quantity: 1, selected: false,
      }));
      /*
       * **판 번호가 맞아야 읽는다.** 0 으로 적었더니 스토어가 옛 판으로 보고 버렸다 — 장바구니는
       * 비어 있고 "가득 찼습니다" 도 당연히 없었다. 스토어의 `version` 과 같아야 한다.
       */
      localStorage.setItem(key, JSON.stringify({ state: { items }, version: 1 }));
    },
    ['shop.cart', MAX_CART_LINES] as [string, number],
  );

  // ── 목록 위에 서 있는 상태로 말한다
  await page.goto('/cart');
  await ready(page);
  await expect(
    page.getByText(/가득 찼습니다/),
    '쉰 줄인데 아무 말도 없다 — 왜 못 담는지는 이 목록을 봐야 안다',
  ).toBeVisible();

  // ── 더 담으려 하면 그 자리에서 거절한다
  await page.goto(`/product/${RACE_PRODUCT.cartFull}`);
  await ready(page);
  const group = page.locator('[role="radiogroup"]');
  for (let i = 0; i < (await group.count()); i += 1) {
    await group.nth(i).getByRole('radio').first().click();
  }
  await page.getByRole('button', { name: '장바구니 담기' }).click();

  /*
   * **알림은 틀에도 하나 있다** — Next 가 길 안내용으로 비어 있는 `role="alert"` 을 늘 둔다
   * (`__next-route-announcer__`). 역할만으로 집으면 둘이 잡혀 진다. 역할은 지키되 문구로 좁힌다.
   */
  await expect(
    page.getByRole('alert').filter({ hasText: '가득 찼습니다' }),
    '거절을 삼켰다 — 누른 사람에게는 아무 일도 안 일어난 것으로 보인다',
  ).toBeVisible();
  await expect(page.getByText('장바구니에 담았습니다')).toHaveCount(0);
});
