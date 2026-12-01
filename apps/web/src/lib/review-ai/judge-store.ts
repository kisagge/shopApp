import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { prisma } from '@shop/db';
import { recordAiCall } from '~/lib/ai/call-log';
import { judgeOne } from './judge';
import { runPool } from './pool';
import { VERDICT_PROMPT_VERSION } from './prompts';
import { needsVerdict, type VerdictState } from './rules';

export interface JudgeReport {
  readonly judged: number;
  readonly failed: number;
  readonly deferred: number;
}

/**
 * 판정이 필요한 리뷰를 찾아 판정하고 저장한다.
 *
 * **실패도 행으로 남긴다.** 남기지 않으면 계속 실패하는 리뷰가 매 실행의 앞자리를 차지해
 * 다른 리뷰가 판정을 못 받는다. 같은 프롬프트로 세 번 실패하면 쉰다(needsVerdict).
 *
 * 시도 횟수는 증가 연산이 아니라 **이전 상태를 보고 계산한 값**으로 쓴다 — 프롬프트가
 * 바뀐 뒤의 실패는 1 부터 다시 세야 하는데, 증가만 하면 옛 프롬프트의 실패 셋을 안고
 * 시작해 새 프롬프트로는 한 번만 해 보고 쉬게 된다.
 *
 * 판정이 필요한지는 컬럼끼리 비교해야 해서(판정 때의 editedAt 대 지금의 editedAt) DB 가
 * 거를 수 없다. 지워지지 않은 리뷰의 작은 필드만 읽어 여기서 거른다 — 시연 규모에서는
 * 충분하고, 커지면 이 자리를 질의 하나로 바꾼다.
 */
export async function judgePending(opts: {
  readonly client: Anthropic;
  readonly max: number;
  readonly deadline: number;
  readonly productId?: string;
  readonly concurrency?: number;
}): Promise<JudgeReport> {
  const rows = await prisma.review.findMany({
    where: { deletedAt: null, ...(opts.productId ? { productId: opts.productId } : {}) },
    select: {
      id: true,
      content: true,
      editedAt: true,
      verdict: { select: { status: true, attempts: true, promptVersion: true, reviewEditedAt: true } },
    },
    orderBy: { createdAt: 'desc' },
  });

  const targets = rows
    .filter((review) => needsVerdict(review, review.verdict as VerdictState | null, VERDICT_PROMPT_VERSION))
    .slice(0, opts.max);

  let judged = 0;
  let failed = 0;

  const { deferred } = await runPool(targets, opts.concurrency ?? 4, opts.deadline, async (review) => {
    const prior = review.verdict as VerdictState | null;
    try {
      const result = await judgeOne(opts.client, review, recordAiCall, { deadline: opts.deadline });
      if (result.ok) {
        const data = {
          status: 'judged',
          attempts: 0,
          lastError: null,
          label: result.verdict.label,
          evidence: result.verdict.evidence,
          reason: result.verdict.reason,
          reviewEditedAt: review.editedAt,
          model: result.model,
          promptVersion: VERDICT_PROMPT_VERSION,
        };
        await prisma.reviewVerdict.upsert({
          where: { reviewId: review.id },
          create: { reviewId: review.id, ...data },
          update: data,
        });
        judged += 1;
        return;
      }
      await saveFailure(review.id, prior, `${result.outcome}: ${result.error}`);
    } catch (error) {
      await saveFailure(review.id, prior, error instanceof Error ? error.message : String(error)).catch(() => {});
    }
    failed += 1;
  });

  return { judged, failed, deferred };
}

async function saveFailure(reviewId: string, prior: VerdictState | null, lastError: string): Promise<void> {
  const carried = prior?.status === 'failed' && prior.promptVersion === VERDICT_PROMPT_VERSION ? prior.attempts : 0;
  await prisma.reviewVerdict.upsert({
    where: { reviewId },
    create: { reviewId, status: 'failed', attempts: 1, lastError, promptVersion: VERDICT_PROMPT_VERSION },
    update: { status: 'failed', attempts: carried + 1, lastError, promptVersion: VERDICT_PROMPT_VERSION },
  });
}
