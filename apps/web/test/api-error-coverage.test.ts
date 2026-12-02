import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, sep } from 'node:path';

/**
 * 라우트의 말미는 한 곳에서 만든다.
 *
 * **왜 이 검사가 생겼는가.** 도메인 오류 클래스가 쉰이 넘는데 대개 같은 모양
 * (`code`·`message`·`status`)이고, 그것을 응답으로 옮기는 여섯 줄이 라우트마다
 * 복사돼 있었다. 새 도메인 오류를 하나 더하면 그것을 던지는 라우트도 함께 고쳐야
 * 했고, 어떤 라우트는 권한 오류를 403 으로 옮기는 것을 잊어 500 이 나갔다.
 *
 * **더 실을 것이 있는 말미는 그대로 둔다.** 결제 오류의 `retryable`, 메일 템플릿의
 * `problems`, 내려받기가 413 으로 내보내는 상한 초과 — 이런 것은 그 라우트만 아는
 * 사정이다. 이 검사가 막는 것은 **더 실을 것이 없는데도 손으로 적은 말미**다.
 *
 * **한 겹 미루는 것도 같은 일이다.** 아홉 라우트가 그 여섯 줄을 `fail(error)` 라는 헬퍼로 옮겨 두고
 * `catch` 에서는 `fail` 을 부르기만 했다 — 검사는 `catch` 안만 봤으므로 전부 통과했고, 새 도메인
 * 오류가 생길 때마다 그 헬퍼들도 함께 고쳐야 하는 사정은 그대로였다.
 */
const API = join(process.cwd(), 'src', 'app', 'api');

function walk(dir: string, prefix = ''): { name: string; source: string }[] {
  return readdirSync(dir).flatMap((entry) => {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) return walk(full, `${prefix}${entry}/`);
    return entry === 'route.ts'
      ? [{ name: `${prefix}${entry}`, source: readFileSync(full, 'utf8') }]
      : [];
  });
}

/** 정규식에 넣을 수 있게 특수문자를 막는다 */
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** `} catch (error) { … }` 한 덩어리씩 */
const catches = (source: string) => [...source.matchAll(/\} catch \(error\) \{\n(.*?)\n {2}\}/gs)].map((m) => m[1]!);

/** 도메인 오류를 그대로 옮기는 정형 가지 — 이것만으로 이루어진 말미는 apiError 가 대신할 수 있다 */
const MOVES_IT_ALONG = 'return NextResponse.json({ code: error.code, message: error.message }, { status: error.status });';
const PLAIN_BRANCH = new RegExp(
  `^ {4}if \\(error instanceof \\w+\\) (?:\\{\\n {6}${escape(MOVES_IT_ALONG)}\\n {4}\\}|${escape(MOVES_IT_ALONG)})\\n`,
  'm',
);

const FORBIDDEN_BRANCH = new RegExp(
  '^ {4}if \\(error instanceof ForbiddenError\\) (?:\\{\\n {6}return await forbidden\\(\\);\\n {4}\\}|return await forbidden\\(\\);)\\n',
  'm',
);

const routes = walk(API);

/** `catch` 밖으로 옮겨 둔 말미 — `fail(error)` 같은 헬퍼 */
const HELPER = /(?:async )?function \w+\(error: unknown\)[^\n]*\{\n(.*?)\n\}\n/gs;

