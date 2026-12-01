import 'server-only';
import type Anthropic from '@anthropic-ai/sdk';
import { prisma } from '@shop/db';
import { recordAiCall } from '~/lib/ai/call-log';
import { digestOne } from './digest';
import { runPool } from './pool';
import { DIGEST_PROMPT_VERSION } from './prompts';
import {
  DIGEST_INPUT_LIMITS, DIGEST_MIN_REVIEWS, isDigestStale, isVerdictCurrent, judgedLabel, pickDigestInput,
  type DigestCandidate, type DigestState,
} from './rules';

export interface DigestReport {
  readonly generated: number;
  readonly failed: number;
  readonly deferred: number;
}

/**
 * 요약의 재료가 되는 리뷰. **판정이 끝났고 OK 인 것뿐이다.**
 *
 * 라벨만 보지 않고 상태도 본다 — 고친 리뷰를 다시 판정하다 실패하면 행에는 예전 OK 라벨이
 * 남는다. 그 글은 지금 내용으로는 아무도 확인하지 않았다.
 */
const JUDGED_OK = { is: { status: 'judged', label: 'OK' } };

/**
 * 낡은 요약을 찾아 다시 만든다.
 *
 * **실패해도 있던 요약은 지킨다.** 사유와 시각만 적는다 — 낡은 요약이 없는 요약보다 낫다.
 * 요약이 없던 상품이 실패하면 아무것도 쓰지 않는다. 다음 실행이 다시 해 본다.
 */
export async function refreshDigests(opts: {
  readonly client: Anthropic;
  readonly max: number;
  readonly deadline: number;
  readonly productId?: string;
  readonly concurrency?: number;
}): Promise<DigestReport> {
  const products = await prisma.product.findMany({
    where: { reviewCount: { gte: DIGEST_MIN_REVIEWS }, ...(opts.productId ? { id: opts.productId } : {}) },
    select: {
      id: true,
      reviewCount: true,
      reviewDigest: { select: { sourceReviewCount: true, inputReviewIds: true, promptVersion: true, generatedAt: true } },
    },
  });

  /*
   * **요약할 수 있는 상품만 자리를 차지한다.** 낡았어도 OK 리뷰가 다섯에 못 미치면 건너뛴다 —
   * 요약이 없는 상품은 늘 낡은 것으로 보이므로, 거르지 않으면 판정이 밀린 상품들이 상한(단추는 3)을
   * 먼저 채우고 "요약 0건" 을 되풀이한다. 재료는 여기서 읽어 일에 그대로 넘긴다.
   */
  const ready: { id: string; reviewCount: number; reviews: DigestCandidate[] }[] = [];
  for (const product of products) {
    if (ready.length >= opts.max) break;
    if (!(await isStale(product.reviewDigest, product.reviewCount))) continue;
    const reviews = await loadCandidates(product.id);
    if (reviews.length < DIGEST_MIN_REVIEWS) continue;
    ready.push({ id: product.id, reviewCount: product.reviewCount, reviews });
  }

  let generated = 0;
  let failed = 0;

  const { deferred } = await runPool(ready, opts.concurrency ?? 2, opts.deadline, async (product) => {
    const { reviews } = product;
    const result = await digestOne(opts.client, product.id, reviews, recordAiCall, { deadline: opts.deadline });
    const now = new Date();
    if (!result.ok) {
      failed += 1;
      await prisma.reviewDigest.updateMany({
        where: { productId: product.id },
        data: { lastError: `${result.outcome}: ${result.error}`, lastAttemptAt: now },
      });
      return;
    }

    const data = {
      body: result.body,
      sourceReviewCount: product.reviewCount,
      inputReviewIds: reviews.map((review) => review.id),
      model: result.model,
      promptVersion: DIGEST_PROMPT_VERSION,
      generatedAt: now,
      lastError: null,
      lastAttemptAt: now,
    };
    await prisma.reviewDigest.upsert({
      where: { productId: product.id },
      create: { productId: product.id, ...data },
      update: data,
    });
    generated += 1;
  });

  return { generated, failed, deferred };
}

async function isStale(digest: DigestState | null, reviewCount: number): Promise<boolean> {
  if (!digest) return true;
  const inputs = await prisma.review.findMany({
    where: { id: { in: [...digest.inputReviewIds] } },
    select: { id: true, editedAt: true, deletedAt: true, verdict: { select: { status: true, label: true } } },
  });
  return isDigestStale(
    digest,
    reviewCount,
    inputs.map((input) => ({ id: input.id, editedAt: input.editedAt, deletedAt: input.deletedAt, label: judgedLabel(input.verdict) })),
    DIGEST_PROMPT_VERSION,
  );
}

async function loadCandidates(productId: string) {
  const where = { productId, deletedAt: null, verdict: JUDGED_OK };
  // 판정 때의 editedAt 을 함께 읽는다 — 컬럼끼리 비교라 DB 가 거를 수 없어 읽은 뒤 거른다
  const select = {
    id: true, rating: true, sizeFit: true, content: true, editedAt: true, verdict: { select: { reviewEditedAt: true } },
  };
  const [recent, helpful] = await Promise.all([
    prisma.review.findMany({ where, select, orderBy: { createdAt: 'desc' }, take: DIGEST_INPUT_LIMITS.recent }),
    prisma.review.findMany({ where, select, orderBy: { helpfulCount: 'desc' }, take: DIGEST_INPUT_LIMITS.helpful }),
  ]);
  const current = (rows: typeof recent) => rows.filter((row) => row.verdict && isVerdictCurrent(row, row.verdict));
  // pickDigestInput 이 넷만 골라 새로 만든다 — 판정 시각은 밖으로 나가지 않는다
  return pickDigestInput(current(recent), current(helpful));
}
