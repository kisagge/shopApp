import 'server-only';
import { AiNotConfiguredError, getAnthropic } from '~/lib/ai/client';
import { refreshDigests, type DigestReport } from './digest-store';
import { judgePending, type JudgeReport } from './judge-store';

/**
 * 한 번 실행의 상한. **지켜야 하는 값이 아니라 넘지 않는 값이다.**
 *
 * 시한(budgetMs)이 먼저 닿으면 그 자리에서 새 일을 멈춘다. 남은 일은 다음 실행이 한다 —
 * 판정도 요약도 여러 번 돌아도 결과가 같다. 라우트의 maxDuration(60초)보다 넉넉히 짧게 잡아,
 * 하던 일을 마치고 저장할 틈을 남긴다.
 */
export const RUN_LIMITS = {
  cron: { maxProducts: 20, maxReviews: 200, budgetMs: 45_000 },
  manual: { maxProducts: 3, maxReviews: 30, budgetMs: 20_000 },
} as const;

export interface RunReport {
  readonly verdicts: JudgeReport;
  readonly digests: DigestReport;
}

/**
 * 판정을 먼저 끝내고 요약을 돌린다. 크론과 관리자 단추가 이것 하나를 부른다.
 *
 * **순서가 뜻이다.** 요약의 재료는 OK 판정이라, 거꾸로 돌면 새 리뷰는 한 번 늦게 요약에
 * 들어가고 의심 리뷰가 요약에서 빠지는 것도 한 번 늦는다. 둘은 같은 시한을 나눠 쓴다.
 */
export async function runReviewAi(opts: {
  readonly maxProducts: number;
  readonly maxReviews: number;
  readonly budgetMs: number;
  readonly productId?: string;
}): Promise<RunReport> {
  const client = getAnthropic();
  if (!client) throw new AiNotConfiguredError();

  const deadline = Date.now() + opts.budgetMs;
  const scope = opts.productId ? { productId: opts.productId } : {};
  /*
   * **차례가 필요하다 — 나란히 돌리지 않는다.**
   *
   * 요약은 **보이는 리뷰**로 만든다. 판정이 먼저 끝나야 그 판정으로 숨은 리뷰가 빠지고, 그
   * 뒤에 요약이 돌아야 숨긴 글이 요약에 섞이지 않는다. 둘의 의존은 값이 아니라 DB 를 지나가므로
   * 코드만 봐서는 바꿔도 되는 것처럼 보인다 — 그래서 적어 둔다.
   *
   * 시간 예산(`deadline`)도 하나다. 나란히 돌리면 둘이 같은 예산을 다투고, 모델 호출이 한꺼번에
   * 두 배로 나간다.
   */
  const verdicts = await judgePending({ client, max: opts.maxReviews, deadline, ...scope });
  const digests = await refreshDigests({ client, max: opts.maxProducts, deadline, ...scope });
  return { verdicts, digests };
}

/** 한 일이 하나라도 있었는가 — 아무 일도 없던 날까지 기록하면 정작 봐야 할 줄이 묻힌다 */
export function didAnything(report: RunReport): boolean {
  const { verdicts: v, digests: d } = report;
  return v.judged + v.failed + v.deferred + d.generated + d.failed + d.deferred > 0;
}
