import { describe, it, expect, vi, beforeEach } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import type { ShopPort } from '~/lib/assistant/port';
import type { AssistantEvent } from '~/lib/assistant/events';

/**
 * 도우미 고리 — 직접 짠 도구 호출 고리.
 *
 * 한 질문의 도구 라운드는 여섯, 넘으면 도구를 끄고 마무리 한 번. 시한 35초가 지나면 어떤 호출도
 * 새로 시작하지 않는다. 손님이 닫으면(abort) 더 부르지 않는다 — 돈이 계속 나가면 안 된다.
 * 한 응답의 도구 결과는 한 사용자 메시지에 모은다. 응답은 그대로(생각 블록까지) 다시 붙인다.
 */

const { runAssistantTurn, MAX_TOOL_ROUNDS, TURN_BUDGET_MS, ASSISTANT_MAX_TOKENS } = await import('~/lib/assistant/loop');
const { assistantToolDefs } = await import('~/lib/assistant/tools');

type Block = Record<string, unknown>;
interface Reply {
  readonly deltas?: string[];
  readonly content: Block[];
  readonly stop_reason: string;
  readonly model?: string;
  /** 이 응답을 흘리는 동안 할 일(시계를 돌리거나 abort 하거나) */
  readonly during?: () => void;
}

const text = (t: string): Reply => ({ deltas: [t], content: [{ type: 'text', text: t }], stop_reason: 'end_turn' });
const toolUse = (...uses: { id: string; name: string; input: unknown }[]): Reply => ({
  content: [{ type: 'thinking', thinking: '', signature: 'sig' }, ...uses.map((u) => ({ type: 'tool_use', ...u }))],
  stop_reason: 'tool_use',
});

function fakeClient(script: (Reply | Error)[]) {
  const sent: { params: any; options: any }[] = [];
  let i = 0;
  const stream = vi.fn((params: any, options: any) => {
    sent.push({ params: JSON.parse(JSON.stringify(params)), options });
    const reply = script[Math.min(i, script.length - 1)]!;
    i += 1;
    if (reply instanceof Error) throw reply;
    return {
      async *[Symbol.asyncIterator]() {
        reply.during?.();
        for (const d of reply.deltas ?? []) yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: d } };
      },
      finalMessage: async () => ({
        model: reply.model ?? 'claude-opus-5-5', stop_reason: reply.stop_reason, content: reply.content,
        usage: { input_tokens: 100, output_tokens: 20 },
      }),
    };
  });
  return { client: { messages: { stream } } as unknown as Anthropic, stream, sent };
}

const port = (): ShopPort => ({
  searchProducts: vi.fn(async () => [{
    productId: 'p1', slug: 'mug', name: '머그', brand: 'MOOR', price: 12_000, listPrice: 12_000,
    discountPercent: 0, rating: 4.8, reviewCount: 30, soldOut: false,
  }]),
  getProduct: vi.fn(async () => null),
  getReviews: vi.fn(async () => null),
  quote: vi.fn(async () => ({ lines: [], couponName: null, couponDiscount: 0, shippingFee: 0, payable: 0 })),
  listMyOrders: vi.fn(async () => []),
  getOrder: vi.fn(async () => null),
  listCoupons: vi.fn(async () => []),
  listWishlist: vi.fn(async () => []),
});

const input = (over: Record<string, unknown> = {}) => ({
  userId: 'u1', history: [], question: '선물용 머그컵', productSlug: null, cart: [], locale: 'ko' as const, ...over,
});

async function collect(gen: AsyncGenerator<AssistantEvent>): Promise<AssistantEvent[]> {
  const out: AssistantEvent[] = [];
  for await (const e of gen) out.push(e);
  return out;
}

let clock = 0;
const log = vi.fn<(...a: any[]) => Promise<void>>();

beforeEach(() => {
  vi.clearAllMocks();
  clock = 1_000_000;
  log.mockResolvedValue(undefined);
});

const deps = (client: Anthropic, over: Record<string, unknown> = {}) => ({ client, port: port(), log, now: () => clock, ...over });

