/**
 * eval 돌연변이 실행기 — eval 이 품질 저하를 실제로 잡는지 본다.
 *
 *   pnpm --filter @shop/web eval:mutate [--only <돌연변이 이름>] [--yes]
 *
 * 프롬프트·입력 고르기·채점 기준을 일부러 망가뜨리고, 해당 지표가 기준선보다 **흔들림 이상**
 * 떨어지는지 본다. 검증 규칙(근거 id·근거 문구)을 끄는 돌연변이는 여기 없다 — 그쪽은 결정적인
 * 코드라 단위 검사와 `pnpm mutate` 가 맡는다(설계 6.5 "그물 나누기").
 *
 * **실제 API 를 부른다 — 돈이 든다.** 예상 비용을 먼저 보이고 `--yes` 없이는 멈춘다.
 * 살아남은 돌연변이가 있어도 0 으로 끝난다. 살아남음은 실패가 아니라 결과다 —
 * "이 eval 은 이것을 못 잡는다" 는 사실을 결과 파일에 남긴다.
 *
 * 망가뜨린 파일은 **finally 에서 되돌린다.** Ctrl-C 에도 되돌린다. 시작할 때 대상 파일이 git
 * 기준으로 깨끗한지 본다 — 고치던 파일을 덮어쓰지 않으려는 것이다.
 */
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAnthropic } from '../src/lib/ai/client';
import { estimateRun } from './lib/estimate';
import {
  PART_OF, applyMutation, isKilled, metricValue, noiseMargin, type EvalMutation, type Metric,
} from './lib/mutation';
import { plannedCalls, runEval, type EvalPart } from './lib/run-eval';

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

const client = getAnthropic();
if (!client) {
  console.error('ANTHROPIC_API_KEY 가 없다. 저장소 루트 .env 에 넣고 다시 돌린다.');
  process.exit(2);
}

const files = [...new Set(mutations.map((m) => m.file))];
const dirty = execFileSync('git', ['status', '--porcelain', '--', ...files], { cwd: webRoot, encoding: 'utf8' }).trim();
if (dirty) {
  console.error(`대상 파일에 커밋하지 않은 변경이 있다 — 덮어쓰지 않으려고 멈춘다:\n${dirty}`);
  process.exit(2);
}

const parts = [...new Set(mutations.map((m) => PART_OF[m.metric]))];
const perPart = new Map<EvalPart, Awaited<ReturnType<typeof estimateRun>>>();
for (const part of parts) perPart.set(part, await estimateRun(client, plannedCalls([part])));
const runsOf = (part: EvalPart) => BASELINE_RUNS + mutations.filter((m) => PART_OF[m.metric] === part).length;
const total = parts.reduce((sum, part) => {
  const cost = perPart.get(part)!.costUsd;
  return sum === null || cost === null ? null : sum + cost * runsOf(part);
}, 0 as number | null);
console.log(`돌연변이 ${mutations.length}개 · 기준선 ${BASELINE_RUNS}회 · 예상 ${total === null ? '알 수 없음' : `$${total.toFixed(2)}`}`);
if (!args.includes('--yes')) {
  console.log('--yes 를 붙이면 실제로 돌린다.');
  process.exit(0);
}

// 기준선 — 조각마다 세 번, 지표마다 값을 모은다
const baseline = new Map<Metric, number[]>();
for (const part of parts) {
  for (let i = 0; i < BASELINE_RUNS; i += 1) {
    console.log(`기준선 ${part} ${i + 1}/${BASELINE_RUNS}`);
    const { scores } = await runEval(client, [part]);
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
  const original = readFileSync(path, 'utf8');
  const mutated = applyMutation(original, m);
  const base = baseline.get(m.metric) ?? [];
  if (mutated === null || base.length === 0) {
    console.log(`  ?  ${m.name}: ${mutated === null ? 'from 이 정확히 한 번 나오지 않아 건너뛴다' : '기준선이 없다'}`);
    results.push({ ...m, skipped: true });
    continue;
  }

  restore = () => writeFileSync(path, original);
  let value: number | null = null;
  try {
    writeFileSync(path, mutated);
    const { scores } = await runEval(client, [PART_OF[m.metric]]);
    value = metricValue(scores, m.metric);
  } finally {
    restore();
    restore = null;
  }

  const killed = value !== null && isKilled(base, value);
  console.log(`  ${killed ? '✓' : '✗'}  ${m.name}: ${m.metric} 기준선 ${base.map((v) => v.toFixed(3)).join('/')} → ${value?.toFixed(3) ?? '없음'}`);
  results.push({ ...m, baseline: base, margin: noiseMargin(base), value, killed });
}

const survived = results.filter((r) => 'killed' in r && !r.killed);
console.log(`\n살아남음 ${survived.length}/${results.length}`);

const dir = join(webRoot, 'eval', 'results');
mkdirSync(dir, { recursive: true });
const file = join(dir, `mutations-${new Date().toISOString().slice(0, 10)}.json`);
writeFileSync(file, `${JSON.stringify({ startedAt: new Date().toISOString(), baselineRuns: BASELINE_RUNS, results }, null, 2)}\n`);
console.log(`결과: ${file}`);
