import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 관리자 AI 화면의 조회 — 의심 목록, 실패, 요약 상태, 호출 비용.
 *
 * 의심 목록은 판정이 끝난 비OK 중 아직 내려가지 않은 글뿐이다. 비용은 모르는 모델이 하나라도
 * 섞이면 null 이다 — 0 으로 세면 실제보다 싸 보인다.
 */

const db = vi.hoisted(() => ({
  reviewVerdict: { findMany: vi.fn<(...a: any[]) => any>(), count: vi.fn<(...a: any[]) => any>() },
  reviewDigest: { findMany: vi.fn<(...a: any[]) => any>() },
  review: { findMany: vi.fn<(...a: any[]) => any>() },
  aiCallLog: { findMany: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { getSuspectVerdicts, getFailedVerdicts, getDigestStatus, getAiUsage, SUSPECT_PAGE_SIZE } =
  await import('~/lib/queries/admin-review-ai');
const { DIGEST_PROMPT_VERSION } = await import('~/lib/review-ai/prompts');

beforeEach(() => {
  vi.clearAllMocks();
  db.reviewVerdict.count.mockResolvedValue(0);
  db.reviewVerdict.findMany.mockResolvedValue([]);
  db.review.findMany.mockResolvedValue([]);
});

describe('getSuspectVerdicts', () => {
  it('판정이 끝난 비OK 중 내려가지 않은 글, 25개씩', async () => {
    await getSuspectVerdicts(2);
    const arg = db.reviewVerdict.findMany.mock.calls[0]![0];

    expect(SUSPECT_PAGE_SIZE).toBe(25);
    expect(arg.where).toEqual({ status: 'judged', label: { not: 'OK' }, review: { deletedAt: null } });
    expect(arg.skip).toBe(25);
    expect(arg.take).toBe(25);
    expect(db.reviewVerdict.count.mock.calls[0]![0].where).toEqual(arg.where);
  });

  it('상품 이름과 주소를 펼쳐 돌려준다', async () => {
    const createdAt = new Date('2026-11-01T00:00:00Z');
    db.reviewVerdict.findMany.mockResolvedValue([{
      reviewId: 'rv1', label: 'SPAM', evidence: 'SALE50', reason: '광고',
      review: { content: '코드 SALE50', createdAt, product: { name: '울 코트', slug: 'wool-coat' } },
    }]);
    db.reviewVerdict.count.mockResolvedValue(1);

    expect(await getSuspectVerdicts(1)).toEqual({
      total: 1,
      items: [{
        reviewId: 'rv1', label: 'SPAM', evidence: 'SALE50', reason: '광고',
        content: '코드 SALE50', productName: '울 코트', productSlug: 'wool-coat', createdAt,
      }],
    });
  });
});

describe('getFailedVerdicts', () => {
  it('실패한 판정, 최근 50', async () => {
    db.reviewVerdict.findMany.mockResolvedValue([
      { reviewId: 'rv1', attempts: 3, lastError: 'refusal: 거절', review: { product: { name: '울 코트' } } },
    ]);
    const rows = await getFailedVerdicts();

    const arg = db.reviewVerdict.findMany.mock.calls[0]![0];
    expect(arg.where).toEqual({ status: 'failed' });
    expect(arg.take).toBe(50);
    expect(rows).toEqual([{ reviewId: 'rv1', attempts: 3, lastError: 'refusal: 거절', productName: '울 코트' }]);
  });
});

describe('getDigestStatus', () => {
  it('낡음 규칙으로 최신·낡음을 세고, 실패는 따로 센다', async () => {
    const generatedAt = new Date('2026-11-10T00:00:00Z');
    const base = { promptVersion: DIGEST_PROMPT_VERSION, generatedAt, lastError: null };
    db.reviewDigest.findMany.mockResolvedValue([
      { ...base, productId: 'p1', sourceReviewCount: 5, inputReviewIds: ['a'], product: { reviewCount: 5 } },
      { ...base, productId: 'p2', sourceReviewCount: 5, inputReviewIds: ['b'], product: { reviewCount: 6 } },
      { ...base, productId: 'p3', sourceReviewCount: 5, inputReviewIds: ['c'], product: { reviewCount: 5 }, lastError: 'refusal' },
    ]);
    db.review.findMany.mockResolvedValue([
      { id: 'a', editedAt: null, deletedAt: null, verdict: { status: 'judged', label: 'OK' } },
      { id: 'b', editedAt: null, deletedAt: null, verdict: { status: 'judged', label: 'OK' } },
      { id: 'c', editedAt: null, deletedAt: null, verdict: { status: 'failed', label: 'OK' } },
    ]);

    expect(await getDigestStatus()).toEqual({ fresh: 1, stale: 2, failed: 1 });
  });
});

describe('getAiUsage', () => {
  const log = (over: Record<string, unknown>) => ({
    model: 'claude-opus-5-5', inputTokens: 0, outputTokens: 0, latencyMs: 0, outcome: 'ok', ...over,
  });

  it('지연 백분위는 가까운 순위로 — [100,200,300,400,1000] 이면 p50 300, p95 1000', async () => {
    db.aiCallLog.findMany.mockResolvedValue([100, 400, 1000, 200, 300].map((latencyMs) => log({ latencyMs })));
    const usage = await getAiUsage(7);
    expect(usage.p50Ms).toBe(300);
    expect(usage.p95Ms).toBe(1000);
    expect(usage.calls).toBe(5);
  });

  it('짝수 표본의 p50 은 가운데 둘 중 앞의 것 — [100,200,300,400] 이면 200', async () => {
    db.aiCallLog.findMany.mockResolvedValue([400, 100, 300, 200].map((latencyMs) => log({ latencyMs })));
    expect((await getAiUsage(7)).p50Ms).toBe(200);
  });

  it('토큰과 비용을 합하고 결과별로 센다', async () => {
    db.aiCallLog.findMany.mockResolvedValue([
      log({ inputTokens: 1_000_000, outputTokens: 0 }),
      log({ inputTokens: 0, outputTokens: 100_000, outcome: 'refusal' }),
    ]);
    const usage = await getAiUsage(7);
    expect(usage).toMatchObject({ inputTokens: 1_000_000, outputTokens: 100_000, byOutcome: { ok: 1, refusal: 1 } });
    expect(usage.costUsd).toBeCloseTo(6);
  });

  it('기록이 없으면 백분위 null, 비용 0', async () => {
    db.aiCallLog.findMany.mockResolvedValue([]);
    expect(await getAiUsage(7)).toEqual({
      calls: 0, inputTokens: 0, outputTokens: 0, costUsd: 0, p50Ms: null, p95Ms: null, byOutcome: {},
    });
  });

  it('모르는 모델이 섞이면 비용 null', async () => {
    db.aiCallLog.findMany.mockResolvedValue([log({ inputTokens: 10 }), log({ model: 'claude-unknown', inputTokens: 10 })]);
    expect((await getAiUsage(7)).costUsd).toBeNull();
  });

  it('리뷰 AI 호출만 센다 — 도우미 대화가 섞이면 비용과 지연이 흐려진다', async () => {
    db.aiCallLog.findMany.mockResolvedValue([]);
    await getAiUsage(7);
    expect(db.aiCallLog.findMany.mock.calls[0]![0].where.kind).toEqual({ in: ['verdict', 'digest'] });
  });

  it('days 일 전부터 읽는다', async () => {
    db.aiCallLog.findMany.mockResolvedValue([]);
    const before = Date.now();
    await getAiUsage(7);
    const since: Date = db.aiCallLog.findMany.mock.calls[0]![0].where.createdAt.gte;
    expect(before - since.getTime()).toBeGreaterThanOrEqual(7 * 86_400_000 - 1000);
    expect(before - since.getTime()).toBeLessThan(7 * 86_400_000 + 1000);
  });
});