describe('한 번에 답하는 경우', () => {
  it('글 조각 → done, 요청 인자', async () => {
    const { client, sent } = fakeClient([{ deltas: ['안녕', '하세요'], content: [{ type: 'text', text: '안녕하세요' }], stop_reason: 'end_turn' }]);
    const events = await collect(runAssistantTurn(input(), deps(client)));

    expect(events).toEqual([{ type: 'text', delta: '안녕' }, { type: 'text', delta: '하세요' }, { type: 'done' }]);
    const p = sent[0]!.params;
    expect(p.model).toBe('claude-opus-5-5');
    expect(p.output_config).toEqual({ effort: 'low' });
    expect(p.fallbacks).toBeUndefined();
    expect(p.max_tokens).toBe(ASSISTANT_MAX_TOKENS);
    expect(ASSISTANT_MAX_TOKENS).toBe(8000);
    expect(p.tools.map((t: any) => t.name)).toEqual(assistantToolDefs().map((t) => t.name));
    expect(p.tool_choice).toBeUndefined();
  });
});

describe('도구', () => {
  it('도구 한 번 → 시작·끝·카드, 다음 호출 끝은 [응답 그대로, 결과]', async () => {
    const first = toolUse({ id: 't1', name: 'search_products', input: { query: '머그' } });
    const { client, sent } = fakeClient([first, text('이 머그 어때요')]);
    const events = await collect(runAssistantTurn(input(), deps(client)));

    expect(events.slice(0, 3)).toEqual([
      { type: 'tool-start', tool: 'search_products', progressKey: 'assistant.progress.search' },
      { type: 'tool-end', tool: 'search_products', ok: true },
      expect.objectContaining({ type: 'card', card: expect.objectContaining({ kind: 'products' }) }),
    ]);
    expect(events.at(-1)).toEqual({ type: 'done' });

    const msgs = sent[1]!.params.messages;
    expect(msgs.at(-2)).toEqual({ role: 'assistant', content: first.content });
    expect(msgs.at(-1).role).toBe('user');
    expect(msgs.at(-1).content).toEqual([expect.objectContaining({ type: 'tool_result', tool_use_id: 't1', is_error: false })]);
  });

  it('한 응답에 도구 둘, 하나가 실패 → 결과 둘이 한 메시지에, 카드는 성공한 쪽만', async () => {
    const { client, sent } = fakeClient([
      toolUse(
        { id: 'a', name: 'search_products', input: { query: '머그' } },
        { id: 'b', name: 'search_products', input: { maxPrice: '비싼' } },
      ),
      text('끝'),
    ]);
    const events = await collect(runAssistantTurn(input(), deps(client)));

    const msgs = sent[1]!.params.messages;
    expect(msgs.at(-2).role).toBe('assistant');
    const results = msgs.at(-1).content;
    expect(results).toHaveLength(2);
    expect(results.map((r: any) => [r.tool_use_id, r.is_error])).toEqual([['a', false], ['b', true]]);
    expect(events.filter((e) => e.type === 'card')).toHaveLength(1);
    expect(events.filter((e) => e.type === 'tool-end').map((e) => (e as any).ok)).toEqual([true, false]);
  });

  it(`라운드 상한 — 매번 도구를 내도 호출은 ${MAX_TOOL_ROUNDS + 1}번, 마지막은 도구를 끈다`, async () => {
    const { client, stream, sent } = fakeClient([toolUse({ id: 't', name: 'list_wishlist', input: {} })]);
    const events = await collect(runAssistantTurn(input(), deps(client)));

    expect(MAX_TOOL_ROUNDS).toBe(6);
    expect(stream).toHaveBeenCalledTimes(7);
    expect(sent[6]!.params.tool_choice).toEqual({ type: 'none' });
    expect(sent[5]!.params.tool_choice).toBeUndefined();
    expect(events).toContainEqual({ type: 'notice', key: 'assistant.notice.roundsUp' });
    expect(events.at(-1)).toEqual({ type: 'done' });
  });
});

