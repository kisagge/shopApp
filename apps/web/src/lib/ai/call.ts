import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { betaZodOutputFormat } from '@anthropic-ai/sdk/helpers/beta/zod';
import type { z } from 'zod';
import { AI_MODEL } from './client';
import type { AiCallKind, AiCallLogEntry, AiOutcome } from './call-log';

export interface StructuredCall<T> {
  readonly kind: AiCallKind;
  readonly targetId: string;
  readonly promptVersion: string;
  readonly system: string;
  readonly user: string;
  readonly schema: z.ZodType<T>;
  readonly effort: 'low' | 'medium';
  readonly maxTokens: number;
  /**
   * 스키마 다음의 검증. null 이면 형식 오류(invalid)다. 기록하기 **전에** 판단해야
   * 같은 호출이 ok 와 invalid 로 두 번 남지 않는다.
   */
  readonly validate?: (value: T) => T | null;
  /**
   * 이 시각(ms)까지 끝내야 한다. 주면 남은 시간에 여유를 더해 호출을 끊고 다시 시도하지 않는다 —
   * SDK 기본은 10분·재시도 2회라, 시한 직전에 시작한 호출이 함수의 maxDuration 을 넘기면 Vercel 이
   * 함수를 죽여 감사 기록과 응답이 사라진다. 없으면(eval) SDK 기본값을 쓴다.
   */
  readonly deadline?: number;
}

export type CallResult<T> =
  | { readonly ok: true; readonly value: T; readonly model: string }
  | { readonly ok: false; readonly outcome: Exclude<AiOutcome, 'ok'>; readonly error: string };

/** 거절되면 서버가 다른 모델로 이어 준다. 베타 기능이라 베타 경로로 부른다 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/** 시한 뒤에 하던 호출을 마칠 여유. 크론 예산 45초 + 10초가 maxDuration 60초 안에 든다 */
export const CALL_GRACE_MS = 10_000;

/**
 * 구조화 출력으로 한 번 부른다. **실패를 던지지 않고 결과로 돌려준다.**
 *
 * 판정 한 묶음에서 하나가 넘어져도 나머지는 계속 돌아야 한다. 그래서 거절·잘림·형식 오류·
 * SDK 오류를 모두 값으로 바꾸고, 바꾼 사실을 `log` 로 남긴다.
 *
 * **parse 가 아니라 create 로 받고 직접 읽는다.** SDK 의 parse 는 잘린 JSON 에서 던지는데, 그러면
 * stop_reason 을 볼 기회도 사용량을 읽을 기회도 없이 '형식 오류, 토큰 0' 으로 남는다. 잘림은 출력
 * 한도의 문제이고 형식 오류와 고치는 법이 다르다. 그래서 stop_reason 을 **먼저** 보고, 텍스트를
 * 직접 JSON 으로 읽어 zod 로 검증한다.
 *
 * `log` 를 받는 이유: 운영은 DB 에 남기고 eval 은 결과 파일에 모은다. 같은 함수가 둘 다를
 * 섬겨야 eval 이 운영 경로를 그대로 잰다.
 */
export async function callStructured<T>(
  client: Anthropic,
  call: StructuredCall<T>,
  log: (entry: AiCallLogEntry) => Promise<void>,
): Promise<CallResult<T>> {
  const started = performance.now();
  let model = AI_MODEL;
  let inputTokens = 0;
  let outputTokens = 0;

  const finish = async (result: CallResult<T>): Promise<CallResult<T>> => {
    try {
      await log({
        kind: call.kind,
        targetId: call.targetId,
        model,
        promptVersion: call.promptVersion,
        inputTokens,
        outputTokens,
        latencyMs: Math.round(performance.now() - started),
        outcome: result.ok ? 'ok' : result.outcome,
      });
    } catch {
      // 기록 때문에 결과를 잃지 않는다
    }
    return result;
  };

  let response;
  try {
    const options = call.deadline === undefined
      ? undefined
      : { timeout: Math.max(call.deadline - Date.now(), 0) + CALL_GRACE_MS, maxRetries: 0 };
    response = await client.beta.messages.create({
      model: AI_MODEL,
      max_tokens: call.maxTokens,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system: call.system,
      messages: [{ role: 'user', content: call.user }],
      output_config: { effort: call.effort, format: betaZodOutputFormat(call.schema) },
    }, options);
  } catch (error) {
    // 시간 초과·연결·API 오류 모두 여기 — 응답을 받지 못한 것이다
    return finish({ ok: false, outcome: 'error', error: error instanceof Error ? error.message : String(error) });
  }

  model = response.model;
  inputTokens = response.usage?.input_tokens ?? 0;
  outputTokens = response.usage?.output_tokens ?? 0;

  if (response.stop_reason === 'refusal') {
    return finish({ ok: false, outcome: 'refusal', error: '모델이 응답을 거절했다' });
  }
  if (response.stop_reason === 'max_tokens') {
    return finish({ ok: false, outcome: 'max_tokens', error: '출력이 max_tokens 에서 잘렸다' });
  }

  const text = response.content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    return finish({ ok: false, outcome: 'invalid', error: 'JSON 이 아니다' });
  }
  const parsed = call.schema.safeParse(json);
  if (!parsed.success) {
    return finish({ ok: false, outcome: 'invalid', error: parsed.error.message });
  }
  const value = call.validate ? call.validate(parsed.data) : parsed.data;
  if (value === null) {
    return finish({ ok: false, outcome: 'invalid', error: '검증 규칙을 통과하지 못했다' });
  }
  return finish({ ok: true, value, model });
}
