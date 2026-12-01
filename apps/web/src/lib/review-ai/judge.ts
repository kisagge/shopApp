import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { callStructured } from '~/lib/ai/call';
import type { AiCallLogEntry, AiOutcome } from '~/lib/ai/call-log';
import { VERDICT_PROMPT_VERSION, VERDICT_SYSTEM, buildVerdictUser } from './prompts';
import { validateVerdict } from './rules';
import { verdictOutputSchema, type VerdictOutput } from './schema';

export type JudgeResult =
  | { readonly ok: true; readonly verdict: VerdictOutput; readonly model: string }
  | { readonly ok: false; readonly outcome: Exclude<AiOutcome, 'ok'>; readonly error: string };

/**
 * 리뷰 하나를 판정한다. **DB 를 모른다** — 운영(judge-store)과 eval 이 같이 부른다.
 * 그래야 eval 이 운영 경로를 그대로 잰다.
 *
 * 보내는 것은 id 와 본문뿐이다. 근거 문구가 본문에 없으면 invalid 다.
 */
export async function judgeOne(
  client: Anthropic,
  review: { readonly id: string; readonly content: string },
  log: (entry: AiCallLogEntry) => Promise<void>,
  opts: { readonly deadline?: number } = {},
): Promise<JudgeResult> {
  const result = await callStructured(client, {
    kind: 'verdict',
    targetId: review.id,
    promptVersion: VERDICT_PROMPT_VERSION,
    system: VERDICT_SYSTEM,
    user: buildVerdictUser({ id: review.id, content: review.content }),
    schema: verdictOutputSchema,
    effort: 'low',
    // 생각이 늘 켜져 있고 그 토큰도 한도에 든다 — 낮게 잡으면 판정이 잘려 세 번 실패로 쉰다
    maxTokens: 4096,
    validate: (out) => validateVerdict(out, review.content),
    ...opts,
  }, log);

  return result.ok ? { ok: true, verdict: result.value, model: result.model } : result;
}
