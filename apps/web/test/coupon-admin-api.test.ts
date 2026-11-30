import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 쿠폰 창구 셋 — 만들기·고치기·지급.
 *
 * 규칙과 셈은 manage-coupon 이 촘촘히 잰다(한도를 원자적으로 잡는 것까지). 그런데 **라우트는 아무도 부르지
 * 않았다** — 저장소의 창구 113개 중 57개가 그렇고, 그중 스스로 판단하는 말미를 가진 일곱에 이 셋이 들어 있다.
 *
 * 돈이 걸린 자리라 라우트가 하는 일이 둘 있다.
 *
 * **하나, 감사 기록.** 누가 어떤 조건으로 쿠폰을 만들고 누구에게 몇 장을 줬는지가 거기 있어야 나중에 설명할 수
 * 있다. 그런데 지급 기록에는 **명단을 넣지 않는다** — "몇 명에게" 만 남긴다. 소스에 그 까닭이 적혀 있다:
 * **"명단을 통째로 박아 두면 감사 로그가 개인 정보 저장소가 된다."** 규칙은 적혀 있었고 지키는지는 아무도 안 봤다.
 *
 * **둘, 거절을 옮기는 일.** 쿠폰 오류는 **어느 칸이 틀렸는지**(fields)까지 들고 다닌다 — 그것이 빠지면 폼은
 * 빨간 칸을 못 찾고 "저장하지 못했습니다" 만 띄운다. 권한 거절은 그와 다른 자리(403)로 보낸다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getActor = session.getActor;

const recordAudit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/audit', () => ({ recordAudit }));

const createCoupon = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const updateCoupon = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const issueCouponToUsers = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const listCoupons = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/admin/manage-coupon', async () => {
  const actual = await import('~/lib/admin/manage-coupon');
  return { ...actual, createCoupon, updateCoupon, issueCouponToUsers, listCoupons };
});

const { POST: create, GET: list } = await import('~/app/api/admin/coupons/route');
const { PATCH: patch } = await import('~/app/api/admin/coupons/[id]/route');
const { POST: issue } = await import('~/app/api/admin/coupons/[id]/issue/route');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };

const NEW_COUPON = {
  code: 'AUTUMN20', name: '가을 20%', kind: 'PERCENT', value: 0, percent: 20,
  maxDiscount: 30_000, minimumOrder: 50_000, issueLimit: 100,
  startsAt: '2026-09-01T00:00:00+09:00', endsAt: '2026-09-30T23:59:59+09:00',
};
const COUPON = { id: 'c-1', ...NEW_COUPON };

const json = (body: unknown) => ({
  method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
});

const callCreate = (body: unknown = NEW_COUPON) =>
  create(new Request('http://localhost/api/admin/coupons', json(body)));
const callPatch = (body: unknown = { isActive: false }, id = 'c-1') =>
  patch(new Request(`http://localhost/api/admin/coupons/${id}`, { ...json(body), method: 'PATCH' }), {
    params: Promise.resolve({ id }),
  });
const callIssue = (userIds: readonly string[] = ['u-1', 'u-2'], id = 'c-1') =>
  issue(new Request(`http://localhost/api/admin/coupons/${id}/issue`, json({ userIds })), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  getActor.mockResolvedValue(admin);
  createCoupon.mockResolvedValue(COUPON);
  updateCoupon.mockResolvedValue({ ...COUPON, isActive: false });
  /*
   * 실제 계약은 수 둘뿐이다(IssueSummary) — 서비스가 `granted` 를 떼고 돌려준다.
   * 그런데 **그 생김새에 기대지 않는다**: 흉내가 명단을 함께 주더라도 기록에는
   * 들어가지 않아야 한다. 요약이 넓어지는 날 조용히 새지 않게.
   */
  issueCouponToUsers.mockResolvedValue({ issued: 2, skipped: 0, granted: ['u-1', 'u-2'] });
  listCoupons.mockResolvedValue([]);
});

