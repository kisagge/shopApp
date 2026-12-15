import { test, expect } from '@playwright/test';
import { ORDER_STATUS, ORDER_STATUS_LABEL } from '@shop/core';
import { ready } from './state';

/** 운영자가 보는 화면 */

test('대시보드가 열린다', async ({ page }) => {
  await page.goto('/admin');

  await expect(page.getByRole('heading', { name: '대시보드', level: 1 })).toBeVisible();
});

/**
 * 총매출만 두면 실제로 남은 돈보다 커 보이고, 순매출만 두면 그 숫자가 왜
 * 그런지 알 수 없다. 셋이 함께 있어야 대조가 된다.
 */
test('매출은 총·환불·순 셋을 함께 보여 준다', async ({ page }) => {
  await page.goto('/admin');

  const kpi = page.getByRole('listitem').filter({ hasText: '순매출' });
  await expect(kpi).toContainText('순매출');
  await expect(kpi).toContainText('총');
  await expect(kpi).toContainText('환불');
});

test('기간을 바꾸면 라벨도 따라간다', async ({ page }) => {
  await page.goto('/admin?range=90d');

  // 데이터는 기간을 따라가는데 설명만 "최근 7일" 로 고정돼 있던 적이 있다.
  // 90일치 숫자를 7일치라고 읽게 된다.
  await expect(page.locator('#main')).toContainText('최근 90일');
  await expect(page.locator('#main')).not.toContainText('최근 7일');
});

test('모르는 기간은 기본값으로 되돌린다', async ({ page }) => {
  // 주소에 아무 값이나 들어올 수 있다. 오류를 내면 링크를 잘못 눌렀을 뿐인
  // 사람에게 빈 화면을 보여 주게 된다.
  await page.goto('/admin?range=%271%20OR%201%3D1');

  await expect(page.getByRole('heading', { name: '대시보드', level: 1 })).toBeVisible();
  await expect(page.locator('#main')).toContainText('최근 7일');
});

test('트래픽 화면이 세션 기준이 아니라고 밝힌다', async ({ page }) => {
  await page.goto('/admin/traffic');

  // 하루 단위로 접은 세션 수는 달 단위로 더할 수 없다. 그 사실을 화면이
  // 말하지 않으면 보는 사람이 세션 기준으로 읽는다.
  await expect(page.locator('#main')).toContainText('이벤트 수 기준');
});

test('쿠폰 발행 폼이 열린다', async ({ page }) => {
  await page.goto('/admin/coupons');

  const create = page.getByRole('button', { name: '새 쿠폰 만들기' });
  if ((await create.count()) > 0) await create.click();

  await expect(page.getByLabel('코드')).toBeVisible();
  // 대상을 고르지 않으면 전체라는 사실이 화면에 있어야 한다
  await expect(page.locator('#main')).toContainText('모든 상품');
});

/**
 * 주문 검색.
 *
 * 문의가 들어오면 운영자가 가장 먼저 하는 일이 주문번호로 찾는 것이다.
 * 그동안은 상태 탭만 있어서 넘겨 가며 눈으로 찾아야 했다.
 */
