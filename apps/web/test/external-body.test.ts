import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { withoutComments } from './support/source-text';

/**
 * **바깥에서 온 몸통은 단정으로 믿지 않는다.**
 *
 * 결제 창구가 `json as TossPayment` 였다. 200 인데 몸통이 깨진 경우를 먹여 보니 둘은 날것의
 * 오류로 터져(`TypeError`·`MoneyError`) 부르는 쪽의 "돈이 움직였으면 남긴다" 를 건너뛰었고,
 * 둘은 **그냥 성공했다** — 결제 키 없는 PAID 주문과 계좌번호 없는 가상계좌. 타입은 우리가 적은
 * 약속일 뿐이고, 바깥은 그 약속을 모른다.
 *
 * 그래서 **바깥을 부르는 서버 파일**은 몸통을 스키마로 지나게 한다. 지금 그런 파일은 넷이고
 * (결제·메일·흐릿한 미리보기·분석) 몸통을 읽는 것은 결제 하나다.
 *
 * **못 잡는 것도 적어 둔다.** 화면 쪽이 *우리* API 응답을 `as { message?: string }` 로 읽는
 * 자리는 여기서 보지 않는다 — 그쪽은 모양을 우리가 정하고 계약 검사가 따로 본다. 그 길에서도
 * 한 번 터진 적이 있어(배너 편집기·사진 관리의 제네릭 `as T`) 지금은 실패를 받아 낸다.
 */

