import { describe, it, expect } from 'vitest';
import type { AssistantEvent } from '~/lib/assistant/events';

/**
 * 도우미 이벤트와 SSE.
 *
 * 네트워크는 줄을 마음대로 자른다 — 한 이벤트가 조각 둘로 올 수도, 둘이 한 조각에 올 수도 있다.
 * 디코더는 남은 부분을 들고 있다가 이어 붙이고, 모양이 틀린 줄은 버리되 뒤 이벤트는 살린다.
 */

const { encodeEvent, createEventDecoder } = await import('~/lib/assistant/events');

const samples: AssistantEvent[] = [
  { type: 'text', delta: '안녕하세요' },
  { type: 'tool-start', tool: 'search_products', progressKey: 'assistant.progress.search' },
  { type: 'tool-end', tool: 'search_products', ok: true },
  { type: 'card', card: { kind: 'coupons', items: [] } },
  { type: 'notice', key: 'assistant.notice.timeUp' },
  { type: 'error', code: 'API', message: '잠시 뒤에 다시', retryable: true },
  { type: 'done' },
];

describe('SSE', () => {
  it('인코딩은 data: 한 줄과 빈 줄', () => {
    expect(encodeEvent({ type: 'done' })).toBe('data: {"type":"done"}\n\n');
  });

  it('왕복하면 같은 이벤트', () => {
    const decode = createEventDecoder();
    expect(decode(samples.map(encodeEvent).join(''))).toEqual(samples);
  });

  it('한 이벤트가 조각 둘로 오면 둘째에서 나온다', () => {
    const decode = createEventDecoder();
    expect(decode('data: {"ty')).toEqual([]);
    expect(decode('pe":"done"}\n\n')).toEqual([{ type: 'done' }]);
  });

  it('줄 끝의 빈 줄이 다음 조각에 와도 잃지 않는다', () => {
    const decode = createEventDecoder();
    expect(decode('data: {"type":"done"}\n')).toEqual([]);
    expect(decode('\n')).toEqual([{ type: 'done' }]);
  });

  it('data 줄이 없는 덩어리는 건너뛴다 — 주석·심장박동이 이벤트가 되지 않게', () => {
    /*
     * SSE 는 `:` 로 시작하는 줄을 주석으로 쓴다(프록시가 끊지 않게 보내는 심장박동이 그 모양이다).
     * 그 덩어리를 이벤트로 치면 빈 것이 화면까지 올라가고, 거기서 `event.type` 을 읽는 자리가
     * 터진다 — 여기서 걸러 낸다.
     */
    const decode = createEventDecoder();
    expect(decode(':ping\n\n')).toEqual([]);
    expect(decode('\n\n')).toEqual([]);
  });

  it('모양이 틀린 줄은 버리고 뒤 이벤트는 산다', () => {
    const decode = createEventDecoder();
    expect(decode('data: {"type":"hack"}\n\ndata: not-json\n\ndata: {"type":"done"}\n\n')).toEqual([{ type: 'done' }]);
  });
});
