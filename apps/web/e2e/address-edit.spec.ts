import { test, expect } from '@playwright/test';
import { STATE_FILE, ready } from './state';

/**
 * 배송지 고치기 — 지우고 다시 넣지 않고 그 줄을 고친다.
 *
 * 규칙(자기 것만, 도서산간 다시 판정, 기본 여부 유지)은 단위 검사가 본다. 여기서 보는 것은 사람이 받는 결과다: 수정을
 * 누르면 그 줄이 채워진 폼이 되고, 우편번호를 제주로 고치면 추가 배송비가 붙고, 저장하면 새로 고쳐도 남고, 기본 표시는
 * 그대로다. 그리고 키보드로 이어 쓸 수 있게 초점이 그 줄의 수정 단추로 돌아온다.
 *
 * 자기 손님(addressEditor)을 쓴다 — 주문 명세들이 기대는 기본 배송지를 건드리지 않는다. 끝나면 지운다.
 */

test.use({ storageState: STATE_FILE.addressEditor });

test('수정을 누르면 채워진 폼이 되고, 우편번호를 고치면 도서산간이 다시 판정되고, 새로 고쳐도 남는다', async ({ page }) => {
  test.setTimeout(60_000);

  // 앞선 실행이 남긴 배송지를 지운다
  const list = (await (await page.request.get('/api/addresses')).json()) as { addresses: { id: string }[] };
  for (const a of list.addresses) await page.request.delete(`/api/addresses/${a.id}`);

  await page.goto('/mypage/addresses');
  await ready(page);

  // ── 하나 넣는다(배송지가 없으면 폼이 열려 있다)
  const newForm = page.getByRole('region', { name: '새 배송지' });
  await newForm.getByLabel(/받는 분/).fill('주소 검사');
  await newForm.getByLabel(/휴대폰 번호/).fill('010-0000-2003');
  await newForm.getByLabel(/우편번호/).fill('04766');
  await newForm.getByLabel(/^주소/).fill('서울 성동구 왕십리로 1');
  await newForm.getByLabel(/상세 주소/).fill('101호');
  await newForm.getByRole('button', { name: '배송지 저장' }).click();
  const edit = page.getByRole('button', { name: '주소 검사 님의 배송지 수정' });
  await expect(edit).toBeVisible({ timeout: 15_000 });
  await expect(page.getByText(/도서산간 추가 배송비/)).toHaveCount(0);

  // ── 고친다: 그 줄이 지금 값으로 채운 폼이 된다
  await edit.click();
  const form = page.getByRole('region', { name: '주소 검사 님의 배송지 수정' });
  await expect(form.getByLabel(/받는 분/)).toHaveValue('주소 검사');
  await expect(form.getByLabel(/상세 주소/)).toHaveValue('101호');
  await expect(form.getByText('이미 주문한 건의 배송지는 바뀌지 않습니다.', { exact: false })).toBeVisible();

  await form.getByLabel(/우편번호/).fill('63309');
  await form.getByLabel(/^주소/).fill('제주 제주시 첨단로 1');
  await form.getByLabel(/상세 주소/).fill('202호');
  await form.getByRole('button', { name: '고친 내용 저장' }).click();

  // 초점이 그 줄의 수정 단추로 돌아오고, 고친 값·도서산간·기본 표시가 보인다
  await expect(edit).toBeFocused({ timeout: 15_000 });
  const row = page.getByRole('listitem').filter({ has: edit });
  await expect(row).toContainText('제주 제주시 첨단로 1 202호');
  await expect(row).toContainText('도서산간 추가 배송비');
  await expect(row.getByText('기본', { exact: true })).toBeVisible();

  // ── 새로 고쳐도 남는다 — 한 줄뿐이다(지우고 다시 넣은 것이 아니다)
  await page.reload();
  await ready(page);
  await expect(page.getByRole('button', { name: /님의 배송지 수정$/ })).toHaveCount(1);
  await expect(page.getByText('제주 제주시 첨단로 1 202호')).toBeVisible();

  // 뒷정리 — 지우기는 한 번 더 묻는다(되돌리려면 우편번호부터 다시 찾아야 한다)
  await page.getByRole('button', { name: '주소 검사 님의 배송지 삭제' }).click();
  await page.getByRole('button', { name: '주소 검사 님의 배송지 삭제 확인' }).click();
  await expect(edit).toHaveCount(0, { timeout: 15_000 });
});

/**
 * **두 요청이 겹쳐도 기본 배송지는 하나다.**
 *
 * 배송지가 없는 사람이 두 곳을 **동시에** 저장하면, 세는 것이 쓰기 밖에 있을 때 둘 다 "내가 첫
 * 배송지" 라고 본다 — 서로의 기본을 지운 뒤 각자 기본이 되어 **기본이 둘**이 된다. 그러면 주문
 * 화면이 어느 쪽을 쓸지 알 수 없다.
 *
 * 단위 검사는 흉내 하나로 도니 이 겹침을 볼 수 없다(진짜 두 연결이 필요하다). 그래서 여기서 두
 * 요청을 같이 던진다 — 범위 자물쇠(`withScopeLock`)가 둘을 한 줄로 세우는지 보는 자리다.
 */
test('배송지가 없을 때 두 요청이 겹쳐도 기본은 하나다', async ({ page }) => {
  const before = (await (await page.request.get('/api/addresses')).json()) as { addresses: { id: string }[] };
  for (const a of before.addresses) await page.request.delete(`/api/addresses/${a.id}`);

  const body = (recipient: string) => ({
    data: {
      recipient,
      phone: '010-0000-2009',
      postalCode: '04766',
      address1: '서울 성동구 왕십리로 000',
      isDefault: false,
    },
  });

  // 같이 던진다 — 둘 다 "배송지 0개" 를 보게 만드는 것이 이 검사의 전부다
  const [a, b] = await Promise.all([
    page.request.post('/api/addresses', body('겹침 A')),
    page.request.post('/api/addresses', body('겹침 B')),
  ]);
  expect(a.ok() && b.ok(), '둘 다 저장되어야 겹침을 본 것이다').toBe(true);

  const after = (await (await page.request.get('/api/addresses')).json()) as {
    addresses: { id: string; isDefault: boolean }[];
  };
  const defaults = after.addresses.filter((x) => x.isDefault);
  expect(defaults, '기본이 둘이면 주문 화면이 어느 쪽을 쓸지 알 수 없다').toHaveLength(1);

  for (const x of after.addresses) await page.request.delete(`/api/addresses/${x.id}`);
});
