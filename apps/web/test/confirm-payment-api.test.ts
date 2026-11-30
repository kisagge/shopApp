import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 결제 승인 창구 — **돈 길의 가장 깊은 자리.**
 *
 * 승인 자체(금액 대조·멱등·주문 상태)는 confirm-payment 가 촘촘히 잰다. 그런데 **라우트는 아무도 부르지
 * 않았다.** 그 사이에 셋이 있다.
 *
 * **하나, 주문번호는 주소에서 온다.** 라우트가 `{ orderNo, ...parsed.data }` 로 펼치므로, 몸에 `orderNo` 가
 * 실려 오면 **주소를 덮어쓴다** — 남의 주문번호를 적어 승인을 거는 길이다. 지금은 계약이 두 칸만 받고 zod 가
 * 나머지를 벗겨 내서 막힌다(`paymentKey`·`amount`). **막히는 까닭이 계약에 있으니 계약이 넓어지면 열린다** —
 * 그래서 여기서 못 박는다.
 *
 * **둘, 다시 시도해도 되는지.** 결제 오류는 그 판단을 들고 다닌다(`retryable`). 화면이 그것을 받아야 손님에게
 * "다시 눌러 보세요" 와 "카드사에 문의하세요" 를 가려 말할 수 있다 — 돈 길에서 잘못 안내하면 두 번 결제하거나
 * 주문을 잃는다.
 *
 * **셋, PG 의 날 응답은 내보내지 않는다.** 그 오류는 `raw` 에 PG 가 준 몸을 그대로 쥐고 있다. 손님 화면에
 * 실려 나가면 우리 결제 연동의 속사정이 함께 나간다.
 */

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getSessionUser = session.getSessionUser;

const confirmPayment = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/orders/confirm-payment', async () => {
  const actual = await import('~/lib/orders/confirm-payment');
  return { ...actual, confirmPayment };
});

const { POST } = await import('~/app/api/orders/[orderNo]/confirm/route');

const USER = { id: 'u-buyer' };
const ORDER_NO = '20260901-0000001';
const BODY = { paymentKey: 'pay_abc123', amount: 289_000 };
const RESULT = { orderNo: ORDER_NO, status: 'PAID', paidAt: '2026-09-01T00:00:00.000Z' };

const call = (body: unknown = BODY, orderNo = ORDER_NO) =>
  POST(
    new Request(`http://localhost/api/orders/${orderNo}/confirm`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ orderNo }) },
  );

beforeEach(() => {
  vi.clearAllMocks();
  getSessionUser.mockResolvedValue(USER);
  confirmPayment.mockResolvedValue(RESULT);
});

describe('승인을 걸 때', () => {
  it('주소의 주문번호와 그 사람으로 승인한다', async () => {
    const response = await call();

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual(RESULT);
    expect(confirmPayment).toHaveBeenCalledWith(
      { orderNo: ORDER_NO, paymentKey: 'pay_abc123', amount: 289_000 },
      { id: USER.id },
    );
  });

  /*
   * **막는 것은 계약이다.** 라우트는 `{ orderNo, ...parsed.data }` 로 펼치므로 몸에
   * `orderNo` 가 남아 있으면 주소를 덮어쓴다 — 벗겨 내는 쪽이 유일한 문지기다.
   * 계약을 `z.looseObject` 로 바꿔 보면 이 검사가 진다(돌연변이로 확인했다).
   */
  it('몸에 적은 주문번호는 무시한다 — 주소가 이긴다', async () => {
    await call({ ...BODY, orderNo: '20260901-9999999' });

    expect(confirmPayment).toHaveBeenCalledWith(
      expect.objectContaining({ orderNo: ORDER_NO }),
      { id: USER.id },
    );
  });

  it('로그인하지 않았으면 401 — 승인을 걸지 않는다', async () => {
    getSessionUser.mockResolvedValue(null);

    expect((await call()).status).toBe(401);
    expect(confirmPayment).not.toHaveBeenCalled();
  });

  it.each([
    ['열쇠가 없으면', { amount: 289_000 }],
    ['금액이 없으면', { paymentKey: 'pay_abc123' }],
    ['금액이 음수면', { paymentKey: 'pay_abc123', amount: -1 }],
  ])('%s 승인을 걸지 않는다', async (_name, body) => {
    const response = await call(body);

    expect(response.status).toBe(400);
    expect(confirmPayment).not.toHaveBeenCalled();
  });
});

describe('승인이 막혔을 때', () => {
  it('주문 쪽 거절은 그 코드와 상태로 나간다', async () => {
    const { ConfirmError } = await import('~/lib/orders/confirm-payment');
    confirmPayment.mockRejectedValue(new ConfirmError('AMOUNT_MISMATCH', '결제 금액이 주문 금액과 다릅니다.', 409));

    const response = await call();

    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({ code: 'AMOUNT_MISMATCH' });
  });

  it.each([
    ['다시 시도해도 되는', true],
    ['다시 시도하면 안 되는', false],
  ])('%s 결제 오류는 402 와 함께 그 판단을 넘긴다', async (_name, retryable) => {
    const { PaymentError } = await import('@shop/core');
    confirmPayment.mockRejectedValue(
      new PaymentError('PG_TIMEOUT', '결제사 응답이 늦습니다.', retryable, { pgCode: 'X-9', secret: 'pg-internal' }),
    );

    const response = await call();

    expect(response.status).toBe(402);
    expect(await response.json()).toMatchObject({ code: 'PG_TIMEOUT', retryable });
  });

  it('PG 가 준 날 응답은 손님 쪽으로 내보내지 않는다', async () => {
    const { PaymentError } = await import('@shop/core');
    confirmPayment.mockRejectedValue(
      new PaymentError('PG_REJECTED', '카드사가 거절했습니다.', false, { pgCode: 'X-9', secret: 'pg-internal' }),
    );

    const body = await (await call()).text();

    expect(body).not.toContain('pg-internal');
    expect(body).not.toContain('pgCode');
  });
});
