import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { MAX_CART_LINES } from '@shop/core';
import type { AssistantEvent } from '~/lib/assistant/events';

/**
 * 도우미 창구 — 로그인 → 스위치 → 속도 제한 → 하루 상한 → 몸통을 지나야 흐른다.
 *
 * 응답은 SSE 다. 손님이 패널을 닫으면(본문 읽기를 취소하면) 고리에 넘긴 signal 이 꺼져 더 부르지
 * 않는다 — 돈이 계속 나가면 안 된다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);

const config = vi.hoisted(() => ({ enabled: true, today: 0 }));
vi.mock('~/lib/assistant/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/assistant/config')>();
  return { ...actual, isAssistantEnabled: () => config.enabled, countTodayCalls: vi.fn(async () => config.today) };
});

const limiter = vi.hoisted(() => ({ limited: null as Response | null }));
vi.mock('~/lib/rate-limit', () => ({ enforceRateLimit: vi.fn(async () => limiter.limited) }));

const loop = vi.hoisted(() => ({ calls: [] as { input: any; deps: any }[], events: [] as AssistantEvent[], hang: false }));
vi.mock('~/lib/assistant/loop', () => ({
  async *runAssistantTurn(input: any, deps: any) {
    loop.calls.push({ input, deps });
    for (const e of loop.events) yield e;
    if (loop.hang) await new Promise<void>((resolve) => deps.signal.addEventListener('abort', () => resolve()));
  },
}));
vi.mock('~/lib/ai/client', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/lib/ai/client')>()),
  getAnthropic: () => ({}),
}));

const { POST } = await import('~/app/api/assistant/route');
const { createEventDecoder } = await import('~/lib/assistant/events');
const { liveShopPort } = await import('~/lib/assistant/port-live');
const { enforceRateLimit } = await import('~/lib/rate-limit');

const body = (over: Record<string, unknown> = {}) => ({
  messages: [], question: '선물용 머그컵', productSlug: null, cart: [], locale: 'ko', ...over,
});
const post = (b: unknown) => new Request('http://localhost/api/assistant', {
  method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof b === 'string' ? b : JSON.stringify(b),
});

async function readAll(res: Response): Promise<AssistantEvent[]> {
  const decode = createEventDecoder();
  const out: AssistantEvent[] = [];
  const reader = res.body!.getReader();
  const dec = new TextDecoder();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    out.push(...decode(dec.decode(value, { stream: true })));
  }
  return out;
}

beforeEach(() => {
  vi.clearAllMocks();
  config.enabled = true;
  config.today = 0;
  limiter.limited = null;
  loop.calls = [];
  loop.events = [{ type: 'text', delta: '안녕' }, { type: 'done' }];
  loop.hang = false;
  session.getSessionUser.mockResolvedValue({ id: 'u1', email: 'a@plain.test', name: 'a', role: 'CUSTOMER', merchantId: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('문', () => {
  it('비로그인 401 — 고리를 부르지 않는다', async () => {
    session.getSessionUser.mockResolvedValue(null);
    expect((await POST(post(body()))).status).toBe(401);
    expect(loop.calls).toHaveLength(0);
  });

  it('스위치가 꺼졌으면 503, 번역된 문구', async () => {
    config.enabled = false;
    const res = await POST(post(body()));
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ code: 'ASSISTANT_DISABLED', message: '쇼핑 도우미가 지금 꺼져 있습니다.' });
  });

  it('하루 상한 — 100 이면 429, 99 면 지나간다', async () => {
    config.today = 100;
    const res = await POST(post(body()));
    expect(res.status).toBe(429);
    expect((await res.json()).code).toBe('ASSISTANT_DAILY_LIMIT');

    config.today = 99;
    expect((await POST(post(body()))).status).toBe(200);
    // 한 질문이 여러 번 부르므로 남은 수를 고리에 넘긴다 — 99 번 쓴 사람은 이번 질문에서 한 번만
    expect(loop.calls.at(-1)!.deps.callsLeft).toBe(1);
  });

  it('속도 제한이 걸리면 그 응답, 몸통을 읽지 않는다', async () => {
    limiter.limited = new Response(null, { status: 429 });
    const req = post(body());
    const res = await POST(req);
    expect(res.status).toBe(429);
    expect(req.bodyUsed).toBe(false);
    expect(vi.mocked(enforceRateLimit)).toHaveBeenCalledWith('assistant', req, 'u1');
  });
});

describe('몸통', () => {
  it.each([
    ['기록 21개', body({ messages: Array.from({ length: 21 }, () => ({ role: 'user', text: 'a' })) })],
    ['빈 질문', body({ question: '' })],
    ['2,001 자 질문', body({ question: '가'.repeat(2_001) })],
    ['장바구니 줄이 상한 + 1', body({ cart: Array.from({ length: MAX_CART_LINES + 1 }, (_, i) => ({ variantId: `v${i}`, quantity: 1 })) })],
    ['모르는 언어', body({ locale: 'fr' })],
  ])('%s → 400', async (_, b) => {
    expect((await POST(post(b))).status).toBe(400);
    expect(loop.calls).toHaveLength(0);
  });

  it('JSON 이 아니면 400', async () => {
    expect((await POST(post('nope'))).status).toBe(400);
  });
});

describe('흐름', () => {
  it('SSE 로 고리의 이벤트를 그대로', async () => {
    const res = await POST(post(body({ productSlug: 'mug', cart: [{ variantId: 'v1', quantity: 2 }] })));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(res.headers.get('cache-control')).toBe('no-store');
    expect(await readAll(res)).toEqual([{ type: 'text', delta: '안녕' }, { type: 'done' }]);

    const { input, deps } = loop.calls[0]!;
    expect(input).toMatchObject({ userId: 'u1', question: '선물용 머그컵', productSlug: 'mug', cart: [{ variantId: 'v1', quantity: 2 }], locale: 'ko' });
    expect(deps.port).toBe(liveShopPort);
  });

  it('본문 읽기를 취소하면 고리의 signal 이 꺼진다', async () => {
    loop.hang = true;
    loop.events = [{ type: 'text', delta: '찾는 중' }];
    const res = await POST(post(body()));
    const reader = res.body!.getReader();
    await reader.read();
    await reader.cancel();
    await new Promise((r) => setTimeout(r, 0));
    expect(loop.calls[0]!.deps.signal.aborted).toBe(true);
  });
});