describe('라우트 말미', () => {
  it('라우트를 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(routes.length).toBeGreaterThan(50);
    expect(routes.some((r) => r.source.includes('apiError(error)'))).toBe(true);
  });

  it('더 실을 것이 없는 말미를 손으로 적은 라우트가 없다', () => {
    const offenders = routes
      .filter((route) =>
        catches(route.source).some((body) => {
          let rest = `${body}\n`;
          if (!rest.includes('instanceof')) return false;
          for (const branch of [PLAIN_BRANCH, FORBIDDEN_BRANCH]) {
            let hit = true;
            while (hit) {
              const next = rest.replace(branch, '');
              hit = next !== rest;
              rest = next;
            }
          }
          return rest.trim() === 'throw error;';
        }),
      )
      .map((route) => route.name);

    expect(
      offenders,
      `말미를 손으로 적었다:\n${offenders.join('\n')}\n` +
        'respond.ts 의 apiError(error) 로 끝내면 된다 — 도메인 오류가 하나 늘어도 라우트는 안 고친다.',
    ).toEqual([]);
  });

  /**
   * 헬퍼로 한 겹 미루면 위 검사는 `catch` 안에서 `instanceof` 를 못 보고 지나간다. 실제로 아홉 곳이
   * 그렇게 통과하고 있었다 — 옮기는 일이 같으면 옮기는 자리도 같아야 한다.
   */
  it('말미를 헬퍼로 옮겨 놓은 라우트가 없다', () => {
    const offenders = routes
      .filter((route) =>
        [...route.source.matchAll(HELPER)].some((m) => {
          let rest = `${m[1]!}\n`.replace(/^ {2}/gm, '    ');
          if (!rest.includes('instanceof')) return false;
          for (const branch of [PLAIN_BRANCH, FORBIDDEN_BRANCH]) {
            let hit = true;
            while (hit) {
              const next = rest.replace(branch, '');
              hit = next !== rest;
              rest = next;
            }
          }
          return rest.trim() === 'return null;';
        }),
      )
      .map((route) => route.name);

    expect(
      offenders,
      `헬퍼 안에 말미를 적었다:\n${offenders.join('\n')}\n` +
        'apiError(error) 가 같은 일을 한다 — 도메인 오류는 응답으로, 권한 오류는 403 으로, 모르는 것은 다시 던진다.',
    ).toEqual([]);
  });
});

/**
 * 중앙을 지나지 않는 오류.
 *
 * **중앙은 모양으로 알아본다.** `apiError` 는 클래스를 알지 못하고, `code: string` 과
 * `status: number` 를 가진 Error 만 도메인 오류로 본다(respond 의 `asDomainError`) — 그래야
 * 그 파일이 모든 도메인을 들여오지 않는다. 바꿔 말하면 **모양을 안 갖춘 클래스는 중앙을
 * 지나지 못하고**, 라우트가 이름으로 받지 않으면 다시 던져져 500 이 된다.
 *
 * "중앙에서 잰다" 를 믿고 있었는데 **그 중앙이 전부를 덮는지는 아무도 안 셌다.** 세어 보니
 * 쉰이 넘는 클래스 중 열일곱이 모양 밖이었고, 셋은 받는 자리가 아무 데도 없었다. 다 까닭이
 * 있었지만(아래), **그 까닭이 어디에도 적혀 있지 않아 한 자리씩 읽어 확인해야 했다.**
 *
 * 그래서 감사 면제와 같은 모양으로 적는다 — 모양 밖에 두는 것은 되지만 **왜 밖인지**와
 * **어디서 받는지**를 적어야 하고, 둘이 사실인지는 이 검사가 계속 확인한다.
 */
const DECLARES = /(?:export )?class (\w*Error\w*) extends Error \{/g;

/** 그 클래스 몸통만 — 중괄호 짝을 맞춰 자른다 */
function classBody(source: string, from: number): string {
  let depth = 0;
  for (let i = from; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(from, i + 1);
    }
  }
  return source.slice(from);
}

function sourceFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : sourceFiles(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const SOURCES = [
  ...sourceFiles(join(process.cwd(), '..', '..', 'packages', 'core', 'src')),
  ...sourceFiles(join(process.cwd(), 'src')),
].map((file) => ({ file, source: readFileSync(file, 'utf8') }));

/** 선언된 도메인 오류 클래스 — 이름과, 중앙의 모양을 갖췄는지 */
const CLASSES = SOURCES.flatMap(({ file, source }) =>
  [...source.matchAll(DECLARES)].map((m) => {
    const body = classBody(source, m.index + m[0].length - 1);
    return {
      name: m[1]!,
      file,
      // `code`·`status` 를 몸통 어디에서든 적는가(필드·생성자 인자·기본값 모두 같은 자리다)
      shaped: /\bcode\b/.test(body) && /\bstatus\b/.test(body),
    };
  }),
);

/** 이름으로 받는 자리 — 창구에서 받으면 'route', 그 밖에서만 받으면 'lib', 없으면 'none' */
function caughtAt(name: string): 'route' | 'lib' | 'none' {
  // 이름 끝까지 본다 — `includes` 로 보면 `OrderError` 가 `OrderErrorX` 를 받는 자리까지 세어 준다
  const catches = new RegExp(`instanceof ${name}\\b`);
  const files = SOURCES.filter(({ source }) => catches.test(source)).map((s) => s.file);
  if (files.some((file) => file.endsWith(`${sep}route.ts`))) return 'route';
  return files.length > 0 ? 'lib' : 'none';
}

const OUTSIDE: Readonly<Record<string, { caught: 'route' | 'lib' | 'none'; why: string }>> = {
  ForbiddenError: {
    caught: 'route',
    why: 'apiError 가 이름으로 **먼저** 받아 뭉갠 답을 낸다. 모양을 주면 "어느 권한이 없는지" 가 메시지로 나가는데, 그것을 말하지 않기로 했다(respond 의 forbidden 주석).',
  },

  // ── 더 실을 것이 있어 말미를 손으로 만드는 것들 ─────────────
  PaymentError: { caught: 'route', why: '말미에 `retryable` 을 더 싣는다 — 다시 걸 수 있는 실패인지를 결제 화면이 그것으로 가른다.' },
  OrderError: { caught: 'route', why: '말미에 `variantIds` 를 싣는다 — 어느 옵션이 모자란지를 장바구니가 그 줄에 표시한다.' },
  MailTemplateError: { caught: 'route', why: '말미에 `problems` 를 싣는다 — 템플릿의 틀린 자리를 한 번에 여러 개 돌려준다.' },
  TemplateError: { caught: 'route', why: '알림 템플릿도 `problems` 를 싣는다(메일 쪽과 같은 이유다).' },
  ExportTooLargeError: { caught: 'route', why: '내려받기 상한 초과를 413 으로 내보낸다 — 그 상태 코드는 내려받기 창구만 쓴다.' },
  AuditExportTooLargeError: { caught: 'route', why: '같은 413 이다(감사 로그 내려받기).' },
  StockExportTooLargeError: { caught: 'route', why: '같은 413 이다(재고 내려받기).' },
  SettlementExportTooLargeError: { caught: 'route', why: '같은 413 이다(정산 내려받기).' },

  // ── 사용자 입력이 닿는 자리에서만 답으로 바꾸는 것들 ─────────
  MoneyError: {
    caught: 'route',
    why: '셈할 수 없는 금액이다. 사용자 입력에서 그 상태에 닿는 창구는 견적 하나뿐이라 거기서 400 으로 바꾼다 — 다른 자리에서 나면 셈이 어긋난 것이고 500 이 맞다.',
  },
  OrderSearchError: {
    caught: 'route',
    why: '기간 입력이 틀렸다는 뜻이다. 창구로는 감사 로그 내려받기만 그 상태에 닿아 400 으로 바꾸고, 화면 셋은 자기 자리에서 받는다.',
  },
  SettlementError: {
    caught: 'route',
    why: '정산 기간의 전제가 깨졌다는 뜻이다. 받는 두 창구(확정·내려받기)가 400 INVALID_PERIOD 로 바꾼다.',
  },

  // ── 창구까지 오지 않는 것 ────────────────────────────────
  PartialCancelError: {
    caught: 'lib',
    why: '**창구까지 오지 않는다.** 코드별로 404·400·409 를 붙여 `CancelItemsError` 로 다시 던진다(cancel-items 의 rethrowPlanError) — 상태 코드를 아는 자리가 그쪽이다.',
  },

  // ── 둘째 잠금 ───────────────────────────────────────────
  ScopeError: {
    caught: 'route',
    why: '**지금은 닿지 않는다.** 소속 없는 가맹점 계정이라는 뜻인데, `hasPermission` 이 그 계정에 false 를 주므로 조회 함수 머리의 `assertAdminQuery` 가 먼저 ForbiddenError 로 막는다 — `scopeOf` 를 부르는 열 자리 전부가 그 앞에서 권한을 본다(재 봤다). 내려받기 창구가 403 으로 받아 두는 것은 그 순서가 바뀌는 날을 위한 것이다.',
  },

  // ── 나면 버그다. 500 이 맞다 ─────────────────────────────
  RollupError: {
    caught: 'none',
    why: '날짜 열쇠가 깨졌다는 뜻인데 그 값은 전부 코드가 만든다 — `dayWindow` 를 부르는 두 자리는 접을 날을 스스로 센다. 사용자 입력이 닿지 않으므로 나면 버그고, 500 이 맞다.',
  },
  OrderTransitionError: {
    caught: 'none',
    why: '전이표가 막는 전이를 시도했다는 뜻이다. 부르는 자리마다 자기 가드를 먼저 걸어(취소할 수 있는가·반품할 수 있는가) 사용자에게는 그 가드가 답한다 — 여기까지 오면 가드가 빠진 것이라 500 이 맞다.',
  },
  AllSinksFailedError: {
    caught: 'none',
    why: '싱크가 **전부** 실패했을 때만 난다. 이벤트 창구는 그것까지 삼켜 202 로 답한다(지표가 끊겨도 쇼핑은 계속돼야 한다) — 말미를 만들 일이 없다.',
  },
};

describe('중앙을 지나지 않는 오류', () => {
  it('클래스를 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    // 쉰이 넘는다(위 설명과 respond 의 머리글이 그 수를 말한다)
    expect(CLASSES.length).toBeGreaterThan(50);
    expect(CLASSES.filter((c) => c.shaped).length).toBeGreaterThan(30);
    expect(new Set(CLASSES.map((c) => c.name)).size, '같은 이름의 클래스가 둘이다').toBe(CLASSES.length);
  });

  it('모양 밖에 있는 클래스는 전부 까닭이 적혀 있다', () => {
    const unlisted = CLASSES.filter((c) => !c.shaped && !(c.name in OUTSIDE)).map((c) => c.name);
    expect(
      unlisted,
      `중앙을 못 지나는데 까닭이 없다:\n${unlisted.join('\n')}\n` +
        '`code`·`status` 를 달면 apiError 가 받는다. 일부러 밖에 둘 것이면 왜 밖인지와 어디서 받는지를 적는다.',
    ).toEqual([]);
  });

  it('까닭마다 글이 있다 — 이름만 적는 것은 목록으로 되돌아가는 것이다', () => {
    for (const [name, entry] of Object.entries(OUTSIDE)) {
      expect(entry.why.trim(), `${name} 에 왜 밖인지가 없다`).not.toBe('');
    }
  });

  it('목록에 낡은 이름이 없다 — 모양을 갖췄으면 그 줄은 지운다', () => {
    const names = new Set(CLASSES.map((c) => c.name));
    const shaped = new Set(CLASSES.filter((c) => c.shaped).map((c) => c.name));
    for (const name of Object.keys(OUTSIDE)) {
      expect(names.has(name), `${name} 라는 클래스가 없다 — 지운 것이면 이 줄도 지운다`).toBe(true);
      expect(shaped.has(name), `${name} 는 이제 중앙의 모양을 갖췄다 — 이 줄을 지운다`).toBe(false);
    }
  });

  it('적어 둔 "받는 자리" 가 사실이다', () => {
    /*
     * **이 짝이 조용히 썩는다.** 받는 창구가 사라지면 그 오류는 그날부터 500 이 되고,
     * 500 은 아무 화면도 "무엇이 틀렸는지" 를 말해 주지 않는다. 반대로 500 이 맞다고 적어
     * 둔 것(나면 버그)에 창구가 생기면, 버그를 사용자 잘못으로 답하기 시작한 것이다.
     */
    const wrong = Object.entries(OUTSIDE)
      .map(([name, entry]) => ({ name, said: entry.caught, real: caughtAt(name) }))
      .filter((row) => row.said !== row.real);

    expect(
      wrong,
      wrong.map((r) => `${r.name}: ${r.said} 라고 적었는데 ${r.real} 이다`).join('\n'),
    ).toEqual([]);
  });
});
