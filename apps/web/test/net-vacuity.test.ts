import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * **"어긴 것이 없다" 는 아무것도 보지 않았을 때도 나오는 말이다.**
 *
 * 소스를 글로 훑는 그물은 대개 offenders 를 모아 `toEqual([])` 로 끝낸다. 그런데 훑기가 비거나
 * 정규식이 깨지면 모은 것이 없어서 **똑같이 초록**이 된다. 이 세션에 그렇게 네 번 속았다:
 *
 *   · 쉘 인용 때문에 `\b` 가 리터럴이 되어 132자리에서 함수 몸통을 하나도 못 읽었다
 *   · 인자의 중괄호를 몸통으로 읽어 1239자 함수가 62자로 보였다
 *   · 주석 걷기가 인용 안의 `//` 를 먹어 주소가 든 줄이 잘렸다
 *   · 괄호를 `[^)]*` 로 읽어 만들어 둔 뿌리를 하나도 못 따라갔다(푼 경로 0)
 *
 * 그래서 그런 그물은 **"찾아냈다" 를 함께 못 박는다.** 센 수든, 아는 자리 하나든, 지어낸
 * 본보기든 — 무엇이든 "본 것이 있다" 를 말하는 단정이 하나는 있어야 한다.
 *
 * **글자로 재는 규칙이다 — 뜻까지는 못 본다.** 파일 단위로 보므로, 그 파일의 **다른** 검사에
 * 있는 `toContain` 하나로도 통과한다(`image-replace` 가 그렇다 — 올리기·지우기 단위 검사에 그
 * 모양이 넷 있다). 돌연변이로도 그 자리는 못 재었다: 훑는 검사의 못 박기를 지워도 그 파일은
 * 여전히 통과한다. 이 규칙이 막는 것은 **아무 말도 없이 비어 있는 그물**이고, 그 안의 못 박기가
 * 제 일을 하는지는 그물마다 따로 잰다(제외한 파일이 실제로 걸리는지로).
 */

const TESTS = join(process.cwd(), 'test');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : (/\.tsx?$/.test(entry.name) ? [file] : []);
  });
}

/** 파일을 읽어 보는 그물인가 */
const READS = /readdirSync\(|readFileSync\(/;

/** "어긴 것이 없다" 를 말하는가 */
const SAYS_EMPTY = /\.toEqual\(\[\]\)|toStrictEqual\(\[\]\)|toHaveLength\(0\)|\.toBe\(0\)/;

/**
 * "본 것이 있다" 를 말하는 모양들.
 *
 * 한 가지로 정하지 않는다 — 그물마다 증명하는 방법이 다르다. 센 수(`toBeGreaterThan`), 아는
 * 자리 하나(`toContain`), 지어낸 본보기(비어 있지 않은 `toEqual([…])`). 실제로 저장소의
 * `duplicated-enum-lists` 는 **센 수를 쓰지 않는다** — 저장소에 남은 수는 일을 잘할수록
 * 줄어드는 수라서, 멀쩡한 변경이 그 줄에서 지는 일이 있었다. 그래서 본보기로 그물을 시험한다.
 */
const SAYS_FOUND = [
  /toBeGreaterThan\(/,
  /toBeGreaterThanOrEqual\(/,
  /\.toContain\(/,
  /toContainEqual\(/,
  /not\.toHaveLength\(0\)/,
  /not\.toEqual\(\[\]\)/,
  /toHaveLength\([1-9]/,
  /\.toBe\([1-9]/,
  /toEqual\(\[\s*['"`\n]/,
];

describe('헛도는 그물', () => {
  const scanners = walk(TESTS)
    .map((file) => ({ rel: relative(TESTS, file), code: readFileSync(file, 'utf8') }))
    .filter(({ code }) => READS.test(code) && SAYS_EMPTY.test(code));

  it('훑는 그물을 실제로 찾아냈다', () => {
    /*
     * 이 수가 0 이면 아래 규칙이 그대로 헛돈다 — 자기가 막으려는 함정에 자기가 빠지는 것이다.
     * (69자리였다. 그중 여섯이 "찾아냈다" 를 못 박지 않았고, 그 여섯을 메워 0 이 됐다.)
     */
    expect(scanners.length, '훑는 그물을 하나도 못 찾았다').toBeGreaterThan(50);
  });

  it('훑는 그물은 "찾아냈다" 를 함께 못 박는다', () => {
    const offenders = scanners
      .filter(({ code }) => !SAYS_FOUND.some((shape) => shape.test(code)))
      .map(({ rel }) => rel);

    expect(
      offenders,
      `훑어서 "없다" 만 말한다:\n${offenders.join('\n')}\n` +
        '훑기가 비면 어긴 것도 없어서 똑같이 초록이 된다 — 센 수든, 아는 자리 하나든, ' +
        '지어낸 본보기든 "본 것이 있다" 를 말하는 단정을 하나 둔다.',
    ).toEqual([]);
  });
});
