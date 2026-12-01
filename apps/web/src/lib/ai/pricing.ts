/**
 * 모델별 100만 토큰당 단가(달러).
 *
 * **단가는 바뀐다.** 그래서 한 곳에만 두고, eval 결과 파일에는 그때 쓴 표를 함께 적는다 —
 * 나중에 숫자를 비교할 때 단가가 바뀐 것인지 사용량이 바뀐 것인지 가릴 수 있어야 한다.
 */
export const PRICE_PER_MTOK: Readonly<Record<string, { readonly input: number; readonly output: number }>> = {
  'claude-opus-5-5': { input: 4, output: 20 },
};

/** 모르는 모델이면 null — 0 으로 세면 비용이 실제보다 적게 보인다 */
export function estimateCostUsd(model: string, inputTokens: number, outputTokens: number): number | null {
  const price = PRICE_PER_MTOK[model];
  if (!price) return null;
  return (inputTokens * price.input + outputTokens * price.output) / 1_000_000;
}