test.describe('주문 검색', () => {
  test('주문번호로 그 주문만 찾는다', async ({ page }) => {
    await page.goto('/admin/orders');

    // 목록의 첫 주문번호를 그대로 검색어로 쓴다 — 시드가 바뀌어도 깨지지 않는다
    const first = page.locator('tbody tr td:first-child a').first();
    const orderNo = (await first.innerText()).trim();

    await page.getByLabel('주문번호 · 이름 · 전화번호').fill(orderNo);
    await page.getByRole('button', { name: '검색' }).click();

    await expect(page.locator('tbody tr')).toHaveCount(1);
    await expect(page.locator('tbody tr td:first-child')).toContainText(orderNo);
  });

  /**
   * **전화번호가 주문번호 조각으로 빨려 들어가고 있었다.**
   *
   * 숫자와 하이픈이면 전부 번호의 일부로 읽어서, "010-..." 은 언제나 0건이었다 — 운영자는 "그런
   * 주문이 없습니다" 라고 답하게 된다. 단위 검사는 목 위에서 도느라 **저장된 모양과 검색어 모양이
   * 실제로 맞는지**를 못 본다(하이픈을 넣어 저장하고 안 넣고 찾으면 안 나온다). 그걸 여기서 본다.
   */
  test('받는 사람 전화번호로 그 주문을 찾는다', async ({ page }) => {
    await page.goto('/admin/orders');
    await ready(page);

    const orderNo = (await page.locator('tbody tr td:first-child a').first().innerText()).trim();
    await page.goto(`/admin/orders/${orderNo}`);
    await ready(page);
    // 화면에 적힌 그대로 — 저장된 모양이다
    const phone = (await page.getByRole('definition').filter({ hasText: /^01\d/ }).first().innerText()).trim();

    await page.goto('/admin/orders');
    await ready(page);
    await page.getByLabel('주문번호 · 이름 · 전화번호').fill(phone);
    await page.getByRole('button', { name: '검색' }).click();

    const rows = page.locator('tbody tr');
    await expect(rows.filter({ hasText: orderNo })).toHaveCount(1);

    // 하이픈을 빼고 쳐도 같은 주문이 나온다 — 저장할 때 쓴 함수로 맞추기 때문이다
    await page.goto(`/admin/orders?q=${encodeURIComponent(phone.replace(/\D/g, ''))}`);
    await ready(page);
    await expect(page.locator('tbody tr').filter({ hasText: orderNo })).toHaveCount(1);
  });

  test('조건이 주소에 남는다 — 새로고침해도 같은 결과다', async ({ page }) => {
    await page.goto('/admin/orders');
    await ready(page);
    await page.getByLabel('주문번호 · 이름 · 전화번호').fill('데모');
    await page.getByRole('button', { name: '검색' }).click();

    await expect(page).toHaveURL(/[?&]q=/);
    const before = await page.locator('tbody tr').count();

    await page.reload();
    expect(await page.locator('tbody tr').count()).toBe(before);
  });

  test('없는 이름은 다음 행동을 알려 준다', async ({ page }) => {
    await page.goto('/admin/orders?q=존재하지않는주문자입니다');

    // 검색어만 되뇌지 않고 무엇을 바꿔야 하는지 말해 준다
    await expect(page.locator('#main')).toContainText(/검색어나 기간/);
  });

  test('상태 탭을 눌러도 검색이 유지된다', async ({ page }) => {
    await page.goto('/admin/orders?q=데모');
    await ready(page);

    await page.getByRole('link', { name: '결제완료' }).click();

    // 하나라도 빠뜨리면 탭을 누르는 순간 조건이 풀린다
    await expect(page).toHaveURL(/q=/);
    await expect(page).toHaveURL(/status=PAID/);
  });

  test('조건 지우기로 되돌린다', async ({ page }) => {
    await page.goto('/admin/orders?q=데모&from=2026-01-01');
    await ready(page);

    await page.getByRole('link', { name: '조건 지우기' }).click();

    await expect(page).not.toHaveURL(/q=/);
    await expect(page).not.toHaveURL(/from=/);
  });

  test('잘못된 날짜는 빈 화면 대신 이유를 말한다', async ({ page }) => {
    // 주소를 손으로 고치다 형식이 깨지면, 주문이 없는 것인지 조건이 틀린
    // 것인지 알 수 없는 빈 화면이 가장 나쁘다
    await page.goto('/admin/orders?from=2026-02-31');

    await expect(page.locator('#main').getByRole('alert')).toContainText(/날짜/);
    await expect(page.locator('tbody tr').first()).toBeVisible();
  });
});

