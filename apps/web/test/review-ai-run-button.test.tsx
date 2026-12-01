// @vitest-environment jsdom
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 관리자 "지금 실행" 단추. 도는 동안은 다시 못 누르고, 끝나면 무엇을 했는지 알리고 화면을
 * 다시 읽는다. 키가 없으면 서버가 한 말을 그대로 보인다.
 */

const refresh = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const { ReviewAiRunButton } = await import('~/components/admin/review-ai-run-button');

const fetchMock = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const report = { verdicts: { judged: 4, failed: 1, deferred: 2 }, digests: { generated: 3, failed: 0, deferred: 0 } };

beforeEach(() => {
  vi.clearAllMocks();
  fetchMock.mockResolvedValue(new Response(JSON.stringify(report), { status: 200 }));
  vi.stubGlobal('fetch', fetchMock);
});

describe('지금 실행', () => {
  it('누르면 빈 몸통으로 실행 창구를 부른다', async () => {
    render(<ReviewAiRunButton />);
    await userEvent.click(screen.getByRole('button', { name: '지금 실행' }));

    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/admin/review-ai/run');
    expect(init.method).toBe('POST');
    expect(JSON.parse(init.body)).toEqual({});
  });

  it('끝나면 한 일을 알리고 화면을 다시 읽는다', async () => {
    render(<ReviewAiRunButton />);
    await userEvent.click(screen.getByRole('button', { name: '지금 실행' }));

    const status = await screen.findByRole('status');
    expect(status).toHaveTextContent('판정 4건');
    expect(status).toHaveTextContent('실패 1건');
    expect(status).toHaveTextContent('요약 3건');
    expect(status).toHaveTextContent('미룸 2건');
    expect(refresh).toHaveBeenCalled();
  });

  it('도는 동안은 다시 못 누른다', async () => {
    let resolve!: (r: Response) => void;
    fetchMock.mockReturnValue(new Promise<Response>((r) => { resolve = r; }));
    render(<ReviewAiRunButton />);
    await userEvent.click(screen.getByRole('button', { name: '지금 실행' }));

    expect(screen.getByRole('button', { name: '실행 중…' })).toBeDisabled();
    resolve(new Response(JSON.stringify(report), { status: 200 }));
    expect(await screen.findByRole('button', { name: '지금 실행' })).toBeEnabled();
  });

  it('키가 없으면 서버가 한 말을 보이고 다시 읽지 않는다', async () => {
    fetchMock.mockResolvedValue(new Response(
      JSON.stringify({ code: 'AI_NOT_CONFIGURED', message: 'ANTHROPIC_API_KEY 가 설정되지 않아 AI 작업을 실행할 수 없습니다.' }),
      { status: 503 },
    ));
    render(<ReviewAiRunButton />);
    await userEvent.click(screen.getByRole('button', { name: '지금 실행' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('설정되지 않아');
    expect(refresh).not.toHaveBeenCalled();
  });
});
