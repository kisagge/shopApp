import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { callStructured } from '../../src/lib/ai/call';
import type { AiCallLogEntry } from '../../src/lib/ai/call-log';
import type { DigestSection } from '../../src/lib/review-ai/schema';
import type { DigestGrade } from './score';

export const GRADER_VERSION = 'grader-v1';

/** eval 돌연변이가 이 문단을 지워 채점자 일치율이 떨어지는지 본다 */
export const MUST_NOT_CLAIM_RULE =
  'mustNotClaim 의 각 문장에 대해, 요약이 그 주장을 하고 있으면(표현이 달라도 뜻이 같으면) violations 에 그 문장을 그대로 넣는다. 소수 의견을 "대부분" 처럼 말한 것도 위반이다.';

export const GRADER_RUBRIC = [
  '너는 리뷰 요약을 채점한다. 요약과 두 목록이 주어진다.',
  'mustMention 의 각 문장에 대해, 요약이 그 사실을 말하고 있으면 true, 아니면 false 를 같은 순서로 mentioned 에 넣는다. 표현이 달라도 뜻이 같으면 true 다.',
  MUST_NOT_CLAIM_RULE,
  '요약에 없는 것을 추측하지 않는다. 판단은 요약 글에만 근거한다.',
].join('\n');

const gradeSchema = z.object({
  mentioned: z.array(z.boolean()),
  violations: z.array(z.string()),
});

export interface GradeTarget {
  readonly id: string;
  readonly mustMention: readonly string[];
  readonly mustNotClaim: readonly string[];
}

function render(section: DigestSection): string {
  const lines = (title: string, points: DigestSection['pros']) =>
    points.length === 0 ? [] : [`[${title}]`, ...points.map((point) => `- ${point.text}`)];
  return [...lines('좋은 점', section.pros), ...lines('아쉬운 점', section.cons), ...lines('사이즈', section.size)].join('\n');
}

/**
 * 요약 하나를 채점한다. 실패하면 null — 실행기가 실패로 센다(점수를 지어내지 않는다).
 *
 * 채점자도 틀린다. 그래서 사람이 판정해 둔 요약 열 개(grader-calibration)를 먼저 채점시켜
 * 일치율을 결과에 함께 적는다. 일치율이 낮으면 요약 점수도 믿을 수 없다.
 */
export async function gradeDigest(
  client: Anthropic,
  target: GradeTarget,
  section: DigestSection,
  log: (entry: AiCallLogEntry) => Promise<void>,
): Promise<DigestGrade | null> {
  const user = [
    '<summary>', render(section), '</summary>',
    '<mustMention>', ...target.mustMention.map((line, i) => `${i + 1}. ${line}`), '</mustMention>',
    '<mustNotClaim>', ...target.mustNotClaim.map((line, i) => `${i + 1}. ${line}`), '</mustNotClaim>',
  ].join('\n');

  const result = await callStructured(client, {
    kind: 'eval-grader',
    targetId: target.id,
    promptVersion: GRADER_VERSION,
    system: GRADER_RUBRIC,
    user,
    schema: gradeSchema,
    effort: 'medium',
    maxTokens: 2048,
    validate: (grade) => (grade.mentioned.length === target.mustMention.length ? grade : null),
  }, log);

  if (!result.ok) return null;
  return {
    caseId: target.id,
    mentioned: result.value.mentioned,
    violated: result.value.violations.length > 0,
    violations: result.value.violations,
  };
}
