import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * **돌연변이 묶음도 낡는다.**
 *
 * 그물이 실제로 무는지는 돌연변이로 증명한다 — 소스를 일부러 어기게 고치고 검사가 지는지 본다.
 * 그 고침은 `from`(지금 코드에 있는 글자) → `to` 로 적는데, **코드가 바뀌면 그 닻이 사라진다.**
 * 그때 `pnpm mutate` 는 지지 않는다. "바꿀 자리를 0번 찾았다 — 건너뜀" 한 줄을 찍고 넘어가고,
 * 스무 줄짜리 결과에서 그 한 줄은 눈에 안 띈다. 그러면 **증명이 사라진 것을 아무도 모른다.**
 *
 * 세어 보니 항목 120개 중 **다섯이 그랬다.** 하나는 파일 이름이 바뀐 것이고(`port-shape` →
 * `contract-shape`), 셋은 **같은 날 내 작업이** 그 줄을 옮긴 것이다(짝 맞추기를 공유 자리로
 * 모으면서). 살아남을 목록은 이 검사를 이미 받고 있었다(`mutation-survivors.test.ts` 의
 * "적어 둔 줄이 아직 거기 있다") — 그 규칙을 보통 묶음에도 준다.
 *
 * **묶음마다 돌릴 검사를 적는다.** 적혀 있지 않으면 다음 사람이 명령을 지어내야 하고, 엉뚱한
 * 검사로 돌리면 "살아남았다" 가 나와도 그것이 그물의 잘못인지 검사 선택의 잘못인지 모른다.
 *
 * **묶음은 저장소에 올리지 않는다**(`.gitignore` 의 `tooling/mutations/*.json`). 그 변경에 묶인
 * 지역 도구이고 — 그래서 이렇게 잘 썩는다 — 남는 기록은 커밋 메시지와 `mutation-survivors.json`
 * 이다. 그러니 이 검사는 **그 폴더가 있을 때만** 돈다. 새 클론과 GitHub CI 에서는 건너뛰고,
 * 묶음을 들고 있는 사람의 문지기(`pnpm ci:local`)에서 돈다 — 썩히는 사람이 바로 그 사람이다.
 */

const WEB = process.cwd();
const DIR = join(WEB, '..', '..', 'tooling', 'mutations');

type Entry = {
  '//'?: string;
  pkg?: string;
  name?: string;
  file?: string;
  from?: string;
  to?: string;
  tests?: string[];
};

const sets = (existsSync(DIR) ? readdirSync(DIR) : [])
  .filter((name) => name.endsWith('.json'))
  .map((name) => ({ name, entries: JSON.parse(readFileSync(join(DIR, name), 'utf8')) as Entry[] }));

/** 머리말 항목 — 묶음 자신을 설명하고 돌릴 검사를 든다 */
const headerOf = (entries: Entry[]) => entries.find((entry) => entry['//'] !== undefined && entry.from === undefined);
const bodyOf = (entries: Entry[]) => entries.filter((entry) => entry !== headerOf(entries));

/*
 * **폴더만 있고 묶음이 없을 수 있다.** 그 폴더의 `README.md` 는 저장소에 올라가 있고(묶음을
 * 어떻게 쓰는지 적힌 글이다) json 만 올라가지 않는다 — 그래서 "폴더가 있는가" 로 가르면 새
 * 클론에서 이 검사가 돌다가 "묶음을 하나도 못 찾았다" 로 진다. **묶음이 있을 때만** 돈다.
 */
describe.runIf(sets.length > 0)('돌연변이 묶음', () => {
  it('묶음을 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(sets.length, '묶음을 하나도 못 찾았다').toBeGreaterThan(15);
    expect(sets.flatMap((s) => bodyOf(s.entries)).length, '항목을 하나도 못 찾았다').toBeGreaterThan(80);
  });

  it('적어 둔 닻이 아직 거기 있다 — 사라지면 그 증명은 없는 것이다', () => {
    const rotten: string[] = [];

    for (const { name, entries } of sets) {
      // 묶음 뿌리는 머리말이 정한다 — 적지 않으면 apps/web
      const root = join(WEB, '..', '..', headerOf(entries)?.pkg ?? join('apps', 'web'));
      for (const entry of bodyOf(entries)) {
        const path = join(root, entry.file ?? '');
        if (!existsSync(path)) {
          rotten.push(`${name} :: ${entry.name} → 파일이 없다 (${entry.file})`);
          continue;
        }
        const times = readFileSync(path, 'utf8').split(entry.from ?? '\u0000').length - 1;
        if (times !== 1) rotten.push(`${name} :: ${entry.name} → 닻이 ${times}번 (한 번이어야 한다)`);
      }
    }

    expect(
      rotten,
      `돌연변이의 닻이 낡았다:\n${rotten.join('\n')}\n` +
        'pnpm mutate 는 이것을 "건너뜀" 으로 넘긴다 — 지금 코드에 맞게 고치거나, 그 자리가 ' +
        '사라졌으면 항목을 지운다.',
    ).toEqual([]);
  });

  it('바꾸는 것이 있다 — from 과 to 가 같으면 판별이 아니다', () => {
    const same = sets.flatMap(({ name, entries }) =>
      bodyOf(entries).filter((e) => e.from === e.to).map((e) => `${name} :: ${e.name}`),
    );
    expect(same, `from 과 to 가 같다:\n${same.join('\n')}`).toEqual([]);
  });

  it('묶음마다 돌릴 검사를 적어 둔다', () => {
    const naked = sets.filter(({ entries }) => (headerOf(entries)?.tests ?? []).length === 0).map((s) => s.name);

    expect(
      naked,
      `돌릴 검사가 적혀 있지 않다:\n${naked.join('\n')}\n` +
        '머리말 항목에 `"tests": ["test/…"]` 를 적는다 — 없으면 다음 사람이 명령을 지어낸다.',
    ).toEqual([]);
  });

  it('적어 둔 검사 파일이 전부 있다', () => {
    const missing = sets.flatMap(({ name, entries }) =>
      (headerOf(entries)?.tests ?? [])
        .filter((test) => !existsSync(join(WEB, '..', '..', headerOf(entries)?.pkg ?? join('apps', 'web'), test)))
        .map((test) => `${name} → ${test}`),
    );
    expect(missing, `적어 둔 검사가 없다:\n${missing.join('\n')}`).toEqual([]);
  });
});
