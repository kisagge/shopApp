import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 운영자의 판단이 손님 글에 닿는 창구 셋 — 신고 닫기·내린 글 되돌리기·오류 기록 닫기.
 *
 * 라우트를 아무도 안 부르는 창구 57개 중 남은 자리들이고, 셋 다 스스로 판단하는 말미를 가졌다.
 *
 * **문지기가 라우트에만 있다.** `restoreReview(id)` 는 행위자를 아예 받지 않고, `dismissReports` 도 권한을
 * 보지 않는다 — 두 창구의 `assertPermission(actor, 'review:moderate')` **한 줄이 유일한 문지기**다. 그 줄이
 * 사라지면 로그인한 아무나 내려간 글을 되살리거나 남의 신고를 무효로 만들 수 있고, **아무 오류도 나지 않는다.**
 *
 * **그리고 기록이 남아야 한다.** 소스에 적힌 까닭이 분명하다 — "운영진이 특정 가맹점의 악평만 골라 살려 두는
 * 것도, 반대도 여기 기록으로 드러난다." 그 기록이 빠지면 그 일은 드러나지 않는다.
 *
 * 되살린 글은 **별점에 다시 들어간다** — 목록 캐시를 털지 않으면 글은 돌아왔는데 평균은 그대로다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getActor = session.getActor;

const recordAudit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/audit', () => ({ recordAudit }));

const cache = await vi.hoisted(async () => (await import('./support/cache-mock')).cacheMock());
vi.mock('~/lib/cache', () => cache);
const revalidateReviews = cache.revalidateReviews;

const dismissReports = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/reviews/report', async () => {
  const actual = await import('~/lib/reviews/report');
  return { ...actual, dismissReports };
});

const restoreReview = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/reviews/write-review', async () => {
  const actual = await import('~/lib/reviews/write-review');
  return { ...actual, restoreReview };
});

const setErrorResolved = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/queries/admin/errors', () => ({ setErrorResolved }));

const { POST: dismiss } = await import('~/app/api/admin/reviews/[id]/dismiss/route');
const { POST: restore } = await import('~/app/api/admin/reviews/[id]/restore/route');
const { PATCH: resolveError } = await import('~/app/api/admin/errors/[fingerprint]/route');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };
/** 손님 계정 — 'review:moderate' 가 없다 */
const customer: Actor = { id: 'u-c', role: 'CUSTOMER', merchantId: null };

const post = (fn: typeof dismiss, id = 'r-1') =>
  fn(new Request(`http://localhost/x/${id}`, { method: 'POST' }), { params: Promise.resolve({ id }) });

const patchError = (resolved: boolean, fingerprint = 'abc%2F123') =>
  resolveError(
    new Request(`http://localhost/api/admin/errors/${fingerprint}`, {
      method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resolved }),
    }),
    { params: Promise.resolve({ fingerprint }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  getActor.mockResolvedValue(admin);
  dismissReports.mockResolvedValue({ dismissed: 2 });
  restoreReview.mockResolvedValue(undefined);
  setErrorResolved.mockResolvedValue({ resolved: true });
});

describe('신고를 문제없음으로 닫을 때', () => {
  it('몇 건을 닫았는지 돌려주고 누가 닫았는지 남긴다', async () => {
    const response = await post(dismiss);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ dismissed: 2 });
    expect(dismissReports).toHaveBeenCalledWith(admin.id, 'r-1');
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      actor: admin, action: 'review.reports.dismiss', targetType: 'review', targetId: 'r-1',
      after: { dismissed: 2 },
    }));
  });

  /** 서비스는 권한을 안 본다 — 이 줄이 유일한 문지기다 */
  it('글을 다룰 권한이 없으면 403 — 닫지도, 기록하지도 않는다', async () => {
    getActor.mockResolvedValue(customer);

    const response = await post(dismiss);

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
    expect(dismissReports).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('로그인하지 않았으면 401', async () => {
    getActor.mockResolvedValue(null);

    expect((await post(dismiss)).status).toBe(401);
    expect(dismissReports).not.toHaveBeenCalled();
  });

  it('닫을 신고가 없으면 그 까닭을 그대로 넘긴다', async () => {
    const { ReviewReportError } = await import('~/lib/reviews/report');
    dismissReports.mockRejectedValue(new ReviewReportError('NOTHING_TO_DISMISS', 404));

    const response = await post(dismiss);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOTHING_TO_DISMISS' });
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

describe('내린 글을 되돌릴 때', () => {
  it('되돌리고, 별점 목록을 털고, 누가 되돌렸는지 남긴다', async () => {
    const response = await post(restore);

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ restored: true });
    expect(restoreReview).toHaveBeenCalledWith('r-1');
    // 글만 돌아오고 평균이 그대로면 목록과 상세가 서로 다른 말을 한다
    expect(revalidateReviews).toHaveBeenCalled();
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'review.restore', targetType: 'review', targetId: 'r-1',
    }));
  });

  /** restoreReview 는 행위자를 아예 받지 않는다 — 막는 것은 이 줄뿐이다 */
  it('권한이 없으면 403 — 아무나 내려간 글을 되살리지 못한다', async () => {
    getActor.mockResolvedValue(customer);

    expect((await post(restore)).status).toBe(403);
    expect(restoreReview).not.toHaveBeenCalled();
    expect(revalidateReviews).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('없는 글이면 404 — 되돌렸다고 말하지 않는다', async () => {
    const { ReviewError } = await import('~/lib/reviews/write-review');
    restoreReview.mockRejectedValue(new ReviewError('REVIEW_NOT_FOUND', 404));

    const response = await post(restore);

    expect(response.status).toBe(404);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

describe('오류 기록을 닫고 되돌릴 때', () => {
  it('처리했다고 표시하면 그렇게 기록한다 — 지문은 주소에서 풀어 쓴다', async () => {
    const response = await patchError(true);

    expect(response.status).toBe(200);
    // 지문에 / 가 들어가므로 주소에서는 감싸져 온다
    expect(setErrorResolved).toHaveBeenCalledWith(admin, 'abc/123', true);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'error.resolve', targetType: 'error_group', targetId: 'abc/123',
    }));
  });

  it('되돌리면 다른 이름으로 기록한다 — 한 이름이면 "고쳤다" 와 "또 났다" 를 못 가린다', async () => {
    setErrorResolved.mockResolvedValue({ resolved: false });

    await patchError(false);

    expect(setErrorResolved).toHaveBeenCalledWith(admin, 'abc/123', false);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'error.reopen' }));
  });

  it('없는 지문이면 404 로 말한다 — 500 으로 터지지 않는다', async () => {
    setErrorResolved.mockRejectedValue(Object.assign(new Error('not found'), { code: 'P2025' }));

    const response = await patchError(true);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: 'NOT_FOUND' });
  });

  it('참·거짓이 아니면 거절한다 — 표시하지도, 기록하지도 않는다', async () => {
    const response = await resolveError(
      new Request('http://localhost/api/admin/errors/abc', {
        method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ resolved: 'yes' }),
      }),
      { params: Promise.resolve({ fingerprint: 'abc' }) },
    );

    expect(response.status).toBe(400);
    expect(setErrorResolved).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
