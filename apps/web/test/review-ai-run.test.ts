import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 리뷰 AI 실행 경로 — 크론과 관리자 단추가 runReviewAi 하나를 부른다.
 *
 * 판정을 먼저 끝내고 요약을 돌린다. 요약의 재료가 OK 판정이라, 순서가 뒤집히면 새 리뷰는
 * 한 번 늦게 요약에 들어가고 의심 리뷰가 빠지는 것도 한 번 늦는다. 키가 없으면 열어 두지
 * 않고 503 이다. 단추는 운영진만 — 가맹점도 review:read 를 갖고 있지만 이 일은 플랫폼 전체에
 * 돈을 쓴다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getActor = session.getActor;

const audit = vi.hoisted(() => ({ recordAudit: vi.fn<(...a: any[]) => any>() }));
vi.mock('~/lib/audit', () => audit);

const order: string[] = [];
const stores = vi.hoisted(() => ({
  judgePending: vi.fn<(...a: any[]) => any>(),
  refreshDigests: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('~/lib/review-ai/judge-store', () => ({ judgePending: stores.judgePending }));
vi.mock('~/lib/review-ai/digest-store', () => ({ refreshDigests: stores.refreshDigests }));

const { runReviewAi, RUN_LIMITS } = await import('~/lib/review-ai/run');
const { POST } = await import('~/app/api/admin/review-ai/run/route');
const cron = await import('~/app/api/cron/review-ai/route');

const SECRET = 'aVeryLongCronSecretValue123456==';
const admin: Actor = { id: 'u-admin', role: 'ADMIN', merchantId: null };
const merchant: Actor = { id: 'u-m', role: 'MERCHANT', merchantId: 'm-1' };

const verdicts = { judged: 2, failed: 1, deferred: 0 };
const digests = { generated: 1, failed: 0, deferred: 0 };

function post(body: unknown = {}) {
  return new Request('http://localhost/api/admin/review-ai/run', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  order.length = 0;
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  vi.stubEnv('CRON_SECRET', SECRET);
  stores.judgePending.mockImplementation(async () => {
    await new Promise((resolve) => setTimeout(resolve, 5));
    order.push('judge:end');
    return verdicts;
  });
  stores.refreshDigests.mockImplementation(async () => {
    order.push('digest:start');
    return digests;
  });
  getActor.mockResolvedValue(admin);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('runReviewAi', () => {
  it('키가 없으면 AI_NOT_CONFIGURED 로 던진다', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    await expect(runReviewAi(RUN_LIMITS.manual)).rejects.toMatchObject({ code: 'AI_NOT_CONFIGURED', status: 503 });
    expect(stores.judgePending).not.toHaveBeenCalled();
  });

  it('판정이 끝난 뒤에 요약을 시작한다', async () => {
    const report = await runReviewAi(RUN_LIMITS.manual);
    expect(order).toEqual(['judge:end', 'digest:start']);
    expect(report).toEqual({ verdicts, digests });
  });

  it('둘에 같은 시한과 각자의 상한, 같은 상품을 준다', async () => {
    const before = Date.now();
    await runReviewAi({ maxProducts: 3, maxReviews: 30, budgetMs: 20_000, productId: 'p1' });

    const j = stores.judgePending.mock.calls[0]![0];
    const d = stores.refreshDigests.mock.calls[0]![0];
    expect(j.deadline).toBe(d.deadline);
    expect(j.deadline).toBeGreaterThanOrEqual(before + 20_000);
    expect(j.deadline).toBeLessThan(before + 21_000);
    expect(j).toMatchObject({ max: 30, productId: 'p1' });
    expect(d).toMatchObject({ max: 3, productId: 'p1' });
  });

  it('상한은 스펙의 값', () => {
    expect(RUN_LIMITS).toEqual({
      cron: { maxProducts: 20, maxReviews: 200, budgetMs: 45_000 },
      manual: { maxProducts: 3, maxReviews: 30, budgetMs: 20_000 },
    });
  });
});

describe('관리자 실행 창구', () => {
  it('로그인하지 않았으면 401', async () => {
    getActor.mockResolvedValue(null);
    const res = await POST(post());
    expect(res.status).toBe(401);
    expect(stores.judgePending).not.toHaveBeenCalled();
  });

  it('review:read 만 가진 가맹점은 403 이고 돌리지 않는다', async () => {
    getActor.mockResolvedValue(merchant);
    const res = await POST(post());
    expect(res.status).toBe(403);
    expect(stores.judgePending).not.toHaveBeenCalled();
  });

  it('운영진이면 manual 한도로 돌리고 기록을 남긴다', async () => {
    const res = await POST(post({ productId: 'p1' }));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ verdicts, digests });
    expect(stores.judgePending.mock.calls[0]![0]).toMatchObject({ max: 30, productId: 'p1' });
    expect(stores.refreshDigests.mock.calls[0]![0]).toMatchObject({ max: 3 });
    expect(audit.recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      actor: admin, action: 'review-ai.run', targetType: 'review', targetId: 'p1', after: { verdicts, digests },
    }));
  });

  it('상품을 안 주면 기록 대상은 review-ai', async () => {
    await POST(post());
    expect(audit.recordAudit.mock.calls[0]![0].targetId).toBe('review-ai');
    expect(stores.judgePending.mock.calls[0]![0].productId).toBeUndefined();
  });

  it('키가 없으면 503', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const res = await POST(post());
    expect(res.status).toBe(503);
    // 문구는 사전 열쇠가 아니라 이 요청의 말로 나간다
    expect(await res.json()).toEqual({
      code: 'AI_NOT_CONFIGURED',
      message: 'AI 키(ANTHROPIC_API_KEY)가 설정되지 않아 실행할 수 없습니다.',
    });
  });

  it('productId 가 문자열이 아니면 400', async () => {
    const res = await POST(post({ productId: 42 }));
    expect(res.status).toBe(400);
    expect(stores.judgePending).not.toHaveBeenCalled();
  });
});

describe('크론', () => {
  const req = () => new Request('http://localhost/api/cron/review-ai', { headers: { authorization: `Bearer ${SECRET}` } });

  it('cron 한도로 돌리고, 한 일이 있으면 기록한다', async () => {
    const res = await cron.GET(req());

    expect(res.status).toBe(200);
    expect(stores.judgePending.mock.calls[0]![0]).toMatchObject({ max: 200 });
    expect(stores.refreshDigests.mock.calls[0]![0]).toMatchObject({ max: 20 });
    expect(audit.recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'review-ai.run', targetType: 'review', targetId: 'review-ai',
    }));
    expect(cron.maxDuration).toBe(60);
  });

  it('한 일이 없으면 기록하지 않는다', async () => {
    stores.judgePending.mockResolvedValue({ judged: 0, failed: 0, deferred: 0 });
    stores.refreshDigests.mockResolvedValue({ generated: 0, failed: 0, deferred: 0 });
    await cron.GET(req());
    expect(audit.recordAudit).not.toHaveBeenCalled();
  });

  it('미룬 것만 있어도 기록한다', async () => {
    stores.judgePending.mockResolvedValue({ judged: 0, failed: 0, deferred: 5 });
    stores.refreshDigests.mockResolvedValue({ generated: 0, failed: 0, deferred: 0 });
    await cron.GET(req());
    expect(audit.recordAudit).toHaveBeenCalledTimes(1);
  });

  it('키가 없으면 503', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    const res = await cron.GET(req());
    expect(res.status).toBe(503);
  });
});
