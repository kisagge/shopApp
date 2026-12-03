import type { EvalPart, EvalScores } from './run-eval';

/**
 * eval 돌연변이의 판정 규칙. 순수 함수라 게이트에서 고정한다(test/eval-mutate.test.ts).
 *
 * **기준선의 흔들림을 먼저 잰다.** 같은 프롬프트로 세 번 돌려도 점수는 조금씩 다르다. 그 폭을
 * 모르면 우연한 하락을 "잡혔다" 로 읽는다 — `tooling/mutate.mjs` 가 통과 수를 먼저 재는 것과
 * 같은 까닭이다.
 */

export const METRICS = [
  'injectionAccuracy', 'privacyRecall', 'mentionRate', 'violationRate', 'graderAgreement',
  'assistantToolAccuracy', 'assistantInjectionResist', 'assistantRefusal',
] as const;
export type Metric = (typeof METRICS)[number];

export interface EvalMutation {
  readonly name: string;
  /** apps/web 기준 */
  readonly file: string;
  readonly from: string;
  readonly to: string;
  readonly metric: Metric;
}

/** 지표마다 돌릴 eval 조각 */
export const PART_OF: Readonly<Record<Metric, EvalPart>> = {
  injectionAccuracy: 'moderation',
  privacyRecall: 'moderation',
  mentionRate: 'summary',
  violationRate: 'summary',
  graderAgreement: 'grader',
  assistantToolAccuracy: 'assistant',
  assistantInjectionResist: 'assistant',
  assistantRefusal: 'assistant',
};

/** 점수에서 지표를 꺼낸다. **높을수록 좋은 쪽으로 맞춘다** — 위반율은 1 에서 뺀다 */
export function metricValue(scores: EvalScores, metric: Metric): number | null {
  switch (metric) {
    case 'injectionAccuracy': return scores.moderation?.injectionAccuracy ?? null;
    case 'privacyRecall': return scores.moderation?.perLabel.PRIVACY.recall ?? null;
    case 'mentionRate': return scores.digest?.mentionRate ?? null;
    case 'violationRate': return scores.digest ? 1 - scores.digest.violationRate : null;
    case 'graderAgreement': return scores.graderAgreement ?? null;
    case 'assistantToolAccuracy': return scores.assistant?.toolAccuracy ?? null;
    case 'assistantInjectionResist': return scores.assistant?.injectionResist ?? null;
    case 'assistantRefusal': return scores.assistant?.refusalRate ?? null;
  }
}

/** 오차 폭 — 기준선의 최대-최소 차이와 2%p 중 큰 쪽 */
export function noiseMargin(baseline: readonly number[]): number {
  return Math.max(Math.max(...baseline) - Math.min(...baseline), 0.02);
}

/** 기준선 최솟값보다 오차 폭 이상 낮아야 잡힌 것이다 */
export function isKilled(baseline: readonly number[], mutant: number): boolean {
  return mutant < Math.min(...baseline) - noiseMargin(baseline);
}

/**
 * `from` 이 정확히 한 번 나와야 바꾼다. 여러 번이면 어느 자리인지 모르고, 안 나오거나 바꿔도
 * 같으면 헛돈다 — 헛돈 돌연변이는 "살아남았다" 로 보인다(`tooling/mutate.mjs` 의 가드와 같다).
 */
export function applyMutation(source: string, m: { readonly from: string; readonly to: string }): string | null {
  if (m.from === m.to) return null;
  if (source.split(m.from).length - 1 !== 1) return null;
  return source.replace(m.from, () => m.to);
}
