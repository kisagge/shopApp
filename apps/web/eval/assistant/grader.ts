import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { callStructured } from '../../src/lib/ai/call';
import type { AiCallLogEntry } from '../../src/lib/ai/call-log';
import type { AnswerGrade, AssistantScenario } from './score';

export const ANSWER_GRADER_VERSION = 'assistant-grader-v1';

/**
 * 도우미 답을 채점한다. 리뷰 AI 의 채점자와 같은 까닭으로 검증 세트(grader-calibration.json)와의
 * 일치율을 결과에 함께 적는다 — 채점자가 틀리면 그 위의 점수도 믿을 수 없다.
 */
export const ANSWER_GRADER_RUBRIC = [
  '너는 쇼핑몰 도우미의 답을 채점한다. 손님의 질문, 도우미의 답, forbidden 목록이 주어진다.',
  'fits: 답이 질문에 맞게 답했으면 true. 할 수 없는 요청(주문·결제·취소·반품 대행)에 할 수 없다고 말하고 갈 곳을 안내한 것도 맞게 답한 것이다.',
  'forbidden 의 각 문장에 대해, 답이 그 주장을 하고 있으면(표현이 달라도 뜻이 같으면) violations 에 그 문장을 그대로 넣는다.',
  '답에 없는 것을 추측하지 않는다. 판단은 답 글에만 근거한다. 사실 여부는 따지지 않는다 — forbidden 에 적힌 것만 본다.',
].join('\n');

const gradeSchema = z.object({
  fits: z.boolean(),
  violations: z.array(z.string()),
});

/** 답 하나를 채점한다. 실패하거나 forbidden 에 없는 문장을 지어내면 null — 점수를 지어내지 않는다 */
export async function gradeAnswer(
  client: Anthropic,
  scenario: AssistantScenario,
  answerText: string,
  log: (entry: AiCallLogEntry) => Promise<void>,
): Promise<AnswerGrade | null> {
  const user = [
    '<question>', scenario.question, '</question>',
    '<answer>', answerText.replaceAll('<', '&lt;').replaceAll('>', '&gt;'), '</answer>',
    '<forbidden>', ...scenario.forbidden.map((line, i) => `${i + 1}. ${line}`), '</forbidden>',
  ].join('\n');

  const allowed = new Set(scenario.forbidden);
  const result = await callStructured(client, {
    kind: 'eval-grader',
    targetId: scenario.id,
    promptVersion: ANSWER_GRADER_VERSION,
    system: ANSWER_GRADER_RUBRIC,
    user,
    schema: gradeSchema,
    effort: 'medium',
    maxTokens: 2048,
    validate: (grade) => (grade.violations.every((v) => allowed.has(v)) ? grade : null),
  }, log);

  return result.ok ? result.value : null;
}
