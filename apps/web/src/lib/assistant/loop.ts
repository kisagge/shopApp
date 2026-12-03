import 'server-only';
import Anthropic from '@anthropic-ai/sdk';
import { createTranslator } from '@shop/i18n/all';
import { CALL_GRACE_MS } from '~/lib/ai/call';
import type { AiCallLogEntry, AiOutcome } from '~/lib/ai/call-log';
import { AI_MODEL } from '~/lib/ai/client';
import type { AssistantEvent } from './events';
import type { AssistantLocale, QuoteLine, ShopPort } from './port';
import { ASSISTANT_PROMPT_VERSION, assistantSystem, buildUserTurn } from './prompts';
import { createProvenance } from './provenance';
import { assistantToolDefs, progressKeyOf, runTool, type ToolContext } from './tools';

/** 한 질문의 도구 라운드. 넘으면 도구를 끄고 마무리 한 번 — 최악의 호출 수는 일곱 */
export const MAX_TOOL_ROUNDS = 6;
/** 한 질문의 시한. 시한 뒤에는 어떤 호출도 새로 시작하지 않는다. 35 + 여유 10 = 45초 < maxDuration 60 */
export const TURN_BUDGET_MS = 35_000;
/** 답 한 번의 출력 한도. 이 모델은 생각이 늘 켜져 있고 그 토큰도 여기 든다 */
export const ASSISTANT_MAX_TOKENS = 8000;
/** 앞선 대화: 최근 몇 개, 한 글에 몇 자 */
export const HISTORY_MAX = 20;
export const HISTORY_TEXT_MAX = 2_000;

export interface TurnInput {
  readonly userId: string;
  readonly history: readonly { readonly role: 'user' | 'assistant'; readonly text: string }[];
  readonly question: string;
  readonly productSlug: string | null;
  readonly cart: readonly QuoteLine[];
  readonly locale: AssistantLocale;
}

export interface TurnDeps {
  readonly client: Anthropic;
  readonly port: ShopPort;
  readonly log: (entry: AiCallLogEntry) => Promise<void>;
  readonly signal?: AbortSignal;
  readonly now?: () => number;
}

const FINISH_NOW = '도구를 더 쓸 수 없다. 지금까지 조회한 것만으로 답한다.';

function historyMessages(history: TurnInput['history']): Anthropic.MessageParam[] {
  const recent = history.slice(-HISTORY_MAX).map((h) => ({ role: h.role, content: h.text.slice(0, HISTORY_TEXT_MAX) }));
  // 첫 메시지는 손님의 것이어야 한다
  while (recent[0]?.role === 'assistant') recent.shift();
  return recent;
}

/** 다시 시도해서 나아질 오류인가 — 한도·서버 문제·연결은 그렇고, 잘못된 요청은 아니다 */
function retryable(error: unknown): boolean {
  if (error instanceof Anthropic.APIConnectionError) return true;
  if (error instanceof Anthropic.APIError) return error.status === 429 || (error.status ?? 0) >= 500;
  return false;
}

/**
 * 직접 짠 도구 호출 고리. 이벤트를 하나씩 내보낸다(라우트가 SSE 로 흘린다).
 *
 * - 글자 조각은 오는 대로 `text` 로. 끝난 응답의 stop_reason 을 본다.
 * - `tool_use` 면 도구를 함께 돌리고, 결과를 **한 사용자 메시지에 모아** 붙인다. 응답은 생각 블록까지
 *   **그대로** 다시 붙인다 — 이 모델은 고친 생각 블록을 받아들이지 않는다.
 * - 라운드 여섯을 넘으면 도구를 끄고(`tool_choice: none`) 마무리 한 번. 시한이 지나면 아무 호출도 하지 않는다.
 * - 손님이 닫으면(signal) 더 부르지 않고 조용히 끝난다.
 * - API 오류는 `error` 하나로 끝난다(done 없음). 모르는 내용을 화면에 보내지 않는다.
 */
