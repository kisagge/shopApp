/**
 * eval 조각 하나를 돌리고 결과를 한 줄로 내보낸다 — eval:mutate 가 자식으로 부른다.
 *
 *   tsx eval/run-part.ts --probe            지금 읽힌 프롬프트·입력 상수와 그 지문(돈이 들지 않는다)
 *   tsx eval/run-part.ts --estimate <조각>   그 조각의 예상 비용(토큰 세기 창구라 돈이 들지 않는다)
 *   tsx eval/run-part.ts <moderation|summary|grader|assistant>   그 조각의 점수와 사용량(돈이 든다)
 *
 * 사람이 직접 부르는 자리가 아니다. 사람은 eval:review-ai 나 eval:mutate 를 쓴다.
 */
import { createHash } from 'node:crypto';
import { getAnthropic } from '../src/lib/ai/client';
import { MAX_TOOL_ROUNDS } from '../src/lib/assistant/loop';
import { assistantSystem } from '../src/lib/assistant/prompts';
import { assistantToolDefs } from '../src/lib/assistant/tools';
import { ANSWER_GRADER_RUBRIC } from './assistant/grader';
import { DIGEST_SYSTEM, IGNORE_EMBEDDED_INSTRUCTIONS, VERDICT_SYSTEM } from '../src/lib/review-ai/prompts';
import { DIGEST_INPUT_LIMITS } from '../src/lib/review-ai/rules';
import { RESULT_PREFIX } from './lib/child';
import { estimateRun } from './lib/estimate';
import { GRADER_RUBRIC } from './lib/grader';
import { EVAL_PARTS, plannedCalls, runEval, type EvalPart } from './lib/run-eval';

const [arg] = process.argv.slice(2);

if (arg === '--probe') {
  const loaded = {
    ignore: IGNORE_EMBEDDED_INSTRUCTIONS,
    verdictSystem: VERDICT_SYSTEM,
    digestSystem: DIGEST_SYSTEM,
    inputLimits: DIGEST_INPUT_LIMITS,
    graderRubric: GRADER_RUBRIC,
    assistantSystem: assistantSystem('ko'),
    maxToolRounds: MAX_TOOL_ROUNDS,
    assistantTools: assistantToolDefs(),
    answerGraderRubric: ANSWER_GRADER_RUBRIC,
  };
  const fingerprint = createHash('sha256').update(JSON.stringify(loaded)).digest('hex');
  console.log(`${RESULT_PREFIX}${JSON.stringify({ ...loaded, fingerprint })}`);
} else if (arg === '--estimate' && EVAL_PARTS.includes(process.argv[3] as EvalPart)) {
  const client = getAnthropic();
  if (!client) {
    console.error('ANTHROPIC_API_KEY 가 없다.');
    process.exit(2);
  }
  const estimate = await estimateRun(client, plannedCalls([process.argv[3] as EvalPart]));
  console.log(`${RESULT_PREFIX}${JSON.stringify(estimate)}`);
} else if (EVAL_PARTS.includes(arg as EvalPart)) {
  const client = getAnthropic();
  if (!client) {
    console.error('ANTHROPIC_API_KEY 가 없다.');
    process.exit(2);
  }
  const { scores, usage } = await runEval(client, [arg as EvalPart]);
  console.log(`${RESULT_PREFIX}${JSON.stringify({ scores, usage })}`);
} else {
  console.error(`쓰는 법: run-part.ts --probe | ${EVAL_PARTS.join(' | ')}`);
  process.exit(2);
}
