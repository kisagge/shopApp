import { describe, it, expect } from 'vitest';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * 못 재는 자리 목록이 낡지 않게 지킨다.
 *
 * **검사가 닿지 않는 자리는 있고, 그것 자체는 흠이 아니다.** jsdom 은 암묵적 폼 제출을
 * 하지 않고, 리액트의 `cache()` 는 요청 범위 밖에서 묶이지 않고, 게이트에는 네이티브
 * 단계가 없다. 흠은 그 사실이 **그때 열어 본 파일의 주석 한 줄에만** 남는 것이다 —
 * 그러면 다음 사람이 같은 자리를 다시 파고, 같은 결론에 다시 도달한다. 이 저장소에서
 * 한 세션에 네 번 그랬다.
 *
 * 그래서 감사 면제 목록(`tooling/audit-allow.json`)과 같은 규칙으로 한곳에 둔다. 이름만
 * 적는 것은 목록으로 되돌아가는 것이라, **왜 못 재는지**와 **대신 어디서 재는지**를 적는다.
 *
 * ── 네 규칙 ─────────────────────────────────────────────
 *
 *   1. 까닭이 없으면 진다 — 대신 재는 자리가 없는 자리는 **무엇을 내주는지**까지 적는다
 *   2. 적어 둔 자리가 옮겨가면 진다 (`tell` 이 그 파일에 더 이상 없다)
 *   3. 대신 재는 자리가 사라지면 진다 — 이 짝이 조용히 썩는 것이 진짜 위험이다
 *   4. 목록을 가리키는 자리와 목록이 어긋나면 진다 (양쪽 모두)
 *
 * 비어 가는 것이 좋은 목록이다. 재는 길이 생기면 그 줄을 지운다.
 */

/** 저장소 뿌리 — apps/web 에서 두 칸 위 */
const ROOT = join(process.cwd(), '..', '..');
const LIST = join(ROOT, 'tooling', 'unmeasurable.json');

/**
 * 코드에서 목록으로 가는 길 — **약속한 문구**로 본다.
 *
 * 처음에는 파일 이름(`unmeasurable.json`)이 보이면 가리키는 것으로 셌다. 그러자 목록을
 * **이야기하는** 파일까지 걸렸다 — 대신 재는 그물이 머리글에서 "저 목록의 그 자리다" 라고
 * 적을 때, 그리고 면제 목록들을 한곳에 모아 세는 그물이 파일 이름을 적을 때. 둘 다 다음
 * 사람에게 필요한 글이라 막을 이유가 없다.
 *
 * 그래서 **자리마다 넣는 그 한 줄**만 가리킴으로 센다. 이름까지 함께 보므로 이전보다 좁고
 * 강하다 — 가리키면서 다른 이름을 적는 것도 걸린다.
 */
const POINTER_LINE = /못 재는 자리다 — tooling\/unmeasurable\.json 의 `([\w-]+)`/g;
/** 한 자리의 가리킴 한 줄 */
const pointerFor = (slug: string) => new RegExp(`못 재는 자리다 — tooling/unmeasurable\\.json 의 \`${slug}\``);

/** 이 파일 자신은 목록을 가리키는 것이 아니라 목록을 읽는다 */
const SELF = 'apps/web/test/unmeasurable.test.ts';

type Measured = { file: string; tell: string };
type Spot = { where: string; tell: string; why: string; instead: Measured[]; accepted?: string };

const raw = JSON.parse(readFileSync(LIST, 'utf8')) as Record<string, Spot | string>;
const spots: [string, Spot][] = Object.entries(raw).filter(
  (entry): entry is [string, Spot] => entry[0] !== '//',
);

const read = (repoPath: string) => readFileSync(join(ROOT, repoPath), 'utf8');
const has = (repoPath: string) => existsSync(join(ROOT, repoPath));
/** 몇 번 나오는가 — 두 번 나오면 어느 자리를 가리키는지 알 수 없다 */
const times = (text: string, tell: string) => text.split(tell).length - 1;

/** 걸어 볼 곳과, 걸으면 끝이 없는 곳 */
const WALK = ['apps', 'packages', 'tooling'];
const SKIP = new Set([
  'node_modules', '.next', '.turbo', 'coverage', 'dist', 'android', 'ios', 'www',
  'playwright-report', 'test-results', 'prisma',
]);
const CODE = /\.(?:ts|tsx|mjs)$/;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return SKIP.has(entry.name) ? [] : walk(full);
    return CODE.test(entry.name) ? [relative(ROOT, full).split(sep).join('/')] : [];
  });
}

