import { cronRoute } from '~/lib/cron';
import { RUN_LIMITS, didAnything, runReviewAi } from '~/lib/review-ai/run';

/**
 * 리뷰 AI 배치 — 판정이 필요한 리뷰를 판정하고, 낡은 요약을 다시 만든다.
 * 매일 KST 07:00 (UTC 22:00 전날) 에 돈다.
 *
 * 시각은 다른 배치와 겹치지 않는 자리다. 판정이 요약보다 먼저 돈다 — 요약의 재료가 OK 판정이다.
 *
 * **키가 없으면 503 이다.** 열어 두지 않는다 — 설정을 빠뜨렸을 때 조용히 아무것도 안 하는
 * 배치는 며칠 동안 아무도 모른다.
 *
 * 시한(45초)이 닿으면 새 일을 멈추고, 남은 일은 다음 날 한다. 여러 번 돌아도 결과가 같다.
 */
export const maxDuration = 60;

export const GET = cronRoute('review-ai', async () => {
  const report = await runReviewAi(RUN_LIMITS.cron);
  return {
    body: report,
    audits: didAnything(report)
      ? [{ action: 'review-ai.run', targetType: 'review' as const, targetId: 'review-ai', after: report }]
      : [],
  };
});
