import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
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

/** 짝이 맞는 괄호까지 */
function matchedFrom(text: string, at: number, open: string, close: string): string {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return text.slice(at, i + 1);
    }
  }
  return '';
}

/** `~/` 와 상대 경로만 — 바깥 꾸러미는 이 질문의 대상이 아니다 */
function resolveImport(from: string, spec: string): string | null {
  const base = spec.startsWith('~/')
    ? join(SRC, spec.slice(2))
    : spec.startsWith('.')
      ? join(dirname(from), spec)
      : null;
  if (base === null) return null;
  for (const candidate of [`${base}.ts`, `${base}.tsx`, join(base, 'index.ts')]) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'generated' ? [] : walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const FILES = walk(SRC).map((file) => ({
  file,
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

/**
 * 한 묶음 안에서, 뒤가 앞의 값을 쓰지 않는 I/O 짝.
 *
 * **쓰기가 끼면 묶자고 하지 않는다.** 아래 "묶지 않는다" 규칙과 정면으로 어긋나기 때문이다 —
 * 쓰기를 나란히 돌리면 같은 행을 두 번 고치거나, 반쯤 적힌 채로 넘어진다(되돌릴 트랜잭션이
 * 없다). 쓰기의 기본은 차례이고, 묶는 쪽이 까닭을 적을 자리다.
 */
function serialPairs(file: string, code: string): { line: number; first: string; second: string }[] {
  const out: { line: number; first: string; second: string }[] = [];
  for (const run of runsOf(code)) {
    for (const [i, a] of run.entries()) {
      for (const b of run.slice(i + 1)) {
        if (a.bound.some((name) => new RegExp(`\\b${name}\\b`).test(b.rhs))) continue;
        if (free(a.name) || free(b.name)) continue;
        if (a.name !== null && writesTable(file, code, a.name)) continue;
        if (b.name !== null && writesTable(file, code, b.name)) continue;
        out.push({ line: a.line, first: a.name ?? '?', second: b.name ?? '?' });
      }
    }
  }
  return out;
}

/** `prisma`·`tx` 로 표를 고치는 호출 */
const WRITE = /\b(?:prisma|tx)\.\w+\.(?:create|createMany|update|updateMany|upsert|delete|deleteMany)\b/;

const SKIP_CALL = new Set(['map', 'filter', 'then', 'catch', 'all', 'allSettled', 'push', 'slice', 'join']);

/**
 * 선언 자리에서 **인자 목록을 지나** 몸통을 떼어 온다.
 *
 * **인자의 중괄호를 몸통으로 읽으면 안 된다.** 처음에 그랬다 — `function f(opts: { … })` 의
 * 첫 `{` 를 몸통으로 잡아서 1239자짜리 함수가 62자로 보였고, 그 안에 쓰기가 없으니 **"쓰기를
 * 나란히 돌리는 자리 0" 이 거짓으로 초록**이었다. 여는 괄호를 짝 맞춰 지난 뒤의 `{` 가 몸통이다.
 */
function bodyAfterParams(code: string, from: number): string {
  const open = code.indexOf('(', from);
  if (open === -1) return '';
  const params = matchedFrom(code, open, '(', ')');
  if (params === '') return '';
  const brace = code.indexOf('{', open + params.length);
  return brace === -1 ? '' : matchedFrom(code, brace, '{', '}');
}

/** 그 이름의 함수 몸통 — 같은 파일에서 찾고, 없으면 수입을 두 겹까지 따라간다 */
function bodyOfCall(file: string, code: string, name: string, depth = 0): string {
  if (depth > 2) return '';
  const fn = new RegExp(`(?:export )?(?:async )?function ${name}\\b`).exec(code);
  if (fn !== null) return bodyAfterParams(code, fn.index);
  const arrow = new RegExp(`(?:export )?const ${name}\\s*=`).exec(code);
  if (arrow !== null) return bodyAfterParams(code, arrow.index);
  for (const im of code.matchAll(/import \{([^}]+)\} from '([^']+)';/g)) {
    const named = im[1]!.split(',').map((part) => part.trim().replace(/^type /, '').split(' as ')[0]!.trim());
    if (!named.includes(name)) continue;
    const target = resolveImport(file, im[2]!);
    if (target !== null) return bodyOfCall(target, withoutComments(readFileSync(target, 'utf8')), name, depth + 1);
  }
  return '';
}

/** 그 호출이 표를 고치는가 — 두 겹까지 따라가 본다 */
function writesTable(file: string, code: string, name: string): boolean {
  const body = bodyOfCall(file, code, name);
  return body !== '' && WRITE.test(body);
}

/**
 * 차례가 필요한 자리와 그 까닭.
 *
 * **지금은 비어 있다.** 어제는 둘이 있었는데(크론의 정리 둘, 리뷰 AI 의 판정→요약) 쓰기 짝이
 * 규칙에서 빠지면서 둘 다 필요 없어졌다 — 둘 다 표를 고치는 일이다. 그 자리의 까닭(의존이 DB 를
 * 지나간다, 걸음마다 얼마나 지웠는지가 분명해야 한다)은 **소스 주석에 남아 있다.**
 */
const EXEMPT: Readonly<Record<string, string>> = {};

const serial = FILES.flatMap(({ file, path, code }) => serialPairs(file, code).map((hit) => ({ path, ...hit })));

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

/**
 * 쓰기는 **묶지 않는다.**
 *
 * 읽기는 묶는 것이 이득이지만 쓰기는 반대다. 나란히 돌리면 **같은 행을 두 번 고치거나**(나중에
 * 쓴 쪽이 이긴다), 하나가 넘어졌을 때 **반쯤 적힌 채로** 남는다 — 밖에서는 되돌릴 트랜잭션이
 * 없다. 여러 줄을 한꺼번에 고쳐야 하면 `createMany`·`updateMany` 나 트랜잭션이 그 자리다.
 *
 * 세어 보니 **지금 그런 자리가 하나도 없다**(`Promise.all` 132자리, 호출 몸통 249개를 두 겹까지
 * 따라가 봤다). 그래서 면제도 비어 있다 — 둘 이유가 생기면 까닭과 함께 적는다.
 */
describe('나란히 돌리는 쓰기', () => {
  /** `Promise.all(…)`·`Promise.allSettled(…)` 한 덩어리씩 */
  const batches = (code: string) =>
    [...code.matchAll(/Promise\.(?:all|allSettled)\(/g)].map((m) => ({
      at: m.index,
      body: matchedFrom(code, m.index + m[0].length - 1, '(', ')'),
    }));

  it('묶음을 실제로 찾아냈고, 부르는 함수의 몸통도 읽었다', () => {
    const sites = FILES.flatMap(({ code }) => batches(code));
    expect(sites.length, 'Promise.all 을 하나도 못 찾았다').toBeGreaterThan(50);

    /*
     * **읽은 것이 없으면 아래 초록은 아무 뜻이 없다.** 처음에 한 번 그랬다 — 정규식이 깨져서
     * 몸통을 하나도 못 읽은 채 "쓰기 0" 이라고 셌다. 그래서 읽은 수를 함께 못 박는다.
     */
    let read = 0;
    for (const { file, code } of FILES) {
      for (const { body } of batches(code)) {
        for (const call of new Set([...body.matchAll(/\b([a-z]\w{2,})\s*\(/g)].map((m) => m[1]!))) {
          if (SKIP_CALL.has(call)) continue;
          if (bodyOfCall(file, code, call) !== '') read += 1;
        }
      }
    }
    expect(read, '부르는 함수의 몸통을 하나도 못 읽었다').toBeGreaterThan(100);
  });

  it('쓰기를 가려낸다 — 아는 쓰기와 아는 읽기로 재 본다', () => {
    expect(WRITE.test('await tx.order.update({ where: { id } })'), '쓰기를 못 알아본다').toBe(true);
    expect(WRITE.test('await prisma.order.findFirst({ where: { id } })'), '읽기를 쓰기로 센다').toBe(false);

    /*
     * **수입을 따라가 몸통을 읽는지**를 저장소의 두 호출로 재 본다. 하나는 지우는 일이고
     * 하나는 읽는 일이다 — 인자를 몸통으로 읽던 때는 둘 다 "쓰기 아님" 으로 나왔다.
     */
    const cron = FILES.find((f) => f.path === 'app/api/cron/rollup-events/route.ts')!;
    expect(writesTable(cron.file, cron.code, 'pruneOldNotifications'), '지우는 일을 못 알아본다').toBe(true);
    const duplicate = FILES.find((f) => f.path === 'lib/admin/duplicate-product.ts')!;
    expect(writesTable(duplicate.file, duplicate.code, 'firstFreeSlug'), '읽는 일을 쓰기로 센다').toBe(false);
  });

  it('쓰기를 나란히 돌리는 자리가 없다', () => {
    const offenders = FILES.flatMap(({ file, path, code }) =>
      batches(code)
        .filter(({ body }) => {
          if (new RegExp(WRITE.source).test(body)) return true;
          const called = new Set([...body.matchAll(/\b([a-z]\w{2,})\s*\(/g)].map((m) => m[1]!));
          return [...called].some((call) => !SKIP_CALL.has(call) && writesTable(file, code, call));
        })
        .map(({ at }) => `${path}:${code.slice(0, at).split('\n').length}`),
    );

    expect(
      offenders,
      `쓰기를 나란히 돌린다:\n${offenders.join('\n')}\n` +
        '차례로 두거나, 여러 줄이면 createMany·updateMany 나 트랜잭션을 쓴다 — 밖에서는 되돌릴 자리가 없다.',
    ).toEqual([]);
  });
});

describe('차례로 쌓은 기다림', () => {
  it('세는 장치가 멀쩡하다 — 지어낸 줄로 재 본다', () => {
    expect(FILES.length).toBeGreaterThan(300);
    expect(cached.size, 'cache( 로 묶은 이름을 하나도 못 찾았다').toBeGreaterThan(4);
    expect([...cached].sort()).toContain('getT');

    /*
     * **저장소를 가리키지 않고 장치를 잰다.** 처음에는 "리뷰 AI 의 그 자리가 잡혀야 한다" 로
     * 못 박았는데, 그 짝이 쓰기로 분류되면서(규칙에서 빠진다) 그 단정이 낡았다 — 장치가 멀쩡해도
     * 지는 단정이다. 지어낸 줄로 재면 저장소가 변해도 뜻이 그대로다.
     */
    const anyFile = FILES[0]!.file;
    expect(serialPairs(anyFile, 'const a = await loadOne();\nconst b = await loadTwo();'), '서로를 안 보는 짝을 못 잡는다').toHaveLength(1);
    expect(serialPairs(anyFile, 'const a = await loadOne();\nconst b = await loadTwo(a);'), '앞의 값을 쓰는데도 센다').toHaveLength(0);
    expect(
      serialPairs(anyFile, 'const a = await loadOne();\nif (!a) return null;\nconst b = await loadTwo();'),
      '흐름을 바꾸는 문장이 끼었는데도 센다',
    ).toHaveLength(0);
    expect(serialPairs(anyFile, 'const t = await getT();\nconst b = await loadTwo();'), '값 없는 기다림을 센다').toHaveLength(0);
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
