import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { matchedFrom } from './support/source-text';

/**
 * **그물이 없는 자리를 보고 있으면 아무 말도 하지 않는다.**
 *
 * 결제 스위치가 설정 파일에 적혀 들어가는지 보는 검사가 넷을 훑는데, 그중 둘이 없는 경로였다 —
 * `.env.example` 은 **뿌리**에 있는데 묶음 안으로 적었고, `vercel.json` 은 **묶음 안**에 있는데
 * 뿌리로 적었다. `.filter(existsSync)` 가 둘을 조용히 떨어뜨렸고, 남은 둘이 있으니
 * `length > 0` 도 통과했다. `apps/web/.env.example` 은 **한 번도 없었다** — 즉 적힌 날부터
 * 사람이 복사하는 바로 그 파일을 아무도 안 봤다.
 *
 * 그래서 검사가 **글자로 적어 둔 경로**는 전부 있어야 한다. 옮겼으면 거기서 지고, 고치면 된다.
 *
 * **못 잡는 것도 적어 둔다.** 변수로 만든 경로(`join(dir, name)` 처럼 값이 도는 것)는 여기서
 * 못 본다. 그 자리는 "찾아낸 수" 를 함께 못 박는 쪽으로 지킨다(그물마다 그렇게 하고 있다).
 */

const TESTS = join(process.cwd(), 'test');
const WEB = process.cwd();

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : (/\.tsx?$/.test(entry.name) ? [file] : []);
  });
}

/**
 * `join(` 한 덩어리씩 — **괄호를 짝 맞춰** 뽑는다.
 *
 * 처음에 `join\(([^)]*)\)` 로 적었더니 `join(process.cwd(), '..', '..')` 가 `process.cwd(` 에서
 * 끊겼다. 그래서 **만들어 둔 뿌리를 하나도 못 따라갔고**(푼 경로 0), 정작 이 그물이 찾아낸 두
 * 자리가 그 모양이었다. 짝 맞추기는 공유 자리가 한다.
 */
function joinCalls(code: string): { at: number; inside: string }[] {
  return [...code.matchAll(/\bjoin\(/g)].flatMap((m) => {
    const span = matchedFrom(code, m.index + m[0].length - 1, '(', ')');
    return span === '' ? [] : [{ at: m.index, inside: span.slice(1, -1) }];
  });
}

/** 인자를 쉼표로 가른다 — 괄호 안의 쉼표는 가르지 않는다 */
function splitArgs(inside: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = '';
  for (const char of inside) {
    if (char === '(') depth += 1;
    else if (char === ')') depth -= 1;
    if (char === ',' && depth === 0) {
      out.push(current.trim());
      current = '';
      continue;
    }
    current += char;
  }
  if (current.trim() !== '') out.push(current.trim());
  return out;
}

/** 글자 인자만 — 하나라도 변수면 null */
function literalParts(args: string[]): string[] | null {
  const out: string[] = [];
  for (const arg of args) {
    const literal = /^'([^']*)'$/.exec(arg);
    if (literal === null) return null;
    out.push(literal[1]!);
  }
  return out;
}

/** 그 파일이 `const X = join(process.cwd(), …)` 로 만든 이름들 */
function bases(code: string): Map<string, string> {
  const found = new Map<string, string>();
  const decls = joinCalls(code).flatMap(({ at, inside }) => {
    const head = /const (\w+) = $/.exec(code.slice(Math.max(0, at - 60), at));
    return head === null ? [] : [{ name: head[1]!, args: splitArgs(inside) }];
  });

  // 뿌리가 뿌리를 쓰기도 한다 — 몇 번 돌려 따라간다
  for (let round = 0; round < 3; round += 1) {
    for (const { name, args } of decls) {
      if (found.has(name)) continue;
      const [first, ...rest] = args;
      const parts = literalParts(rest);
      if (parts === null) continue;
      if (first === 'process.cwd()') found.set(name, resolve(WEB, ...parts));
      else {
        const from = first === undefined ? undefined : found.get(first);
        if (from !== undefined) found.set(name, resolve(from, ...parts));
      }
    }
  }
  return found;
}

describe('그물이 보는 자리', () => {
  const files = walk(TESTS);

  it('검사 파일을 실제로 읽었다', () => {
    expect(files.length, '검사 파일을 못 읽었다').toBeGreaterThan(100);
  });

  it('글자로 적어 둔 경로는 모두 있다', () => {
    const offenders: string[] = [];
    let resolved = 0;
    let viaBase = 0;

    for (const file of files) {
      const code = readFileSync(file, 'utf8');
      const known = bases(code);

      for (const { at, inside } of joinCalls(code)) {
        const args = splitArgs(inside);
        const [first, ...rest] = args;
        const base = first === 'process.cwd()' ? WEB : (first === undefined ? undefined : known.get(first));
        if (base === undefined) continue;
        const parts = literalParts(rest);

        if (parts === null || parts.length === 0) continue;
        const path = resolve(base, ...parts);
        resolved += 1;
        if (base !== WEB) viaBase += 1;
        if (!existsSync(path)) {
          offenders.push(`${relative(TESTS, file)}:${code.slice(0, at).split('\n').length} → ${relative(WEB, path)}`);
        }
      }
    }

    /*
     * **푼 자리가 없으면 위의 초록은 아무 뜻이 없다.** 이 세션에 거짓 0 을 세 번 봤다 — 전부
     * "읽은 것이 없는데 어긴 것도 없다" 였다. 그래서 푼 수를 함께 못 박는다.
     */
    expect(resolved, '경로를 하나도 못 풀었다 — 그물이 헛돈다').toBeGreaterThan(25);
    /*
     * **만들어 둔 뿌리도 따라간다.** 이번에 찾은 두 자리가 바로 그 모양이었다 —
     * `const root = join(process.cwd(), '..', '..')` 를 만들고 `join(root, …)` 로 쓴다.
     * 그 한 겹을 안 따라가면 정작 이 그물이 찾아낸 자리를 못 본다.
     */
    expect(viaBase, '만들어 둔 뿌리에서 푼 경로가 없다').toBeGreaterThan(3);
    console.log(`[net-roots] 푼 경로 ${resolved} · 그중 만든 뿌리에서 ${viaBase}`);

    expect(
      offenders,
      `없는 자리를 보고 있다:\n${offenders.join('\n')}\n` +
        '그물이 없는 자리를 보면 아무 말도 하지 않는다 — 옮겼으면 경로를 고친다.',
    ).toEqual([]);
  });
});