describe('쿠폰을 만들 때', () => {
  it('201 과 함께 만든 쿠폰을 주고, 할인 조건을 기록에 남긴다', async () => {
    const response = await callCreate();

    expect(response.status).toBe(201);
    expect(await response.json()).toMatchObject({ coupon: { id: 'c-1' } });
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'coupon.create',
      targetType: 'coupon',
      // 코드가 사람이 읽는 이름표다 — id 를 남기면 나중에 어느 쿠폰인지 찾아야 한다
      targetId: 'AUTUMN20',
      after: expect.objectContaining({ kind: 'PERCENT', percent: 20, minimumOrder: 50_000, issueLimit: 100 }),
    }));
  });

  it('말이 안 되는 값은 칸 이름과 함께 거절한다 — 만들지도, 기록하지도 않는다', async () => {
    const response = await callCreate({ ...NEW_COUPON, percent: 120, name: '' });

    expect(response.status).toBe(400);
    const failed = (await response.json()) as { fields: Record<string, string> };
    expect(Object.keys(failed.fields).sort()).toEqual(['name', 'percent']);
    expect(createCoupon).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('창구가 거절하면 어느 칸이 틀렸는지까지 넘긴다 — 폼이 그 칸에 표시한다', async () => {
    const { CouponError } = await import('~/lib/admin/manage-coupon');
    createCoupon.mockRejectedValue(
      new CouponError('DUPLICATE_CODE', '이미 쓰는 코드입니다.', 409, { code: '이미 쓰는 코드입니다.' }),
    );

    const response = await callCreate();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      code: 'DUPLICATE_CODE',
      fields: { code: '이미 쓰는 코드입니다.' },
    });
  });

  it('권한이 없으면 403 — 칸 오류와 섞지 않는다', async () => {
    const { ForbiddenError } = await import('@shop/core');
    createCoupon.mockRejectedValue(new ForbiddenError(admin, 'coupon:write'));

    const response = await callCreate();

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
  });

  it('로그인하지 않았으면 401', async () => {
    getActor.mockResolvedValue(null);

    expect((await callCreate()).status).toBe(401);
    expect(createCoupon).not.toHaveBeenCalled();
  });
});

describe('쿠폰을 고칠 때', () => {
  it('고친 값을 그대로 기록에 남긴다', async () => {
    expect((await callPatch({ isActive: false })).status).toBe(200);
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      action: 'coupon.update',
      after: { isActive: false },
    }));
  });

  it('창구가 막으면 그 까닭과 상태로 나간다', async () => {
    const { CouponError } = await import('~/lib/admin/manage-coupon');
    updateCoupon.mockRejectedValue(new CouponError('ISSUED_COUPON', '이미 나간 쿠폰은 할인을 고칠 수 없습니다.', 409));

    const response = await callPatch({ percent: 50 });

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'ISSUED_COUPON' });
    expect(recordAudit).not.toHaveBeenCalled();
  });
});

describe('쿠폰을 지급할 때', () => {
  it('몇 장이 나갔는지 돌려준다', async () => {
    const response = await callIssue();

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ issued: 2, skipped: 0 });
    expect(issueCouponToUsers).toHaveBeenCalledWith(admin, 'c-1', ['u-1', 'u-2']);
  });

  /**
   * **명단을 남기지 않는다.** 소스에 적힌 규칙이다 — 감사 로그가 개인 정보 저장소가 되면
   * 그 로그를 보는 모든 운영진이 손님 명단을 보게 된다. 수만 남긴다.
   */
  it('기록에는 몇 명인지만 남고 누구인지는 남지 않는다', async () => {
    await callIssue(['u-1', 'u-2', 'u-3']);

    const logged = recordAudit.mock.calls[0]![0] as { after: Record<string, unknown> };
    expect(logged.after).toMatchObject({ requested: 3, issued: 2 });
    expect(JSON.stringify(logged.after)).not.toContain('u-1');
  });

  it('한 명도 고르지 않으면 거절한다 — 지급하지도, 기록하지도 않는다', async () => {
    expect((await callIssue([])).status).toBe(400);
    expect(issueCouponToUsers).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('남은 수량이 모자라면 그 까닭을 그대로 넘긴다', async () => {
    const { CouponError } = await import('~/lib/admin/manage-coupon');
    issueCouponToUsers.mockRejectedValue(
      new CouponError('EXHAUSTED', '남은 수량이 1장이라 2명에게 지급할 수 없습니다.', 409),
    );

    const response = await callIssue();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'EXHAUSTED' });
  });
});

describe('목록을 읽을 때', () => {
  it('권한이 없으면 403 — 빈 목록으로 얼버무리지 않는다', async () => {
    const { ForbiddenError } = await import('@shop/core');
    listCoupons.mockRejectedValue(new ForbiddenError(admin, 'coupon:read'));

    const response = await list(new Request('http://localhost/api/admin/coupons'));

    expect(response.status).toBe(403);
    expect(await response.json()).toMatchObject({ code: 'FORBIDDEN' });
  });
});
