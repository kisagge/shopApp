import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 살아남아야 하는 돌연변이 목록이 낡지 않게 지킨다.
 *
 * **닿지 않는 줄은 지워도 되는 줄처럼 보인다.** 커버리지는 "안 돈 줄" 로, 돌연변이는
 * "살아남았다" 로 가리킨다 — 둘 다 "검사가 비었다" 와 생김새가 같다. 그런데 이 저장소에는
 * 일부러 둔 그런 줄이 열넷 있다: 첫째 잠금이 먼저 막아 지금은 닿지 않지만, 그 잠금이
 * 사라지는 날 받아야 하는 줄들이다(권한 판정이 먼저 돌아서 안 닿는 범위 가드, 확장이 먼저
 * 막아서 안 닿는 링크 검사, 단추가 진짜로 비활성이라 안 닿는 가드).
 *
 * 그 자리마다 소스에 까닭이 적혀 있었지만 **흩어져 있어서, 돌연변이 보고를 읽는 사람은
 * 자리마다 파일을 열어 봐야** 했다. 그래서 감사 면제·못 재는 자리와 같은 모양으로
 * `tooling/mutation-survivors.json` 에 모았다 — 까닭과 **무엇이 먼저 막는지**를 함께 적는다.
 *
 * ── 이 검사가 보는 것 ───────────────────────────────────
 *
 *   1. 까닭이 없으면 진다 (첫째 잠금이 코드가 아니면 `because` 로 적는다)
 *   2. **그 줄이 아직 거기 있다** — 글귀가 사라졌으면 고쳐졌거나 옮겨간 것이다
 *   3. **첫째 잠금이 아직 거기 있다** — 이것이 사라지면 그 줄은 이제 닿는다
 *   4. 돌릴 검사가 적혀 있고, 그 파일이 있다
 *
 * **"정말 살아남는가" 는 여기서 안 본다.** 항목마다 기준 판과 돌연변이 판을 돌려 1분이
 * 넘는다 — `pnpm survivors` 가 그것을 하고(덮는지 먼저 재서 빈 검사의 초록을 막는다),
 * 여기서는 값싼 쪽만 본다. 셋째 규칙이 그 비싼 확인의 **대리**다: 첫째 잠금이 그대로면
 * 그 줄이 갑자기 닿을 일은 거의 없다.
 */
const ROOT = join(process.cwd(), '..', '..');
const LIST = join(ROOT, 'tooling', 'mutation-survivors.json');

type Lock = { file: string; tell: string };
type Entry = {
  name: string;
  file: string;
  from: string;
  to: string;
  why: string;
  first: Lock[];
  because?: string;
  tests: string[];
};

const raw = JSON.parse(readFileSync(LIST, 'utf8')) as (Entry & { '//'?: string })[];
/** 머리말 항목은 목록의 설명이다 — 돌연변이 도구도 같은 규칙으로 걸러 낸다 */
const entries = raw.filter((entry) => entry['//'] === undefined);

const read = (repoPath: string) => readFileSync(join(ROOT, repoPath), 'utf8');
const times = (text: string, needle: string) => text.split(needle).length - 1;
/** 목록의 `file` 은 돌연변이 도구와 같게 **묶음 뿌리 기준**이다 */
const inWeb = (file: string) => join('apps', 'web', file);

describe('살아남아야 하는 돌연변이', () => {
  it('목록을 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(entries.length).toBeGreaterThan(10);
    expect(raw.length, '목록 머리에 이 목록이 무엇인지 적는다').toBe(entries.length + 1);
    expect(new Set(entries.map((e) => e.name)).size, '같은 이름이 둘이다').toBe(entries.length);
  });

  it('자리마다 까닭이 적혀 있다 — 첫째 잠금이 코드가 아니면 그 까닭까지', () => {
    for (const entry of entries) {
      expect(entry.why.trim(), `${entry.name} 에 왜 두는지가 없다`).not.toBe('');
      if (entry.first.length === 0) {
        /*
         * 막는 것이 코드가 아닐 수도 있다 — 칸이 `type="number"` 라서, Prisma 가 `null` 을
         * 줘서, 반복문이 반드시 한 번은 도니까. 그때는 **무엇 때문에 안 닿는지**를 적는다.
         */
        expect(
          entry.because?.trim() ?? '',
          `${entry.name} 에 첫째 잠금도 없고 왜 안 닿는지도 없다`,
        ).not.toBe('');
      }
    }
  });

  it('적어 둔 줄이 아직 거기 있다', () => {
    for (const entry of entries) {
      const path = inWeb(entry.file);
      expect(existsSync(join(ROOT, path)), `${entry.name}: ${path} 가 없다`).toBe(true);
      expect(
        times(read(path), entry.from),
        `${entry.name}: ${path} 에서 그 줄을 한 번 못 찾았다 — 고쳐졌으면 목록도 고친다`,
      ).toBe(1);
      // 가드 4(mutate 의 그것) — 바뀌는 것이 없으면 판별이 아니다
      expect(entry.from, `${entry.name}: from 과 to 가 같다`).not.toBe(entry.to);
    }
  });

  it('첫째 잠금이 아직 거기 있다 — 이것이 사라지면 그 줄은 이제 닿는다', () => {
    for (const entry of entries) {
      for (const lock of entry.first) {
        expect(existsSync(join(ROOT, lock.file)), `${entry.name}: ${lock.file} 이 없다`).toBe(true);
        expect(
          times(read(lock.file), lock.tell),
          `${entry.name}: ${lock.file} 에서 첫째 잠금을 한 번 못 찾았다 — 그 줄이 이제 닿는지 본다`,
        ).toBe(1);
      }
    }
  });

  it('돌릴 검사가 적혀 있다 — pnpm survivors 가 그것으로 확인한다', () => {
    for (const entry of entries) {
      expect(entry.tests.length, `${entry.name} 에 돌릴 검사가 없다`).toBeGreaterThan(0);
      for (const test of entry.tests) {
        expect(existsSync(join(ROOT, inWeb(test))), `${entry.name}: ${test} 가 없다`).toBe(true);
      }
    }
  });
});
