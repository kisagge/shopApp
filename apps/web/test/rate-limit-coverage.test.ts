import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join } from 'node:path';
import {
  unlimitedRoutes, unprovenClaims, unprovenUniques, unseenPointers, type SeenBy,
} from './support/exempt-proof';

/**
 * 면제 한 줄.
 *
 * `why` 는 사람이 읽는 까닭이고, 나머지는 **그 까닭의 증거**다 — 가리키는 검사(`seenBy`),
 * 막아 주는 다른 창구(`limitedBy`). 까닭에 유니크 짝이 적혀 있으면 스키마에서 바로 확인한다.
 */
interface Exempt {
  readonly why: string;
  readonly seenBy?: SeenBy;
  readonly limitedBy?: string;
}

/**
 * 제한이 필요한 창구를 **폴더에서 찾는다.**
 *
 * 예전에는 목록을 손으로 들고 있었고, 주석에 "새 창구를 만들면 여기 한 줄을
 * 더한다" 고 적혀 있었다 — 기억에 기대는 규칙이다. 그래서 목록 밖에 열여덟
 * 개가 아무도 안 본 채로 있었고, 그중 **주문 생성**이 있었다. 주문을 만드는
 * 것은 곧 재고를 깎는 것이라 한 계정이 반복해 부르면 매대가 빈다.
 *
 * 같은 실수를 접근성 훑기와 번들 상한에서도 했다. 셋 다 손 목록이었다.
 * 그래서 규칙을 뒤집는다 — **모든 라우트가 제한을 걸어야 하고, 안 거는
 * 것은 아래에 이유를 적어야 한다.** 새 창구는 자동으로 검사에 걸린다.
 */

/**
 * 제한을 걸지 않는 창구와 그 이유.
 *
 * 이유 없이 이름만 적는 것은 목록으로 되돌아가는 것과 같다. 왜 안 거는지가
 * 남아 있어야 나중에 그 판단이 아직 맞는지 볼 수 있다.
 */
const EXEMPT: Readonly<Record<string, Exempt>> = {
  'api/health/route.ts': {
    why: 'DB 를 치지 않는 상태 확인 창구다. 여기를 조이면 감시 도구가 먼저 막힌다.',
  },
  'api/locale/route.ts': {
    why: '평범한 폼 전송이라 429 를 주면 사람이 JSON 을 보게 된다. 로그인했으면 자기 행의 locale 한 칸을 갱신하는데, 세션이 있어야 하고 자기 행뿐이라 남에게 번지지 않는다.',
  },
  'api/theme/route.ts': {
    why: '쿠키 하나를 굽고 끝난다 — DB 도 저장소도 안 건드린다. 언어와 같은 폼 전송이라 429 의 JSON 이 사람에게 그대로 보인다.',
  },
  'api/webhooks/toss/route.ts': {
    why:
      '결제사가 부른다. 사람이 아니라 재시도 정책이 호출 빈도를 정하고, 조이면 입금 통지를 놓친다. ' +
      '**아무나 부를 수 있는 자리다** — 서명 검증이 없다. 본문을 안 믿고 상태·금액을 PG 에 다시 묻는 ' +
      '설계라 필요가 없고(라우트 주석·docs/DEPLOY.md), 그래서 제한이 없어도 무결제 결제완료는 불가능하다. ' +
      '조회는 pgPaymentKey 유니크 인덱스 한 건이다. 남는 위험 하나: 유효한 키를 아는 사람(자기 가상계좌 ' +
      '주문을 한 손님 포함)이 PG 조회를 무제한 유발할 수 있다 — 쿼터가 문제가 되면 그때 제한을 건다.',
  },
  'api/cart/route.ts': {
    why: '한 사용자에 장바구니 하나다. (사용자, 변형) 유니크가 있어 몇 번을 불러도 줄이 늘지 않고, 담을 수 있는 줄 수도 MAX_CART_LINES 로 묶여 있다.',
    seenBy: { file: 'packages/contract/test/cart.test.ts', marker: '장바구니가 담을 수 있는 줄 수까지 받는다' },
  },
  'api/cart/sync/route.ts': { why: '같은 장바구니를 덮어쓴다 — 반복해도 줄이 늘지 않는다.' },
  'api/wishlist/[productId]/route.ts': {
    why: '(사용자, 상품) 유니크. 반복 호출이 줄을 늘리지 못한다.',
  },
  'api/restock/[variantId]/route.ts': {
    why: '(사용자, 변형) 유니크. 반복 호출이 줄을 늘리지 못한다.',
  },
  'api/notifications/read/route.ts': {
    why: '이미 있는 줄의 읽음 표시를 바꾼다. 새로 만드는 것이 없다.',
  },
  'api/addresses/[id]/route.ts': {
    why: '자기 주소 하나를 고치거나(PUT) 기본으로 삼거나(PATCH) 지운다. 줄이 늘지 않고, 만드는 창구(POST /addresses)에 제한이 있다.',
    limitedBy: 'api/addresses/route.ts',
  },
  'api/account/close/route.ts': {
    why: '확인 문구를 정확히 받아야 하고, 한 번 닫히면 두 번째 호출은 상태 검사에서 걸린다.',
    seenBy: { file: 'close-account.test.ts', marker: '두 번' },
  },
  'api/inquiries/[id]/route.ts': { why: '자기 문의 하나를 읽거나 지운다.' },
  'api/inquiries/[id]/answer/route.ts': {
    why: '가맹점·운영진만 부른다. 권한 검사가 앞에 있고, 답변은 문의 하나에 하나다.',
  },
  'api/merchant/apply/route.ts': {
    why: '심사 중인 신청이 있으면 ALREADY_APPLIED 로 막힌다 — 한 사람이 여러 건을 쌓을 수 없다.',
    seenBy: { file: 'merchant-apply.test.ts', marker: 'ALREADY_APPLIED' },
  },
  'api/orders/[orderNo]/cancel/route.ts': {
    why: '주문 하나의 상태를 옮긴다. 이미 취소된 주문은 상태 검사에서 걸린다.',
    seenBy: { file: 'cancel-order.test.ts', marker: '이미 취소' },
  },
  'api/orders/[orderNo]/cancel-items/route.ts': {
    why: '줄 하나는 한 번만 취소된다(이미 취소된 줄은 거절). 미리보기는 자기 주문 하나를 읽을 뿐이다.',
    seenBy: { file: 'cancel-items.test.ts', marker: 'ALREADY' },
  },
  'api/orders/[orderNo]/confirm/route.ts': {
    why: '같은 이유 — 상태 기계가 반복을 막는다.',
    seenBy: { file: 'toss-gateway.test.ts', marker: '두 번' },
  },
  'api/orders/[orderNo]/return/route.ts': {
    why: '같은 이유 — 상태 기계가 반복을 막는다.',
    seenBy: { file: 'return-request.test.ts', marker: '이미 처리된 신청은 다시 처리하지 않는다' },
  },
};

