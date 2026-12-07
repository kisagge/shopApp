import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

/**
 * 화면이 그리는 조각들 — **흘려보낸 것과 막는 것**.
 *
 * 두 그물이 같은 질문의 양쪽을 본다. `side-section-coverage` 는 `Suspense` 로 내려보낸
 * 조각이 스스로 넘어짐을 막는지 보고, `blocking-section-queries` 는 막는 조각이 DB 를 새로
 * 묻지 않는지 본다. 둘 다 "화면이 그리는 async 조각" 을 찾아야 하고, 그 기계를 두 번
 * 적으면 한쪽이 먼저 낡는다.
 *
 * **한 겹을 따라가는 것이 요점이다.** 화면은 조각을 곧바로 감싸기도 하지만
 * (`<Suspense><ProductReviews/></Suspense>`), 자기 파일 안의 지역 조각을 감싸고 그 안에서
 * 조각을 그리기도 한다(`<Suspense><Collections/></Suspense>` 안의 `<CollectionStrip/>`).
 * 한 겹을 안 따라가면 **흘려보낸 것을 막는 것으로 센다** — 처음에 그렇게 세어 틀렸다.
 */
const SRC = join(process.cwd(), 'src');

function tsxUnder(dir: string, keep: (name: string) => boolean): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return tsxUnder(full, keep);
    return keep(entry.name) ? [full] : [];
  });
}

/** 화면 파일들 */
export const pageFiles = (): string[] => tsxUnder(join(SRC, 'app'), (name) => name === 'page.tsx');

/** `<Suspense …>…</Suspense>` 한 덩어리씩 */
export const suspenseBlocks = (source: string): string[] =>
  [...source.matchAll(/<Suspense\b[^>]*>([\s\S]*?)<\/Suspense>/g)].map((m) => m[1]!);

/** 같은 파일 안의 `async function X` 몸통 — 중괄호 짝을 맞춰 자른다 */
export function localBody(source: string, name: string): string | null {
  const head = new RegExp(`async function ${name}\\b`).exec(source);
  if (head === null) return null;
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

/** 그 화면이 이름으로 들여온 조각의 파일 */
export function importedFile(pagePath: string, source: string, name: string): string | null {
  for (const m of source.matchAll(/import (?:type )?\{([^}]+)\} from '([^']+)';/g)) {
    const named = m[1]!.split(',').map((part) => part.trim().split(' as ')[0]!.trim());
    if (!named.includes(name)) continue;
    const spec = m[2]!;
    const base = spec.startsWith('~/')
      ? join(SRC, spec.slice(2))
      : spec.startsWith('.')
        ? join(dirname(pagePath), spec)
        : null;
    if (base === null) continue;
    for (const candidate of [`${base}.tsx`, `${base}.ts`, join(base, 'index.tsx')]) {
      if (existsSync(candidate)) return candidate;
    }
  }
  return null;
}

export interface Rendered {
  /** `src/app` 기준 화면 경로 */
  readonly page: string;
  readonly name: string;
  /** `Suspense` 뒤에 있는가 — 지역 조각을 한 겹 따라간 결과다 */
  readonly streamed: boolean;
  /**
   * 어떻게 감싸였는가.
   *
   * **`direct` 만 자기 자신이 막아야 한다.** 화면이 Suspense 에 직접 넘긴 조각이 그것이고,
   * 그 조각이 던지면 아무도 안 받는다. `through-local` 은 감싸는 지역 조각이 이미 막고 있으니
   * (`<Suspense><Collections/></Suspense>` 안의 `<CollectionStrip/>`) 안쪽까지 요구하면
   * 같은 것을 두 번 감싸게 된다.
   */
  readonly wrapped: 'direct' | 'through-local' | null;
  /** 그 조각의 파일(`src` 기준). 화면 안에 적힌 지역 조각이면 null */
  readonly file: string | null;
  /** 그 조각의 소스(지역 조각이면 그 몸통) */
  readonly source: string | null;
}

/** 이름이 그 화면에서 Suspense 뒤에 있는가, 그리고 어떻게 — 지역 조각을 한 겹 따라간다 */
function wrappingOf(source: string, name: string): 'direct' | 'through-local' | null {
  const blocks = suspenseBlocks(source);
  if (blocks.some((inner) => inner.includes(`<${name}`))) return 'direct';

  // 감싼 것이 이 파일의 지역 조각이고, 그 안에서 이 이름을 그릴 수도 있다
  const wrappers = blocks.flatMap((inner) => [...inner.matchAll(/<([A-Z]\w+)/g)].map((m) => m[1]!));
  const through = wrappers.some((local) => localBody(source, local)?.includes(`<${name}`) === true);
  return through ? 'through-local' : null;
}

/**
 * 화면들이 그리는 **async 조각**의 목록.
 *
 * **화면에서 출발한다.** 조각 쪽에서 출발해 "이 이름이 화면에 적혀 있나" 로 세면, 화면이
 * 들여오는 경로가 깨져도 같은 이름의 파일을 찾아 **읽은 것처럼 센다** — 돌연변이로 경로를
 * 바꿔 보고 알았다(아무도 안 졌다). 그래서 화면이 그리는 이름마다 **그 화면의 수입을 따라**
 * 파일을 찾고, 못 찾으면 소스를 null 로 둔다(부르는 쪽이 그것을 진다).
 *
 * 지역 조각(`async function` 을 화면 안에 적은 것)은 그 몸통이 소스다.
 */
export function renderedSections(): Rendered[] {
  return pageFiles().flatMap((page) => {
    const source = readFileSync(page, 'utf8');
    const rel = page.slice(join(SRC, 'app').length + 1);

    /** 저장소 안에서 들여온 이름들 — `@shop/ui` 같은 바깥 것은 이 질문의 대상이 아니다 */
    const fromRepo = new Set<string>();
    for (const m of source.matchAll(/import (type )?\{([^}]+)\} from '(~\/[^']+|\.[^']+)';/g)) {
      if (m[1] !== undefined) continue;
      for (const part of m[2]!.split(',')) fromRepo.add(part.trim().split(' as ')[0]!.trim());
    }

    const rendered = [...new Set([...source.matchAll(/<([A-Z]\w+)/g)].map((m) => m[1]!))];

    return rendered.flatMap((name): Rendered[] => {
      const wrapped = wrappingOf(source, name);
      const common = { page: rel, name, streamed: wrapped !== null, wrapped };

      const local = localBody(source, name);
      if (local !== null) return [{ ...common, file: null, source: local }];

      if (!fromRepo.has(name)) return [];
      const file = importedFile(page, source, name);
      // 들여왔는데 못 찾았다 — 찾은 척 넘어가지 않고 소스를 비워 올린다
      if (file === null) return [{ ...common, file: null, source: null }];

      const code = readFileSync(file, 'utf8');
      if (!new RegExp(`export async function ${name}\\b`).test(code)) return [];
      return [{ ...common, file: file.slice(SRC.length + 1), source: code }];
    });
  });
}
