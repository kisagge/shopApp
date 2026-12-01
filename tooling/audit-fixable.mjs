/**
 * 면제해 둔 권고가 **이미 손 닿는 데** 고쳐졌는지 본다.
 *
 * 허용 목록의 규칙은 셋이었다 — 새 권고는 진다, 까닭 없는 면제는 진다, 더 이상 뜨지
 * 않는 면제는 진다. 그런데 네 번째 모양을 겪었다.
 *
 * **면제는 쓸 때가 아니라 읽을 때 낡는다.** `glob` 의 DoS 권고를 두고 보기로 하면서
 * "고침이 14 에만 있고 rimraf 가 ^13 을 못 박아 깔 수 없다" 고 적었다. 그 사이 상류가
 * **13.0.7 로 백포트**했다 — 받는 범위 안이라 그냥 올라가는데, 적어 둔 말은 그대로
 * "못 고친다" 였다. 권고는 계속 뜨므로 "낡은 면제" 로도 안 걸렸다. 알게 된 것은
 * **다른 권고가 떠서 그 줄을 다시 읽게 된 날**이었다.
 *
 * 그래서 가린다: **깔려 있는 것과 같은 큰 판 안에 고침이 있으면 올려서 고칠 수 있다.**
 * 같은 큰 판이면 받는 쪽의 범위(`^13.0.3`)에 드는 일이 거의 확실하고, 큰 판을 건너뛰는
 * 것은 그렇지 않다 — 그 구분이 이 저장소가 면제를 쓸 때 실제로 쓴 잣대다.
 */

/** `>=13.0.7`, `>=1.2.3 <2.0.0 || >=2.3.4`, `<0.0.0`(고침 없음) 에서 `>=` 판들만 */
export function patchedVersions(range) {
  return [...String(range ?? '').matchAll(/>=\s*(\d+)\.(\d+)\.(\d+)/g)].map((m) => ({
    major: Number(m[1]),
    minor: Number(m[2]),
    patch: Number(m[3]),
    text: `${m[1]}.${m[2]}.${m[3]}`,
  }));
}

const parse = (version) => {
  const hit = /^(\d+)\.(\d+)\.(\d+)/.exec(String(version ?? ''));
  return hit === null
    ? null
    : { major: Number(hit[1]), minor: Number(hit[2]), patch: Number(hit[3]) };
};

const isAfter = (a, b) =>
  a.major !== b.major ? a.major > b.major
  : a.minor !== b.minor ? a.minor > b.minor
  : a.patch > b.patch;

/**
 * 깔린 판들 중 **같은 큰 판 안에서 올리면 벗어나는** 것이 있으면 그 고침 판을 돌려준다.
 *
 * @param {string | undefined} range `patched_versions`
 * @param {readonly string[]} installed 지금 깔려 있는 판들(findings 의 version)
 * @returns {string | null} 올리면 될 가장 낮은 판, 없으면 null
 */
export function fixableWithinMajor(range, installed) {
  const fixes = patchedVersions(range);
  /** @type {string | null} */
  let best = null;
  for (const text of installed) {
    const now = parse(text);
    if (now === null) continue;
    for (const fix of fixes) {
      if (fix.major !== now.major) continue;
      if (!isAfter(fix, now)) continue;
      if (best === null || isAfter(parse(best), fix)) best = fix.text;
    }
  }
  return best;
}
