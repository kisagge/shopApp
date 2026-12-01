import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fixableWithinMajor, patchedVersions } from '../../../tooling/audit-fixable.mjs';

/**
 * 면제한 권고가 **이미 손 닿는 데** 고쳐졌는지 가리는 수.
 *
 * 허용 목록의 규칙은 셋이었다 — 새 권고는 진다, 까닭 없는 면제는 진다, 더 이상 뜨지 않는 면제는 진다.
 * **네 번째 모양을 실제로 겪었다.**
 *
 * `glob` 의 DoS 권고를 두고 보기로 하면서 "고침이 14 에만 있고 rimraf 가 ^13 을 못 박아 깔 수 없다" 고 적었다.
 * 그 사이 상류가 **13.0.7 로 백포트**했다 — 받는 범위 안이라 그냥 올라가는데, 적어 둔 말은 그대로 "못 고친다"
 * 였다. 권고는 계속 뜨므로 "낡은 면제" 로도 안 걸렸고, 알게 된 것은 **다른 권고가 떠서 그 줄을 다시 읽게 된
 * 날**이었다. **면제는 쓸 때가 아니라 읽을 때 낡는다.**
 *
 * 가리는 잣대는 **같은 큰 판**이다. 같은 큰 판 안의 고침이면 받는 쪽의 범위(`^13.0.3`)에 드는 일이 거의
 * 확실하고, 큰 판을 건너뛰는 것은 그렇지 않다 — 이 저장소가 면제를 쓸 때 실제로 쓴 잣대가 그것이다.
 */

describe('고침 판을 읽는다', () => {
  it.each([
    ['>=13.0.7', ['13.0.7']],
    ['>=11.0.1', ['11.0.1']],
    // 갈래가 여럿인 범위 — 갈래마다 고침이 다르다
    ['>=1.2.3 <2.0.0 || >=2.3.4', ['1.2.3', '2.3.4']],
  ])('%s 에서 %s 를 읽는다', (range, expected) => {
    expect(patchedVersions(range).map((v) => v.text)).toEqual(expected);
  });

  it.each<[string | undefined, string]>([
    ['<0.0.0', '고침이 아직 없다'],
    ['', '빈 값'],
    [undefined, '없는 값'],
  ])('%s 는 고침으로 읽지 않는다 (%s)', (range) => {
    expect(patchedVersions(range)).toEqual([]);
  });
});

describe('같은 큰 판 안에 고침이 있으면', () => {
  /** 실제로 겪은 자리 — 이 수가 있었다면 백포트된 날 게이트가 말해 줬다 */
  it('glob 13.0.6 에 13.0.7 고침이 오면 올릴 수 있다고 한다', () => {
    expect(fixableWithinMajor('>=13.0.7', ['13.0.6'])).toBe('13.0.7');
  });

  it('cross-spawn 7.0.6 에 7.1.0 고침이 오면 올릴 수 있다고 한다', () => {
    expect(fixableWithinMajor('>=7.1.0', ['7.0.6'])).toBe('7.1.0');
  });

  it('깔린 판이 여럿이면 하나만 해당해도 말한다 — 한 갈래만 낡아도 고칠 자리다', () => {
    expect(fixableWithinMajor('>=10.5.0', ['9.1.0', '10.2.6'])).toBe('10.5.0');
  });

  it('고침이 여럿이면 가장 낮은 것을 말한다 — 가장 적게 움직이는 쪽', () => {
    expect(fixableWithinMajor('>=13.0.7 || >=13.4.0', ['13.0.6'])).toBe('13.0.7');
  });
});

describe('큰 판을 건너뛰어야 하면', () => {
  it('minimatch 10.2.6 에 11.0.1 고침은 올릴 수 있다고 하지 않는다', () => {
    // 받는 쪽이 ^10 을 못 박으므로 11 은 범위 밖이다 — 그래서 면제가 유효하다
    expect(fixableWithinMajor('>=11.0.1', ['10.2.6'])).toBeNull();
  });

  it('glob 13.0.7 에 14.0.6 고침은 올릴 수 있다고 하지 않는다', () => {
    expect(fixableWithinMajor('>=14.0.6', ['13.0.7'])).toBeNull();
  });

  it('이미 고침보다 높으면 아무 말도 하지 않는다', () => {
    expect(fixableWithinMajor('>=13.0.7', ['13.2.0'])).toBeNull();
  });

  it('고침이 없으면 아무 말도 하지 않는다', () => {
    expect(fixableWithinMajor('<0.0.0', ['1.0.0'])).toBeNull();
  });

  it('판을 못 읽으면 아무 말도 하지 않는다 — 모르는 것을 고칠 수 있다고 말하지 않는다', () => {
    expect(fixableWithinMajor('>=13.0.7', ['(알 수 없음)'])).toBeNull();
  });
});

describe('그물이 그 수를 실제로 쓴다', () => {
  /** 떼어 놓기만 하고 안 부르면 이 검사는 아무것도 지키지 않는다 */
  it('audit.mjs 가 들여와 네 번째 규칙으로 쓴다', () => {
    const code = readFileSync(join(process.cwd(), '..', '..', 'tooling', 'audit.mjs'), 'utf8');

    expect(code).toContain("from './audit-fixable.mjs'");
    expect(code).toContain('fixableWithinMajor(');
    // 걸리면 게이트가 진다 — 알리고 넘어가면 그물이 아니다
    expect(code).toMatch(/fixable\.length > 0\) process\.exit\(1\)/);
  });
});
