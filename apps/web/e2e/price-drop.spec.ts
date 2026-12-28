import { test, expect } from '@playwright/test';
import { E2E_CRON_SECRET, RACE_PRODUCT, STATE_FILE, ready } from './state';

/**
 * **찜한 상품의 값이 내렸다 — 알림이 오고 목록이 말한다.**
 *
 * 규칙(무엇과 견주는가·얼마나 내려야 하는가·기준을 언제 맞추는가)은 단위 검사가 본다. 여기서
 * 보는 것은 **사람이 밟는 길**이다: 찜해 두고 → 운영이 값을 내리고 → 배치가 돌면 → 알림함에
 * 뜨고 찜 목록이 "찜한 뒤 N% 내렸어요" 라고 말하는가.
 *
 * 이 길에는 자리가 넷이다(찜 쓰기·운영 쓰기·배치·화면 둘). 단위 검사는 그 넷을 따로따로 보지만,
 * **기준값이 찜할 때 적히고 배치가 그것을 읽는지**는 함께 돌려 봐야 안다 — 한쪽이 칸을 안 쓰면
 * 다른 쪽은 조용히 "안 내렸다" 로 답한다.
 *
 * 자기 손님(priceWatcher)과 자기 상품(RACE_PRODUCT.priceDrop)을 쓰고, 값과 찜을 **스스로
 * 되돌린다** — 몇 번을 돌려도 같은 자리에서 시작한다.
 */

test.describe.configure({ mode: 'serial' });

test.use({ storageState: STATE_FILE.priceWatcher });

test('찜한 상품 값이 내리면 알림이 오고 목록이 말한다', async ({ page, browser }) => {
  test.setTimeout(120_000);

  const admin = await browser.newContext({ storageState: STATE_FILE.admin });
  let productId = '';
  try {
    // ── 상품을 찾는다(운영 검색으로 id 를 얻는다)
    await page.goto(`/product/${RACE_PRODUCT.priceDrop}`);
    await ready(page);
    const name = (await page.locator('h1').first().textContent())!.trim();

    const found = (await (
      await admin.request.get(`/api/admin/products/search?q=${encodeURIComponent(name)}`)
    ).json()) as { products: { id: string; name: string }[] };
    const hits = found.products.filter((p) => p.name === name);
    expect(hits, `운영 검색이 "${name}" 를 하나로 못 찾았다`).toHaveLength(1);
    productId = hits[0]!.id;

    // ── 앞선 실행이 남긴 찜을 지우고 다시 찜한다(찜하는 순간의 값이 기준이 된다)
    await page.request.delete(`/api/wishlist/${productId}`);
    const wished = await page.request.put(`/api/wishlist/${productId}`);
    expect(wished.ok(), await wished.text()).toBe(true);

    /*
     * ── 운영이 값을 내린다. 정가 246,000 → 할인가 172,000 (30%).
     *
     * **정가보다 큰 값을 보내면 창구가 막는다.** 처음에 다른 상품의 숫자(289,000)를 베꼈는데
     * 그 값은 이 상품의 정가보다 커서, 그때는 **통과해 버렸다** — 합친 뒤 보는 검사에 할인가
     * 규칙이 없었다. 그 구멍은 이 걸음에서 함께 막았다(SALE_PRICE_ABOVE_LIST).
     */
    const dropped = await admin.request.patch(`/api/admin/products/${productId}`, {
      data: { salePrice: 172_000 },
    });
    expect(dropped.ok(), `값을 못 내렸다 (${dropped.status()}) ${await dropped.text()}`).toBe(true);

    // ── 배치가 돈다. 쿠키 없이 도는 자리라 열쇠를 머리에 싣는다
    const cron = await page.request.get('/api/cron/expiry-notices', {
      headers: { authorization: `Bearer ${E2E_CRON_SECRET}` },
    });
    expect(cron.ok(), `배치가 돌지 않았다 (${cron.status()})`).toBe(true);

    /*
     * **배치가 스스로 센 수를 먼저 본다.** 화면만 보면 "배치가 안 집었다" 와 "집었는데 화면이
     * 안 그린다" 가 똑같이 보인다 — 어느 쪽인지 모르면 고칠 자리도 모른다.
     */
    const counted = (await cron.json()) as { priceDrop?: number };
    expect(counted.priceDrop, `배치가 인하를 못 집었다: ${JSON.stringify(counted)}`).toBe(1);

    // ── 알림함에 뜬다
    await page.goto('/mypage/notifications');
    await ready(page);
    await expect(
      page.getByText(new RegExp(`${name}.*내려`)),
      '배치가 돌았는데 알림함에 없다 — 기준값이 안 적혔거나 배치가 그 칸을 안 읽는다',
    ).toBeVisible();

    // ── 목록도 말한다. 알림은 지나가지만 이 줄은 들어올 때마다 보인다
    await page.goto('/mypage/wishlist');
    await ready(page);
    await expect(page.getByText(/찜한 뒤 \d+% 내렸어요/)).toBeVisible();

    /*
     * ── **내린 것만 모아 본다.** 알림을 받고 들어온 사람이 쉰 줄 가운데서 눈으로 찾지 않게
     * 하는 자리다. 탭이 붙었는지만이 아니라 **걸러도 그 줄이 남는지**를 본다.
     */
    await page.getByRole('navigation', { name: '찜 거르기' }).getByRole('link', { name: /내린 것/ }).click();
    await ready(page);
    await expect(page.getByText(name)).toBeVisible();
  } finally {
    if (productId !== '') {
      await admin.request.patch(`/api/admin/products/${productId}`, { data: { salePrice: null } });
      await page.request.delete(`/api/wishlist/${productId}`);
    }
    await admin.close();
  }
});
