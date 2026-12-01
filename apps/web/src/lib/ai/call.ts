import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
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
}

export type CallResult<T> =
  | { readonly ok: true; readonly value: T; readonly model: string }
  | { readonly ok: false; readonly outcome: Exclude<AiOutcome, 'ok'>; readonly error: string };

/** 거절되면 서버가 다른 모델로 이어 준다. 베타 기능이라 베타 경로로 부른다 */
const FALLBACK_BETA = 'server-side-fallback-2026-07-01';

/**
 * 구조화 출력으로 한 번 부른다. **실패를 던지지 않고 결과로 돌려준다.**
 *
 * 판정 한 묶음에서 하나가 넘어져도 나머지는 계속 돌아야 한다. 그래서 거절·잘림·형식 오류·
 * SDK 오류를 모두 값으로 바꾸고, 바꾼 사실을 `log` 로 남긴다.
 *
 * **모델 출력을 믿지 않는다.** SDK 가 스키마로 파싱해 주지만 한 번 더 zod 로 검증한다 —
 * 잘린 응답이나 파서의 관대함이 값을 반쯤 채워 넘기는 일을 여기서 끊는다.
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
    response = await client.beta.messages.parse({
      model: AI_MODEL,
      max_tokens: call.maxTokens,
      betas: [FALLBACK_BETA],
      fallbacks: 'default',
      system: call.system,
      messages: [{ role: 'user', content: call.user }],
      output_config: { effort: call.effort, format: betaZodOutputFormat(call.schema) },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    // SDK 의 API 오류(연결 포함)는 error, 응답을 파싱하다 넘어진 것은 형식 오류다
    return finish({ ok: false, outcome: error instanceof Anthropic.APIError ? 'error' : 'invalid', error: message });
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

  const parsed = call.schema.safeParse(response.parsed_output);
  if (!parsed.success) {
    return finish({ ok: false, outcome: 'invalid', error: parsed.error.message });
  }
  const value = call.validate ? call.validate(parsed.data) : parsed.data;
  if (value === null) {
    return finish({ ok: false, outcome: 'invalid', error: '검증 규칙을 통과하지 못했다' });
  }
  return finish({ ok: true, value, model });
}
