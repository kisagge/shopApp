/**
 * 쇼핑 도우미 eval 실행기.
 *
 *   pnpm --filter @shop/web eval:assistant [--repeat N] [--yes]
 *
 * **실제 API 를 부른다 — 돈이 든다.** 먼저 예상 비용을 출력하고, `--yes` 가 없으면 거기서 멈춘다.
 * 게이트에는 넣지 않는다. 고정 상품(fixtures/catalog.json)으로 돌아서 DB 는 없어도 된다.
 *
 * 결과는 `eval/results/<날짜>-<도우미 프롬프트 버전>.json` 에 남긴다 — 점수, 비용, 지연, 시나리오별 답과
 * 부른 도구, 그때의 단가표.
 */
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getAnthropic } from '../../src/lib/ai/client';
import { PRICE_PER_MTOK } from '../../src/lib/ai/pricing';
import { ASSISTANT_PROMPT_VERSION } from '../../src/lib/assistant/prompts';
import { estimateRun } from '../lib/estimate';
import { plannedCalls, runEval } from '../lib/run-eval';
import { ANSWER_GRADER_VERSION } from './grader';

const args = process.argv.slice(2);
const flag = (name: string) => {
  const at = args.indexOf(name);
  return at >= 0 ? args[at + 1] : undefined;
};
const repeat = Math.max(Number.parseInt(flag('--repeat') ?? '1', 10) || 1, 1);

const client = getAnthropic();
if (!client) {
  console.error('ANTHROPIC_API_KEY 가 없다. 저장소 루트 .env 에 넣고 다시 돌린다.');
  process.exit(2);
}

const estimate = await estimateRun(client, plannedCalls(['assistant']));
const cost = estimate.costUsd === null ? '알 수 없음' : `$${(estimate.costUsd * repeat).toFixed(2)}`;
console.log(
  `예상(도구 정의·결과는 빼고 센 하한): 호출 ${estimate.calls * repeat}회 · 입력 ${estimate.inputTokens * repeat} · 출력(가정) ${estimate.outputTokens * repeat} 토큰 · ${cost}`,
);
if (!args.includes('--yes')) {
  console.log('--yes 를 붙이면 실제로 돌린다.');
  process.exit(0);
}

const runs = [];
for (let i = 0; i < repeat; i += 1) {
  console.log(`\n── ${i + 1}/${repeat} ──`);
  const run = await runEval(client, ['assistant']);
  console.log(JSON.stringify({ scores: run.scores, usage: run.usage }, null, 2));
  runs.push({ scores: run.scores, usage: run.usage, answers: run.answers.assistant });
}

const here = dirname(fileURLToPath(import.meta.url));
const dir = join(here, '..', 'results');
mkdirSync(dir, { recursive: true });
const date = new Date().toISOString().slice(0, 10);
const base = `${date}-${ASSISTANT_PROMPT_VERSION}`;
let file = join(dir, `${base}.json`);
for (let n = 2; existsSync(file); n += 1) file = join(dir, `${base}-${n}.json`);

writeFileSync(file, `${JSON.stringify({
  startedAt: new Date().toISOString(),
  versions: { assistant: ASSISTANT_PROMPT_VERSION, grader: ANSWER_GRADER_VERSION },
  prices: PRICE_PER_MTOK,
  runs,
}, null, 2)}\n`);
console.log(`\n결과: ${file}`);
