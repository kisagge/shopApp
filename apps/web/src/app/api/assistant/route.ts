import { NextResponse } from 'next/server';
import { getSessionUser } from '@shop/auth/session';
import { getAnthropic } from '~/lib/ai/client';
import { recordAiCall } from '~/lib/ai/call-log';
import { apiError, unauthorized } from '~/lib/api/respond';
import { readBody } from '~/lib/api/read-body';
import {
  ASSISTANT_DAILY_CALL_LIMIT, AssistantDailyLimitError, AssistantDisabledError, countTodayCalls, isAssistantEnabled,
} from '~/lib/assistant/config';
import { encodeEvent } from '~/lib/assistant/events';
import { runAssistantTurn } from '~/lib/assistant/loop';
import { liveShopPort } from '~/lib/assistant/port-live';
import { assistantRequestSchema } from '~/lib/assistant/request';
import { enforceRateLimit } from '~/lib/rate-limit';

/** 고리의 시한(35초) + 호출 여유(10초) = 45초 < 60 */
export const maxDuration = 60;

/**
 * 쇼핑 도우미 창구. 로그인 → 스위치 → 속도 제한 → 하루 상한 → 몸통을 지나야 흐른다.
 *
 * 응답은 SSE 다. 손님이 패널을 닫으면(본문 읽기 취소) 고리에 넘긴 signal 이 꺼져 더 부르지 않는다.
 * 요청 자체가 끊겨도(request.signal) 같다.
 */
export async function POST(request: Request): Promise<Response> {
  const user = await getSessionUser(request.headers);
  if (!user) return await unauthorized();

  const client = getAnthropic();
  if (!isAssistantEnabled() || !client) return await apiError(new AssistantDisabledError());

  const limited = await enforceRateLimit('assistant', request, user.id);
  if (limited) return limited;

  // 하루 상한이 비용의 벽이다 — 속도 제한은 인스턴스마다 메모리에 있는 과속방지턱이다
  const used = await countTodayCalls(user.id);
  if (used >= ASSISTANT_DAILY_CALL_LIMIT) {
    return await apiError(new AssistantDailyLimitError());
  }

  const parsed = await readBody(request, assistantRequestSchema);
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  const controller = new AbortController();
  const abort = () => controller.abort();
  request.signal?.addEventListener('abort', abort);

  const encoder = new TextEncoder();
  const turn = runAssistantTurn(
    {
      userId: user.id,
      history: body.messages,
      question: body.question,
      productSlug: body.productSlug,
      cart: body.cart,
      locale: body.locale,
    },
    // 한 질문이 일곱 번까지 부른다 — 남은 수를 넘겨 부르지 않게 고리에 넘긴다
    { client, port: liveShopPort, log: recordAiCall, signal: controller.signal, callsLeft: ASSISTANT_DAILY_CALL_LIMIT - used },
  );

  const stream = new ReadableStream<Uint8Array>({
    async pull(sink) {
      try {
        const next = await turn.next();
        if (next.done) {
          request.signal?.removeEventListener('abort', abort);
          sink.close();
          return;
        }
        sink.enqueue(encoder.encode(encodeEvent(next.value)));
      } catch (error) {
        // 고리는 스스로 던지지 않는다 — 여기 오면 버그다. 화면에는 닫힌 흐름으로 보인다
        console.error('[assistant] 흐름 실패', { error });
        sink.close();
      }
    },
    async cancel() {
      abort();
      await turn.return(undefined);
    },
  });

  return new NextResponse(stream, {
    headers: { 'content-type': 'text/event-stream; charset=utf-8', 'cache-control': 'no-store' },
  });
}
