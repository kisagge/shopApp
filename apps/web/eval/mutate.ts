/**
 * eval 돌연변이 실행기 — eval 이 품질 저하를 실제로 잡는지 본다.
 *
 *   pnpm --filter @shop/web eval:mutate [--only <돌연변이 이름>] [--yes]
 *
 * 프롬프트·입력 고르기·채점 기준을 일부러 망가뜨리고, 해당 지표가 기준선보다 **흔들림 이상**
 * 떨어지는지 본다. 검증 규칙(근거 id·근거 문구)을 끄는 돌연변이는 여기 없다 — 그쪽은 결정적인
 * 코드라 단위 검사와 `pnpm mutate` 가 맡는다(설계 6.5 "그물 나누기").
 *
 * **eval 은 자식 프로세스에서 돈다.** 처음에는 같은 프로세스에서 파일을 바꾸고 다시 불렀는데,
 * 프롬프트·규칙 모듈이 이미 캐시에 올라 있어 바뀐 내용이 읽히지 않았다 — 돌연변이 다섯이 전부
 * 원본을 쟀다. 그래서 이 파일은 eval 을 가져오지 않는다(test/eval-child.test.ts 가 지킨다).
 *
 * **돈을 쓰기 전에 적용됐는지 본다.** 돌연변이를 넣은 뒤 자식 탐침(--probe)이 지금 읽힌 상수의
 * 지문을 돌려준다. 기준선과 같으면 적용되지 않은 것이니 돌리지 않고 건너뛴다.
 *
 * **실제 API 를 부른다 — 돈이 든다.** 예상 비용을 먼저 보이고 `--yes` 없이는 멈춘다.
 * 살아남은 돌연변이가 있어도 0 으로 끝난다. 살아남음은 실패가 아니라 결과다.
 *
 * 망가뜨린 파일은 **finally 에서 되돌린다.** Ctrl-C 에도 되돌린다. 시작할 때 대상 파일이 git
 * 기준으로 깨끗한지 본다 — 고치던 파일을 덮어쓰지 않으려는 것이다.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChild } from './lib/child';
import {
  PART_OF, applyMutation, isKilled, metricValue, noiseMargin, type EvalMutation, type Metric,
} from './lib/mutation';
import type { EvalPart, EvalScores } from './lib/run-eval';

const BASELINE_RUNS = 3;
const webRoot = join(dirname(fileURLToPath(import.meta.url)), '..');
const mutationDir = join(webRoot, 'eval', 'mutations');

const args = process.argv.slice(2);
const onlyAt = args.indexOf('--only');
const only = onlyAt >= 0 ? args[onlyAt + 1] : undefined;

const mutations: EvalMutation[] = readdirSync(mutationDir)
  .filter((name) => name.endsWith('.json'))
  .flatMap((name) => JSON.parse(readFileSync(join(mutationDir, name), 'utf8')) as EvalMutation[])
  .filter((m) => !only || m.name === only);
if (mutations.length === 0) {
  console.error(only ? `"${only}" 이라는 돌연변이가 없다` : '돌연변이가 없다');
  process.exit(2);
}

if (!process.env['ANTHROPIC_API_KEY']) {
  console.error('ANTHROPIC_API_KEY 가 없다. 저장소 루트 .env 에 넣고 다시 돌린다.');
  process.exit(2);
}

const files = [...new Set(mutations.map((m) => m.file))];
const dirty = execFileSync('git', ['status', '--porcelain', '--', ...files], { cwd: webRoot, encoding: 'utf8' }).trim();
if (dirty) {
  console.error(`대상 파일에 커밋하지 않은 변경이 있다 — 덮어쓰지 않으려고 멈춘다:\n${dirty}`);
  process.exit(2);
}

const scoresOf = async (part: EvalPart): Promise<EvalScores> =>
  (JSON.parse(await runChild([part])) as { scores: EvalScores }).scores;
const fingerprint = async (): Promise<string> =>
  (JSON.parse(await runChild(['--probe'])) as { fingerprint: string }).fingerprint;

const parts = [...new Set(mutations.map((m) => PART_OF[m.metric]))];
const runsOf = (part: EvalPart) => BASELINE_RUNS + mutations.filter((m) => PART_OF[m.metric] === part).length;
let total: number | null = 0;
for (const part of parts) {
  const { costUsd } = JSON.parse(await runChild(['--estimate', part])) as { costUsd: number | null };
  total = total === null || costUsd === null ? null : total + costUsd * runsOf(part);
}
console.log(`돌연변이 ${mutations.length}개 · 기준선 ${BASELINE_RUNS}회 · 예상 ${total === null ? '알 수 없음' : `$${total.toFixed(2)}`}`);
if (!args.includes('--yes')) {
  console.log('--yes 를 붙이면 실제로 돌린다.');
  process.exit(0);
}

const original = await fingerprint();

// 기준선 — 조각마다 세 번, 지표마다 값을 모은다
const baseline = new Map<Metric, number[]>();
for (const part of parts) {
  for (let i = 0; i < BASELINE_RUNS; i += 1) {
    console.log(`기준선 ${part} ${i + 1}/${BASELINE_RUNS}`);
    const scores = await scoresOf(part);
    for (const m of mutations.filter((x) => PART_OF[x.metric] === part)) {
      const value = metricValue(scores, m.metric);
      if (value !== null) baseline.set(m.metric, [...(baseline.get(m.metric) ?? []), value]);
    }
  }
}

// 망가뜨린 파일을 되돌릴 자리. Ctrl-C 에도 되돌린다
let restore: (() => void) | null = null;
process.on('SIGINT', () => {
  restore?.();
  process.exit(130);
});

const results = [];
for (const m of mutations) {
  const path = join(webRoot, m.file);
  const source = readFileSync(path, 'utf8');
  const mutated = applyMutation(source, m);
  const base = baseline.get(m.metric) ?? [];
  if (mutated === null || base.length === 0) {
    console.log(`  ?  ${m.name}: ${mutated === null ? 'from 이 정확히 한 번 나오지 않아 건너뛴다' : '기준선이 없다'}`);
    results.push({ ...m, skipped: mutated === null ? 'from-mismatch' : 'no-baseline' });
    continue;
  }

  restore = () => writeFileSync(path, source);
  let outcome: { value: number | null } | { notApplied: true };
  try {
    writeFileSync(path, mutated);
    // 돈을 쓰기 전에 — 자식이 바뀐 상수를 실제로 읽는가
    if ((await fingerprint()) === original) {
      outcome = { notApplied: true };
    } else {
      outcome = { value: metricValue(await scoresOf(PART_OF[m.metric]), m.metric) };
    }
  } finally {
    restore();
    restore = null;
  }

  if ('notApplied' in outcome) {
    console.log(`  ?  ${m.name}: 넣었는데 자식이 읽은 상수가 그대로다 — 돌리지 않았다`);
    results.push({ ...m, skipped: 'not-applied' });
    continue;
  }
  const killed = outcome.value !== null && isKilled(base, outcome.value);
  console.log(`  ${killed ? '✓' : '✗'}  ${m.name}: ${m.metric} 기준선 ${base.map((v) => v.toFixed(3)).join('/')} → ${outcome.value?.toFixed(3) ?? '없음'}`);
  results.push({ ...m, baseline: base, margin: noiseMargin(base), value: outcome.value, killed });
}

const judged = results.filter((r) => 'killed' in r);
const survived = judged.filter((r) => 'killed' in r && !r.killed);
console.log(`\n살아남음 ${survived.length}/${judged.length}${results.length > judged.length ? ` (건너뜀 ${results.length - judged.length})` : ''}`);

const dir = join(webRoot, 'eval', 'results');
mkdirSync(dir, { recursive: true });
const file = join(dir, `mutations-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, `${JSON.stringify({ startedAt: new Date().toISOString(), baselineRuns: BASELINE_RUNS, results }, null, 2)}\n`);
console.log(`결과: ${file}`);
