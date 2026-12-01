import { describe, it, expect, vi, beforeEach } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * 리뷰 요약 — 호출(digestOne)과 저장(refreshDigests).
 *
 * 재료는 판정이 OK 인 리뷰뿐이고, 보내는 필드는 넷뿐이다. 실패해도 있던 요약은 지킨다 —
 * 낡은 요약이 없는 요약보다 낫다.
 */

const db = vi.hoisted(() => ({
  product: { findMany: vi.fn<(...a: any[]) => any>() },
  review: { findMany: vi.fn<(...a: any[]) => any>() },
  reviewDigest: { upsert: vi.fn<(...a: any[]) => any>(), updateMany: vi.fn<(...a: any[]) => any>() },
  aiCallLog: { create: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { digestOne } = await import('~/lib/review-ai/digest');
const { refreshDigests } = await import('~/lib/review-ai/digest-store');
const { DIGEST_PROMPT_VERSION } = await import('~/lib/review-ai/prompts');

const section = (ids: string[]) => ({ pros: [{ text: '좋다', reviewIds: ids }], cons: [], size: [] });
const goodBody = (ids: string[]) => ({ ko: section(ids), en: section(ids), ja: section(ids) });

/** reply 가 'refusal' 이면 거절한다 */
function fakeClient(reply: unknown, onCall?: () => Promise<void>) {
  const parse = vi.fn(async (params: any, _options?: any) => {
    await onCall?.();
    if (reply === 'refusal') {
      return { model: 'claude-opus-5-5', stop_reason: 'refusal', content: [], usage: { input_tokens: 1, output_tokens: 0 } };
    }
    const ids = [...params.messages[0].content.matchAll(/<review id="([^"]+)"/g)].map((m: RegExpMatchArray) => m[1]!);
    const body = typeof reply === 'function' ? (reply as (ids: string[]) => unknown)(ids) : reply;
    return {
      model: 'claude-opus-5-5', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(body) }], usage: { input_tokens: 100, output_tokens: 50 },
    };
  });
  return { client: { beta: { messages: { create: parse } } } as unknown as Anthropic, parse };
}

/** 후보 조회가 돌려주는 줄 — 판정 때의 editedAt 이 지금과 같다(고친 뒤 다시 판정됐다) */
const candidates = (prefix: string, n: number) =>
  Array.from({ length: n }, (_, i) => ({
    id: `${prefix}${i}`, rating: 4, sizeFit: null, content: `본문 ${i}`, editedAt: null, verdict: { reviewEditedAt: null },
  }));

/** 후보 조회(select 에 content 가 있다)와 입력 상태 조회(deletedAt 을 고른다)를 가른다 */
function routeReviews(opts: { recent?: unknown[]; helpful?: unknown[]; inputs?: unknown[] }) {
  db.review.findMany.mockImplementation(async (args: any) => {
    if (args.select.deletedAt) return opts.inputs ?? [];
    return args.orderBy.helpfulCount ? (opts.helpful ?? []) : (opts.recent ?? []);
  });
}

const future = () => Date.now() + 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  db.reviewDigest.upsert.mockResolvedValue({});
  db.reviewDigest.updateMany.mockResolvedValue({ count: 1 });
  db.aiCallLog.create.mockResolvedValue({});
});

describe('digestOne', () => {
  it('입력에 없는 id 만 가리키면 invalid', async () => {
    const { client } = fakeClient(goodBody(['zz']));
    const result = await digestOne(client, 'p1', candidates('r', 5), async () => {});
    expect(result).toMatchObject({ ok: false, outcome: 'invalid' });
  });

  it('성공하면 걸러진 본문과 근거 수를 돌려준다', async () => {
    const { client, parse } = fakeClient(goodBody(['r0', 'zz']));
    const result = await digestOne(client, 'p1', candidates('r', 5), async () => {});

    expect(result).toMatchObject({ ok: true, droppedIds: 3, totalIds: 6 });
    if (result.ok) expect(result.body.ko.pros[0]!.reviewIds).toEqual(['r0']);
    expect(parse.mock.calls[0]![0].output_config.effort).toBe('medium');
    expect(parse.mock.calls[0]![0].max_tokens).toBe(16000);
  });
});

