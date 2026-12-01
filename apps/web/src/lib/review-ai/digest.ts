import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { callStructured } from '~/lib/ai/call';
import type { AiCallLogEntry, AiOutcome } from '~/lib/ai/call-log';
import { DIGEST_PROMPT_VERSION, DIGEST_SYSTEM, buildDigestUser } from './prompts';
import { validateDigest, type DigestCandidate } from './rules';
import { digestOutputSchema, type DigestBody } from './schema';

export type DigestResult =
  | {
      readonly ok: true;
      readonly body: DigestBody;
      readonly model: string;
      /** 검증에서 빠진 근거 id 수와 모델이 단 근거 id 전체 수. eval 의 근거 유효율에 쓴다 */
      readonly droppedIds: number;
      readonly totalIds: number;
    }
  | { readonly ok: false; readonly outcome: Exclude<AiOutcome, 'ok'>; readonly error: string };

/**
 * 상품 하나의 리뷰를 요약한다. **DB 를 모른다** — 운영(digest-store)과 eval 이 같이 부른다.
 *
 * 받는 리뷰는 이미 골라진 것이다(OK 판정, 필드 넷). 모든 문장의 근거 id 가 입력에 있는지는
 * 기록하기 전에 확인한다. ko 에 남는 문장이 없으면 invalid 다.
 */
export async function digestOne(
  client: Anthropic,
  productId: string,
  reviews: readonly DigestCandidate[],
  log: (entry: AiCallLogEntry) => Promise<void>,
  opts: { readonly deadline?: number } = {},
): Promise<DigestResult> {
  const inputIds = new Set(reviews.map((review) => review.id));
  let counts = { droppedIds: 0, totalIds: 0 };

  const result = await callStructured(client, {
    kind: 'digest',
    targetId: productId,
    promptVersion: DIGEST_PROMPT_VERSION,
    system: DIGEST_SYSTEM,
    user: buildDigestUser(reviews),
    schema: digestOutputSchema,
    effort: 'medium',
    // 세 언어 × 세 묶음에 생각 토큰까지 — 잘리면 그날 요약이 없다
    maxTokens: 16000,
    validate: (body) => {
      const checked = validateDigest(body, inputIds);
      if (!checked) return null;
      counts = { droppedIds: checked.droppedIds, totalIds: checked.totalIds };
      return checked.body;
    },
    ...opts,
  }, log);

  return result.ok ? { ok: true, body: result.value, model: result.model, ...counts } : result;
}
