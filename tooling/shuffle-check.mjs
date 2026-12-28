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
 *     pnpm shuffle:check            # 씨앗 셋
 *     pnpm shuffle:check 42         # 그 씨앗만 — 진 자리를 다시 볼 때
 *     pnpm shuffle:check 42 7 99    # 고른 씨앗들
 */
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';

const WEB = join(process.cwd(), 'apps', 'web');
const given = process.argv.slice(2).filter((a) => /^\d+$/.test(a));
// 적어 두면 되풀이할 수 있다 — 진 자리는 그 씨앗으로 다시 부른다
const seeds = given.length > 0 ? given : [1, 2, 3].map(() => `${Math.floor(Math.random() * 1e6)}`);

const failed = [];
for (const seed of seeds) {
  process.stdout.write(`씨앗 ${seed} … `);
  const run = spawnSync(
    './node_modules/.bin/vitest',
    ['run', '--sequence.shuffle', `--sequence.seed=${seed}`, '--reporter=dot'],
    {
      cwd: WEB,
      encoding: 'utf8',
      env: {
        ...process.env,
        // 단위 검사는 DB 를 켜지 않는다 — 모양만 맞춰 준다
        DATABASE_URL: process.env.DATABASE_URL ?? 'postgresql://dummy:dummy@localhost:5432/unit_only',
      },
    },
  );
  const out = `${run.stdout}${run.stderr}`;
  const names = [...out.matchAll(/^\s*(?:FAIL|×)\s+(.+)$/gm)].map((m) => m[1].trim());
  if (run.status === 0) {
    console.log('통과');
    continue;
  }
  console.log('졌다');
  failed.push({ seed, names: [...new Set(names)].slice(0, 12) });
}

if (failed.length === 0) {
  console.log(`\n✓ 씨앗 ${seeds.length}개 — 차례를 섞어도 같은 답입니다.`);
  process.exit(0);
}

console.log('\n✗ 차례에 기대는 검사가 있습니다 — 앞 검사가 남긴 흉내 위에서 돌고 있습니다.');
for (const { seed, names } of failed) {
  console.log(`\n  씨앗 ${seed} (다시 보려면: pnpm shuffle:check ${seed})`);
  for (const name of names) console.log(`    · ${name}`);
}
console.log(
  '\n  고치는 법: beforeEach 에서 기본값을 다시 걸거나, 그 판에서만 듣는 …Once 를 쓴다.\n' +
    '  안 쓰인 …Once 도 큐에 남아 다음 검사가 먹는다 — 안 불릴 자리라면 끈끈하게 걸고 기본값으로 되돌린다.',
);
process.exit(1);
