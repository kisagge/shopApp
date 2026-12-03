import 'server-only';
import { prisma } from '@shop/db';
import { estimateCostUsd } from '~/lib/ai/pricing';
import { DIGEST_PROMPT_VERSION } from '~/lib/review-ai/prompts';
import { isDigestStale, judgedLabel } from '~/lib/review-ai/rules';

/** 의심 목록 한 쪽 크기 */
export const SUSPECT_PAGE_SIZE = 25;

export interface SuspectVerdict {
  readonly reviewId: string;
  readonly label: string;
  readonly evidence: string;
  readonly reason: string;
  readonly content: string;
  readonly productName: string;
  readonly productSlug: string;
  readonly createdAt: Date;
}

/**
 * AI 가 의심한 리뷰. 판정이 끝난 비OK 중 **아직 내려가지 않은 글**뿐이다 — 이미 처리한
 * 글이 목록에 남으면 같은 일을 두 번 보게 된다. 처리는 기존 리뷰 관리 화면에서 한다.
 */
export async function getSuspectVerdicts(page: number): Promise<{ items: SuspectVerdict[]; total: number }> {
  const where = { status: 'judged', label: { not: 'OK' }, review: { deletedAt: null } };
  const [rows, total] = await Promise.all([
    prisma.reviewVerdict.findMany({
      where,
      select: {
        reviewId: true, label: true, evidence: true, reason: true,
        review: { select: { content: true, createdAt: true, product: { select: { name: true, slug: true } } } },
      },
      orderBy: { updatedAt: 'desc' },
      skip: (Math.max(page, 1) - 1) * SUSPECT_PAGE_SIZE,
      take: SUSPECT_PAGE_SIZE,
    }),
    prisma.reviewVerdict.count({ where }),
  ]);

  return {
    total,
    items: rows.map((row) => ({
      reviewId: row.reviewId,
      label: row.label ?? '',
      evidence: row.evidence ?? '',
      reason: row.reason ?? '',
      content: row.review.content,
      productName: row.review.product.name,
      productSlug: row.review.product.slug,
      createdAt: row.review.createdAt,
    })),
  };
}

/** 판정에 실패한 리뷰. 세 번 실패하면 프롬프트가 바뀔 때까지 쉰다 — 무엇이 쉬는지 보여야 한다 */
export async function getFailedVerdicts(): Promise<
  { reviewId: string; attempts: number; lastError: string | null; productName: string }[]
> {
  const rows = await prisma.reviewVerdict.findMany({
    where: { status: 'failed' },
    select: { reviewId: true, attempts: true, lastError: true, review: { select: { product: { select: { name: true } } } } },
    orderBy: { updatedAt: 'desc' },
    take: 50,
  });
  return rows.map((row) => ({
    reviewId: row.reviewId, attempts: row.attempts, lastError: row.lastError, productName: row.review.product.name,
  }));
}

/**
 * 요약 상태. 최신·낡음은 배치와 **같은 낡음 규칙**으로 센다 — 화면이 따로 셈하면 배치가 할 일과
 * 화면이 말하는 일이 어긋난다. 마지막 시도가 실패한 요약은 따로 센다(낡음과 겹칠 수 있다).
 */
export async function getDigestStatus(): Promise<{ fresh: number; stale: number; failed: number }> {
  const digests = await prisma.reviewDigest.findMany({
    select: {
      productId: true, sourceReviewCount: true, inputReviewIds: true, promptVersion: true, generatedAt: true,
      lastError: true, product: { select: { reviewCount: true } },
    },
  });

  const ids = [...new Set(digests.flatMap((digest) => digest.inputReviewIds))];
  const inputs = await prisma.review.findMany({
    where: { id: { in: ids } },
    select: { id: true, editedAt: true, deletedAt: true, verdict: { select: { status: true, label: true } } },
  });
  const states = inputs.map((input) => ({
    id: input.id, editedAt: input.editedAt, deletedAt: input.deletedAt, label: judgedLabel(input.verdict),
  }));

  let fresh = 0;
  let stale = 0;
  let failed = 0;
  for (const digest of digests) {
    if (isDigestStale(digest, digest.product.reviewCount, states, DIGEST_PROMPT_VERSION)) stale += 1;
    else fresh += 1;
    if (digest.lastError) failed += 1;
  }
  return { fresh, stale, failed };
}

export interface AiUsage {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  /** 모르는 모델이 하나라도 섞이면 null — 0 으로 세면 실제보다 싸 보인다 */
  readonly costUsd: number | null;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly byOutcome: Readonly<Record<string, number>>;
}

/** 가까운 순위 백분위. 표본이 적을 때 없는 값을 지어내지 않는다 */
function percentile(sorted: readonly number[], p: number): number | null {
  if (sorted.length === 0) return null;
  return sorted[Math.ceil(p * sorted.length) - 1]!;
}

/** 최근 days 일의 호출 수·토큰·추정 비용·지연 */
export async function getAiUsage(days: number): Promise<AiUsage> {
  const since = new Date(Date.now() - days * 86_400_000);
  const rows = await prisma.aiCallLog.findMany({
    // 리뷰 AI 의 호출만 센다 — 도우미 대화(kind assistant)가 섞이면 이 화면의 비용과 지연이 흐려진다
    where: { createdAt: { gte: since }, kind: { in: ['verdict', 'digest'] } },
    select: { model: true, inputTokens: true, outputTokens: true, latencyMs: true, outcome: true },
  });

  let inputTokens = 0;
  let outputTokens = 0;
  let costUsd: number | null = 0;
  const byOutcome: Record<string, number> = {};
  for (const row of rows) {
    inputTokens += row.inputTokens;
    outputTokens += row.outputTokens;
    const cost = estimateCostUsd(row.model, row.inputTokens, row.outputTokens);
    costUsd = cost === null || costUsd === null ? null : costUsd + cost;
    byOutcome[row.outcome] = (byOutcome[row.outcome] ?? 0) + 1;
  }

  const latencies = rows.map((row) => row.latencyMs).sort((a, b) => a - b);
  return {
    calls: rows.length, inputTokens, outputTokens, costUsd,
    p50Ms: percentile(latencies, 0.5), p95Ms: percentile(latencies, 0.95), byOutcome,
  };
}
