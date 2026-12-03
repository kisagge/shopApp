// @vitest-environment jsdom
import { render, screen } from './render';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTranslator } from '@shop/i18n/all';

/**
 * 곁조각이 넘어졌을 때.
 *
 * **조각 하나가 화면을 통째로 가져갔다.** 홈과 상품 상세는 아래쪽을 `Suspense` 로
 * 내려보내는데 — 그 감싸기가 "이것 없이도 화면이 쓸모 있다" 는 선언이다 — 거기서 던진
 * 오류는 가장 가까운 경계까지 올라간다. 가장 가까운 것은 구역 경계라서, 리뷰 조회 하나가
 * 실패하면 이미 그려 보낸 상품 본문까지 "문제가 생겼습니다" 로 바뀐다.
 *
 * 그래서 곁조각은 자기 자리에서 끝낸다. 여기서 보는 것은 셋이다 — 그 자리에만 남기는가,
 * 운영 화면으로 보내는가, 그리고 **흐름 제어는 그대로 넘기는가**.
 */
const ko = createTranslator('ko');

const errors = vi.hoisted(() => ({ reportError: vi.fn<(...a: any[]) => any>() }));
vi.mock('~/lib/errors', () => errors);

vi.mock('~/lib/i18n/server', () => ({
  getT: () => Promise.resolve(createTranslator('ko')),
  getLocale: () => Promise.resolve('ko'),
}));

/**
 * `unstable_rethrow` 는 "Next 가 흐름을 제어하려고 던진 것" 만 다시 던진다.
 * 여기서는 그 판단을 흉내 내 **다시 던지는 쪽과 삼키는 쪽**을 가른다(viewer.test 와 같은 모양).
 */
const CONTROL = Symbol('next-control-flow');
vi.mock('next/navigation', () => ({
  unstable_rethrow: (error: unknown) => {
    if (error instanceof Error && CONTROL in error) throw error;
  },
}));

const { sideSection } = await import('~/components/side-section');

/** Next 가 넘기려고 던지는 것(notFound·redirect)을 흉내 낸다 */
function controlFlow(): Error {
  const error = new Error('NEXT_NOT_FOUND');
  Object.defineProperty(error, CONTROL, { value: true });
  return error;
}

beforeEach(() => {
  vi.clearAllMocks();
  errors.reportError.mockResolvedValue(null);
});

describe('곁조각', () => {
  it('멀쩡하면 몸통을 그대로 그린다', async () => {
    render(<>{await sideSection('ok', async () => <p>리뷰 열두 개</p>)}</>);

    expect(screen.getByText('리뷰 열두 개')).toBeTruthy();
    expect(errors.reportError).not.toHaveBeenCalled();
  });

  it('넘어지면 그 자리에만 한 줄을 남긴다 — 본문을 가져가지 않는다', async () => {
    /*
     * **던지지 않는 것이 요점이다.** 던지면 그 오류가 구역 경계까지 올라가 화면이 통째로
     * 바뀐다 — 조각을 Suspense 로 감싼 뜻이 사라진다.
     */
    const node = await sideSection('reviews', async () => {
      throw new Error('조회가 넘어졌다');
    });
    // 조각은 ReactNode 를 돌려준다 — 안 그릴 수도 있어서(null) 감싸 그린다
    render(<>{node}</>);

    const said = screen.getByRole('alert');
    expect(said.textContent).toBe(ko('section.loadFailed'));
    // 뼈대처럼 높이를 잡아 두지 않는다 — 올 것이 없으니 빈 상자를 남길 이유가 없다
    expect(said.textContent).not.toContain('조회가 넘어졌다');
  });

  it('넘어진 것을 운영 화면으로 보낸다 — 조용히 비어 있으면 아무도 모른다', async () => {
    const boom = new Error('조회가 넘어졌다');
    await sideSection('product-reviews', async () => {
      throw boom;
    });

    expect(errors.reportError).toHaveBeenCalledTimes(1);
    const sent = errors.reportError.mock.calls[0]![0] as Record<string, unknown>;
    expect(sent['error']).toBe(boom);
    // 조각마다 한 묶음이 된다 — 같은 조각이 자꾸 넘어지는 것이 보여야 한다
    expect(sent['routePath']).toBe('section:product-reviews');
    // 화면이 깨진 것(render)과는 급이 다르다 — severityOf 가 이 값으로 가른다
    expect(sent['routeType']).toBe('section');
  });

  it('흐름 제어는 그대로 넘긴다 — notFound 를 삼키면 넘어가야 할 화면이 안 넘어간다', async () => {
    const thrown = controlFlow();

    await expect(
      sideSection('notice', async () => {
        throw thrown;
      }),
    ).rejects.toBe(thrown);
    expect(errors.reportError, '흐름 제어를 오류로 보고했다').not.toHaveBeenCalled();
  });
});
