// @vitest-environment jsdom
import { render, screen, within, waitFor } from './render';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AssistantEvent } from '~/lib/assistant/events';
import { kstDayIndex } from '@shop/core';

/**
 * 도우미 패널 — 모달이 아니라 옆에서. 답이 흐르는 동안 화면 낭독기는 기다리고, 끝나면 한 번 알린다.
 *
 * 비로그인 손님에게는 로그인 안내만 있고 창구를 부르지 않는다. 하루 상한에 닿으면 입력을 막는다.
 */

const nav = vi.hoisted(() => ({ pathname: '/product/wool-coat' }));
vi.mock('next/navigation', () => ({ usePathname: () => nav.pathname, useRouter: () => ({ refresh: vi.fn() }) }));

const { AssistantLauncher } = await import('~/components/assistant/assistant-launcher');
const { useAssistantStore } = await import('~/stores/assistant');
const { useCartStore } = await import('~/stores/cart');
const { encodeEvent } = await import('~/lib/assistant/events');

/** 손으로 흘리는 SSE 본문 */
function controlledStream() {
  let push!: (e: AssistantEvent) => void;
  let end!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      const enc = new TextEncoder();
      push = (e) => controller.enqueue(enc.encode(encodeEvent(e)));
      end = () => controller.close();
    },
  });
  return { response: new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } }), push, end };
}

const fetchMock = vi.fn<(...a: any[]) => any>();

beforeEach(() => {
  vi.clearAllMocks();
  nav.pathname = '/product/wool-coat';
  useAssistantStore.getState().reset();
  useCartStore.setState({ items: [] });
  vi.stubGlobal('fetch', fetchMock);
});

async function openPanel(userId: string | null = 'u1') {
  render(<AssistantLauncher userId={userId} />);
  await userEvent.click(screen.getByRole('button', { name: '도우미' }));
  return screen.getByRole('complementary', { name: '쇼핑 도우미' });
}

describe('열고 닫기', () => {
  it('열면 입력란에 초점, Esc 로 닫으면 단추에 초점', async () => {
    const panel = await openPanel();
    expect(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' })).toHaveFocus();

    await userEvent.keyboard('{Escape}');
    expect(screen.queryByRole('complementary', { name: '쇼핑 도우미' })).toBeNull();
    expect(screen.getByRole('button', { name: '도우미' })).toHaveFocus();
  });

  it('닫기 단추도 같다', async () => {
    const panel = await openPanel();
    await userEvent.click(within(panel).getByRole('button', { name: '닫기' }));
    expect(screen.queryByRole('complementary', { name: '쇼핑 도우미' })).toBeNull();
  });
});

describe('닫으면 멈춘다', () => {
  it('답이 흐르는 중에 닫으면 요청을 끊는다 — 서버 고리가 더 부르지 않게. 말풍선은 흐르는 중으로 남지 않는다', async () => {
    const s = controlledStream();
    fetchMock.mockResolvedValue(s.response);
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '머그컵');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));
    s.push({ type: 'text', delta: '찾아보니' });
    await within(within(panel).getByRole('log')).findByText('찾아보니');

    const signal: AbortSignal = fetchMock.mock.calls[0]![1].signal;
    expect(signal.aborted).toBe(false);
    await userEvent.click(within(panel).getByRole('button', { name: '닫기' }));
    expect(signal.aborted).toBe(true);

    await waitFor(() => expect(useAssistantStore.getState().status).not.toBe('streaming'));
    // 끊긴 답을 "답변을 마쳤습니다" 로 알리지 않는다
    expect(useAssistantStore.getState().status).toBe('idle');
    expect(useAssistantStore.getState().messages.every((m) => !m.streaming)).toBe(true);
    // 끊은 것은 실패가 아니다 — 다시 열었을 때 오류가 떠 있지 않다
    expect(useAssistantStore.getState().error).toBeNull();
  });
});