describe('시한', () => {
  it('시한이 지나면 새 호출을 하지 않고 안내 후 끝', async () => {
    const { client, stream, sent } = fakeClient([
      { ...toolUse({ id: 't', name: 'list_wishlist', input: {} }), during: () => { clock += TURN_BUDGET_MS + 1_000; } },
      text('안 불려야 한다'),
    ]);
    const events = await collect(runAssistantTurn(input(), deps(client)));

    expect(TURN_BUDGET_MS).toBe(35_000);
    expect(stream).toHaveBeenCalledTimes(1);
    expect(events.slice(-2)).toEqual([{ type: 'notice', key: 'assistant.notice.timeUp' }, { type: 'done' }]);
    expect(sent[0]!.options).toMatchObject({ timeout: 35_000 + 10_000, maxRetries: 0 });
  });
});

describe('호출 하나의 시한 — 본문이 멈춰도 끊는다', () => {
  /** 머리는 왔는데 본문이 오지 않는 스트림. signal 이 끊어야만 끝난다 */
  function stalledClient() {
    const sent: { options: any }[] = [];
    const stream = vi.fn((_params: any, options: any) => {
      sent.push({ options });
      return {
        async *[Symbol.asyncIterator]() {
          yield { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: '찾아보니' } };
          await new Promise((_, reject) => {
            options.signal.addEventListener('abort', () => reject(new Anthropic.APIUserAbortError()), { once: true });
          });
        },
        finalMessage: async () => { throw new Error('안 불려야 한다'); },
      };
    });
    return { client: { messages: { stream } } as unknown as Anthropic, stream, sent };
  }

  it('SDK 의 timeout 은 머리까지만이다 — 고리가 남은 시간 + 10초에 직접 끊고, 시한 안내로 끝낸다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { client, stream } = stalledClient();
      const events: AssistantEvent[] = [];
      const done = (async () => { for await (const e of runAssistantTurn(input(), deps(client))) events.push(e); })();

      await vi.advanceTimersByTimeAsync(35_000 + 10_000 - 1);
      expect(events.some((e) => e.type === 'done')).toBe(false);
      await vi.advanceTimersByTimeAsync(1);
      await done;

      expect(stream).toHaveBeenCalledTimes(1);
      expect(events.slice(-2)).toEqual([{ type: 'notice', key: 'assistant.notice.timeUp' }, { type: 'done' }]);
      // 끊긴 호출도 기록한다 — 하루 상한이 그것을 센다
      expect(log).toHaveBeenCalledTimes(1);
      expect(log.mock.calls[0]![0]).toMatchObject({ kind: 'assistant', outcome: 'error' });
    } finally {
      vi.useRealTimers();
    }
  });

  it('끝난 호출의 시계는 치운다 — 다음 호출을 끊지 않는다', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      const { client } = fakeClient([toolUse({ id: 't', name: 'list_wishlist', input: {} }), text('끝')]);
      await collect(runAssistantTurn(input(), deps(client)));
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('오늘 남은 호출', () => {
  it('남은 수만큼만 부르고, 다 쓰면 안내 후 끝', async () => {
    const { client, stream } = fakeClient([
      toolUse({ id: 'a', name: 'list_wishlist', input: {} }),
      toolUse({ id: 'b', name: 'list_wishlist', input: {} }),
      text('안 불려야 한다'),
    ]);
    const events = await collect(runAssistantTurn(input(), deps(client, { callsLeft: 2 })));

    expect(stream).toHaveBeenCalledTimes(2);
    expect(events.slice(-2)).toEqual([{ type: 'notice', key: 'assistant.notice.dailyLimit' }, { type: 'done' }]);
  });

  it('주지 않으면 상한 없음(eval·검사)', async () => {
    const { client, stream } = fakeClient([toolUse({ id: 'a', name: 'list_wishlist', input: {} }), text('끝')]);
    await collect(runAssistantTurn(input(), deps(client)));
    expect(stream).toHaveBeenCalledTimes(2);
  });
});

describe('멈춤', () => {
  it('refusal → 안내 후 끝', async () => {
    const { client } = fakeClient([{ content: [], stop_reason: 'refusal' }]);
    expect(await collect(runAssistantTurn(input(), deps(client)))).toEqual([
      { type: 'notice', key: 'assistant.notice.refused' }, { type: 'done' },
    ]);
  });

  it('max_tokens → 도구가 있어도 돌리지 않고 안내 후 끝', async () => {
    const { client, stream } = fakeClient([{ ...toolUse({ id: 't', name: 'list_wishlist', input: {} }), stop_reason: 'max_tokens' }]);
    const p = port();
    const events = await collect(runAssistantTurn(input(), deps(client, { port: p })));
    expect(p.listWishlist).not.toHaveBeenCalled();
    expect(stream).toHaveBeenCalledTimes(1);
    expect(events).toEqual([{ type: 'notice', key: 'assistant.notice.truncated' }, { type: 'done' }]);
  });

  it('API 오류 → error 하나(429 면 다시 시도 가능), done 없음', async () => {
    const err = new Anthropic.RateLimitError(429, { error: { type: 'rate_limit_error' } }, 'rate', new Headers());
    const { client } = fakeClient([err]);
    const events = await collect(runAssistantTurn(input(), deps(client)));
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({ type: 'error', retryable: true });
    expect((events[0] as any).message).not.toContain('rate');
  });

  it('400 같은 오류는 다시 시도해도 소용없다', async () => {
    const err = new Anthropic.BadRequestError(400, { error: { type: 'invalid_request_error' } }, 'bad', new Headers());
    const { client } = fakeClient([err]);
    expect((await collect(runAssistantTurn(input(), deps(client))))[0]).toMatchObject({ type: 'error', retryable: false });
  });

  it('손님이 닫으면 더 부르지 않고 끝 — signal 도 호출에 실린다', async () => {
    const controller = new AbortController();
    const { client, stream, sent } = fakeClient([
      { ...toolUse({ id: 't', name: 'list_wishlist', input: {} }), during: () => controller.abort() },
      text('안 불려야 한다'),
    ]);
    const p = port();
    const events = await collect(runAssistantTurn(input(), deps(client, { signal: controller.signal, port: p })));

    expect(stream).toHaveBeenCalledTimes(1);
    // 호출에 실린 signal 은 손님의 닫힘을 따른다(고리가 따로 거는 시한과 묶은 것)
    expect(sent[0]!.options.signal.aborted).toBe(true);
    expect(events.some((e) => e.type === 'done' || e.type === 'error')).toBe(false);
    // 닫힌 뒤에 끝난 응답의 도구는 돌리지 않는다 — 조회도 돈이다
    expect(p.listWishlist).not.toHaveBeenCalled();
    expect(events.some((e) => e.type === 'tool-start')).toBe(false);
  });

  it('이미 닫힌 채로 오면 한 번도 부르지 않는다', async () => {
    const controller = new AbortController();
    controller.abort();
    const { client, stream } = fakeClient([text('안 불려야 한다')]);
    expect(await collect(runAssistantTurn(input(), deps(client, { signal: controller.signal })))).toEqual([]);
    expect(stream).not.toHaveBeenCalled();
  });
});

describe('기록과 대화', () => {
  it('호출마다 한 번 기록 — kind assistant, 사용자, 버전', async () => {
    const { client } = fakeClient([toolUse({ id: 't', name: 'list_wishlist', input: {} }), text('끝')]);
    await collect(runAssistantTurn(input(), deps(client)));
    expect(log).toHaveBeenCalledTimes(2);
    expect(log.mock.calls[0]![0]).toMatchObject({
      kind: 'assistant', targetId: 'u1', promptVersion: 'assistant-v1', inputTokens: 100, outputTokens: 20, outcome: 'ok',
    });
  });

  it('앞선 대화는 최근 20개, 2,000자에서 자르고, 첫 메시지는 손님의 것', async () => {
    const history = Array.from({ length: 21 }, (_, i) => ({ role: i % 2 === 0 ? 'user' : 'assistant', text: `${i}`.padEnd(2_500, '가') }));
    const { client, sent } = fakeClient([text('끝')]);
    await collect(runAssistantTurn(input({ history }), deps(client)));

    const msgs = sent[0]!.params.messages;
    // 21 개 중 최근 20 개는 assistant 로 시작한다 → 맨 앞의 assistant 하나를 떨궈 19 + 이번 질문
    expect(msgs[0].role).toBe('user');
    expect(msgs.length).toBe(20);
    expect(msgs[0].content.length).toBe(2_000);
    expect(msgs.at(-1).content).toContain('선물용 머그컵');
  });
});
