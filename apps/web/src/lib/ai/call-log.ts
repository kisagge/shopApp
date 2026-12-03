import 'server-only';
import { prisma } from '@shop/db';

export type AiCallKind = 'verdict' | 'digest' | 'eval-grader' | 'assistant';
export type AiOutcome = 'ok' | 'refusal' | 'max_tokens' | 'invalid' | 'error';

export interface AiCallLogEntry {
  readonly kind: AiCallKind;
  /** reviewId 또는 productId. eval 이면 사례 id */
  readonly targetId: string;
  /** 실제로 응답한 모델. 응답이 없으면 요청한 모델 */
  readonly model: string;
  readonly promptVersion: string;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly latencyMs: number;
  readonly outcome: AiOutcome;
}

/**
 * 호출 한 번을 남긴다. **실패를 삼킨다** — 기록 때문에 판정이 넘어지면 주객이 바뀐다.
 * 한 줄 빠지면 관리자 화면의 비용이 그만큼 적게 보일 뿐이다.
 */
export async function recordAiCall(entry: AiCallLogEntry): Promise<void> {
  try {
    await prisma.aiCallLog.create({ data: { ...entry } });
  } catch (error) {
    console.error('[ai] 호출 기록 실패', { kind: entry.kind, targetId: entry.targetId, error });
  }
}