describe('응답 전에 닫기', () => {
  it('창구가 아직 답하지 않았을 때 닫아도 실패로 남지 않는다', async () => {
    fetchMock.mockImplementation((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal!.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')), { once: true });
      }));
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '머그컵{Enter}');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1));

    await userEvent.click(within(panel).getByRole('button', { name: '닫기' }));

    await waitFor(() => expect(useAssistantStore.getState().status).not.toBe('streaming'));
    expect(useAssistantStore.getState().error).toBeNull();
    expect(useAssistantStore.getState().messages.every((m) => !m.streaming)).toBe(true);
  });
});

describe('흐르는 동안 초점', () => {
  it('입력란을 막지 않는다 — 막으면 초점이 문서 처음으로 날아간다. 대신 보내기만 한 번', async () => {
    const s = controlledStream();
    fetchMock.mockResolvedValue(s.response);
    const panel = await openPanel();
    const box = within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' });
    await userEvent.type(box, '머그컵{Enter}');
    await waitFor(() => expect(useAssistantStore.getState().status).toBe('streaming'));

    expect(box).toBeEnabled();
    expect(box).toHaveFocus();
    await userEvent.type(box, '하나 더{Enter}');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    s.end();
  });
});

describe('사람이 바뀌면 대화도 바뀐다', () => {
  it('다른 사람의 대화가 남아 있으면 지우고 시작한다 — 주문 카드가 실려 있을 수 있다', async () => {
    useAssistantStore.setState({
      ownerId: 'someone-else',
      messages: [{ id: 'm1', role: 'user', text: '내 주문 어디쯤', cards: [], notices: [], streaming: false }],
    });
    const panel = await openPanel('u1');
    expect(within(within(panel).getByRole('log')).queryByText('내 주문 어디쯤')).toBeNull();
    expect(useAssistantStore.getState().ownerId).toBe('u1');
  });

  it('주인은 새로고침 뒤에도 남는다 — 저장된 대화와 함께 적힌다', async () => {
    await openPanel('u1');
    const saved = JSON.parse(sessionStorage.getItem('plain-assistant') ?? '{}') as { state?: { ownerId?: string } };
    expect(saved.state?.ownerId).toBe('u1');
  });

  it('같은 사람이면 이어진다', async () => {
    useAssistantStore.setState({
      ownerId: 'u1',
      messages: [{ id: 'm1', role: 'user', text: '내 주문 어디쯤', cards: [], notices: [], streaming: false }],
    });
    const panel = await openPanel('u1');
    expect(within(within(panel).getByRole('log')).getByText('내 주문 어디쯤')).toBeInTheDocument();
  });
});