const APP = join(process.cwd(), 'src', 'app');
const read = (rel: string) => readFileSync(join(APP, rel), 'utf8');

/** api 아래 route.ts 를 전부 찾는다 */
function allRoutes(): string[] {
  const found: string[] = [];
  const walk = (dir: string, prefix: string) => {
    for (const name of readdirSync(dir)) {
      const full = join(dir, name);
      if (statSync(full).isDirectory()) walk(full, `${prefix}${name}/`);
      else if (name === 'route.ts') found.push(`${prefix}${name}`);
    }
  };
  walk(join(APP, 'api'), 'api/');
  return found.sort();
}

/**
 * 통째로 면제하되 **그 근거를 검사로 확인하는** 구역.
 *
 * 어드민 스물여섯 개를 이름으로 적으면 목록이 다시 손 목록이 된다. 대신
 * 면제의 근거를 그대로 검사로 만든다 — "권한 검사가 앞을 막는다" 가 이유라면
 * 정말로 막는지 확인해야 면제가 성립한다. 권한 검사를 빠뜨린 어드민 라우트는
 * 제한이 없는 것보다 훨씬 나쁘고, 이 검사가 그것도 함께 잡는다.
 */
const EXEMPT_ZONE: readonly { prefix: string; reason: string; proof: RegExp }[] = [
  {
    prefix: 'api/admin/',
    reason: '운영진·가맹점만 부른다. 권한 검사가 앞을 막는다.',
    proof: /getActor|hasPermission/,
  },
  {
    prefix: 'api/cron/',
    reason: '배치 전용. CRON_SECRET 없이는 401 이다.',
    // 문지기는 cronRoute 감싸개 안에 있다 — 라우트는 그 감싸개를 쓰는 것으로 증명한다
    proof: /cronRoute\(|authorizeCron/,
  },
  {
    prefix: 'api/auth/',
    reason: 'Better Auth 가 자체 제한을 건다.',
    proof: /auth\.handler|toNextJsHandler/,
  },
];

const inZone = (rel: string) => EXEMPT_ZONE.find((z) => rel.startsWith(z.prefix));

/**
 * **평평한 면제 맵의 근거도 증명한다.**
 *
 * `EXEMPT_ZONE` 은 근거마다 `proof` 를 달아 두는데 위의 `EXEMPT` 는 글로만 받고 있었다.
 * 그래서 토스 웹훅 줄이 "서명 검증이 아무나 못 부르게 막는다" 로 통과했다 — **서명 검증은
 * 저장소에 없다.** 거짓 근거는 걸리지 않은 채 두 번째 훑기(customer-session-coverage)와
 * README 로 복사됐다. 통제를 내세운 근거만 증명을 요구한다 — support/exempt-proof 를 보라.
 */
describe('면제의 근거', () => {
  it.each(Object.entries(EXEMPT))('%s 의 근거가 내세운 통제가 실제로 있다', (rel, { why }) => {
    expect(
      unprovenClaims(rel, why),
      `${rel} 의 면제 근거가 없는 통제를 내세운다. 소스에 있는 것으로 근거를 고치거나, 그 통제를 만든다`,
    ).toEqual([]);
  });

  /**
   * **유니크로 민 근거는 스키마에서 확인한다.**
   *
   * 쓰기 창구를 빼는 가장 흔한 근거다 — 몇 번을 불러도 같은 줄을 덮으니 늘어날 것이 없다는
   * 말이고, 그것이 사실이면 맞는 판단이다. 그런데 그 사실이 **DB 제약 한 줄에 달려 있다.**
   * 마이그레이션이 `@@unique` 를 떼는 날 세 창구의 면제가 조용히 구멍이 된다(줄 무한 생성).
   * 그때 깨질 검사가 하나도 없었다.
   */
  it.each(Object.entries(EXEMPT))('%s 의 유니크 근거가 스키마에 있다', (rel, { why }) => {
    expect(
      unprovenUniques(rel, why),
      `${rel} 의 면제가 기대는 유니크 제약이 없다 — 떼였으면 제한을 걸어야 한다`,
    ).toEqual([]);
  });

  it('유니크를 미는 근거를 실제로 찾았다 — 훑기가 헛돌지 않게', () => {
    const claiming = Object.values(EXEMPT).filter((e) => /\([^)]+\)\s*유니크/.test(e.why));

    expect(claiming.length, '유니크를 근거로 든 면제가 없다 — 읽는 법이 바뀌었는지 본다')
      .toBeGreaterThanOrEqual(3);
  });

  /** "저쪽 검사가 본다"·"저쪽 창구가 막는다" 도 가리키기만 하면 구멍이다 */
  it('가리킨 검사에 그 표식이 실제로 있다', () => {
    const pointers = Object.entries(EXEMPT)
      .filter(([, v]) => v.seenBy)
      .map(([of, v]) => ({ of, ...v.seenBy! }));

    expect(pointers.length).toBeGreaterThanOrEqual(6);
    expect(unseenPointers(pointers), '가리키기만 하고 저쪽은 안 본다').toEqual([]);
  });

  it('막아 준다고 적은 창구가 실제로 제한을 건다', () => {
    const pointers = Object.entries(EXEMPT)
      .filter(([, v]) => v.limitedBy)
      .map(([of, v]) => ({ of, route: v.limitedBy! }));

    expect(pointers.length).toBeGreaterThanOrEqual(1);
    expect(unlimitedRoutes(pointers), '그 창구에서 제한이 빠지면 둘이 함께 열린다').toEqual([]);
  });
});