const ROOTS = [
  join(process.cwd(), 'src'),
  ...readdirSync(join(process.cwd(), '../../packages')).map((p) => join(process.cwd(), '../../packages', p, 'src')),
].filter((dir) => {
  try {
    readdirSync(dir);
    return true;
  } catch {
    return false;
  }
});

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : walk(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/*
 * **주석을 세면 안 된다.** 이 세션에 두 번 당했다 — 한 번은 `cookies(` 가 산문에 세 번 나와서,
 * 한 번은 바로 이 그물이 "전에는 `json as TossPayment` 였다" 라고 적은 **내 주석**을 범인으로
 * 올려서. 고친 자리를 설명한 글이 그 자리를 어긴 것으로 세어진다.
 */
const FILES = ROOTS.flatMap(walk).map((file) => ({
  path: relative(process.cwd(), file).split('\\').join('/'),
  code: withoutComments(readFileSync(file, 'utf8')),
}));

/** 서버에서 도는 코드 — 화면 쪽은 이 질문의 대상이 아니다 */
const server = (f: { path: string; code: string }) =>
  f.code.includes("import 'server-only'") || f.path.includes('/app/api/') || f.path.startsWith('../../packages/');

/** 바깥을 부르는가 — 우리 API 를 부르는 상대 경로는 바깥이 아니다 */
const OUTBOUND = /fetch\(\s*(?:`|')https?:\/\/|fetch\(\s*`\$\{[A-Z_]+\}/;

/** 응답 몸통을 JSON 으로 읽는 자리 */
const READS_BODY = /\bres(?:ponse)?\.json\(\)/;

/** 그 몸통이 스키마를 지나는가 */
const PARSES = /\.safeParse\(|\bz\.[a-zA-Z]+\(/;

describe('바깥에서 온 몸통', () => {
  it('바깥을 부르는 서버 파일을 실제로 찾아냈다', () => {
    expect(FILES.length, '파일을 하나도 못 읽었다').toBeGreaterThan(300);
    const outbound = FILES.filter((f) => server(f) && OUTBOUND.test(f.code)).map((f) => f.path);
    /*
     * **못 찾으면 아래 초록이 헛돈다.** 이 세션에 두 번 당했다 — 정규식이 깨져 한 자리도 못 읽은
     * 채 "어긴 자리 0" 을 셌다. 그래서 아는 두 자리를 함께 못 박는다.
     */
    expect(outbound.some((p) => p.endsWith('lib/payments/toss.ts')), '결제 창구를 못 찾았다').toBe(true);
    expect(outbound.some((p) => p.includes('mail/src')), '메일 창구를 못 찾았다').toBe(true);
    expect(outbound.length, '바깥을 부르는 자리가 갑자기 늘었다 — 늘었으면 아래 규칙을 먼저 보라').toBeLessThan(10);
  });

  it('몸통을 읽는 자리는 스키마를 지난다', () => {
    const offenders = FILES.filter(
      (f) => server(f) && OUTBOUND.test(f.code) && READS_BODY.test(f.code) && !PARSES.test(f.code),
    ).map((f) => f.path);

    expect(
      offenders,
      `바깥 응답을 스키마 없이 읽는다:\n${offenders.join('\n')}\n` +
        '타입은 우리가 적은 약속이고 바깥은 그 약속을 모른다 — 모양이 깨졌으면 "모른다" 고 말해야 한다.',
    ).toEqual([]);
  });

  /**
   * **가르는 선은 "단정했는가" 가 아니라 "그 모양의 잎을 믿는가" 다.**
   *
   * 처음에는 단정을 다 셌더니 멀쩡한 둘이 걸렸다. CSP 보고는 `Record<string, unknown>` 로
   * 받아 `clip()` 이 글자인지 다시 보고, 토스 웹훅은 `paymentKey?: unknown` 로 받아 `typeof`
   * 로 다시 본다 — **잎이 `unknown` 이면 값을 쓰기 전에 반드시 다시 봐야 한다.** 결제 창구는
   * 달랐다: `json as TossPayment` 는 `totalAmount: number` 를 **선언만으로** 믿고 그 수를
   * 그대로 금액으로 썼다.
   *
   * 그래서 묻는 것은 하나다 — 바깥 몸통을 단정하려면 **잎이 `unknown` 인 그 자리의 모양**이어야
   * 한다. 이름 붙은 타입은 여기서 잎이 안 보이니 함께 막는다(막힌 그 하나가 저 자리였다).
   */
  it('바깥 몸통의 잎을 선언만으로 믿지 않는다', () => {
    /** 단정한 모양 안에 원시 타입을 **값 자리에** 적었는가 — `Record<string, unknown>` 의 키는 값이 아니다 */
    const trustsLeaves = (target: string) =>
      /\??:\s*(?:string|number|boolean|Date)\b/.test(target) || /^[A-Z]\w*(?:\[\])?$/.test(target.trim());

    const offenders: string[] = [];
    for (const f of FILES) {
      if (!server(f)) continue;
      const names = [...f.code.matchAll(/(?:const|let)\s+(\w+)\s*(?::[^=]+)?=\s*(?:await\s+)?[\w.]*\.json\(\)/g)].map(
        (m) => m[1]!,
      );
      for (const name of names) {
        for (const cast of f.code.matchAll(new RegExp(`\\b${name}\\s+as\\s+([^;)\n]+)`, 'g'))) {
          const target = cast[1]!;
          if (target.trim().startsWith('unknown')) continue;
          if (trustsLeaves(target)) offenders.push(`${f.path} (${name} as ${target.trim().slice(0, 40)})`);
        }
      }
      for (const cast of f.code.matchAll(/\.json\(\)[^;\n]*\)\s*as\s+([^;)\n]+)/g)) {
        const target = cast[1]!;
        if (target.trim().startsWith('unknown')) continue;
        if (trustsLeaves(target)) offenders.push(`${f.path} (바로 ${target.trim().slice(0, 40)})`);
      }
    }

    expect(
      offenders,
      `바깥 몸통의 잎을 선언만으로 믿는다:\n${offenders.join('\n')}\n` +
        '스키마로 받고, 안 맞으면 "모른다" 고 말한다 — 잎을 안 믿으려면 모양을 `unknown` 으로 받고 쓸 때 다시 본다.',
    ).toEqual([]);
  });

  it('잎을 안 믿는 단정은 그냥 둔다 — 멀쩡한 자리를 범인으로 올리지 않는다', () => {
    /*
     * 이 그물이 **멀쩡한 둘을 잡던** 모양을 그대로 재 본다. 못 잡는 쪽보다 멀쩡한 것을 잡는
     * 쪽이 나쁘다 — 사람이 그물을 믿지 않게 된다.
     */
    const target = (code: string) => {
      const m = /\bbody\s+as\s+([^;)\n]+)/.exec(code);
      return m![1]!;
    };
    const leafy = /\??:\s*(?:string|number|boolean|Date)\b/;
    expect(leafy.test(target("const x = body as { 'csp-report'?: Record<string, unknown> };")), 'CSP 보고를 잡는다').toBe(false);
    expect(leafy.test(target('const x = body as { data?: { paymentKey?: unknown } };')), '웹훅을 잡는다').toBe(false);
    expect(leafy.test(target('const x = body as { totalAmount: number };')), '금액을 믿는 단정을 놓친다').toBe(true);
  });
});
