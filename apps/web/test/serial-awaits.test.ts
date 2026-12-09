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
 * **한 묶음 안의 짝을 본다.** 같은 들여쓰기로 이어진 `const x = await …;` 들을 한 묶음으로
 * 모으고(사이의 빈 줄과 주석은 끊지 않는다), 그 안에서 **뒤가 앞의 값을 쓰지 않는 짝**을 센다.
 * 처음에는 바로 붙은 두 줄만 봤는데, 그러면 주석 한 덩어리를 사이에 둔 짝이 빠져나간다 —
 * 실제로 크론의 두 정리 작업이 그렇게 빠져 있었다.
 *
 * **흐름을 바꾸는 문장은 묶음을 끊는다.** `if (!user) return …` 이 사이에 있으면 뒤의 조회는
 * 앞의 판단에 매여 있는 것이고(권한을 보기 전에 묻지 않는다), 그것은 묶을 자리가 아니다.
 *
 * **반복문 안은 세어 보고 안 보기로 했다.** `await` 가 든 반복문이 서른일곱인데, 차례인 까닭이
 * 거의 다 같다 — **트랜잭션 안이라서다.** 대화형 트랜잭션은 연결 하나를 쥐고 있어 그 연결이
 * 줄을 세우고, Prisma 는 그 동시 사용을 지원하지 않는다. 나머지는 줄마다 보고가 필요한 일괄
 * 처리(올리기·배송완료), 시한을 보는 배치, 스트림 읽기, 그리고 한두 개를 도는 작은 반복이다.
 * 하나(`images/upload-files`)만 트랜잭션 밖인데 그쪽은 묶으면 sharp 가 동시에 여러 장을 들어
 * 메모리가 는다 — 재 보지 않고 바꿀 자리가 아니라 그 저울을 소스에 적어 두었다.
 *
 * 그래서 규칙은 **밖에서는 묶고, 트랜잭션 안에서는 묶지 않는다** 둘이다(아래 describe 둘).
 *
 * **그 밖에 못 잡는 것.** 함수로 한 겹 감싼 것은 안 본다.
 * 그리고 DB 를 지나가는 의존(판정이 먼저 커밋돼야 요약이 그것을 읽는 것)은 코드만 봐서는 알 수
 * 없다 — 그래서 면제에 까닭을 적는다.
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

interface Waiting {
  readonly line: number;
  readonly indent: string;
  readonly bound: string[];
  readonly rhs: string;
  readonly name: string | null;
}

/** 흐름을 바꾸는 문장 없이 이어진 기다림들 — 빈 줄과 주석은 끊지 않는다 */
function runsOf(code: string): Waiting[][] {
  const lines = code.split('\n');
  const runs: Waiting[][] = [];
  let run: Waiting[] = [];
  const flush = () => {
    if (run.length >= 2) runs.push(run);
    run = [];
  };

  for (const [index, line] of lines.entries()) {
    const m = /^(\s*)const (?:\{([^}]*)\}|(\w+)) = await ([^;]+);\s*$/.exec(line);
    if (m !== null) {
      const bound = (m[2] ? m[2].split(',').map((part) => part.trim().split(':').pop()!.trim()) : [m[3]!]).filter(Boolean);
      // 들여쓰기가 달라지면 다른 블록이다
      if (run.length > 0 && run[0]!.indent !== m[1]) flush();
      run.push({ line: index + 1, indent: m[1]!, bound, rhs: m[4]!, name: awaited(m[4]!) });
      continue;
    }
    if (line.trim() === '') continue;
    flush();
  }
  flush();
  return runs;
}

/** 한 묶음 안에서, 뒤가 앞의 값을 쓰지 않는 I/O 짝 */
function serialPairs(code: string): { line: number; first: string; second: string }[] {
  const out: { line: number; first: string; second: string }[] = [];
  for (const run of runsOf(code)) {
    for (const [i, a] of run.entries()) {
      for (const b of run.slice(i + 1)) {
        if (a.bound.some((name) => new RegExp(`\\b${name}\\b`).test(b.rhs))) continue;
        if (free(a.name) || free(b.name)) continue;
        out.push({ line: a.line, first: a.name ?? '?', second: b.name ?? '?' });
      }
    }
  }
  return out;
}

