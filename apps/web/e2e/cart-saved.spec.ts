import { test, expect } from '@playwright/test';
import { RACE_PRODUCT, STATE_FILE, addProductToCart, ready } from './state';

/**
 * **나중에 살 것 — 지우기와 담아 두기 사이.**
 *
 * 규칙(옮기면 고름이 풀린다, 옮긴 시각은 처음 한 번만, 병합은 로컬을 따른다)은 단위 검사가 본다.
 * 여기서 보는 것은 **사람이 밟는 길**이다: 담고 → 옮기면 금액에서 빠지고 → 새로 고쳐도 그대로
 * 있고 → 되돌리면 다시 금액에 든다.
 *
 * 마지막 둘이 이 명세의 값이다. 보관 상태는 브라우저가 들고 있다가 **서버에 저장**되는데, 그 왕복이
 * 끊기면 새로 고쳤을 때 조용히 담긴 줄로 돌아온다 — 단위 검사는 그 자리를 못 본다(저장과 읽기가
 * 따로 돌기 때문이다).
 */

test.describe.configure({ mode: 'serial' });

test.use({ storageState: STATE_FILE.cartSaver });

test('보관함으로 옮기면 금액에서 빠지고, 새로 고쳐도 그대로다', async ({ page }) => {
  test.setTimeout(120_000);

  const variantId = await addProductToCart(page, RACE_PRODUCT.cartSaved);
  expect(variantId, '담을 수 있는 옵션이 없다').not.toBeNull();

  await page.goto('/cart');
  await ready(page);

  // ── 담은 줄이 금액에 든다
  const checkout = page.getByRole('button', { name: /주문하기|결제|개 주문/ });
  await expect(checkout).toBeVisible();

  /*
   * ── 옮긴다. **저장을 기다린 뒤에 새로 고친다.**
   *
   * 장바구니는 브라우저가 들고 있다가 잠깐 뒤에 한 번 저장한다(모아서 보내려고 미룬다). 그
   * 왕복이 끝나기 전에 새로 고치면 서버는 옛 상태를 돌려주고, 보관함은 조용히 담긴 줄로
   * 돌아온다 — 이 명세가 **재시도로 통과하는 flaky** 였던 까닭이 그것이다. 저장 요청을 먼저
   * 걸어 두고 누른다.
   */
  const saveRequest = page.waitForResponse(
    (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT' && r.ok(),
  );
  await page.getByRole('button', { name: '나중에 사기' }).click();

  const saved = page.getByRole('region', { name: /나중에 살 것/ });
  await expect(saved, '보관함에 서지 않았다').toBeVisible();
  await expect(
    page.getByRole('button', { name: '나중에 사기' }),
    '담은 목록에 그대로 남아 있다 — 금액에도 섞인다',
  ).toHaveCount(0);

  // ── 새로 고쳐도 보관함에 있다. 저장이 끊기면 여기서 담긴 줄로 돌아온다
  await saveRequest;
  await page.reload();
  await ready(page);
  await expect(page.getByRole('region', { name: /나중에 살 것/ })).toBeVisible();

  /*
   * ── **수도 보관함에서 고친다.** 되돌렸다 고치고 다시 보관하는 세 걸음을 걷지 않는다.
   *
   * 고친 수가 **서버까지 가는지**는 여기서만 보인다 — 보관함 줄은 금액에 안 들어가서 견적을
   * 타지 않으니, 저장이 끊겨도 화면은 멀쩡해 보인다.
   */
  const savedAfterCount = page.waitForResponse(
    (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT' && r.ok(),
  );
  const region = page.getByRole('region', { name: /나중에 살 것/ });
  await region.getByRole('button', { name: '수량 늘리기' }).click();
  await expect(region.getByLabel('수량 2개')).toBeVisible();
  await savedAfterCount;

  await page.reload();
  await ready(page);
  await expect(
    page.getByRole('region', { name: /나중에 살 것/ }).getByLabel('수량 2개'),
    '고친 수가 서버에 안 남았다',
  ).toBeVisible();

  // ── 되돌리면 다시 담긴다
  await page.getByRole('button', { name: '장바구니로' }).click();
  await expect(page.getByRole('region', { name: /나중에 살 것/ })).toHaveCount(0);
  await expect(page.getByRole('button', { name: '나중에 사기' })).toBeVisible();
});