describe('하루 상한은 하루만', () => {
  // 주인을 세운다 — 비어 있으면 열 때 claim 이 저장소를 비워, 날짜를 보지 않고도 풀려 보인다
  it('어제 막혔으면 오늘은 풀려 있다', async () => {
    useAssistantStore.setState({ ownerId: 'u1', limitedDay: kstDayIndex(new Date()) - 1 });
    const panel = await openPanel();
    expect(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' })).toBeEnabled();
    expect(within(panel).queryByText('오늘은 도우미를 더 쓸 수 없습니다. 내일 다시 이용해 주세요.')).toBeNull();
  });

  it('오늘 막혔으면 다시 열어도 막혀 있다', async () => {
    useAssistantStore.setState({ ownerId: 'u1', limitedDay: kstDayIndex(new Date()) });
    const panel = await openPanel();
    expect(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' })).toBeDisabled();
  });
});

describe('비로그인', () => {
  it('로그인 안내와 돌아올 주소가 실린 링크, 입력란 없음, 창구를 부르지 않는다', async () => {
    const panel = await openPanel(null);
    expect(within(panel).getByText('로그인하면 도우미를 쓸 수 있습니다.')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: '로그인' })).toHaveAttribute('href', '/login?next=%2Fproduct%2Fwool-coat');
    expect(within(panel).queryByRole('textbox')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('묻고 받기', () => {
  it('요청 몸통 — 질문·보고 있는 상품·장바구니·언어', async () => {
    useCartStore.setState({
      items: [{ variantId: 'v1', productId: 'p1', productName: '코트', brand: 'MOOR', optionLabel: 'M', listPrice: 1, salePrice: 1, quantity: 2, selected: true }],
    });
    const s = controlledStream();
    fetchMock.mockResolvedValue(s.response);
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '이거 사이즈 어때요');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/assistant');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({
      messages: [], question: '이거 사이즈 어때요', productSlug: 'wool-coat', cart: [{ variantId: 'v1', quantity: 2 }], locale: 'ko',
    });
    s.end();
  });

  it('흐르는 동안 진행 문구와 aria-busy, 끝나면 한 번 알린다', async () => {
    const s = controlledStream();
    fetchMock.mockResolvedValue(s.response);
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '머그컵');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));

    s.push({ type: 'tool-start', tool: 'search_products', progressKey: 'assistant.progress.search' });
    expect(await within(panel).findByText('상품을 찾는 중…')).toBeInTheDocument();
    expect(within(panel).getByRole('status')).toHaveTextContent('상품을 찾는 중…');

    s.push({ type: 'text', delta: '이 머그' });
    s.push({ type: 'text', delta: '컵 어때요' });
    const log = within(panel).getByRole('log');
    const bubble = await within(log).findByText('이 머그컵 어때요');
    expect(bubble.closest('[aria-busy]')).toHaveAttribute('aria-busy', 'true');

    s.push({ type: 'done' });
    s.end();
    await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent('답변을 마쳤습니다.'));
    expect(within(log).getByText('이 머그컵 어때요').closest('[aria-busy]')).toHaveAttribute('aria-busy', 'false');
    // 손님의 말도 기록에 남는다
    expect(within(log).getByText('머그컵')).toBeInTheDocument();
  });

  it('다음 질문은 앞선 대화(글만)를 싣는다', async () => {
    const first = controlledStream();
    fetchMock.mockResolvedValueOnce(first.response);
    const panel = await openPanel();
    const box = within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' });
    await userEvent.type(box, '머그컵');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));
    first.push({ type: 'text', delta: '이건 어때요' });
    first.push({ type: 'card', card: { kind: 'coupons', items: [] } });
    first.push({ type: 'done' });
    first.end();
    await waitFor(() => expect(within(panel).getByRole('status')).toHaveTextContent('답변을 마쳤습니다.'));

    const second = controlledStream();
    fetchMock.mockResolvedValueOnce(second.response);
    await userEvent.type(box, '더 싼 거');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));
    expect(JSON.parse(fetchMock.mock.calls[1]![1].body).messages).toEqual([
      { role: 'user', text: '머그컵' }, { role: 'assistant', text: '이건 어때요' },
    ]);
    second.end();
  });

  it('오류 → 문구와 다시 시도, 누르면 같은 질문을 다시 보낸다', async () => {
    const s = controlledStream();
    fetchMock.mockResolvedValueOnce(s.response);
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '머그컵');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));
    s.push({ type: 'error', code: 'ASSISTANT_FAILED', message: '도우미가 지금 답하지 못했습니다.', retryable: true });
    s.end();

    expect(await within(panel).findByRole('alert')).toHaveTextContent('도우미가 지금 답하지 못했습니다.');
    const again = controlledStream();
    fetchMock.mockResolvedValueOnce(again.response);
    await userEvent.click(within(panel).getByRole('button', { name: '다시 시도' }));
    const body = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(body.question).toBe('머그컵');
    // 실패한 질문은 지우고 다시 보낸다 — 기록에도, 화면에도 두 번 남지 않는다
    expect(body.messages).toEqual([]);
    expect(within(within(panel).getByRole('log')).getAllByText('머그컵')).toHaveLength(1);
    again.end();
  });

  it('하루 상한 → 안내하고 입력을 막는다', async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ code: 'ASSISTANT_DAILY_LIMIT', message: 'x' }), { status: 429 }));
    const panel = await openPanel();
    await userEvent.type(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' }), '머그컵');
    await userEvent.click(within(panel).getByRole('button', { name: '보내기' }));

    expect(await within(panel).findByText('오늘은 도우미를 더 쓸 수 없습니다. 내일 다시 이용해 주세요.')).toBeInTheDocument();
    expect(within(panel).getByRole('textbox', { name: '무엇을 찾으세요?' })).toBeDisabled();
  });
});