/** 차례가 필요한 자리와 그 까닭 */
const EXEMPT: Readonly<Record<string, string>> = {
  'app/api/cron/rollup-events/route.ts':
    '**기다리는 사람이 없다.** 새벽에 도는 정리 배치이고 두 걸음은 다른 표를 만진다 — 묶어서 얻는 것은 벽시계 시간 몇 초뿐이다. 반대로 차례로 두면 **어느 걸음이 얼마나 지웠는지**가 분명하다: 앞이 넘어지면 뒤는 아예 돌지 않고, 감사 로그에는 실제로 지운 걸음만 남는다. 묶으면 한쪽이 넘어졌을 때 다른 쪽의 결과가 보고되지 않는다.',
  'lib/review-ai/run.ts':
    '**의존이 DB 를 지나간다.** 요약은 보이는 리뷰로 만들므로 판정이 먼저 커밋돼야 숨긴 글이 요약에 섞이지 않는다 — 값으로는 안 보이는 차례다. 시간 예산도 하나라서, 나란히 돌리면 둘이 그것을 다투고 모델 호출이 한꺼번에 두 배로 나간다.',
};

const serial = FILES.flatMap(({ path, code }) => serialPairs(code).map((hit) => ({ path, ...hit })));

/**
 * 트랜잭션 안에서는 **묶지 않는다.**
 *
 * 밖에서는 서로를 안 보는 두 조회를 묶는 것이 이득이다. **안에서는 반대다** — 대화형 트랜잭션은
 * 연결 하나를 쥐고 있어 어차피 줄을 세우므로 묶어도 빨라지지 않고, Prisma 는 그 동시 사용을
 * 지원하지 않는다. 얻는 것 없이 "트랜잭션이 이미 닫혔다" 류의 오류를 부를 수 있다.
 *
 * 실제로 한 자리가 그랬다(리뷰 사진의 번호 다시 매기기, 최대 다섯 장). 밖의 규칙을 반복문까지
 * 넓히려는 사람이 **정확히 그 모양으로 고치게** 되므로, 반대쪽도 함께 못 박는다.
 */
describe('트랜잭션 안의 기다림', () => {
  /** `$transaction(async (tx) => { … })` 의 몸통과 그 이름 */
  function transactions(code: string): { name: string; body: string; at: number }[] {
    const out: { name: string; body: string; at: number }[] = [];
    for (const m of code.matchAll(/\$transaction\(\s*async\s*\(\s*(\w+)\s*\)\s*=>/g)) {
      const open = code.indexOf('{', m.index + m[0].length - 1);
      if (open === -1) continue;
      let depth = 0;
      for (let i = open; i < code.length; i += 1) {
        if (code[i] === '{') depth += 1;
        else if (code[i] === '}') {
          depth -= 1;
          if (depth === 0) {
            out.push({ name: m[1]!, body: code.slice(open, i + 1), at: m.index });
            break;
          }
        }
      }
    }
    return out;
  }

  it('트랜잭션을 실제로 찾아냈다 — 못 찾으면 아래가 헛돈다', () => {
    const found = FILES.flatMap(({ code }) => transactions(code));
    expect(found.length, '$transaction 을 하나도 못 찾았다').toBeGreaterThan(20);
  });

  it('트랜잭션 안에서 나란히 묻지 않는다', () => {
    const offenders = FILES.flatMap(({ path, code }) =>
      transactions(code).flatMap(({ name, body, at }) =>
        [...body.matchAll(/Promise\.(?:all|allSettled)\(/g)]
          // 그 묶음 안에서 트랜잭션 클라이언트를 만지는가
          .filter((hit) => new RegExp(`\\b${name}\\.`).test(body.slice(hit.index, hit.index + 600)))
          .map(() => `${path}:${code.slice(0, at).split('\n').length} (${name})`),
      ),
    );

    expect(
      offenders,
      `트랜잭션 안에서 나란히 묻는다:\n${offenders.join('\n')}\n` +
        '차례로 바꾼다 — 연결이 하나라서 빨라지지 않고, Prisma 는 그 동시 사용을 지원하지 않는다.',
    ).toEqual([]);
  });
});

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
