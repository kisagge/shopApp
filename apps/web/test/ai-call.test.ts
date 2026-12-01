import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';

/**
 * Claude 구조화 호출 한 겹 — 거절·잘림·형식 오류·SDK 오류를 **던지지 않고 결과로** 돌려준다.
 *
 * 판정 한 묶음에서 하나가 넘어져도 나머지가 계속 돌아야 한다. 그래서 이 겹은 실패를 값으로
 * 바꾸고, 바꾼 사실을 호출 기록에 남긴다. 기록이 넘어져도 결과는 돌아와야 한다 — 기록 때문에
 * 판정을 잃으면 주객이 바뀐다.
 */

const { callStructured } = await import('~/lib/ai/call');
const { getAnthropic, AI_MODEL } = await import('~/lib/ai/client');
const { estimateCostUsd } = await import('~/lib/ai/pricing');

const schema = z.object({ label: z.enum(['OK', 'SPAM']) });

const call = {
  kind: 'verdict' as const,
  targetId: 'rv_1',
  promptVersion: 'verdict-v1',
  system: '시스템',
  user: '사용자',
  schema,
  effort: 'low' as const,
  maxTokens: 512,
};

/**
 * SDK 의 create 가 실제로 돌려주는 모양 — 구조화 출력은 텍스트 블록 하나에 JSON 으로 온다.
 * 잘리면 JSON 이 반쯤이다. 예전 검사는 parse 의 parsed_output 을 흉내 냈는데, 실제 parse 는
 * 잘린 JSON 에서 던져서 그 흉내가 일어나지 않는 모양을 지키고 있었다.
 */
function fakeClient(create: (...a: any[]) => any) {
  return { beta: { messages: { create: vi.fn(create) } } } as unknown as Anthropic & {
    beta: { messages: { create: ReturnType<typeof vi.fn> } };
  };
}

function reply(over: { text?: string; output?: unknown } & Record<string, unknown> = {}) {
  const { text, output, ...rest } = over;
  return {
    model: 'claude-opus-5-5',
    stop_reason: 'end_turn',
    content: [{ type: 'text', text: text ?? JSON.stringify(output ?? { label: 'SPAM' }) }],
    usage: { input_tokens: 120, output_tokens: 30 },
    ...rest,
  };
}

const log = vi.fn<(...a: any[]) => Promise<void>>();

