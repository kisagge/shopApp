/**
 * 리뷰 AI eval 실행기.
 *
 *   pnpm --filter @shop/web eval:review-ai [--only moderation|summary|grader] [--repeat N] [--yes]
 *
 * **실제 API 를 부른다 — 돈이 든다.** 먼저 예상 비용을 출력하고, `--yes` 가 없으면 거기서 멈춘다.
 * 게이트에는 넣지 않는다: 돈이 들고, 결과가 매번 조금씩 다르다.
 *
 * 결과는 `eval/results/<날짜>-<판정 버전>-<요약 버전>.json` 에 남긴다. 점수, 비용, 지연, 사례별 답,
 * 그리고 그때의 단가표 — 단가는 바뀌므로 나중에 비교할 때 무엇이 바뀐 것인지 가릴 수 있어야 한다.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAnthropic } from '../src/lib/ai/client';
import { PRICE_PER_MTOK } from '../src/lib/ai/pricing';
import { DIGEST_PROMPT_VERSION, VERDICT_PROMPT_VERSION } from '../src/lib/review-ai/prompts';
import { estimateRun } from './lib/estimate';
import { GRADER_VERSION } from './lib/grader';
import { ALL_PARTS, plannedCalls, runEval, type EvalPart } from './lib/run-eval';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};

const only = flag('--only') as EvalPart | undefined;
if (only && !ALL_PARTS.includes(only)) {
  console.error(`--only 는 ${ALL_PARTS.join('|')} 중 하나다`);
  process.exit(2);
}
const parts = only ? [only] : ALL_PARTS;
const repeat = Math.max(Number.parseInt(flag('--repeat') ?? '1', 10) || 1, 1);

const client = getAnthropic();
if (!client) {
  console.error('ANTHROPIC_API_KEY 가 없다. 저장소 루트 .env 에 넣고 다시 돌린다.');
  process.exit(2);
}

const estimate = await estimateRun(client, plannedCalls(parts));
const cost = estimate.costUsd === null ? '알 수 없음' : `$${(estimate.costUsd * repeat).toFixed(2)}`;
console.log(
  `예상: 호출 ${estimate.calls * repeat}회 · 입력 ${estimate.inputTokens * repeat} · 출력(가정) ${estimate.outputTokens * repeat} 토큰 · ${cost}`,
);
if (!args.includes('--yes')) {
  console.log('--yes 를 붙이면 실제로 돌린다.');
  process.exit(0);
}

const runs = [];
for (let i = 0; i < repeat; i += 1) {
  console.log(`\n── ${i + 1}/${repeat} ──`);
  const run = await runEval(client, parts);
  console.log(JSON.stringify({ scores: run.scores, usage: run.usage }, null, 2));
  runs.push(run);
}

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, 'results');
mkdirSync(dir, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
const base = `${date}-${VERDICT_PROMPT_VERSION}-${DIGEST_PROMPT_VERSION}`;
let file = join(dir, `${base}.json`);
for (let n = 2; existsSync(file); n += 1) file = join(dir, `${base}-${n}.json`);

writeFileSync(file, `${JSON.stringify({
  startedAt: new Date().toISOString(),
  parts,
  versions: { verdict: VERDICT_PROMPT_VERSION, digest: DIGEST_PROMPT_VERSION, grader: GRADER_VERSION },
  prices: PRICE_PER_MTOK,
  runs,
}, null, 2)}\n`);
console.log(`\n결과: ${file}`);
