import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 리뷰 쓰기 창구.
 *
 * **고치는 창구(review-edit-api)는 재는데 쓰는 창구는 아무도 부르지 않았다.** 사진이 오가는
 * 자리이고 규칙이 같은데, 그 규칙을 지키는 코드는 두 파일에 따로 적혀 있다 — 한쪽만 재면
 * 다른 쪽이 조용히 어긋난다.
 *
 * 여기서 보는 것은 창구의 **배선**이다(쓸 자격·별점 규칙은 write-review 가 본다):
 *
 * **자격을 먼저 보고 그다음에 올린다.** 순서가 반대면 리뷰를 쓸 수 없는 사람의 파일이
 * 저장소에 남는다 — 남의 주문 id 를 적어 **파일만 올리는 길**이 열린다. 소스에 그렇게
 * 적혀 있었고, 지키는지는 아무도 안 봤다.
 *
 * **만들지 못했으면 올린 사진을 지운다.** 이 한 줄이 끊기면 아무도 안 쓴 사진이 저장소에
 * 쌓인다 — 화면에도 로그에도 안 나오고, 요금으로만 나타난다.
 *
 * **동시에 두 번 써도 한 장만 남는다.** 유니크 제약이 막은 것을 409 로 옮긴다. 그대로
 * 던지면 손님은 500 을 보고 자기 리뷰가 어떻게 됐는지 모른다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getSessionUser = session.getSessionUser;

const enforceRateLimit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/rate-limit', () => ({ enforceRateLimit }));

const cache = await vi.hoisted(async () => (await import('./support/cache-mock')).cacheMock());
vi.mock('~/lib/cache', () => cache);
const revalidateReviews = cache.revalidateReviews;

const assertCanReview = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const createReview = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/reviews/write-review', async () => {
  const { REVIEW_ERROR_MESSAGE } = await import('@shop/core');
  class ReviewError extends Error {
    constructor(readonly code: keyof typeof REVIEW_ERROR_MESSAGE, readonly status = 400) {
      super(REVIEW_ERROR_MESSAGE[code]);
    }
  }
  return { assertCanReview, createReview, ReviewError };
});

const uploadReviewImages = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const discardReviewImages = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/reviews/images', () => ({ uploadReviewImages, discardReviewImages }));

const { POST } = await import('~/app/api/reviews/route');

const USER = { id: 'u-buyer' };
/** 계약은 id 를 cuid 모양(소문자·숫자 20~32자)으로 받는다 — 'oi-1' 은 그 자리에서 거절된다 */
const ORDER_ITEM = 'clz0orderitem000000001';
const body = { orderItemId: ORDER_ITEM, rating: 5, content: '기장도 색도 사진과 같습니다.' };

const call = (input: unknown = body) =>
  POST(new Request('http://localhost/api/reviews', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(input),
  }));

/** 사진까지 함께 보내는 요청 */
const callWithPhoto = (input: unknown = body) => {
  const form = new FormData();
  form.set('data', JSON.stringify(input));
  form.append('images', new File([new Uint8Array([1, 2, 3])], 'p.webp', { type: 'image/webp' }));
  return POST(new Request('http://localhost/api/reviews', { method: 'POST', body: form }));
};

beforeEach(() => {
  vi.clearAllMocks();
  getSessionUser.mockResolvedValue(USER);
  enforceRateLimit.mockResolvedValue(null);
  assertCanReview.mockResolvedValue(undefined);
  createReview.mockResolvedValue({ id: 'r-1', rating: 5 });
  uploadReviewImages.mockResolvedValue([{ url: 'https://cdn/p.webp', key: 'k-1', blurDataUrl: null }]);
});

describe('POST /api/reviews', () => {
  it('로그인하지 않았으면 401', async () => {
    getSessionUser.mockResolvedValue(null);

    expect((await call()).status).toBe(401);
    expect(createReview).not.toHaveBeenCalled();
  });

  it('쓴 리뷰를 201 로 돌려주고 손님 화면 캐시를 턴다', async () => {
    const response = await call();

    expect(response.status).toBe(201);
    // 창구는 사용자 객체를 그대로 넘긴다 — 고치는 창구와 달리 id 만 떼어 보내지 않는다
    expect(createReview).toHaveBeenCalledWith(USER, expect.objectContaining(body), []);
    expect(revalidateReviews).toHaveBeenCalled();
  });

  it('말이 안 되는 값은 칸 이름과 함께 거절한다', async () => {
    const response = await call({ orderItemId: ORDER_ITEM, rating: 9, content: '짧다' });

    expect(response.status).toBe(400);
    const failed = (await response.json()) as { fields: Record<string, string> };
    expect(Object.keys(failed.fields).sort()).toEqual(['content', 'rating']);
    expect(createReview).not.toHaveBeenCalled();
  });

  it('쓸 수 없는 주문이면 창구가 그 판단을 대신하지 않는다', async () => {
    const { ReviewError } = await import('~/lib/reviews/write-review');
    createReview.mockRejectedValue(new ReviewError('NOT_DELIVERED', 409));

    expect((await call()).status).toBe(409);
  });
});

describe('사진이 함께 올 때', () => {
  it('자격을 먼저 보고 그다음에 올린다 — 못 쓰는 사람의 파일을 남기지 않는다', async () => {
    const order: string[] = [];
    assertCanReview.mockImplementation(() => void order.push('자격'));
    uploadReviewImages.mockImplementation(() => {
      order.push('올리기');
      return [{ url: 'https://cdn/p.webp', key: 'k-1', blurDataUrl: null }];
    });

    await callWithPhoto();

    expect(order).toEqual(['자격', '올리기']);
    expect(assertCanReview).toHaveBeenCalledWith(USER, ORDER_ITEM);
  });

  it('자격이 없으면 한 장도 올리지 않는다', async () => {
    const { ReviewError } = await import('~/lib/reviews/write-review');
    assertCanReview.mockRejectedValue(new ReviewError('NOT_DELIVERED', 409));

    expect((await callWithPhoto()).status).toBe(409);
    expect(uploadReviewImages).not.toHaveBeenCalled();
    expect(discardReviewImages).not.toHaveBeenCalled();
  });

  it('만들지 못했으면 올린 사진을 지운다 — 아무도 안 쓴 사진이 쌓이지 않게', async () => {
    const { ReviewError } = await import('~/lib/reviews/write-review');
    createReview.mockRejectedValue(new ReviewError('ALREADY_REVIEWED', 409));

    expect((await callWithPhoto()).status).toBe(409);
    expect(discardReviewImages).toHaveBeenCalledWith(['k-1']);
  });

  it('사진이 없으면 저장소를 두드리지도, 지우지도 않는다', async () => {
    const { ReviewError } = await import('~/lib/reviews/write-review');
    createReview.mockRejectedValue(new ReviewError('ALREADY_REVIEWED', 409));

    await call();

    expect(uploadReviewImages).not.toHaveBeenCalled();
    expect(discardReviewImages).not.toHaveBeenCalled();
  });
});

describe('동시에 두 번 써도', () => {
  /** 유니크 제약이 막은 것을 그대로 던지면 손님은 500 을 보고 자기 리뷰가 어떻게 됐는지 모른다 */
  it('두 번째는 409 로 "이미 리뷰를 쓴 주문" 이라고 말한다', async () => {
    createReview.mockRejectedValue(Object.assign(new Error('unique'), { code: 'P2002' }));

    const response = await callWithPhoto();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ALREADY_REVIEWED' });
    // 진 쪽이 올린 사진은 남기지 않는다
    expect(discardReviewImages).toHaveBeenCalledWith(['k-1']);
  });
});
