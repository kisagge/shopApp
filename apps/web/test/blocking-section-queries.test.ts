import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { importedFile, pageFiles, renderedSections } from './support/page-sections';

/**
 * 화면을 막는 조각은 **DB 를 새로 묻지 않는다.**
 *
 * `Suspense` 로 내려보낸 조각은 "이것 없이도 화면이 쓸모 있다" 는 선언이고, 그쪽은 스스로
 * 넘어짐을 막는지 본다(`side-section-coverage`). **이 검사는 반대쪽이다** — 감싸지 않은
 * 조각은 화면의 첫 바이트를 붙잡는다. 거기서 질의가 하나 늘면 목록 화면 전부가 그만큼
 * 늦어지고, 늦어지는 것은 눈에 보이지 않는다(틀린 값이 나오는 종류가 아니다).
 *
 * 세어 보니 막는 자리가 열다섯인데 **열넷은 사전과 로케일만 기다린다** — 메모리에 있는
 * 것들이다. 열다섯째만 질의를 하고, 그것은 피할 수 없는 자리다(아래 면제).
 *
 * 그 성질을 못 박는다. 막는 조각이 새로 DB 를 묻기 시작하면 여기서 진다 — 그때 할 일은
 * 둘 중 하나다: `Suspense` 로 내려보내고 `sideSection` 으로 감싸거나, 피할 수 없는
 * 까닭을 아래에 적는다.
 *
 * **이 그물이 못 잡는 것도 적어 둔다.** 직접 들여온 모듈의 소스만 본다 — 한 겹 더 들어가
 * 전이로 닿는 질의는 못 본다. 그쪽까지 따라가면 사전(`@shop/i18n`)처럼 아무 상관 없는
 * 모듈이 걸려 면제가 목록으로 되돌아간다. 요청마다 한 번만 읽는 묶음(`getViewer`)은
 * 세지 않는다 — 뿌리 레이아웃이 이미 읽었다(`memoized-reads`).
 */
const SRC = join(process.cwd(), 'src');

/** 막는 자리들 — 화면이 Suspense 없이 그리는 async 조각 */
const blocking = renderedSections().filter((r) => !r.streamed);

/** 그 조각이 **불러 쓰는** 들여온 이름들 — 타입만 들여온 것은 뺀다 */
function calledImports(source: string): { name: string }[] {
  const out: { name: string }[] = [];
  for (const m of source.matchAll(/import (type )?\{([^}]+)\} from '[^']+';/g)) {
    if (m[1] !== undefined) continue; // `import type { … }` — 부르는 것이 아니다
    for (const part of m[2]!.split(',')) {
      const raw = part.trim();
      if (raw.startsWith('type ')) continue; // `{ type Foo }` 도 같다
      const [imported, alias] = raw.split(' as ').map((piece) => piece.trim());
      const name = imported!;
      if (name === '') continue;
      /*
       * **부르는 이름은 지역 이름이다.** 처음에는 들여온 이름으로만 찾았다 —
       * `import { getPolicy as read }` 를 하고 `read()` 로 부르면 **그 질의를 못 셌다.**
       * 저장소에 그 모양이 이미 하나 있다(`actionLabel as labelOf`, 라벨이라 지금은 질의가
       * 아니다). 들여온 이름은 그 모듈을 찾는 데 쓰고, 부르는지는 지역 이름으로 본다.
       */
      const local = alias === undefined || alias === '' ? name : alias;
      if (new RegExp(`\\b${local}\\(`).test(source)) out.push({ name });
    }
  }
  return out;
}

/** 요청마다 한 번만 읽는 묶음 — 뿌리 레이아웃이 이미 읽어 둔 것들 */
const MEMOIZED = new Set(['getViewer', 'getLiveUser', 'getNavUser', 'getShippingPolicy']);

/** 막는데도 질의를 하는 자리와, 피할 수 없는 까닭 */
const EXEMPT: Readonly<Record<string, string>> = {
  'components/product-grid.tsx':
    '찜 표시는 **매대가 돌려준 상품 ids 가 있어야** 물을 수 있어서 매대 뒤에 와야 한다 — 미리 물을 수도, 흘려보낼 수도 없다(카드마다 물으면 상품 수만큼 질의가 나간다). 인덱스를 타는 한 번이고, 로그인하지 않은 손님에게는 질의가 아예 없다(viewer 가 null 이면 빈 집합).',
};

