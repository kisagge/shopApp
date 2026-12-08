import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { withoutComments } from './support/source-text';

/**
 * I/O 를 차례로 쌓지 않는다.
 *
 * **`await` 두 줄이 나란히 있으면 왕복도 두 번이다.** 서로를 안 보는 두 조회를 차례로
 * 기다리면 화면의 첫 바이트가(또는 단추의 응답이) 그만큼 늦는다. 늦는 것은 **틀린 값이 아니라서
 * 아무도 말해 주지 않는다** — 이 저장소가 `Promise.all` 을 많이 쓰는 까닭이고, 상품 상세의
 * 주석도 "하나로 묶으면 느린 쪽이 빠른 쪽을 붙잡는다" 고 적어 두었다.
 *
 * 세어 보니 후보가 스물넷이었는데 **스물둘은 값이 없는 기다림**이었다 — `params`·`searchParams`
 * 는 요청이 들고 있는 값이고, 사전과 묶인 읽기는 이미 메모리에 있다. 그 둘을 묶어도 얻는 것이
 * 없다. 그래서 **둘 다 진짜 I/O 인 짝**만 본다. 남은 둘 중 하나는 고쳤고(상품 복제), 하나는
 * 차례가 필요해서 까닭을 적었다.
 *
 * ── 어떻게 세는가 ───────────────────────────────────────
 *
 * **바로 붙어 있는 두 줄만** 본다(`const a = await f(); const b = await g();`). 사이에 다른
 * 문장이 있으면 그 문장이 순서를 만들 수 있고, 뒤가 앞의 이름을 쓰면 당연히 차례가 필요하다.
 * 좁게 세는 쪽을 택했다 — 넓게 세면 면제가 목록으로 되돌아간다.
 *
 * **못 잡는 것도 적어 둔다.** 세 줄 이상 쌓인 것, `if` 를 사이에 둔 것, 함수로 한 겹 감싼
 * 것은 안 본다. 그리고 DB 를 지나가는 의존(판정이 먼저 커밋돼야 요약이 그것을 읽는 것)은
 * 코드만 봐서는 알 수 없다 — 그래서 면제에 까닭을 적는다.
 */
