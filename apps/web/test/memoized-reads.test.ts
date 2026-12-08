import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { withoutComments } from './support/source-text';

/**
 * 한 요청에 한 번만 읽는다.
 *
 * **읽기를 묶는 자리는 한 군데뿐이어야 한다.** 리액트의 `cache()` 가 요청 범위 안에서 묶어
 * 주므로, 머리말·장바구니 동기화·찜 표시가 저마다 물어도 질의는 한 번 나간다.
 *
 * **그 묶음은 건너뛸 수 있고, 건너뛴 것은 안 보인다.** 직접 읽어도 값은 맞다 — 느려지거나
 * 규칙을 안 지킬 뿐이라 화면도 검사도 아무 말을 하지 않는다. 실제로 넷이 그랬다: 상품 상세와
 * 쿠폰 받기가 `headers().then(getSessionUser)` 로 직접 읽어 **뿌리 레이아웃이 이미 읽은
 * 세션을 한 번 더** 읽었고, 어드민 가드(`requireAdmin`)는 묶이지 않아 한 화면에서 레이아웃과
 * 페이지가 같은 질의를 두 번 했다.
 *
 * ── 무엇을 지키는가 ─────────────────────────────────────
 *
 * **목록을 손으로 들지 않는다.** `cache(…)` 로 묶은 자리들의 **몸통에서** 무엇을 읽는지
 * 끌어온다 — 세션 둘(`getSessionUser`·`getCurrentUser`)과 쿠키(`cookies`)가 그렇게 나온다.
 * 묶는 자리가 늘면 지키는 것도 함께 는다.
 *
 * **표(prisma)는 빼 둔다.** 운영 쪽 쓰기가 같은 표를 당연히 만지기 때문이다 —
 * `prisma.category` 는 손님 화면이 묶어 읽지만 분류 CRUD·쿠폰·상품 관리가 일곱 군데에서
 * 쓴다. 표 단위로 지키면 그 일곱이 전부 면제가 되고, **면제들이 다 같은 말을 하면 목록으로
 * 되돌아간다.** 지키는 것은 **규칙이 임자에 있는 읽기**다: 세션(역할을 지금 상태로 보는
 * 규칙)과 쿠키(로케일·테마의 되돌림 규칙).
 *
 * **창구(`route.ts`)는 면제다.** `request.headers` 를 손에 들고 있어 요청 범위를 거칠 이유가
 * 없고, 한 요청에 한 번 도므로 묶을 것이 없다.
 *
 * **묶였는지 자체는 여기서 못 잰다.** 단위 검사에는 요청 범위가 없어 `cache()` 를 벗겨도
 * 아무도 안 진다(tooling/unmeasurable.json 의 request-scope-cache). 이 검사가 지키는 것은
 * **그 묶음을 지나가는지**다.
 */
const SRC = join(process.cwd(), 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

/**
 * **주석을 뺀 글자로 센다.** 이 저장소는 주석이 코드를 그대로 인용한다 — `cookies()` 를
 * 세어 보니 세 번이었는데 둘은 설명이었고, 반대로 "직접 읽지 않는다" 고 적어 둔 주석 때문에
 * 멀쩡한 파일이 범인으로 올라올 수도 있다.
 */
const FILES = walk(SRC).map((file) => ({
  path: relative(process.cwd(), file),
  source: withoutComments(readFileSync(file, 'utf8')),
}));

/** `cache( … )` 한 덩어리씩 — 괄호 짝을 맞춰 자른다 */
function cacheBodies(source: string): string[] {
  const bodies: string[] = [];
  for (const m of source.matchAll(/\bcache\(/g)) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          bodies.push(source.slice(m.index, i + 1));
          break;
        }
      }
    }
  }
  return bodies;
}

/**
 * 묶은 몸통에서 읽는 것들.
 *
 * `headers()` 는 세지 않는다 — 메모리에서 요청 맥락을 꺼내는 일이라 묶을 값이 없고,
 * 화면과 창구가 다른 까닭으로도 부른다.
 */
const READ = /\b(get[A-Z]\w+|cookies)\(/g;
const SKIP_READ = new Set(['headers']);

/** {읽기 → 그것을 묶어 읽는 임자들} */
const owners = new Map<string, string[]>();
for (const file of FILES) {
  for (const body of cacheBodies(file.source)) {
    for (const m of body.matchAll(READ)) {
      const name = m[1]!;
      if (SKIP_READ.has(name)) continue;
      // 자기 파일 안의 다른 묶음을 부르는 것은 읽기가 아니다(i18n 의 getLocale 이 그렇다)
      if (new RegExp(`(?:const|function)\\s+${name}\\b`).test(file.source)) continue;
      owners.set(name, [...new Set([...(owners.get(name) ?? []), file.path])]);
    }
  }
}

/** 묶음을 건너뛰어도 되는 자리와 그 까닭 */
const EXEMPT: Readonly<Record<string, string>> = {};

const isRoute = (path: string) => path.endsWith(`${sep}route.ts`);

describe('묶어 읽는 것들', () => {
  it('묶는 자리를 실제로 찾아냈다 — 못 찾으면 아래가 전부 헛돈다', () => {
    expect(FILES.length).toBeGreaterThan(300);
    // 세션 둘과 쿠키가 나와야 한다 — 하나라도 빠지면 몸통을 못 읽은 것이다
    expect([...owners.keys()].sort()).toEqual(['cookies', 'getCurrentUser', 'getSessionUser']);
    for (const [read, files] of owners) {
      expect(files.length, `${read} 를 묶는 자리가 없다`).toBeGreaterThan(0);
    }
  });

  it('임자마다 그 읽기를 한 번씩만 부른다 — 묶는 자리가 갈라지지 않게', () => {
    for (const [read, files] of owners) {
      for (const path of files) {
        const source = FILES.find((f) => f.path === path)!.source;
        const times = source.split(`${read}(`).length - 1;
        expect(times, `${path} 가 ${read} 를 ${times}번 부른다`).toBe(1);
      }
    }
  });

  it('그 읽기는 cache() 안에 있다', () => {
    for (const [read, files] of owners) {
      for (const path of files) {
        const source = FILES.find((f) => f.path === path)!.source;
        expect(
          cacheBodies(source).some((body) => body.includes(`${read}(`)),
          `${path} 의 ${read} 가 cache() 밖에서 불린다 — 요청마다 묶이지 않는다`,
        ).toBe(true);
      }
    }
  });

  it('창구 밖에서는 아무도 직접 읽지 않는다', () => {
    const offenders: string[] = [];
    for (const [read, files] of owners) {
      for (const file of FILES) {
        if (files.includes(file.path) || isRoute(file.path)) continue;
        if (file.path in EXEMPT) continue;
        if (file.source.includes(`${read}(`)) offenders.push(`${file.path} → ${read}`);
      }
    }

    expect(
      offenders,
      `묶음을 건너뛰고 직접 읽는다:\n${offenders.join('\n')}\n` +
        '묶어 둔 자리를 쓴다 — 같은 요청 안에서 한 번만 읽고, 되돌림 규칙도 그 자리에 있다.',
    ).toEqual([]);
  });

  it('창구는 실제로 직접 읽는다 — 그래야 위 면제가 뜻을 가진다', () => {
    const reading = FILES.filter(
      (f) => isRoute(f.path) && [...owners.keys()].some((read) => f.source.includes(`${read}(`)),
    );
    expect(reading.length, '창구가 하나도 직접 읽지 않는다 — 면제를 지울 때다').toBeGreaterThan(20);
  });
});