beforeEach(() => {
  vi.clearAllMocks();
  log.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('callStructured', () => {
  it('요청: 모델·effort·fallbacks·베타 헤더를 싣는다', async () => {
    const client = fakeClient(async () => reply());
    await callStructured(client, call, log);

    const sent = client.beta.messages.create.mock.calls[0]![0];
    expect(sent.model).toBe('claude-opus-5-5');
    expect(sent.output_config.effort).toBe('low');
    expect(sent.fallbacks).toBe('default');
    expect(sent.betas).toContain('server-side-fallback-2026-07-01');
    expect(sent.max_tokens).toBe(512);
    expect(sent.system).toBe('시스템');
    expect(sent.messages).toEqual([{ role: 'user', content: '사용자' }]);
    expect(sent.output_config.format.type).toBe('json_schema');
  });

  it('성공: 값과 response.model 을 돌려주고 ok 로 기록한다', async () => {
    const client = fakeClient(async () => reply({ model: 'claude-opus-5' }));
    const result = await callStructured(client, call, log);

    expect(result).toEqual({ ok: true, value: { label: 'SPAM' }, model: 'claude-opus-5' });
    expect(log).toHaveBeenCalledTimes(1);
    const entry = log.mock.calls[0]![0];
    expect(entry).toMatchObject({
      kind: 'verdict', targetId: 'rv_1', model: 'claude-opus-5', promptVersion: 'verdict-v1',
      inputTokens: 120, outputTokens: 30, outcome: 'ok',
    });
    expect(entry.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it('refusal 이면 ok:false, outcome refusal', async () => {
    const client = fakeClient(async () => reply({ stop_reason: 'refusal', content: [] }));
    const result = await callStructured(client, call, log);

    expect(result).toMatchObject({ ok: false, outcome: 'refusal' });
    expect(log.mock.calls[0]![0].outcome).toBe('refusal');
  });

  it('잘리면 JSON 이 반쯤이어도 max_tokens 로, 쓴 토큰과 함께 기록한다', async () => {
    const client = fakeClient(async () => reply({ stop_reason: 'max_tokens', text: '{"label": "SP', usage: { input_tokens: 900, output_tokens: 512 } }));
    const result = await callStructured(client, call, log);

    expect(result).toMatchObject({ ok: false, outcome: 'max_tokens' });
    expect(log.mock.calls[0]![0]).toMatchObject({ outcome: 'max_tokens', inputTokens: 900, outputTokens: 512 });
  });

  it('JSON 이 아니면 invalid 로, 쓴 토큰과 함께 기록한다', async () => {
    const client = fakeClient(async () => reply({ text: '분류: SPAM' }));
    const result = await callStructured(client, call, log);

    expect(result).toMatchObject({ ok: false, outcome: 'invalid' });
    expect(log.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid', inputTokens: 120 });
  });

  it('시한을 주면 남은 시간에 여유를 더해 끊고, 다시 시도하지 않는다', async () => {
    const client = fakeClient(async () => reply());
    await callStructured(client, { ...call, deadline: Date.now() + 5_000 }, log);

    const options = client.beta.messages.create.mock.calls[0]![1];
    expect(options.maxRetries).toBe(0);
    expect(options.timeout).toBeGreaterThan(14_000);
    expect(options.timeout).toBeLessThanOrEqual(15_000);
  });

  it('시한이 지났어도 여유만큼은 준다 — 음수 시한으로 부르지 않는다', async () => {
    const client = fakeClient(async () => reply());
    await callStructured(client, { ...call, deadline: Date.now() - 60_000 }, log);
    expect(client.beta.messages.create.mock.calls[0]![1].timeout).toBe(10_000);
  });

  it('시한이 없으면 SDK 기본값을 쓴다', async () => {
    const client = fakeClient(async () => reply());
    await callStructured(client, call, log);
    expect(client.beta.messages.create.mock.calls[0]![1]).toBeUndefined();
  });

  it('스키마에 안 맞으면 invalid', async () => {
    const client = fakeClient(async () => reply({ output: { label: 'MAYBE' } }));
    const result = await callStructured(client, call, log);

    expect(result).toMatchObject({ ok: false, outcome: 'invalid' });
    expect(log.mock.calls[0]![0].outcome).toBe('invalid');
  });

  it('validate 가 null 이면 invalid 로 한 번만 기록한다', async () => {
    const client = fakeClient(async () => reply());
    const result = await callStructured(client, { ...call, validate: () => null }, log);

    expect(result).toMatchObject({ ok: false, outcome: 'invalid' });
    expect(log).toHaveBeenCalledTimes(1);
    expect(log.mock.calls[0]![0]).toMatchObject({ outcome: 'invalid', inputTokens: 120 });
  });

  it('validate 가 고친 값을 돌려준다', async () => {
    const client = fakeClient(async () => reply());
    const result = await callStructured(client, { ...call, validate: () => ({ label: 'OK' as const }) }, log);

    expect(result).toMatchObject({ ok: true, value: { label: 'OK' } });
  });

  it('SDK 가 던지면 error 로 돌려주고 기록한다', async () => {
    const client = fakeClient(async () => {
      throw new Anthropic.APIConnectionError({ message: '연결 끊김' });
    });
    const result = await callStructured(client, call, log);

    expect(result).toMatchObject({ ok: false, outcome: 'error' });
    expect(log.mock.calls[0]![0]).toMatchObject({ outcome: 'error', inputTokens: 0, outputTokens: 0 });
  });

  it('기록이 던져도 결과는 돌아온다', async () => {
    log.mockRejectedValue(new Error('DB 가 없다'));
    const client = fakeClient(async () => reply());

    await expect(callStructured(client, call, log)).resolves.toMatchObject({ ok: true });
  });
});

describe('getAnthropic', () => {
  it('키가 없으면 null', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(getAnthropic()).toBeNull();
  });

  it('키가 있으면 클라이언트', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    expect(getAnthropic()).toBeInstanceOf(Anthropic);
    expect(AI_MODEL).toBe('claude-opus-5-5');
  });
});

describe('estimateCostUsd', () => {
  it('100만/10만 토큰이면 4 + 2 = 6 달러', () => {
    expect(estimateCostUsd('claude-opus-5-5', 1_000_000, 100_000)).toBeCloseTo(6);
  });

  it('모르는 모델이면 null', () => {
    expect(estimateCostUsd('claude-unknown', 1, 1)).toBeNull();
  });
});