describe('refreshDigests', () => {
  const product = (id: string, reviewDigest: unknown = null, reviewCount = 7) => ({ id, reviewCount, reviewDigest });

  it('5개 이상인 상품만 고른다', async () => {
    db.product.findMany.mockResolvedValue([]);
    const { client } = fakeClient(goodBody([]));
    await refreshDigests({ client, max: 5, deadline: future() });

    expect(db.product.findMany.mock.calls[0]![0].where).toEqual({ reviewCount: { gte: 5 } });
  });

  it('productId 를 주면 그 상품만 본다', async () => {
    db.product.findMany.mockResolvedValue([]);
    const { client } = fakeClient(goodBody([]));
    await refreshDigests({ client, max: 5, deadline: future(), productId: 'p9' });

    expect(db.product.findMany.mock.calls[0]![0].where).toEqual({ reviewCount: { gte: 5 }, id: 'p9' });
  });

  it('후보는 판정이 OK 이고 지워지지 않은 리뷰, 필드는 넷뿐', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 6) });
    const { client } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    const candidateQuery = db.review.findMany.mock.calls.map(([a]) => a).find((a) => a.select.content)!;
    expect(candidateQuery.where).toEqual({
      productId: 'p1', deletedAt: null, verdict: { is: { status: 'judged', label: 'OK' } },
    });
    // 판정이 지금 글에 대한 것인지 보려고 editedAt 두 개를 더 읽는다. 이름·체형은 읽지 않는다
    expect(Object.keys(candidateQuery.select).sort()).toEqual(['content', 'editedAt', 'id', 'rating', 'sizeFit', 'verdict']);
  });

  it('OK 를 받은 뒤 고쳐서 아직 다시 판정되지 않은 리뷰는 재료에서 뺀다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    const rows = candidates('r', 6);
    // r0 은 판정 뒤에 고쳤다 — 지금 글은 아무도 확인하지 않았다
    rows[0] = { ...rows[0]!, editedAt: new Date('2026-11-20T00:00:00Z') as never, content: '광고로 고친 글 SALE50' };
    routeReviews({ recent: rows });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    const sent: string = parse.mock.calls[0]![0].messages[0].content;
    expect(sent).not.toContain('r0');
    expect(sent).not.toContain('SALE50');
    expect(sent).toContain('r1');
    expect(db.reviewDigest.upsert.mock.calls[0]![0].create.inputReviewIds).not.toContain('r0');
  });

  it('보내는 리뷰에는 넷만 실린다 — 판정 시각은 거르는 데만 쓴다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 5) });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    const sent: string = parse.mock.calls[0]![0].messages[0].content;
    expect(sent).not.toMatch(/editedAt|reviewEditedAt|verdict/);
  });

  it('최근 60 · 도움순 40 을 읽는다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 6) });
    const { client } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    const queries = db.review.findMany.mock.calls.map(([a]) => a).filter((a) => a.select.content);
    expect(queries.find((a) => a.orderBy.createdAt)!.take).toBe(60);
    expect(queries.find((a) => a.orderBy.helpfulCount)!.take).toBe(40);
  });

  it('요약할 수 없는 상품은 자리를 차지하지 않는다 — 상한 1 이면 그다음 상품을 한다', async () => {
    // p1 은 OK 가 넷뿐이라 요약할 수 없다. 그 상품이 자리를 먹으면 단추(상한 3)가 "요약 0건" 을 반복한다
    db.product.findMany.mockResolvedValue([product('p1'), product('p2')]);
    db.review.findMany.mockImplementation(async (args: any) => {
      if (args.select.deletedAt) return [];
      return args.where.productId === 'p1' ? candidates('a', 4) : candidates('b', 6);
    });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    const report = await refreshDigests({ client, max: 1, deadline: future() });

    expect(parse).toHaveBeenCalledTimes(1);
    expect(db.reviewDigest.upsert.mock.calls[0]![0].where).toEqual({ productId: 'p2' });
    expect(report.generated).toBe(1);
  });

  it('OK 가 4개면 부르지 않는다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 4) });
    const { client, parse } = fakeClient(goodBody(['r0']));
    const report = await refreshDigests({ client, max: 5, deadline: future() });

    expect(parse).not.toHaveBeenCalled();
    expect(report).toEqual({ generated: 0, failed: 0, deferred: 0 });
  });

  it('성공하면 보낸 id 들을 inputReviewIds 로 저장한다', async () => {
    db.product.findMany.mockResolvedValue([product('p1', null, 9)]);
    routeReviews({ recent: candidates('r', 6), helpful: candidates('h', 2) });
    const { client } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 2)));
    const report = await refreshDigests({ client, max: 5, deadline: future() });

    expect(report).toEqual({ generated: 1, failed: 0, deferred: 0 });
    const arg = db.reviewDigest.upsert.mock.calls[0]![0];
    expect(arg.where).toEqual({ productId: 'p1' });
    expect(arg.create.inputReviewIds).toEqual(['r0', 'r1', 'r2', 'r3', 'r4', 'r5', 'h0', 'h1']);
    expect(arg.create).toMatchObject({
      productId: 'p1', sourceReviewCount: 9, promptVersion: DIGEST_PROMPT_VERSION, model: 'claude-opus-5-5', lastError: null,
    });
    expect(arg.update).toMatchObject({ sourceReviewCount: 9, lastError: null });
    expect(arg.update.body.ko.pros[0].reviewIds).toEqual(['r0', 'r1']);
  });

  it('낡지 않은 상품은 부르지 않는다', async () => {
    const digest = { sourceReviewCount: 7, inputReviewIds: ['a'], promptVersion: DIGEST_PROMPT_VERSION, generatedAt: new Date() };
    db.product.findMany.mockResolvedValue([product('p1', digest)]);
    // 후보는 넉넉히 준다 — 낡았다고 잘못 보면 실제로 부르게 되어야 이 검사가 무엇을 지킨다
    routeReviews({
      inputs: [{ id: 'a', editedAt: null, deletedAt: null, verdict: { status: 'judged', label: 'OK' } }],
      recent: candidates('r', 6),
    });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    expect(parse).not.toHaveBeenCalled();
  });

  it('입력 하나가 의심 판정을 받았으면 다시 만든다', async () => {
    const digest = { sourceReviewCount: 7, inputReviewIds: ['a'], promptVersion: DIGEST_PROMPT_VERSION, generatedAt: new Date() };
    db.product.findMany.mockResolvedValue([product('p1', digest)]);
    routeReviews({
      inputs: [{ id: 'a', editedAt: null, deletedAt: null, verdict: { status: 'judged', label: 'SPAM' } }],
      recent: candidates('r', 5),
    });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('재판정에 실패해 OK 라벨만 남은 입력도 낡은 것으로 본다', async () => {
    const digest = { sourceReviewCount: 7, inputReviewIds: ['a'], promptVersion: DIGEST_PROMPT_VERSION, generatedAt: new Date() };
    db.product.findMany.mockResolvedValue([product('p1', digest)]);
    routeReviews({
      inputs: [{ id: 'a', editedAt: null, deletedAt: null, verdict: { status: 'failed', label: 'OK' } }],
      recent: candidates('r', 5),
    });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: future() });

    expect(parse).toHaveBeenCalledTimes(1);
  });

  it('실패하면 body 를 건드리지 않고 사유만 적는다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 5) });
    const { client } = fakeClient('refusal');
    const report = await refreshDigests({ client, max: 5, deadline: future() });

    expect(report).toEqual({ generated: 0, failed: 1, deferred: 0 });
    expect(db.reviewDigest.upsert).not.toHaveBeenCalled();
    const arg = db.reviewDigest.updateMany.mock.calls[0]![0];
    expect(arg.where).toEqual({ productId: 'p1' });
    expect(Object.keys(arg.data).sort()).toEqual(['lastAttemptAt', 'lastError']);
  });

  it('max 개만 하고, 동시에 2개를 넘지 않는다', async () => {
    db.product.findMany.mockResolvedValue(['p1', 'p2', 'p3', 'p4', 'p5'].map((id) => product(id)));
    routeReviews({ recent: candidates('r', 5) });
    let inFlight = 0;
    let peak = 0;
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)), async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
    });
    await refreshDigests({ client, max: 4, deadline: future() });

    expect(parse).toHaveBeenCalledTimes(4);
    expect(peak).toBe(2);
  });

  it('시한을 호출까지 넘긴다', async () => {
    db.product.findMany.mockResolvedValue([product('p1')]);
    routeReviews({ recent: candidates('r', 5) });
    const { client, parse } = fakeClient((ids: string[]) => goodBody(ids.slice(0, 1)));
    await refreshDigests({ client, max: 5, deadline: Date.now() + 5_000 });

    expect(parse.mock.calls[0]![1]).toMatchObject({ maxRetries: 0 });
  });

  it('시간이 다 됐으면 부르지 않고 미룬다', async () => {
    db.product.findMany.mockResolvedValue([product('p1'), product('p2')]);
    routeReviews({ recent: candidates('r', 5) });
    const { client, parse } = fakeClient(goodBody(['r0']));
    const report = await refreshDigests({ client, max: 5, deadline: Date.now() - 1 });

    expect(parse).not.toHaveBeenCalled();
    expect(report).toEqual({ generated: 0, failed: 0, deferred: 2 });
  });
});
