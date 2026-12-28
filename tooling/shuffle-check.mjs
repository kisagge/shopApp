#!/usr/bin/env node
/**
 * **검사끼리 기대고 있지 않은지 잰다 — 차례를 섞어 돌린다.**
 *
 * `vi.clearAllMocks()` 는 호출 기록만 지우고 **걸어 둔 구현은 남긴다.** 그래서 한 검사가 걸어 둔
 * 흉내가 뒤 검사로 새고, 뒤 검사는 자기가 세운 적 없는 판 위에서 초록이 된다. 파일에 적힌 차례로만
 * 돌리면 그 빚은 **영원히 안 드러난다** — 늘 같은 순서로 갚아지기 때문이다.
 *
 * 재는 법은 하나뿐이다: **차례를 섞어 돌려 본다.** 새지 않는 검사는 순서가 바뀌어도 같은 답을 낸다.
 *
 * 처음 돌렸을 때 네 파일 여덟 자리가 나왔고, 셋은 **아무것도 증명하지 않는 검사**였다(앞 검사가
 * 남긴 값에 얹혀 통과했다). 한 자리는 더 미묘했다 — 안 쓰인 `…Once` 가 큐에 남아 **다음 검사가
 * 그것을 먹었다**(`clearAllMocks` 는 그 줄도 안 비운다).
 *
 * 씨앗마다 다른 차례를 본다. 하나로는 모자라서 **여러 씨앗**을 돌린다(일곱 번째 씨앗에서 하나가
 * 더 나왔다). 몇 분이 걸리므로 문지기에 넣지 않고 손으로 부른다 — 문지기는 같은 조건에서 같은
 * 답을 내야 하는데, 섞기는 그 반대를 노리는 일이다.
 *
 * **꾸러미를 다 돈다.** 처음에는 `apps/web` 만 봤는데, 같은 부류가 자라는 곳은 흉내를 쓰는 모든
 * 자리다 — 넓히자 코어·계약에서도 나왔다. DB 를 켤 필요는 없다(그 검사들도 흉내를 쓴다).
 *
 *     pnpm shuffle:check            # 씨앗 셋, 꾸러미 전부
 *     pnpm shuffle:check 42         # 그 씨앗만 — 진 자리를 다시 볼 때
 *     pnpm shuffle:check 42 7 99    # 고른 씨앗들
 *     pnpm shuffle:check core 42    # 그 꾸러미만(이름에 그 글자가 든 것)
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

/**
 * 돌릴 자리들. 검사가 있는 꾸러미는 다 넣는다 — 빠진 자리는 영영 안 재진다.
 *
 * 상한을 넉넉히 주는 까닭은 문지기와 같다: 섞으면 한 판에 몰리는 검사가 달라져, 늘 0.3초이던
 * 것이 부하에서 몇 배가 된다. 통과하는 검사는 상한을 올려도 느려지지 않는다.
 */
const TARGETS = [
  ['web', join('apps', 'web')],
  ['core', join('packages', 'core')],
  ['contract', join('packages', 'contract')],
  ['auth', join('packages', 'auth')],
  ['ui', join('packages', 'ui')],
  ['i18n', join('packages', 'i18n')],
  ['db', join('packages', 'db')],
  ['mail', join('packages', 'mail')],
];

const args = process.argv.slice(2);
const given = args.filter((a) => /^\d+$/.test(a));
const only = args.filter((a) => !/^\d+$/.test(a));
const targets = only.length > 0
  ? TARGETS.filter(([name]) => only.some((o) => name.includes(o)))
  : TARGETS;
if (targets.length === 0) {
  console.error(`그런 꾸러미가 없습니다: ${only.join(', ')}`);
  console.error(`고를 수 있는 것: ${TARGETS.map(([n]) => n).join(', ')}`);
  process.exit(2);
}
// 적어 두면 되풀이할 수 있다 — 진 자리는 그 씨앗으로 다시 부른다
const seeds = given.length > 0 ? given : [1, 2, 3].map(() => `${Math.floor(Math.random() * 1e6)}`);

const failed = [];
for (const seed of seeds) {
  const lost = [];
  for (const [name, dir] of targets) {
    /*
     * **그 꾸러미의 vitest 로 돈다.** 뿌리에는 없다(워크스페이스마다 제 것을 든다) — 뿌리
     * 경로로 걸었더니 "졌다" 가 찍히는데 진 검사 이름은 없었다. 검사가 진 것이 아니라 명령이
     * 안 선 것이었다. 값싼 교훈이지만 조용히 지나갈 뻔했다.
     */
    const run = spawnSync(
      join(process.cwd(), dir, 'node_modules', '.bin', 'vitest'),
      [
        'run', '--sequence.shuffle', `--sequence.seed=${seed}`, '--reporter=dot',
        '--testTimeout=20000', '--hookTimeout=60000',
      ],
      {
        cwd: join(process.cwd(), dir),
        encoding: 'utf8',
        env: {
          ...process.env,
          // 단위 검사는 DB 를 켜지 않는다 — 모양만 맞춰 준다
          DATABASE_URL:
            process.env.DATABASE_URL ?? 'postgresql://dummy:dummy@localhost:5432/unit_only',
        },
      },
    );
    if (run.status === 0) continue;
    const out = `${run.stdout}${run.stderr}`;
    const names = [...out.matchAll(/^\s*(?:FAIL|×)\s+(.+)$/gm)].map((m) => m[1].trim());
    lost.push({ name, names: [...new Set(names)].slice(0, 10) });
  }
  console.log(`씨앗 ${seed} … ${lost.length === 0 ? '통과' : '졌다'}`);
  if (lost.length > 0) failed.push({ seed, lost });
}

if (failed.length === 0) {
  console.log(
    `\n✓ 씨앗 ${seeds.length}개 · 꾸러미 ${targets.length}개 — 차례를 섞어도 같은 답입니다.`,
  );
  process.exit(0);
}

console.log('\n✗ 차례에 기대는 검사가 있습니다 — 앞 검사가 남긴 흉내 위에서 돌고 있습니다.');
for (const { seed, lost } of failed) {
  for (const { name, names } of lost) {
    console.log(`\n  ${name} · 씨앗 ${seed} (다시 보려면: pnpm shuffle:check ${name} ${seed})`);
    for (const line of names) console.log(`    · ${line}`);
  }
}
console.log(
  '\n  고치는 법: beforeEach 에서 기본값을 다시 걸거나, 그 판에서만 듣는 …Once 를 쓴다.\n' +
    '  안 쓰인 …Once 도 큐에 남아 다음 검사가 먹는다 — 안 불릴 자리라면 끈끈하게 걸고 기본값으로 되돌린다.',
);
process.exit(1);
