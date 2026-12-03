import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * `Suspense` 로 내려보낸 조각은 스스로 넘어짐을 막는다.
 *
 * **`Suspense` 로 감싼다는 것은 "이것 없이도 화면이 쓸모 있다" 는 선언이다** — 먼저 그리고
 * 나중에 채우려고 그렇게 둔다. 그런데 그 조각이 던지면 오류는 가장 가까운 경계까지 올라가고,
 * 가장 가까운 것은 구역 경계(`(shop)/error.tsx`)다. 그래서 리뷰 조회 하나가 실패하면 **이미
 * 그려 보낸 상품 본문까지** "문제가 생겼습니다" 로 바뀐다. 선언과 실제가 어긋나 있었다.
 *
 * 그 선언을 지키는 자리는 `sideSection` 하나다(side-section.tsx). 여기서는 **감싸 보낸 조각이
 * 전부 그 길을 지나는지**만 본다 — 조각이 늘어나는 것은 쉽고, 그때 감싸는 것을 잊는 것도 쉽다.
 *
 * 면제는 두지 않았다. 둘 이유가 생기면 까닭과 함께 적는다.
 */
const APP = join(process.cwd(), 'src', 'app');

function pages(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return pages(full);
    return entry.name === 'page.tsx' ? [full] : [];
  });
}

/** `<Suspense …>…</Suspense>` 한 덩어리씩 */
const blocks = (source: string) => [...source.matchAll(/<Suspense\b[^>]*>([\s\S]*?)<\/Suspense>/g)].map((m) => m[1]!);

/** 그 안에서 처음 그리는 조각의 이름 */
const firstComponent = (inner: string) => /<([A-Z]\w+)/.exec(inner)?.[1] ?? null;

/** 같은 파일 안의 `async function X` 몸통 — 중괄호 짝을 맞춰 자른다 */
function localBody(source: string, name: string): string | null {
  const head = new RegExp(`async function ${name}\\b`).exec(source);
  if (!head) return null;
  const open = source.indexOf('{', head.index);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    else if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return source.slice(open, i + 1);
    }
  }
  return null;
}

/** 수입해 온 조각이면 그 파일을 읽는다 */
function importedSource(pagePath: string, source: string, name: string): string | null {
  for (const m of source.matchAll(/import \{([^}]+)\} from '([^']+)';/g)) {
    const named = m[1]!.split(',').map((part) => part.trim().split(' as ')[0]!.trim());
    if (!named.includes(name)) continue;
    const spec = m[2]!;
    const base = spec.startsWith('~/')
      ? join(process.cwd(), 'src', spec.slice(2))
      : spec.startsWith('.')
        ? join(dirname(pagePath), spec)
        : null;
    if (base === null) continue;
    for (const candidate of [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx')]) {
      if (existsSync(candidate)) return readFileSync(candidate, 'utf8');
    }
  }
  return null;
}

/** 감싸 보낸 조각마다 {어느 화면, 조각 이름, 그 조각의 소스} */
const streamed = pages(APP).flatMap((page) => {
  const source = readFileSync(page, 'utf8');
  return blocks(source).flatMap((inner) => {
    const name = firstComponent(inner);
    if (name === null) return [];
    return [{
      page: page.slice(APP.length + 1),
      name,
      source: localBody(source, name) ?? importedSource(page, source, name),
    }];
  });
});

describe('흘려보낸 조각', () => {
  it('감싸 보낸 조각을 실제로 찾아냈다 — 못 찾으면 아래가 헛돈다', () => {
    expect(streamed.length).toBeGreaterThan(5);
    // 조각의 소스를 못 읽었으면 아래 단정이 조용히 통과한다
    expect(streamed.filter((s) => s.source === null).map((s) => `${s.page}:${s.name}`)).toEqual([]);
  });

  it('전부 스스로 넘어짐을 막는다', () => {
    const naked = streamed
      .filter((s) => !(s.source ?? '').includes('sideSection('))
      .map((s) => `${s.page} 의 <${s.name}>`);

    expect(
      naked,
      `Suspense 로 내려보냈는데 스스로 막지 않는다:\n${naked.join('\n')}\n` +
        'sideSection(이름, async () => …) 으로 감싼다 — 넘어지면 그 자리에만 남기고 본문은 지킨다.',
    ).toEqual([]);
  });
});
