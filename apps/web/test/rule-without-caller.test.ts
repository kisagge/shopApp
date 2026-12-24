import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * **부르는 곳이 없는 규칙은 지켜지는 규칙이 아니다 — 적어 둔 바람이다.**
 *
 * 코어에 `hasValidWindow` 가 있었다. 규칙도, 까닭도, 할 일까지 적혀 있었다 — *"기간이 뒤집혀
 * 있으면 아무 때도 노출되지 않는다, **저장 전에 막아야 한다**"*. 그런데 **부르는 곳이 자기
 * 검사뿐이었다.** 그래서 배너와 기획전은 끝 시각만 보내는 부분 수정으로 창을 뒤집을 수 있었고,
 * 뒤집힌 배너는 오류 없이 조용히 사라졌다. 그 글이 고장을 정확히 예고하고 있었는데도.
 *
 * 그 자리를 사람이 다시 찾을 이유가 없다. **덩어리(객체)를 받는 판정 함수**가 코어 안팎 어디에서도
 * 안 불리면 여기서 걸린다 — 꽂거나, 지우거나, 왜 안 부르는지 적는다.
 *
 * **타입 가드는 보지 않는다.** `isBannerTone(value: string)` 처럼 글자 하나를 좁히는 것들은
 * 계약(zod)이 같은 일을 하는 자리라, 안 불리는 것이 흔하고 또 뜻이 다르다. 여기서 세는 것은
 * **상태를 보고 판정하는 규칙**이다.
 */

const CORE = join(process.cwd(), '..', '..', 'packages', 'core', 'src');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : (file.endsWith('.ts') ? [file] : []);
  });
}

/** `export function 이름(인자: { … })` — 첫 인자가 덩어리인 것만 */
const RULE = /^export function (\w+)\(\s*\w+:\s*\{/gm;

/**
 * **면제는 까닭과 함께.** 부를 수 없는 자리가 있다 — 판정을 SQL 이 하는 곳, 규칙 자신을 증명하는
 * 파생값. 그 밖에는 꽂거나 지운다.
 */
const EXEMPT: Readonly<Record<string, string>> = {
  isPublishedPost:
    '게시 여부는 **질의가 SQL 로 거른다**(publishedAt: { not: null }). 목록을 통째로 받아 와 JS 로 거를 수는 없다 — 쪽나누기가 깨진다. 규칙은 그 짝을 글로 적어 두는 자리이고, 둘이 같은지는 질의 검사가 본다.',
};

const FILES = walk(CORE).filter((f) => !f.endsWith('index.ts'));

/** 코어 밖에서 부르는 곳까지 센다 — 검사(test/)는 세지 않는다 */
function callersOf(name: string, defined: string): number {
  const pattern = new RegExp(`\\b${name}\\b`);
  const roots = [
    join(process.cwd(), 'src'),
    CORE,
    join(process.cwd(), '..', '..', 'packages', 'contract', 'src'),
    join(process.cwd(), '..', '..', 'packages', 'auth', 'src'),
    join(process.cwd(), '..', '..', 'packages', 'db', 'src'),
    join(process.cwd(), '..', '..', 'packages', 'ui', 'src'),
  ];
  let count = 0;
  for (const root of roots) {
    for (const file of walkAny(root)) {
      if (file.includes('/generated/')) continue;
      const source = withoutImports(readFileSync(file, 'utf8'));
      const hits = source.split('\n').filter((line) => pattern.test(line)).length;
      count += file === defined ? Math.max(0, hits - 1) : hits;
    }
  }
  return count;
}

/**
 * **들여오기는 부르는 것이 아니다.**
 *
 * 처음에는 이름이 보이는 줄을 다 셌더니, 호출을 지우고 `import` 만 남긴 돌연변이가 **살아남았다**
 * — 그물이 들여오기를 호출로 세고 있었다. 린트가 안 쓰는 들여오기를 잡아 주기는 하지만, 그물이
 * 그걸 믿고 헛돌면 안 된다.
 */
function withoutImports(source: string): string {
  return source.replace(/^import[\s\S]*?from\s*'[^']*';/gm, '');
}

function walkAny(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) return walkAny(file);
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

describe('규칙은 부르는 곳이 있어야 한다', () => {
  const rules = FILES.flatMap((file) => {
    const source = readFileSync(file, 'utf8');
    return [...source.matchAll(RULE)].map((m) => ({ name: m[1]!, file }));
  });

  it('훑기가 비지 않았다 — 0 은 "없다" 가 아니라 "못 봤다" 일 수 있다', () => {
    expect(FILES.length, '코어를 못 읽었다').toBeGreaterThan(50);
    expect(rules.length, '덩어리를 받는 규칙을 하나도 못 찾았다').toBeGreaterThan(30);
  });

  it('아무도 안 부르는 규칙이 없다', () => {
    const lonely = rules
      .filter(({ name }) => EXEMPT[name] === undefined)
      .filter(({ name, file }) => callersOf(name, file) === 0)
      .map(({ name, file }) => `${name} (${file.split('/').pop()})`);

    expect(
      lonely,
      '이 규칙들은 **검사에서만** 불린다. 규칙이 있고 검사까지 있는데 아무도 안 부르면,\n' +
        '그것은 지켜지는 규칙이 아니라 적어 둔 바람이다 — 꽂거나, 지우거나,\n' +
        '왜 부를 수 없는지 EXEMPT 에 적는다:\n' +
        lonely.join('\n'),
    ).toEqual([]);
  });
});
