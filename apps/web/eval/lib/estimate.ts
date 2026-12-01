import type Anthropic from '@anthropic-ai/sdk';
import { AI_MODEL } from '../../src/lib/ai/client';
import { estimateCostUsd } from '../../src/lib/ai/pricing';

export interface PlannedCall {
  readonly system: string;
  readonly user: string;
  /** 출력 토큰 가정치. 판정 200 · 요약 2,000 · 채점 300 */
  readonly expectedOutput: number;
}

/**
 * 돌리기 전에 비용을 어림한다. 입력은 토큰 세기 창구로 정확히 세고(돈이 들지 않는다),
 * 출력은 가정치를 쓴다 — 그래서 어림이다. 실제 비용은 결과 파일에 적힌다.
 */
export async function estimateRun(
  client: Anthropic,
  calls: readonly PlannedCall[],
): Promise<{ calls: number; inputTokens: number; outputTokens: number; costUsd: number | null }> {
  let inputTokens = 0;
  let outputTokens = 0;
  for (const call of calls) {
    const counted = await client.messages.countTokens({
      model: AI_MODEL,
      system: call.system,
      messages: [{ role: 'user', content: call.user }],
    });
    inputTokens += counted.input_tokens;
    outputTokens += call.expectedOutput;
  }
  return { calls: calls.length, inputTokens, outputTokens, costUsd: estimateCostUsd(AI_MODEL, inputTokens, outputTokens) };
}