const ROUTES = allRoutes();
const GUARDED = ROUTES.filter((r) => !(r in EXEMPT) && !inZone(r));

describe('요청 제한이 붙은 자리', () => {
  it('훑을 라우트가 실제로 있다', () => {
    // 폴더를 못 읽으면 아래 검사가 전부 통과해 버린다
    expect(ROUTES.length).toBeGreaterThan(50);
    expect(GUARDED.length).toBeGreaterThan(5);
  });

  it.each(ROUTES.filter(inZone))('%s 는 면제 근거가 실제로 있다', (rel) => {
    const zone = inZone(rel);
    expect(zone).toBeDefined();
    expect(
      read(rel),
      `${rel} 는 "${zone?.reason}" 로 제한을 면제받는데, 그 근거가 코드에 없다.`,
    ).toMatch(zone!.proof);
  });

  it('면제 목록에 사라진 라우트가 없다', () => {
    // 라우트를 지웠는데 면제만 남으면, 왜 면제했는지 읽을 대상이 없어진다
    const stale = Object.keys(EXEMPT).filter((r) => !ROUTES.includes(r));
    expect(stale, `면제 목록이 낡았다:\n${stale.join('\n')}`).toEqual([]);
  });

  /**
   * **구역도 낡는다.** 위의 한 줄은 라우트 면제만 본다 — 구역(`EXEMPT_ZONE`)은 접두사라서
   * 그 접두사에 걸리는 라우트가 하나도 없어도 조용히 남는다. 그러면 그 줄은 아무것도 면제하지
   * 않으면서 "이 구역은 원래 제한을 안 건다" 고 말한다 — 다음 사람이 그 아래에 라우트를 새로
   * 만들면 제한 없이 지나간다.
   */
  it('면제 구역마다 라우트가 하나는 있다', () => {
    const empty = EXEMPT_ZONE.filter((zone) => !ROUTES.some((rel) => rel.startsWith(zone.prefix)))
      .map((zone) => zone.prefix);

    expect(
      empty,
      `면제 구역에 라우트가 없다:\n${empty.join('\n')}\n` +
        '그 구역이 사라졌으면 줄을 지운다 — 남겨 두면 새로 만든 라우트가 제한 없이 지나간다.',
    ).toEqual([]);
  });

  it.each(GUARDED)('%s 가 제한을 건다', (rel) => {
    expect(
      read(rel),
      `${rel} 에 제한이 없다. enforceRateLimit 을 걸거나, 안 거는 이유를 EXEMPT 에 적는다.`,
    ).toContain('enforceRateLimit');
  });

  /**
   * **제한이 본문을 읽기 전에 있어야 한다.**
   *
   * 처음 붙일 때 검증 뒤에 두었더니 형식이 틀린 요청은 400 으로 먼저
   * 빠져나가서 세어지지도 않았다 — 130번 두드려 400 만 130개 받고 429 는
   * 하나도 없었다. 아무 쓰레기나 보내면 제한을 통째로 우회하면서 파싱
   * 비용은 그대로 우리가 내는 상태였다.
   *
   * 눈으로 보고 넘어갈 수 있는 실수라 자리를 검사로 박아 둔다.
   */
  it.each(GUARDED)('%s 는 일을 시작하기 전에 제한을 건다', (rel) => {
    /*
     * 핸들러 본문만 본다. 위에 정의한 헬퍼(예: reviews 의 readBody)에도
     * request.json() 이 나오는데, 그건 정의일 뿐 그때 실행되지 않는다.
     *
     * GET 도 함께 본다. 읽기 창구에는 본문이 없지만 규칙은 같다 —
     * **막을 요청이 일을 다 하고 나서 429 를 받으면 막은 것이 아니다.**
     *
     * **핸들러를 하나도 빠뜨리지 않는다.** 예전에는 첫 번째만 봤는데,
     * 그러면 POST 에는 제한을 걸고 DELETE 에는 안 건 라우트가 그대로
     * 통과한다.
     */
    const bodies = read(rel).split(/export async function (?:GET|POST|PUT|PATCH|DELETE)\b/).slice(1);
    expect(bodies.length).toBeGreaterThan(0);

    for (const body of bodies) checkOne(body, rel);
  });

  function checkOne(body: string, rel: string): void {
    const limit = body.indexOf('await enforceRateLimit');
    expect(limit, rel).toBeGreaterThan(-1);

    /*
     * 요청을 뜯거나 DB 를 부르는 자리는 어느 것이든 제한보다 뒤에 있어야 한다.
     *
     * 세션 읽기는 예외다 — 제한 자체가 "누구의 요청인가" 를 알아야 하므로
     * 반드시 앞에 온다. 같은 사무실에서 여러 사람이 쓰면 IP 가 같아서,
     * 로그인한 사람은 IP 가 아니라 자기 id 로 세어야 한다.
     */
    const work = [
      'request.json()',
      'JSON.parse(raw)',
      'readBody(',
      // 리뷰·문의가 함께 쓰는 본문 읽기(사진 multipart 포함)
      'readJsonWithImages(',
      '.safeParse(',
      'new URL(request.url)',
      'prisma.',
    ];
    for (const needle of work) {
      const at = body.indexOf(needle);
      if (at !== -1) expect(at, `${rel} — ${needle}`).toBeGreaterThan(limit);
    }
  }
});

describe('주문 생성은 재고를 깎는다', () => {
  /**
   * 이 검사가 따로 있는 이유.
   *
   * 예전 판에는 주문 생성이 **제한을 걸지 않는 자리로 명시돼 있었다** —
   * "남용되면 눈에 띄는 창구부터 막았다" 는 판단이었다. 그 판단은 주문
   * 생성이 곧 재고 차감이라는 것을 빠뜨렸다. 초과 판매는 조건부 갱신이
   * 막지만, **결제 없이 버려진 주문이 재고를 물고 있는 것**은 막지 않는다.
   *
   * 같은 판단이 다시 나오지 않게 이유를 검사로 남긴다.
   */
  it('주문 라우트는 제한을 건다', () => {
    expect(read('api/orders/route.ts')).toContain("enforceRateLimit('order'");
  });

  it('주문 제한은 사용자 단위다', () => {
    // IP 로 세면 같은 사무실 사람들이 한 사람으로 묶인다
    expect(read('api/orders/route.ts')).toContain("'order', request, sessionUser.id");
  });
});
