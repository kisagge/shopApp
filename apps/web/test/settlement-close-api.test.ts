import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 정산 확정 창구 — **돈이 확정되는 자리.**
 *
 * 셈과 거절은 close-settlement 가 촘촘히 잰다. 그런데 **라우트는 아무도 부르지 않았다.** 그 사이에 두 가지가 있다:
 *
 * **하나, 감사 기록.** 확정은 가맹점에 줄 돈을 못 박는 일이고, "누가 언제 어느 달을 확정했나" 에 답하는 자리는
 * 그 기록뿐이다. 이 한 줄이 빠지면 확정은 되는데 기록이 없다 — 화면에도 로그에도 안 나온다.
 *
 * **둘, 거절을 가리는 일.** 확정이 막히는 까닭은 여럿이고 운영자가 할 일이 다 다르다 — 기간이 아직 안 끝났으면
 * 기다려야 하고(409), 앞선 달이 그사이 바뀌었으면 **다시 확정**해야 하고(409), 기간 적는 모양이 틀렸으면 고쳐야
 * 하고(400), 권한이 없으면 받아야 한다(403). 하나로 뭉개면 운영자는 같은 단추를 다시 누른다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getActor = session.getActor;

const recordAudit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/audit', () => ({ recordAudit }));

const closeSettlements = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/admin/close-settlement', async () => {
  const actual = await import('~/lib/admin/close-settlement');
  return { ...actual, closeSettlements };
});

const { POST } = await import('~/app/api/admin/settlements/close/route');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };
const RESULT = { created: 2, carried: 1, confirmed: 3 };

const call = (body: unknown = { yearMonth: '2026-08' }) =>
  POST(new Request('http://localhost/api/admin/settlements/close', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  }));

beforeEach(() => {
  vi.clearAllMocks();
  getActor.mockResolvedValue(admin);
  closeSettlements.mockResolvedValue(RESULT);
});

describe('확정했을 때', () => {
  it('결과를 돌려주고 누가 어느 달을 확정했는지 기록에 남긴다', async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(RESULT);
    expect(closeSettlements).toHaveBeenCalledWith(admin, '2026-08');
    expect(recordAudit).toHaveBeenCalledWith(expect.objectContaining({
      actor: admin,
      action: 'settlement.close',
      targetType: 'settlement',
      targetId: '2026-08',
      after: RESULT,
    }));
  });
});

describe('확정하지 못했을 때', () => {
  it('로그인하지 않았으면 401 — 아무것도 확정하지 않는다', async () => {
    getActor.mockResolvedValue(null);

    expect((await call()).status).toBe(401);
    expect(closeSettlements).not.toHaveBeenCalled();
  });

  it('기간 적는 모양이 틀리면 400 — 확정하지도, 기록하지도 않는다', async () => {
    expect((await call({ yearMonth: '2026/08' })).status).toBe(400);
    expect(closeSettlements).not.toHaveBeenCalled();
    expect(recordAudit).not.toHaveBeenCalled();
  });

  /** 거절마다 운영자가 할 일이 다르다 — 코드와 문구를 그대로 넘긴다 */
  it.each([
    ['PERIOD_NOT_CLOSED', 409, '아직 끝나지 않은 기간은 확정할 수 없습니다.'],
    ['CARRY_CHANGED', 409, '무어 의 앞선 달 정산이 그사이 바뀌었습니다. 다시 확정해 주세요.'],
    ['NOT_FOUND', 404, '정산 내역을 찾을 수 없습니다.'],
  ] as const)('%s 는 %i 과 그 까닭으로 나간다', async (code, status, message) => {
    const { SettlementCloseError } = await import('~/lib/admin/close-settlement');
    closeSettlements.mockRejectedValue(new SettlementCloseError(code, status, message));

    const response = await call();

    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ code, message });
    expect(recordAudit).not.toHaveBeenCalled();
  });

  it('기간 자체가 말이 안 되면 400 INVALID_PERIOD — 기다리라는 말과 다른 거절이다', async () => {
    const { SettlementError } = await import('@shop/core');
    closeSettlements.mockRejectedValue(new SettlementError('정산 기간이 올바르지 않습니다.'));

    const response = await call();

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: 'INVALID_PERIOD' });
  });

  it('권한이 없으면 403 — 기록도 남기지 않는다', async () => {
    const { ForbiddenError } = await import('@shop/core');
    closeSettlements.mockRejectedValue(new ForbiddenError(admin, 'settlement:confirm'));

    expect((await call()).status).toBe(403);
    expect(recordAudit).not.toHaveBeenCalled();
  });
});