const SRC = join(process.cwd(), 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const FILES = walk(SRC).map((file) => ({
  path: relative(SRC, file).split('\\').join('/'),
  code: withoutComments(readFileSync(file, 'utf8')),
}));

/**
 * 값이 없는 기다림 — 묶어도 얻는 것이 없는 이름들.
 *
 * **대부분은 끌어온다.** `export const X = cache(…)` 로 묶은 것은 요청 안에서 한 번만 읽고
 * 그 뒤로는 메모리다(memoized-reads 가 그 묶음을 지킨다).
 */
const cached = new Set(
  FILES.flatMap(({ code }) => [...code.matchAll(/export const (\w+) = cache\(/g)].map((m) => m[1]!)),
);

/** 끌어올 수 없는 것들과 그 까닭 */
const ALSO_FREE: Readonly<Record<string, string>> = {
  params: '요청이 들고 있는 값이다. Next 16 에서 약속이 되었을 뿐 기다릴 I/O 가 없다.',
  searchParams: '같은 까닭이다.',
  requireAdmin: '묶인 읽기(getLiveUser)를 지나간다 — 어드민 레이아웃이 이미 읽었다.',
  getLiveUser: '묶인 읽기를 그대로 돌려준다(viewer.ts).',
  getNavUser: '같은 묶음을 쓰고 넘어짐만 삼킨다(viewer.ts).',
};

const free = (name: string | null) => name !== null && (cached.has(name) || name in ALSO_FREE);

/** 그 자리가 무엇을 기다리는지 — `await foo(...)` 의 이름 */
const awaited = (rhs: string): string | null =>
  (/^([\w.]+)\s*\(/.exec(rhs.trim()) ?? /^(\w+)$/.exec(rhs.trim()))?.[1]?.split('.').pop() ?? null;

/** 바로 붙어 있고, 뒤가 앞의 값을 쓰지 않는 `await` 짝 */
function serialPairs(code: string): { line: number; first: string; second: string }[] {
  const lines = code.split('\n');
  const out: { line: number; first: string; second: string }[] = [];
  for (let i = 0; i < lines.length - 1; i += 1) {
    const a = /^(\s*)const (?:\{([^}]*)\}|(\w+)) = await ([^;]+);\s*$/.exec(lines[i]!);
    if (a === null) continue;
    const b = /^(\s*)const (?:\{[^}]*\}|\w+) = await ([^;]+);\s*$/.exec(lines[i + 1]!);
    if (b === null || a[1] !== b[1]) continue;

    const bound = (a[2] ? a[2].split(',').map((part) => part.trim().split(':').pop()!.trim()) : [a[3]!]).filter(Boolean);
    if (bound.some((name) => new RegExp(`\\b${name}\\b`).test(b[2]!))) continue;

    const first = awaited(a[4]!);
    const second = awaited(b[2]!);
    if (free(first) || free(second)) continue;
    out.push({ line: i + 1, first: first ?? '?', second: second ?? '?' });
  }
  return out;
}

/** 차례가 필요한 자리와 그 까닭 */
const EXEMPT: Readonly<Record<string, string>> = {
  'lib/review-ai/run.ts':
    '**의존이 DB 를 지나간다.** 요약은 보이는 리뷰로 만들므로 판정이 먼저 커밋돼야 숨긴 글이 요약에 섞이지 않는다 — 값으로는 안 보이는 차례다. 시간 예산도 하나라서, 나란히 돌리면 둘이 그것을 다투고 모델 호출이 한꺼번에 두 배로 나간다.',
};

const serial = FILES.flatMap(({ path, code }) => serialPairs(code).map((hit) => ({ path, ...hit })));

describe('차례로 쌓은 기다림', () => {
  it('셀 거리를 실제로 찾아냈다 — 못 찾으면 아래가 헛돈다', () => {
    expect(FILES.length).toBeGreaterThan(300);
    // 묶인 읽기를 못 끌어왔으면 값 없는 기다림이 전부 범인이 된다
    expect(cached.size, 'cache( 로 묶은 이름을 하나도 못 찾았다').toBeGreaterThan(4);
    expect([...cached].sort()).toContain('getT');
    /*
     * **세는 장치가 멀쩡한지.** 차례가 필요해서 면제에 적어 둔 자리는 반드시 잡혀야 한다 —
     * 정규식이 깨지면 아무것도 안 잡히고, 그러면 아래 단정이 조용히 통과한다.
     */
    expect(serial.map((hit) => hit.path), '아는 자리도 못 잡았다 — 세는 장치가 깨졌다').toContain(
      'lib/review-ai/run.ts',
    );
  });

  it('값 없는 기다림을 가려낸다 — 묶인 것, 지나가는 것, 요청 값', () => {
    /*
     * **가름을 직접 단정한다.** 오늘의 코드에 그 이름이 결정하는 자리가 없을 수도 있기
     * 때문이다(어드민 화면의 짝은 상대가 `searchParams` 라 어차피 건너뛴다). 그러면 그 줄을
     * 지워도 아무도 안 지고, 다음에 `requireAdmin()` 과 조회가 나란히 붙는 날 **멀쩡한 자리를
     * 범인으로** 올린다.
     */
    expect(free('getT'), 'cache 로 묶은 이름을 못 끌어왔다').toBe(true);
    expect(free('getViewer')).toBe(true);
    expect(free('requireAdmin'), '묶인 읽기를 지나가는 이름을 값 있는 기다림으로 센다').toBe(true);
    expect(free('getLiveUser')).toBe(true);
    expect(free('searchParams')).toBe(true);
    // 진짜 I/O 는 가려지지 않아야 한다
    expect(free('judgePending')).toBe(false);
    expect(free('firstFreeSlug')).toBe(false);
  });

  it('I/O 를 차례로 기다리는 자리마다 까닭이 있다', () => {
    const naked = serial
      .filter((hit) => !(hit.path in EXEMPT))
      .map((hit) => `${hit.path}:${hit.line}  ${hit.first} → ${hit.second}`);

    expect(
      naked,
      `서로를 안 보는 두 기다림을 차례로 쌓았다:\n${naked.join('\n')}\n` +
        'Promise.all 로 묶는다 — 차례가 필요하면 왜 필요한지를 EXEMPT 에 적는다(값이 아니라 DB 를 지나가는 의존일 수 있다).',
    ).toEqual([]);
  });

  it('적어 둔 면제가 낡지 않았다', () => {
    for (const [path, why] of Object.entries(EXEMPT)) {
      expect(why.trim(), `${path} 에 까닭이 없다`).not.toBe('');
      expect(
        serial.some((hit) => hit.path === path),
        `${path} 는 이제 차례로 쌓지 않는다 — 이 줄을 지운다`,
      ).toBe(true);
    }
  });
});
