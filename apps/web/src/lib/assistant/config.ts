import 'server-only';
import { prisma } from '@shop/db';
import { isAiConfigured } from '~/lib/ai/client';

/**
 * 쇼핑 도우미의 문.
 *
 * **키만 넣어서는 열리지 않는다.** 리뷰 AI 를 돌리려고 `ANTHROPIC_API_KEY` 를 넣는 순간 손님 대화창이
 * 같이 열리면, 질문 하나에 모델 호출이 일곱 번까지 나가는 창구가 무방비로 열린다. 도우미는 전용
 * 스위치 `ASSISTANT_ENABLED=1` 까지 있어야 켜진다. 값은 `'1'` 만 받는다 — `'true'` 를 켜짐으로 읽기
 * 시작하면 `'false'` 도 문자열이라 켜짐으로 읽는 실수가 따라온다.
 */
export function isAssistantEnabled(): boolean {
  return isAiConfigured() && process.env['ASSISTANT_ENABLED'] === '1';
}

/**
 * 사람마다 KST 하루에 도우미 호출 100번. 질문 하나에 호출이 한 번에서 일곱 번이니 질문으로는
 * 대략 15~30개다. 분당 속도 제한은 인스턴스마다 메모리에 있는 과속방지턱이라 비용의 벽이 못 된다 —
 * 이 상한이 벽이다.
 */
export const ASSISTANT_DAILY_CALL_LIMIT = 100;

const KST_OFFSET_MS = 9 * 60 * 60 * 1000;
const DAY_MS = 24 * 60 * 60 * 1000;

/** 그 시각이 속한 KST 날의 0시(UTC 시각으로) */
export function startOfKstDay(now: Date): Date {
  const kst = now.getTime() + KST_OFFSET_MS;
  return new Date(kst - (kst % DAY_MS) - KST_OFFSET_MS);
}

/** 이 사람이 오늘(KST) 부른 도우미 호출 수. 호출 기록 표가 원본이다 */
export async function countTodayCalls(userId: string, now: Date = new Date()): Promise<number> {
  return prisma.aiCallLog.count({
    where: { kind: 'assistant', targetId: userId, createdAt: { gte: startOfKstDay(now) } },
  });
}

/** 도우미가 꺼져 있다. 다른 도메인 오류처럼 apiError 가 번역해 내보낸다 */
export class AssistantDisabledError extends Error {
  readonly status = 503;
  readonly code = 'ASSISTANT_DISABLED';

  constructor() {
    super('err.assistant.disabled');
    this.name = 'AssistantDisabledError';
  }
}

/** 오늘의 상한을 다 썼다 */
export class AssistantDailyLimitError extends Error {
  readonly status = 429;
  readonly code = 'ASSISTANT_DAILY_LIMIT';

  constructor() {
    super('err.assistant.dailyLimit');
    this.name = 'AssistantDailyLimitError';
  }
}
