import 'server-only';
import Anthropic from '@anthropic-ai/sdk';

/**
 * Claude 클라이언트.
 *
 * **키가 없으면 꺼진다.** 크론과 관리자 단추는 503 으로 거절하고 상품 화면은 요약 자리를
 * 그리지 않는다. `CRON_SECRET` 이 없을 때 배치를 열어 두지 않는 것과 같은 태도다 — 설정을
 * 빠뜨렸을 때 조용히 이상하게 도는 쪽이 훨씬 나쁘다.
 */

/** 요약과 판정에 쓰는 모델. 실제로 응답한 모델은 응답의 model 을 읽는다(거절되면 바뀔 수 있다) */
export const AI_MODEL = 'claude-opus-5-5';

/** 키가 있는가. 화면은 클라이언트를 만들 필요 없이 이것만 본다 */
export function isAiConfigured(): boolean {
  return Boolean(process.env['ANTHROPIC_API_KEY']);
}

export function getAnthropic(): Anthropic | null {
  const apiKey = process.env['ANTHROPIC_API_KEY'];
  if (!apiKey) return null;
  return new Anthropic({ apiKey });
}

/**
 * 키가 없어 AI 일을 할 수 없다. 다른 도메인 오류처럼 `code`·`status`·사전 열쇠 `message` 를
 * 가진다 — 창구는 `apiError` 로, 배치는 `cronRoute` 가 상태와 코드를 그대로 실어 돌려보낸다.
 */
export class AiNotConfiguredError extends Error {
  readonly status = 503;
  readonly code = 'AI_NOT_CONFIGURED';

  constructor() {
    super('err.ai.notConfigured');
    this.name = 'AiNotConfiguredError';
  }
}