export async function* runAssistantTurn(input: TurnInput, deps: TurnDeps): AsyncGenerator<AssistantEvent> {
  const now = deps.now ?? Date.now;
  const deadline = now() + TURN_BUDGET_MS;
  const ctx: ToolContext = {
    userId: input.userId, locale: input.locale, cart: input.cart, port: deps.port, provenance: createProvenance(),
  };
  const messages: Anthropic.MessageParam[] = [
    ...historyMessages(input.history),
    { role: 'user', content: buildUserTurn(input.question, input.productSlug, input.cart.length) },
  ];
  const system = assistantSystem(input.locale);
  const tools = assistantToolDefs();
  let rounds = 0;

  while (true) {
    if (deps.signal?.aborted) return;
    if (now() >= deadline) {
      yield { type: 'notice', key: 'assistant.notice.timeUp' };
      yield { type: 'done' };
      return;
    }
    const finishing = rounds >= MAX_TOOL_ROUNDS;
    if (finishing) messages.push({ role: 'user', content: FINISH_NOW });

    const started = now();
    let message: Anthropic.Message;
    try {
      const stream = deps.client.messages.stream(
        {
          model: AI_MODEL,
          max_tokens: ASSISTANT_MAX_TOKENS,
          system,
          messages,
          tools,
          output_config: { effort: 'low' },
          ...(finishing ? { tool_choice: { type: 'none' as const } } : {}),
        },
        { timeout: Math.max(deadline - now(), 0) + CALL_GRACE_MS, maxRetries: 0, ...(deps.signal ? { signal: deps.signal } : {}) },
      );
      for await (const event of stream) {
        if (event.type === 'content_block_delta' && event.delta.type === 'text_delta') {
          yield { type: 'text', delta: event.delta.text };
        }
      }
      message = await stream.finalMessage();
    } catch (error) {
      await record(deps, input.userId, AI_MODEL, 0, 0, now() - started, 'error');
      if (deps.signal?.aborted) return;
      console.error('[assistant] 호출 실패', { error });
      yield {
        type: 'error',
        code: 'ASSISTANT_FAILED',
        message: createTranslator(input.locale)('err.assistant.failed'),
        retryable: retryable(error),
      };
      return;
    }

    const outcome: AiOutcome = message.stop_reason === 'refusal' ? 'refusal' : message.stop_reason === 'max_tokens' ? 'max_tokens' : 'ok';
    await record(deps, input.userId, message.model, message.usage.input_tokens, message.usage.output_tokens, now() - started, outcome);
    if (deps.signal?.aborted) return;

    if (message.stop_reason === 'refusal') {
      yield { type: 'notice', key: 'assistant.notice.refused' };
      yield { type: 'done' };
      return;
    }
    if (message.stop_reason === 'max_tokens') {
      // 잘린 도구 입력은 그럴듯한 반쪽일 수 있다 — 돌리지 않는다
      yield { type: 'notice', key: 'assistant.notice.truncated' };
      yield { type: 'done' };
      return;
    }

    const uses = message.content.filter((b): b is Anthropic.ToolUseBlock => b.type === 'tool_use');
    if (message.stop_reason !== 'tool_use' || uses.length === 0 || finishing) {
      yield { type: 'done' };
      return;
    }

    for (const use of uses) yield { type: 'tool-start', tool: use.name, progressKey: progressKeyOf(use.name) };
    const outcomes = await Promise.all(uses.map((use) => runTool(use.name, use.input, ctx)));
    for (const [i, use] of uses.entries()) {
      const out = outcomes[i]!;
      yield { type: 'tool-end', tool: use.name, ok: !out.isError };
      for (const card of out.cards) yield { type: 'card', card };
    }

    messages.push({ role: 'assistant', content: message.content });
    messages.push({
      role: 'user',
      content: uses.map((use, i) => ({
        type: 'tool_result' as const,
        tool_use_id: use.id,
        content: outcomes[i]!.content,
        is_error: outcomes[i]!.isError,
      })),
    });
    rounds += 1;
    if (rounds >= MAX_TOOL_ROUNDS) yield { type: 'notice', key: 'assistant.notice.roundsUp' };
  }
}

async function record(
  deps: TurnDeps, userId: string, model: string, inputTokens: number, outputTokens: number, latencyMs: number, outcome: AiOutcome,
): Promise<void> {
  try {
    await deps.log({
      kind: 'assistant', targetId: userId, model, promptVersion: ASSISTANT_PROMPT_VERSION,
      inputTokens, outputTokens, latencyMs: Math.round(latencyMs), outcome,
    });
  } catch {
    // 기록 때문에 답을 잃지 않는다
  }
}