test('리뷰 관리는 대기줄을 먼저 보여 준다', async ({ page }) => {
  await page.goto('/admin/reviews');

  await expect(page.getByRole('heading', { name: '리뷰 관리', level: 1 })).toBeVisible();

  // 기본 탭은 "처리 대기" 다. 이 화면은 목록이 아니라 처리할 일감이다.
  await expect(page.getByRole('link', { name: /처리 대기/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('모르는 탭은 대기줄로 되돌린다', async ({ page }) => {
  // 주소에 아무 값이나 들어올 수 있다
  await page.goto('/admin/reviews?tab=%27%20OR%201%3D1');

  await expect(page.getByRole('link', { name: /처리 대기/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('내려간 글 탭은 되돌릴 수 있는 자리를 준다', async ({ page }) => {
  await page.goto('/admin/reviews?tab=removed');

  await expect(page.getByRole('link', { name: '내려간 글' })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('상품 관리에 검수 대기줄이 있다', async ({ page }) => {
  await page.goto('/admin/products?status=PENDING_REVIEW');

  await expect(page.getByRole('link', { name: /검수 대기/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
});

test('운영진은 판매 상태를 모두 고를 수 있다', async ({ page }) => {
  await page.goto('/admin/products/new');

  const status = page.getByLabel('판매 상태');
  await expect(status.getByRole('option', { name: '판매중' })).toHaveCount(1);
  await expect(page.getByText(/운영진이 확인한 뒤에 됩니다/)).toHaveCount(0);
});

test('손님 화면에서 관리자 페이지로 가는 문이 보인다', async ({ page }) => {
  /*
   * 주소를 외워 쳐야만 들어갈 수 있으면 없는 것과 같다. 실제로 한동안
   * 그랬다 — 어느 손님 화면에도 /admin 으로 가는 링크가 없었다.
   */
  await page.goto('/');

  // 헤더와 모바일 메뉴에 하나씩 있고, 폭에 따라 한쪽만 보인다
  const door = page.locator('header a[href="/admin"]:visible');
  await expect(door).toHaveCount(1);

  await door.click();
  await expect(page.getByRole('heading', { name: '대시보드', level: 1 })).toBeVisible();
});

test('트래픽 화면이 실사용자 성능을 기준선과 함께 보여 준다', async ({ page }) => {
  // 숫자만 보여 주면 그게 좋은 값인지 알 수 없다
  await page.goto('/admin/traffic');
  await expect(page.getByRole('heading', { name: '실사용자 성능' })).toBeVisible();

  for (const metric of ['LCP', 'INP', 'CLS']) {
    await expect(page.locator('#main')).toContainText(metric);
  }
  // 색만으로 좋고 나쁨을 말하지 않는다
  await expect(page.locator('#main')).toContainText(/좋음|개선 필요|나쁨|표본 없음/);
});

test('기획전에 담을 상품을 같은 창구로 찾는다', async ({ page }) => {
  /*
   * 쿠폰 대상 지정과 기획전 담기가 하던 일이 같아서 창구를 하나로 합쳤다.
   * 합치면서 한쪽이 조용히 죽을 수 있는 자리라 양쪽을 다 밟아 둔다.
   */
  await page.goto('/admin/collections');
  const picker = page.locator('section[aria-label="담긴 상품"]').first();

  await picker.getByLabel('상품 찾기').fill('코트');
  await picker.getByRole('button', { name: '찾기' }).click();

  await expect(picker.getByRole('button', { name: /담기|담김/ }).first()).toBeVisible();
});

/**
 * 쿠폰을 실제로 만들어 본다.
 *
 * 폼이 열리는지만 보던 자리였다. 만드는 폼과 목록을 따로 두면서 성공을
 * 알리는 길이 콜백이 되었는데, **성공한 뒤에 무슨 일이 일어나는지가 여기
 * 말고는 어디에도 검사되지 않는다** — 목록에 붙는가, 폼이 닫히는가,
 * 화면이 그 사실을 읽어 주는가.
 */
test('만든 쿠폰이 목록에 붙고 폼이 닫힌다', async ({ page }) => {
  await page.goto('/admin/coupons');
  await ready(page);

  const create = page.getByRole('button', { name: '새 쿠폰 만들기' });
  if ((await create.count()) > 0) await create.click();

  // 코드는 병렬 실행에서도 겹치지 않아야 한다
  const code = `E2E${Date.now().toString(36).toUpperCase().slice(-7)}`;
  const name = `E2E 검사 쿠폰 ${code}`;
  await page.getByLabel('코드').fill(code);
  await page.getByLabel('쿠폰 이름').fill(name);
  await page.getByLabel('할인 금액 (원)').fill('1000');
  await page.getByLabel('최소 주문 금액 (원)').fill('10000');
  await page.getByLabel('시작').fill('2026-01-01T00:00');
  await page.getByLabel('종료').fill('2030-12-31T23:59');

  await page.getByRole('button', { name: '쿠폰 만들기' }).click();

  // 목록에 붙는다
  await expect(page.getByRole('cell', { name: code })).toBeVisible();
  // 폼은 닫힌다 — 만들자마자 같은 코드를 또 넣는 일이 없어야 한다
  await expect(page.getByRole('button', { name: '새 쿠폰 만들기' })).toBeVisible();
  // 눈으로 볼 수 없는 사람에게도 알린다
  await expect(page.locator('#main')).toContainText(`${name} 쿠폰을 만들었습니다.`);
});

test('쿠폰 대상도 같은 창구를 쓴다', async ({ page }) => {
  await page.goto('/admin/coupons');
  await ready(page);
  // 대상 지정 칸은 새 쿠폰을 만들 때만 나온다
  await page.getByRole('button', { name: '새 쿠폰 만들기' }).click();

  // 헤더에도 "상품 검색" 이 있다 — id 로 정확히 집는다
  await page.locator('#product-q').fill('코트');
  await page.locator('#product-q').press('Enter');

  // 찾은 것이 하나라도 떠야 대상 지정을 할 수 있다. 결과는 체크박스로 나온다.
  await expect(page.getByRole('checkbox', { name: /코트/ }).first()).toBeVisible();

  /*
   * **그 Enter 가 쿠폰을 발행하지는 않았다.** 이 칸은 쿠폰 폼 안의 글자 칸이라,
   * 브라우저는 Enter 로 그 폼을 보낸다 — 막지 않으면 상품을 찾으려던 누름이
   * 코드도 이름도 비어 있는 쿠폰을 창구로 보내고, 운영자는 영문 모를 빨간
   * 글씨를 본다. 막는 자리는 `coupon-form` 의 onKeyDown 이고 **단위 검사로는
   * 잴 수 없다** — jsdom 은 그 암묵적 제출을 하지 않는다.
   *
   * 화면의 경고를 세지 않고 **창구로 간 요청**을 본다. 이 화면에는 다른 경고
   * 자리가 셋이나 있어서(목록·지급·찾기) 경고 수로는 이 일을 가릴 수 없다.
   */
  const creates: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'POST' && new URL(r.url()).pathname === '/api/admin/coupons') {
      creates.push(r.url());
    }
  });

  await page.locator('#product-q').press('Enter');
  await expect(page.getByRole('checkbox', { name: /코트/ }).first()).toBeVisible();

  expect(creates, 'Enter 가 반쯤 적힌 쿠폰을 발행했다').toEqual([]);
});

test('주문 관리에서 모든 상태를 걸러 볼 수 있다', async ({ page }) => {
  /*
   * **일곱 개만 적어 두었더니 셋이 빠져 있었다.** 구매확정·반품완료·환불완료
   * 는 운영자에게 정산과 대사가 걸린 자리인데, 탭이 없어 "전체" 에서 눈으로
   * 찾아야 했다.
   *
   * 목록을 여기 다시 적지 않는다. **core 가 아는 상태를 그대로 받아** 화면에
   * 그 이름이 다 있는지 본다 — 상태가 하나 늘면 이 명세가 먼저 진다.
   */
  await page.goto('/admin/orders');

  const tabs = page.getByRole('navigation', { name: '주문 상태 필터' });
  await expect(tabs).toBeVisible();

  const labels = await tabs.locator('a').evaluateAll((els) =>
    els.map((e) => e.textContent?.trim() ?? ''),
  );

  const missing = ORDER_STATUS.filter((s) => !labels.includes(ORDER_STATUS_LABEL[s]));
  expect(missing, '이 상태들은 탭이 없어 전체에서 눈으로 찾아야 한다').toEqual([]);
});

test('브라우저에서 난 오류가 오류함에 쌓이고, 처리하면 목록에서 빠진다', async ({ page }) => {
  /*
   * **브라우저 오류는 우리가 받지 않으면 영영 모른다.** 서버 오류는 배포 로그에 스택이라도 남지만, 앱(웹뷰)에서
   * 터진 것은 개발자 도구도 로그도 없다. 여기서 보는 것은 그 길이 실제로 이어져 있는가다 —
   * 브라우저가 보낸 것이 지문으로 묶여 운영 화면에 뜨고, 처리하면 목록에서 빠진다.
   */
  const message = `검사가 만든 오류 ${Date.now()}`;

  const sent = await page.request.post('/api/errors', {
    data: { name: 'E2ETestError', message, stack: 'E2ETestError: …\n  at e2e', routePath: '/cart' },
  });
  expect(sent.status(), '오류 창구가 받지 않았다').toBe(204);

  await page.goto('/admin/errors');
  await ready(page);

  const row = page.getByRole('article', { name: 'E2ETestError' });
  await expect(row).toBeVisible();
  await expect(row).toContainText(message);
  // 서버 것과 갈라 둔다 — 고치는 자리가 다르다
  await expect(row).toContainText('브라우저');

  await row.getByRole('button', { name: '처리함' }).click();
  await expect(page.getByRole('article', { name: 'E2ETestError' })).toHaveCount(0);

  // 지우는 것이 아니다. 처리한 것 쪽에 그대로 있다
  await page.goto('/admin/errors?resolved=1');
  await ready(page);
  await expect(page.getByRole('article', { name: 'E2ETestError' })).toContainText(message);
});

test('목록은 쪽 번호로 넘긴다 — 조건을 쥔 채로', async ({ page }) => {
  /*
   * **운영 목록은 훑고 처리하는 자리다.** "더 보기" 로만 내려가면 일곱 쪽 뒤의 주문을 보려고 여섯 번을 눌러야 하고,
   * 지금 어디쯤인지도 알 수 없었다. 여기서 보는 것은 번호가 실제로 동작하는가와, **넘겨도 필터가 풀리지 않는가**다.
   */
  // 줄이 여러 쪽이어야 번호가 뜬다 — 한 쪽뿐이면 그리지 않는 것이 이 조각의 규칙이다(구매확정은 시드가 넉넉히 만든다)
  await page.goto('/admin/orders?status=CONFIRMED');
  await ready(page);

  const nav = page.getByRole('navigation', { name: '쪽 이동' });
  await expect(nav).toBeVisible();

  // 첫 쪽에서는 앞으로 가는 화살표가 링크가 아니다 — 눌러도 같은 자리인 링크를 두지 않는다
  await expect(nav.getByRole('link', { name: '이전 쪽' })).toHaveCount(0);

  const firstRow = () => page.locator('table tbody tr').first().innerText();
  const onPage1 = await firstRow();

  await nav.getByRole('link', { name: '2 쪽' }).click();
  await page.waitForURL(/page=2/);
  await ready(page);

  // 조건이 풀리면 넘기는 순간 다른 목록을 보게 된다
  expect(new URL(page.url()).searchParams.get('status')).toBe('CONFIRMED');
  expect(await firstRow(), '쪽을 넘겼는데 같은 줄이 그대로다').not.toBe(onPage1);

  // 지금 쪽은 링크가 아니라 aria-current 로 말한다
  await expect(page.getByRole('navigation', { name: '쪽 이동' }).getByText('2', { exact: true }))
    .toHaveAttribute('aria-current', 'page');
});

/**
 * **숫자를 누르면 그 숫자에 해당하는 목록이 열린다.**
 *
 * 한동안 "품절 임박 (재고 5개 이하)" 는 옵션을 세어 놓고 필터 없는 전체 상품 목록으로
 * 보냈다 — 도착한 사람이 그 숫자를 찾을 길이 없었다. 게다가 이미 품절된 옵션까지 섞어
 * 셌다. 대시보드와 목록이 같은 조건을 쓰는지는 단위 검사가 본다. 여기서는 **사람이
 * 밟는 길**을 본다: 눌러서 맞는 탭에 도착하고, 그 탭이 자기 숫자를 말하는가.
 */
for (const { row, tab, param } of [
  { row: '품절 옵션이 있는 상품', tab: '품절', param: 'out' },
  { row: /^재고 임박 \(옵션 \d+개 이하\)/, tab: '재고 임박', param: 'low' },
] as const) {
  test(`대시보드의 "${tab}" 을 누르면 그 탭이 열린다`, async ({ page }) => {
    await page.goto('/admin');
    await ready(page);

    const todo = page.getByRole('region', { name: '처리가 필요한 일' });
    await todo.getByRole('link', { name: row }).click();

    await expect(page).toHaveURL(new RegExp(`/admin/products\\?stock=${param}$`));
    const current = page.getByRole('navigation', { name: '상품 상태' })
      .getByRole('link', { name: new RegExp(`^${tab}`) });
    await expect(current).toHaveAttribute('aria-current', 'page');

    // 머리의 개수와 탭의 개수가 같은 조건에서 나온다 — 같은 요청이라 서로 어긋날 수 없다
    const total = Number(await page.locator('h1 + p .tnum').textContent());
    const badge = (await current.textContent())!.replace(tab, '').trim();
    expect(badge === '' ? 0 : Number(badge)).toBe(total);
  });
}

/**
 * **수량 한도 탭 — 걸어 두고 잊는 것이 위험이다.**
 *
 * 세일은 창이 닫히면 값이 제자리로 돌아오지만 한도는 걸린 채로 남는다. 시드의 머플러가
 * 1회 2개·1인 3개다. 여기서 보는 것은 **탭이 제 몫만 거르는가**와 **줄이 한도를 말하는가** 다.
 */
test('수량 한도 탭은 한도가 걸린 상품만 보여 준다', async ({ page }) => {
  await page.goto('/admin/products');
  await ready(page);

  const tabs = page.getByRole('navigation', { name: '상품 상태' });
  await tabs.getByRole('link', { name: '수량 한도' }).click();

  await expect(page).toHaveURL(/\/admin\/products\?limit=on$/);
  await expect(tabs.getByRole('link', { name: '수량 한도' })).toHaveAttribute('aria-current', 'page');

  const rows = page.getByRole('row').filter({ hasText: /개 한정/ });
  await expect(rows.first(), '한도가 걸린 상품이 한 줄도 안 보인다').toBeVisible();
  await expect(page.getByRole('row').filter({ hasText: '케이블 니트 머플러' }))
    .toContainText('1인 3개 한정');

  // 한도가 없는 상품은 이 탭에 없다 — 거르개가 느슨하면 전체 목록이 그대로 나온다
  await expect(page.getByRole('row').filter({ hasText: '오버사이즈 울 블렌드 코트' })).toHaveCount(0);
});