/** 그 이름이 온 모듈이 DB 를 만지는가 — 들여온 자리의 수입을 따라간다 */
function touchesDb(fromPath: string, name: string): boolean {
  const target = importedFile(fromPath, readFileSync(fromPath, 'utf8'), name);
  if (target === null) return false;
  return /\bprisma\./.test(readFileSync(target, 'utf8'));
}

/** {막는 자리 → 그 자리가 부르는 질의 이름들} */
const querying = new Map<string, string[]>();
for (const section of blocking) {
  if (section.source === null) continue;
  /*
   * 지역 조각(화면 안에 적은 것)은 수입도 화면 파일에 있다. 그래서 찾는 자리를 그쪽으로
   * 돌린다 — 건너뛰면 화면 안에 적은 조각이 그물 밖으로 빠진다.
   */
  const pagePath = join(SRC, 'app', section.page);
  const from = section.file === null ? pagePath : join(SRC, section.file);
  const where = section.file ?? `app/${section.page}`;

  const names = calledImports(section.source)
    .filter((imported) => !MEMOIZED.has(imported.name))
    .filter((imported) => touchesDb(from, imported.name))
    .map((imported) => imported.name);

  if (names.length > 0) querying.set(where, [...new Set([...(querying.get(where) ?? []), ...names])]);
}

describe('막는 조각', () => {
  /**
   * **그물이 실제로 뜬다 — 지어낸 수입으로 재 본다.**
   *
   * 아래 검사들은 "막는 조각이 질의를 하지 않는다" 를 말한다. 가려내기가 헛돌면 부르는 이름을
   * 하나도 못 찾고, 그러면 **무엇을 넣어도 지나간다.** 저장소에 남은 수로 확인할 수는 없다 —
   * 그 수는 일을 잘할수록 줄어든다. 그래서 아는 모양을 넣어 본다.
   */
  it('섞어 들여온 수입에서 타입만 쓰는 이름은 세지 않고, 별칭으로 부르는 것은 센다', () => {
    const sample = [
      "import { PolicyDoc, savePolicy } from '~/lib/policies/policy';",
      "import { getAdminOrders as listOrders } from '~/lib/queries/admin/orders';",
      "import type { Viewer } from '~/lib/viewer';",
      '',
      'export async function Section({ doc }: { doc: PolicyDoc }) {',
      '  const rows = await listOrders();',
      '  await savePolicy(doc);',
      '  return rows.length;',
      '}',
    ].join('\n');

    const names = calledImports(sample).map((c) => c.name).sort();

    // PolicyDoc 은 타입 자리에만 있고, Viewer 는 `import type` 이다
    expect(names, '가려내기가 헛돈다 — 이 검사는 아무것도 막지 못한다').toEqual(['getAdminOrders', 'savePolicy']);
  });

  it('막는 자리를 실제로 찾아냈다 — 못 찾으면 아래가 전부 헛돈다', () => {
    expect(pageFiles().length).toBeGreaterThan(20);
    expect(blocking.length).toBeGreaterThan(10);
    // 흘려보낸 것도 함께 찾혀야 한다 — 한쪽만 찾으면 한 겹 따라가기가 깨진 것이다
    expect(renderedSections().filter((r) => r.streamed).length).toBeGreaterThan(3);
    expect(blocking.filter((r) => r.source === null)).toEqual([]);
  });

  it('DB 를 묻는 막는 조각은 까닭이 적혀 있다', () => {
    const naked = [...querying.keys()].filter((file) => !(file in EXEMPT));
    expect(
      naked,
      `막는 조각이 DB 를 묻는다:\n${naked.map((f) => `${f} → ${querying.get(f)!.join(', ')}`).join('\n')}\n` +
        'Suspense 로 내려보내고 sideSection 으로 감싸거나, 피할 수 없는 까닭을 EXEMPT 에 적는다.',
    ).toEqual([]);
  });

  it('적어 둔 면제가 낡지 않았다', () => {
    for (const [file, why] of Object.entries(EXEMPT)) {
      expect(why.trim(), `${file} 에 까닭이 없다`).not.toBe('');
      // 흘려보내게 바뀌었으면, 또는 질의를 그만뒀으면 이 줄은 지운다
      expect(
        querying.has(file),
        `${file} 는 이제 막으면서 DB 를 묻지 않는다 — 이 줄을 지운다`,
      ).toBe(true);
    }
  });
});
