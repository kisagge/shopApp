import { test, expect } from '@playwright/test';
import { E2E_CRON_SECRET, RACE_PRODUCT, STATE_FILE, addProductToCart, ready } from './state';

/**
 * **보관함에 둔 것이 품절되면 알린다.**
 *
 * 담아 둔 사이에 없어지는 것이 그 목록의 고유한 위험이다 — 사러 돌아왔을 때 이미 없다. 값 인하는
 * 찜이 맡고 보관함은 품절을 맡는다(같은 장치를 두 벌로 깔지 않는다).
 *
 * 규칙(누구에게 보내는가·몇 번 보내는가·다 산 사람은 거르는가)은 단위 검사가 본다. 여기서 보는
 * 것은 **거르개가 진짜 DB 에서 도는가**다. 배치는 장바구니를 통째로 읽지 않고 DB 에서 네 겹으로
 * 좁힌다(보관함 줄만 · 품절만 · 안 알린 것만 · 매대에 선 상품만). 그 중첩은 **흉내 낸 Prisma
 * 아래에서는 무엇을 적어도 통과한다** — 가격 인하에서 한 번 데였다.
 *
 * 자기 손님과 자기 상품을 쓰고 재고를 **스스로 되돌린다** — 몇 번을 돌려도 같은 자리에서 시작한다.
 */

test.describe.configure({ mode: 'serial' });

test.use({ storageState: STATE_FILE.savedStockWatcher });

test('보관함에 둔 것이 품절되면 알림이 온다', async ({ page, browser }) => {
  test.setTimeout(120_000);

  const admin = await browser.newContext({ storageState: STATE_FILE.admin });
  let productId = '';
  let variantId: string | null = null;
  try {
    // ── 담고 보관함으로 옮긴다
    variantId = await addProductToCart(page, RACE_PRODUCT.cartSavedSoldOut);
    expect(variantId, '담을 수 있는 옵션이 없다').not.toBeNull();

    await page.goto('/cart');
    await ready(page);
    const saveRequest = page.waitForResponse(
      (r) => r.url().includes('/api/cart') && r.request().method() === 'PUT' && r.ok(),
    );
    await page.getByRole('button', { name: '나중에 사기' }).click();
    await expect(page.getByRole('region', { name: /나중에 살 것/ })).toBeVisible();
    // 저장이 끝나야 배치가 그 줄을 본다 — 모아 보내려고 미루기 때문이다
    await saveRequest;

    // ── 상품 이름을 읽는다(운영 검색으로 id 를 얻는다)
    await page.goto(`/product/${RACE_PRODUCT.cartSavedSoldOut}`);
    await ready(page);
    const productName = (await page.locator('h1').first().textContent())!.trim();

    const found = (await (
      await admin.request.get(`/api/admin/products/search?q=${encodeURIComponent(productName)}`)
    ).json()) as { products: { id: string; name: string }[] };
    const hits = found.products.filter((p) => p.name === productName);
    expect(hits, `운영 검색이 "${productName}" 를 하나로 못 찾았다`).toHaveLength(1);
    productId = hits[0]!.id;

    // ── 운영이 그 옵션을 품절로 만든다
    const soldOut = await admin.request.patch(`/api/admin/products/${productId}/stock`, {
      data: { variants: [{ variantId, stock: 0 }] },
    });
    expect(soldOut.ok(), `재고를 0 으로 못 세웠다 (${soldOut.status()})`).toBe(true);

    // ── 배치가 돈다. 쿠키 없이 도는 자리라 열쇠를 머리에 싣는다
    const cron = await page.request.get('/api/cron/expiry-notices', {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
    expect(cron.ok(), `배치가 돌지 않았다 (${cron.status()})`).toBe(true);

    /*
     * **배치가 스스로 센 수를 먼저 본다.** 화면만 보면 "배치가 안 집었다" 와 "집었는데 화면이
     * 안 그린다" 가 똑같이 보인다 — 어느 쪽인지 모르면 고칠 자리도 모른다.
     */
    const counted = (await cron.json()) as { cartSoldOut?: number };
    expect(
      counted.cartSoldOut,
      `배치가 품절을 못 집었다 — DB 거르개가 네 겹 중 하나에서 막혔다: ${JSON.stringify(counted)}`,
    ).toBe(1);

    // ── 알림함에 뜬다
    await page.goto('/mypage/notifications');
    await ready(page);
    await expect(page.getByText(new RegExp(`${productName}.*품절`))).toBeVisible();

    /*
     * ── **알림을 받고 들어오면 장바구니가 그 말을 한다.**
     *
     * 알림은 "품절됐습니다" 라고 하는데 보관함 줄은 멀쩡해 보였다 — 그 목록은 금액에 안 들어가
     * 견적을 타지 않아 재고를 몰랐다. 재고를 따로 묻는 길이 진짜로 이어졌는지는 여기서만 보인다.
     */
    await page.goto('/cart');
    await ready(page);
    const saved = page.getByRole('region', { name: /나중에 살 것/ });
    await expect(
      saved.getByRole('status'),
      '알림은 품절이라는데 보관함 줄은 아무 말도 안 한다',
    ).toHaveText(/품절/);

    /*
     * ── **두 번 돌아도 한 통이다.** 표시를 안 보면 매일 같은 품절을 다시 알린다 — 그 표시가
     * 진짜로 DB 에 남는지는 여기서만 확인된다(단위 검사는 흉내의 답을 본다).
     */
    const again = await page.request.get('/api/cron/expiry-notices', {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
    expect(((await again.json()) as { cartSoldOut?: number }).cartSoldOut, '또 알렸다').toBe(0);
  } finally {
    if (productId !== '' && variantId !== null) {
      await admin.request.patch(`/api/admin/products/${productId}/stock`, {
        data: { variants: [{ variantId, stock: 20 }] },
      });
    }
    await admin.close();
  }
});