describe('못 재는 자리 목록', () => {
  it('목록을 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(spots.length).toBeGreaterThan(5);
    expect(raw['//'], '목록 머리에 이 목록이 무엇인지 적는다').toBeTypeOf('string');
    // 자리마다 파일이 하나씩 — 같은 파일을 두 줄로 적으면 어느 까닭이 사는지 알 수 없다
    expect(new Set(spots.map(([, s]) => s.where)).size).toBe(spots.length);
  });

  it('자리마다 까닭이 적혀 있다 — 대신 재는 데가 없으면 무엇을 내주는지까지', () => {
    for (const [slug, spot] of spots) {
      expect(spot.why.trim(), `${slug} 에 왜 못 재는지가 없다`).not.toBe('');
      expect(spot.tell.trim(), `${slug} 에 그 자리를 찾을 글귀가 없다`).not.toBe('');
      for (const m of spot.instead) {
        expect(m.file.trim(), `${slug} 의 대신 재는 자리에 파일이 없다`).not.toBe('');
        expect(m.tell.trim(), `${slug} 의 대신 재는 자리에 글귀가 없다`).not.toBe('');
      }
      if (spot.instead.length === 0) {
        /*
         * 아무 데서도 안 재는 자리는 있어도 된다. 다만 **무엇을 모르는 채 두는지**를
         * 적어야 한다 — 그것이 없으면 "못 잰다" 가 "안 봐도 된다" 로 읽힌다.
         */
        expect(spot.accepted?.trim() ?? '', `${slug} 는 아무 데서도 안 재는데 내주는 것이 안 적혀 있다`).not.toBe('');
      }
      if (spot.accepted !== undefined) {
        expect(spot.accepted.trim(), `${slug} 의 내주는 것이 빈 글이다`).not.toBe('');
      }
    }
  });

  it('적어 둔 자리가 아직 거기 있다', () => {
    for (const [slug, spot] of spots) {
      expect(has(spot.where), `${slug} 의 자리가 없다: ${spot.where}`).toBe(true);
      /*
       * **글귀로 짚는다.** 줄 번호는 위에 한 줄만 들어가도 어긋나고, 어긋난 것을
       * 아무도 모른다. 글귀가 사라졌으면 그 자리가 옮겨갔거나 바뀐 것이니 까닭을
       * 다시 읽어야 한다 — 그래서 여기서 진다.
       */
      expect(times(read(spot.where), spot.tell), `${slug}: ${spot.where} 에서 글귀를 한 번 못 찾았다`).toBe(1);
    }
  });

  it('대신 재는 자리도 아직 거기 있다 — 이 짝이 조용히 썩는다', () => {
    for (const [slug, spot] of spots) {
      for (const m of spot.instead) {
        expect(has(m.file), `${slug} 가 가리키는 ${m.file} 이 없다`).toBe(true);
        expect(times(read(m.file), m.tell), `${slug}: ${m.file} 에서 글귀를 한 번 못 찾았다`).toBe(1);
      }
    }
  });

  it('코드에서 목록으로 가는 길이 있다', () => {
    for (const [slug, spot] of spots) {
      expect(
        pointerFor(slug).test(read(spot.where)),
        `${spot.where} 가 \`${slug}\` 로 목록을 가리키지 않는다 — 그 파일만 읽는 사람은 목록을 못 찾는다`,
      ).toBe(true);
    }
  });

  it('그 한 줄을 적은 자리는 전부 목록에 있다', () => {
    /** 파일마다, 그 파일이 적은 이름들 */
    const pointing = WALK.flatMap((dir) => walk(join(ROOT, dir)))
      .filter((file) => file !== SELF)
      .map((file) => ({ file, slugs: [...read(file).matchAll(POINTER_LINE)].map((m) => m[1]!) }))
      .filter((hit) => hit.slugs.length > 0);

    const where = new Map(spots.map(([slug, spot]) => [slug, spot.where]));

    // 가리키기만 하고 목록에 없으면, 그 까닭은 아무 데도 없다
    const stray = pointing.flatMap((hit) =>
      hit.slugs
        .filter((slug) => where.get(slug) !== hit.file)
        .map((slug) => `${hit.file} → \`${slug}\` (${where.has(slug) ? '다른 자리의 이름이다' : '목록에 없다'})`),
    );
    expect(stray, `목록을 가리키는데 목록에 없다:\n${stray.join('\n')}`).toEqual([]);
  });

  it('README 가 적은 수와 목록의 수가 같다', () => {
    const hit = /`tooling\/unmeasurable\.json`, 지금 (\d+)자리\)/.exec(read('README.md'));
    expect(hit, 'README 에서 목록을 세는 자리를 못 찾았다').not.toBeNull();
    expect(Number(hit![1]), 'README 의 수가 목록과 다르다').toBe(spots.length);
  });
});
