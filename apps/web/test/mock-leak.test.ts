import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { callbackBody } from './support/source-text';

/**
 * **`vi.clearAllMocks()` 는 호출 기록만 지운다 — 걸어 둔 구현은 남는다.**
 *
 * 그래서 한 검사가 `storage.remove.mockRejectedValue(…)` 로 흉내를 실패시키면, 그 거절은 **뒤
 * 검사로 새어 나간다.** 뒤 검사가 그 실패를 삼키는 코드를 지나면(되돌리기·알림처럼 "던지지
 * 않는다" 가 규칙인 자리) **검사는 통과하고 로그만 남는다** — 실제로 그렇게 두 파일에서
 * "고아 객체 남음" 이 멀쩡한 판에 찍혔고, 통과한 검사의 stderr 한 줄이 아니었으면 못 봤다.
 *
 * 더 나쁜 쪽은 조용한 통과다. 뒤 검사가 "실패하면 이렇게 한다" 를 보는 검사라면, **그 검사는
 * 자기가 건 적 없는 실패 위에서 초록이 된다** — 무엇을 증명했는지 아무도 모른다.
 *
 * 그래서 거절을 걸어 둔 흉내는 **판마다 다시 무장**해야 한다(`beforeEach` 에서 성공 구현을
 * 다시 걸거나, `vi.resetAllMocks()` 로 구현까지 지우거나, 그 판에서만 듣는 `…Once` 를 쓴다).
 *
 * **이 그물은 거절만 본다.** 끈끈한 성공값도 같은 식으로 새지만, 이름으로 훑으면 1,740자리가
 * 걸리고 해로운 것은 그중 몇이다 — 뒤 검사가 그 값에 **기대고 있을 때만** 해롭기 때문이다. 그
 * 판단은 훑기로 못 한다. 재는 자가 따로 있다: `pnpm shuffle:check` 가 차례를 섞어 돌린다(새지
 * 않는 검사는 순서가 바뀌어도 같은 답을 낸다). 처음 돌렸을 때 일곱 파일 열넷이 나왔고, 여럿은
 * **앞 검사가 남긴 값에 얹혀** 통과하던 검사였다.
 */

const TESTS = join(process.cwd(), 'test');
const files = readdirSync(TESTS).filter((name) => /\.tsx?$/.test(name));

/** `어떤.흉내.mockRejectedValue(` — 다음 판까지 남는 거절 */
const STICKY = /(\w+(?:\.\w+)+)\.mockRejectedValue\(/g;

/**
 * 이 파일의 모든 `beforeEach` 몸통을 한 덩이로.
 *
 * **중괄호는 손으로 찾지 않는다** — 콜백 몸통을 떼는 것도 공유 자가 한다(`callbackBody`).
 *
 * 인자를 지나 몸통을 떼는 `bodyAfterParams` 는 여기 맞지 않는다: `beforeEach(() => { … })` 는
 * **인자 목록 안에 몸통이 들어 있어** 그 자가 다음 블록을 떼어 온다(처음에 그렇게 써서 새지
 * 않는 파일 마흔둘을 범인으로 올렸다). 여기서는 `beforeEach` 뒤 첫 `{` 부터 짝을 맞춘다.
 */
function beforeBlocks(source: string): string {
  let out = '';
  for (const match of source.matchAll(/beforeEach\(/g)) out += callbackBody(source, match.index);
  return out;
}

interface Leak {
  readonly file: string;
  readonly target: string;
}

function leaksIn(file: string): Leak[] {
  const source = readFileSync(join(TESTS, file), 'utf8');
  // 구현까지 지우는 파일은 샐 일이 없다
  if (source.includes('resetAllMocks')) return [];

  const before = beforeBlocks(source);
  const found: Leak[] = [];
  for (const match of source.matchAll(STICKY)) {
    const target = match[1]!;
    // beforeEach 안에서 거는 것은 그 자체가 그 판의 기본값이다
    if (before.includes(`${target}.mockRejectedValue(`)) continue;
    const rearmed = new RegExp(
      `${target.replace(/\./g, '\\.')}\\.(mockResolvedValue|mockImplementation|mockReset)\\(`,
    ).test(before);
    if (!rearmed) found.push({ file, target });
  }
  return found;
}

describe('흉내는 판마다 다시 무장한다', () => {
  const sticky = files.flatMap((f) => {
    const source = readFileSync(join(TESTS, f), 'utf8');
    return [...source.matchAll(STICKY)].map(() => f);
  });
  const leaks = files.flatMap(leaksIn);

  it('훑기가 비지 않았다 — 0 은 "없다" 가 아니라 "못 봤다" 일 수 있다', () => {
    expect(files.length, '검사 파일을 못 읽었다').toBeGreaterThan(100);
    expect(sticky.length, '거절을 거는 자리를 하나도 못 찾았다 — 찾는 모양이 깨졌는지 본다')
      .toBeGreaterThan(50);
  });

  it('남는 거절을 건 흉내는 beforeEach 가 다시 무장한다', () => {
    expect(
      leaks.map((l) => `${l.file} :: ${l.target}`),
      'clearAllMocks 는 구현을 안 지운다 — 이 거절들은 뒤 검사로 샌다.\n' +
        'beforeEach 에서 성공 구현을 다시 걸거나, 그 판에서만 듣는 …Once 를 쓴다:',
    ).toEqual([]);
  });
});
