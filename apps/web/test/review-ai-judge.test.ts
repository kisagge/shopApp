import { describe, it, expect, vi, beforeEach } from 'vitest';
import type Anthropic from '@anthropic-ai/sdk';

/**
 * 리뷰 1차 판정 — 호출(judgeOne)과 저장(judgePending).
 *
 * 한 묶음 중 하나가 거절되거나 던져도 나머지는 계속 판정된다. 실패도 행으로 남기고, 같은
 * 프롬프트로 세 번 실패하면 쉰다. 프롬프트가 바뀌면 시도 횟수는 처음부터 다시 센다.
 */

const db = vi.hoisted(() => ({
  review: { findMany: vi.fn<(...a: any[]) => any>() },
  reviewVerdict: { upsert: vi.fn<(...a: any[]) => any>() },
  aiCallLog: { create: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { judgeOne } = await import('~/lib/review-ai/judge');
const { runPool } = await import('~/lib/review-ai/pool');
const { judgePending } = await import('~/lib/review-ai/judge-store');
const { VERDICT_PROMPT_VERSION } = await import('~/lib/review-ai/prompts');

type Reply = { label: string; evidence: string; reason: string } | 'refusal' | 'throw';

/** 리뷰 id → 응답. 요청 본문의 id 로 고른다 */
function fakeClient(replies: Record<string, Reply>, onCall?: () => Promise<void>) {
  const create = vi.fn(async (params: any, _options?: any) => {
    const id = /<review id="([^"]+)"/.exec(params.messages[0].content)![1]!;
    await onCall?.();
    const reply = replies[id]!;
    if (reply === 'throw') throw new Error('터졌다');
    if (reply === 'refusal') {
      return { model: 'claude-opus-5-5', stop_reason: 'refusal', content: [], usage: { input_tokens: 1, output_tokens: 0 } };
    }
    return {
      model: 'claude-opus-5-5', stop_reason: 'end_turn',
      content: [{ type: 'text', text: JSON.stringify(reply) }], usage: { input_tokens: 10, output_tokens: 5 },
    };
  });
  return { client: { beta: { messages: { create } } } as unknown as Anthropic, parse: create };
}

function row(id: string, content: string, verdict: Record<string, unknown> | null = null) {
  return { id, content, editedAt: null, verdict };
}

const ok = { label: 'OK', evidence: '', reason: '후기' };
const future = () => Date.now() + 60_000;

beforeEach(() => {
  vi.clearAllMocks();
  db.reviewVerdict.upsert.mockResolvedValue({});
  db.aiCallLog.create.mockResolvedValue({});
});

describe('runPool', () => {
  it('일 하나가 던져도 나머지는 돌고, 풀은 던지지 않는다', async () => {
    const seen: number[] = [];
    const result = await runPool([1, 2, 3], 1, Date.now() + 60_000, async (n) => {
      if (n === 1) throw new Error('하나가 터졌다');
      seen.push(n);
    });

    expect(seen).toEqual([2, 3]);
    expect(result).toEqual({ done: 3, deferred: 0 });
  });
});

describe('judgeOne', () => {
  it('근거가 본문에 없는 SPAM 이면 invalid 이고, 그렇게 기록한다', async () => {
    const { client } = fakeClient({ rv1: { label: 'SPAM', evidence: '지어낸 문구', reason: '광고' } });
    const log = vi.fn<(...a: any[]) => Promise<void>>(async () => {});
    const result = await judgeOne(client, { id: 'rv1', content: '좋아요' }, log);

    expect(result).toMatchObject({ ok: false, outcome: 'invalid' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatchObject({ kind: 'verdict', targetId: 'rv1', outcome: 'invalid' });
  });

  it('정상 응답이면 ok', async () => {
    const { client, parse } = fakeClient({ rv1: { label: 'SPAM', evidence: 'SALE50', reason: '광고' } });
    const result = await judgeOne(client, { id: 'rv1', content: '코드 SALE50 쓰세요' }, async () => {});

    expect(result).toMatchObject({ ok: true, verdict: { label: 'SPAM', evidence: 'SALE50' } });
    expect(parse.mock.calls[0]![0].output_config.effort).toBe('low');
    // 생각이 늘 켜져 있고 그 토큰도 한도에 든다 — 낮으면 판정이 잘려 세 번 실패로 쉰다
    expect(parse.mock.calls[0]![0].max_tokens).toBe(4096);
  });
});

describe('judgePending', () => {
  it('성공은 judged·attempts 0 으로 저장한다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', '좋아요')]);
    const { client } = fakeClient({ rv1: ok });
    const report = await judgePending({ client, max: 10, deadline: future() });

    expect(report).toEqual({ judged: 1, failed: 0, deferred: 0 });
    const arg = db.reviewVerdict.upsert.mock.calls[0]![0];
    expect(arg.where).toEqual({ reviewId: 'rv1' });
    expect(arg.create).toMatchObject({
      reviewId: 'rv1', status: 'judged', attempts: 0, lastError: null, label: 'OK',
      promptVersion: VERDICT_PROMPT_VERSION, model: 'claude-opus-5-5', reviewEditedAt: null,
    });
    expect(arg.update).toMatchObject({ status: 'judged', attempts: 0, lastError: null, label: 'OK' });
  });

  it('판정할 때의 editedAt 을 남긴다', async () => {
    const editedAt = new Date('2026-11-20T00:00:00Z');
    db.review.findMany.mockResolvedValue([{ ...row('rv1', '좋아요'), editedAt }]);
    const { client } = fakeClient({ rv1: ok });
    await judgePending({ client, max: 10, deadline: future() });

    expect(db.reviewVerdict.upsert.mock.calls[0]![0].update.reviewEditedAt).toEqual(editedAt);
  });

  it('같은 프롬프트로 두 번 실패한 뒤 또 실패하면 3', async () => {
    db.review.findMany.mockResolvedValue([
      row('rv1', '좋아요', { status: 'failed', attempts: 2, promptVersion: VERDICT_PROMPT_VERSION, reviewEditedAt: null }),
    ]);
    const { client } = fakeClient({ rv1: 'refusal' });
    const report = await judgePending({ client, max: 10, deadline: future() });

    expect(report.failed).toBe(1);
    const arg = db.reviewVerdict.upsert.mock.calls[0]![0];
    expect(arg.update).toMatchObject({ status: 'failed', attempts: 3, promptVersion: VERDICT_PROMPT_VERSION });
    expect(arg.update.lastError).toEqual(expect.any(String));
    expect(arg.create).toMatchObject({ status: 'failed', attempts: 1 });
  });

  it('프롬프트가 바뀐 뒤의 실패는 1 부터 다시 센다', async () => {
    db.review.findMany.mockResolvedValue([
      row('rv1', '좋아요', { status: 'failed', attempts: 3, promptVersion: 'verdict-old', reviewEditedAt: null }),
    ]);
    const { client } = fakeClient({ rv1: 'refusal' });
    await judgePending({ client, max: 10, deadline: future() });

    expect(db.reviewVerdict.upsert.mock.calls[0]![0].update.attempts).toBe(1);
  });

  it('세 번 실패한 리뷰는 건너뛴다', async () => {
    db.review.findMany.mockResolvedValue([
      row('rv1', '좋아요', { status: 'failed', attempts: 3, promptVersion: VERDICT_PROMPT_VERSION, reviewEditedAt: null }),
    ]);
    const { client, parse } = fakeClient({ rv1: ok });
    const report = await judgePending({ client, max: 10, deadline: future() });

    expect(parse).not.toHaveBeenCalled();
    expect(report).toEqual({ judged: 0, failed: 0, deferred: 0 });
  });

  it('하나가 거절되고 하나가 던져도 나머지는 판정되고, judgePending 은 던지지 않는다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', '좋아요'), row('rv2', '별로'), row('rv3', '그냥')]);
    const { client } = fakeClient({ rv1: ok, rv2: 'refusal', rv3: 'throw' });
    const report = await judgePending({ client, max: 10, deadline: future() });

    expect(report).toEqual({ judged: 1, failed: 2, deferred: 0 });
    const byId = Object.fromEntries(db.reviewVerdict.upsert.mock.calls.map(([a]) => [a.where.reviewId, a.update.status]));
    expect(byId).toEqual({ rv1: 'judged', rv2: 'failed', rv3: 'failed' });
  });

  it('저장이 던져도 judgePending 은 던지지 않고 실패로 센다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', '좋아요')]);
    db.reviewVerdict.upsert.mockRejectedValue(new Error('DB'));
    const { client } = fakeClient({ rv1: ok });

    await expect(judgePending({ client, max: 10, deadline: future() })).resolves.toEqual({ judged: 0, failed: 1, deferred: 0 });
  });

  it('시간이 다 됐으면 부르지 않고 전부 미룬다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', 'a'), row('rv2', 'b')]);
    const { client, parse } = fakeClient({ rv1: ok, rv2: ok });
    const report = await judgePending({ client, max: 10, deadline: Date.now() - 1 });

    expect(parse).not.toHaveBeenCalled();
    expect(report).toEqual({ judged: 0, failed: 0, deferred: 2 });
  });

  it('시한을 호출까지 넘긴다 — 하던 호출도 시한 뒤 여유 안에서 끊긴다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', '좋아요')]);
    const { client, parse } = fakeClient({ rv1: ok });
    await judgePending({ client, max: 10, deadline: Date.now() + 5_000 });

    expect(parse.mock.calls[0]![1]).toMatchObject({ maxRetries: 0 });
    expect(parse.mock.calls[0]![1].timeout).toBeLessThanOrEqual(15_000);
  });

  it('max 개만 한다', async () => {
    db.review.findMany.mockResolvedValue([row('rv1', 'a'), row('rv2', 'b'), row('rv3', 'c')]);
    const { client, parse } = fakeClient({ rv1: ok, rv2: ok, rv3: ok });
    await judgePending({ client, max: 2, deadline: future() });

    expect(parse).toHaveBeenCalledTimes(2);
  });

  it('동시에 4개를 넘게 부르지 않는다', async () => {
    const ids = Array.from({ length: 10 }, (_, i) => `rv${i}`);
    db.review.findMany.mockResolvedValue(ids.map((id) => row(id, '좋아요')));
    let inFlight = 0;
    let peak = 0;
    const { client } = fakeClient(Object.fromEntries(ids.map((id) => [id, ok])), async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((resolve) => setTimeout(resolve, 5));
      inFlight -= 1;
    });
    await judgePending({ client, max: 10, deadline: future() });

    expect(peak).toBe(4);
  });

  it('지운 리뷰는 읽지 않고, productId 를 주면 그 상품만 읽는다', async () => {
    db.review.findMany.mockResolvedValue([]);
    const { client } = fakeClient({});
    await judgePending({ client, max: 10, deadline: future() });
    expect(db.review.findMany.mock.calls[0]![0].where).toEqual({ deletedAt: null });

    await judgePending({ client, max: 10, deadline: future(), productId: 'p1' });
    expect(db.review.findMany.mock.calls[1]![0].where).toEqual({ deletedAt: null, productId: 'p1' });
  });

  it('판정 요청에 이름·체형이 실리지 않는다 — 읽는 select 에 없다', async () => {
    db.review.findMany.mockResolvedValue([]);
    const { client } = fakeClient({});
    await judgePending({ client, max: 10, deadline: future() });

    const select = db.review.findMany.mock.calls[0]![0].select;
    expect(Object.keys(select).sort()).toEqual(['content', 'editedAt', 'id', 'verdict']);
  });
});
