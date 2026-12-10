import { describe, it, expect, vi, beforeEach } from 'vitest';
import { PaymentError, won } from '@shop/core';

const { createTossGateway } = await import('~/lib/payments/toss');

/**
 * 토스페이먼츠 어댑터 — **돈이 오가는 길의 통역.**
 *
 * 138줄에 검사가 없었다. 모의 게이트웨이로 도는 길은 e2e 가 밟지만(`PAYMENT_GATEWAY=mock`),
 * 진짜 키가 꽂혔을 때 도는 코드는 아무도 안 봤다 — 그 파일 머리에 적힌 말이 그대로다:
 * "여기서 잘라 먹으면 프로덕션에서 처음 만나게 된다."
 *
 * 여기서 지키는 것은 **통역이 뜻을 바꾸지 않는가**이다. 모르는 상태를 성공으로 읽거나,
 * 다시 보내면 안 되는 요청을 재시도 가능으로 표시하거나, 취소에 멱등키를 안 붙이면
 * 그 값은 전부 돈으로 치른다.
 */

const KEY = 'test_sk_abc';
const gateway = () => createTossGateway(KEY);

const fetchMock = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
const ok = (body: Record<string, unknown>) => ({ ok: true, status: 200, json: async () => body });
const fail = (status: number, body: unknown) => ({ ok: false, status, json: async () => body });

const payment = (over: Record<string, unknown> = {}) => ({
  paymentKey: 'pk_1', orderId: '20260903-0000001', status: 'DONE',
  method: '카드', totalAmount: 289_000, approvedAt: '2026-09-03T04:05:06+09:00',
  card: { approveNo: '00012345' }, ...over,
});

const lastCall = () => fetchMock.mock.calls.at(-1)!;
const lastInit = () => lastCall()[1] as RequestInit & { headers: Record<string, string> };
const sentBody = (): Record<string, unknown> => {
  const body = lastInit().body;
  expect(typeof body, '본문이 글자로 나가야 한다').toBe('string');
  return JSON.parse(body as string) as Record<string, unknown>;
};

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockResolvedValue(ok(payment()));
});

describe('어떻게 부르는가', () => {
  it('시크릿 키를 Basic auth 의 **아이디 자리**에 넣는다 — 비밀번호는 빈 값이다', async () => {
    await gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000) });

    const expected = `Basic ${Buffer.from(`${KEY}:`).toString('base64')}`;
    expect(lastInit().headers['Authorization']).toBe(expected);
  });

  it('승인은 우리 주문번호를 orderId 로 보낸다 — 토스가 그것으로 중복 승인을 막는다', async () => {
    await gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000) });

    expect(String(lastCall()[0])).toContain('/payments/confirm');
    expect(sentBody()).toEqual({
      paymentKey: 'pk_1', orderId: '20260903-0000001', amount: 289_000,
    });
  });

  it('조회는 GET 이고 본문이 없다 — 열쇠는 주소에 넣되 인코딩한다', async () => {
    await gateway().inquire('pk/1 2');

    expect(lastInit().method).toBe('GET');
    expect(lastInit().body).toBeUndefined();
    expect(String(lastCall()[0])).toContain(encodeURIComponent('pk/1 2'));
  });

  it('취소는 **멱등키를 붙인다** — 다시 보내도 두 번 환불되지 않는다', async () => {
    /*
     * 그물망이 끊겨 요청이 나갔는지 모를 때 호출부는 재시도한다. 그때 같은 열쇠가 없으면
     * 토스는 두 번째도 새 취소로 받는다 — 돈이 두 번 나간다.
     */
    await gateway().cancel({
      paymentKey: 'pk_1', amount: won(10_000), reason: '부분 취소', idempotencyKey: 'cancel-1',
    });

    expect(lastInit().headers['Idempotency-Key']).toBe('cancel-1');
    expect(sentBody()).toEqual({ cancelReason: '부분 취소', cancelAmount: 10_000 });
  });

  it('금액이 없는 취소는 **전액 취소**다 — 0원을 보내지 않는다', async () => {
    // cancelAmount 를 0 으로 보내면 토스는 "0원만 취소" 로 읽는다
    await gateway().cancel({
      paymentKey: 'pk_1', amount: null, reason: '전액 취소', idempotencyKey: 'cancel-2',
    });

    expect(sentBody()).toEqual({ cancelReason: '전액 취소' });
    expect(sentBody()).not.toHaveProperty('cancelAmount');
  });

  it('승인에는 멱등키를 안 붙인다 — 그 자리는 orderId 가 맡는다', async () => {
    await gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(1_000) });

    expect(lastInit().headers['Idempotency-Key']).toBeUndefined();
  });
});

describe('실패를 어떻게 읽는가', () => {
  it('연결 자체가 안 되면 **재시도할 만한 것**으로 표시한다', async () => {
    // 요청이 나갔는지 알 수 없다 — 그래서 호출부는 멱등키를 붙여 다시 보낸다
    fetchMock.mockRejectedValue(new Error('ECONNRESET'));

    await expect(gateway().inquire('pk_1')).rejects.toMatchObject({
      code: 'NETWORK_ERROR', retryable: true,
    });
  });

  it('5xx 는 재시도할 만하다', async () => {
    fetchMock.mockResolvedValue(fail(503, { code: 'SERVICE_UNAVAILABLE', message: '점검 중' }));

    await expect(gateway().inquire('pk_1')).rejects.toMatchObject({ retryable: true });
  });

  it.each(['FAILED_INTERNAL_SYSTEM_PROCESSING', 'PROVIDER_ERROR'])(
    '%s 는 4xx 여도 재시도할 만하다',
    async (code) => {
      fetchMock.mockResolvedValue(fail(400, { code, message: '일시 장애' }));
      await expect(gateway().inquire('pk_1')).rejects.toMatchObject({ code, retryable: true });
    },
  );

  it('그 밖의 4xx 는 다시 보내도 같은 답이다 — 재시도하지 않는다', async () => {
    /*
     * 잘못된 금액이나 이미 취소된 결제를 되풀이해 보내면, 로그만 쌓이고 사람은
     * "처리 중" 화면에 더 오래 묶인다.
     */
    fetchMock.mockResolvedValue(fail(400, { code: 'INVALID_REQUEST', message: '잘못된 요청' }));

    await expect(gateway().inquire('pk_1')).rejects.toMatchObject({
      code: 'INVALID_REQUEST', retryable: false,
    });
  });

  it('토스가 코드를 안 주면 HTTP 상태로 적는다 — 무엇이 터졌는지는 남아야 한다', async () => {
    fetchMock.mockResolvedValue(fail(502, null));

    const error = await gateway().inquire('pk_1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(PaymentError);
    expect((error as PaymentError).code).toBe('HTTP_502');
  });

  it('본문이 JSON 이 아니어도 무너지지 않는다', async () => {
    fetchMock.mockResolvedValue({
      ok: false, status: 500, json: async () => { throw new Error('not json'); },
    });

    await expect(gateway().inquire('pk_1')).rejects.toBeInstanceOf(PaymentError);
  });
});

describe('응답을 어떻게 옮기는가', () => {
  it('한글 수단 이름을 우리 코드로 좁힌다', async () => {
    for (const [korean, code] of [
      ['카드', 'CARD'], ['가상계좌', 'VIRTUAL_ACCOUNT'], ['계좌이체', 'TRANSFER'],
      ['간편결제', 'EASY_PAY'],
    ] as const) {
      fetchMock.mockResolvedValue(ok(payment({ method: korean })));
      expect((await gateway().inquire('pk_1')).method).toBe(code);
    }
  });

  it('수단을 모르면 카드로 둔다 — 비워 두면 화면이 그릴 것이 없다', async () => {
    fetchMock.mockResolvedValue(ok(payment({ method: '새로운결제수단' })));
    expect((await gateway().inquire('pk_1')).method).toBe('CARD');

    fetchMock.mockResolvedValue(ok(payment({ method: undefined })));
    expect((await gateway().inquire('pk_1')).method).toBe('CARD');
  });

  it('**모르는 상태는 실패로 읽는다** — 성공 쪽으로 기울면 안 된다', async () => {
    /*
     * 토스가 새 상태를 추가했을 때 그것을 그대로 통과시키면, 아직 승인되지 않은 결제가
     * 우리 쪽에서 완료로 보일 수 있다. 모르는 것은 닫는 쪽으로 읽는다.
     */
    fetchMock.mockResolvedValue(ok(payment({ status: 'SOMETHING_NEW' })));

    expect((await gateway().inquire('pk_1')).status).toBe('FAILED');
  });

  it('아는 상태는 그대로 옮긴다', async () => {
    fetchMock.mockResolvedValue(ok(payment({ status: 'WAITING_FOR_DEPOSIT' })));
    expect((await gateway().inquire('pk_1')).status).toBe('WAITING_FOR_DEPOSIT');
  });

  it('승인 시각과 승인번호를 들고 온다 — 대사와 영수증이 쓴다', async () => {
    const result = await gateway().inquire('pk_1');

    expect(result.approvalNo).toBe('00012345');
    expect(result.approvedAt).toEqual(new Date('2026-09-03T04:05:06+09:00'));
    expect(result.amount).toBe(289_000);
  });

  it('아직 승인 전이면 시각도 번호도 비운다', async () => {
    fetchMock.mockResolvedValue(ok(payment({ approvedAt: null, card: null, status: 'READY' })));

    const result = await gateway().inquire('pk_1');
    expect(result.approvedAt).toBeNull();
    expect(result.approvalNo).toBeNull();
  });

  it('가상계좌는 입금할 곳과 기한을 그대로 옮긴다', async () => {
    fetchMock.mockResolvedValue(ok(payment({
      method: '가상계좌',
      virtualAccount: { bank: '국민', accountNumber: '12345678901234', dueDate: '2026-09-05T23:59:59+09:00' },
    })));

    expect((await gateway().inquire('pk_1')).virtualAccount).toEqual({
      bank: '국민', accountNumber: '12345678901234',
      dueDate: new Date('2026-09-05T23:59:59+09:00'),
    });
  });

  it('은행 이름이 없으면 코드라도 남긴다 — 어디에 넣을지는 말해야 한다', async () => {
    fetchMock.mockResolvedValue(ok(payment({
      virtualAccount: { bankCode: '04', accountNumber: '12345678901234' },
    })));

    expect((await gateway().inquire('pk_1')).virtualAccount).toMatchObject({ bank: '04' });
  });

  it('PG 응답 원문을 들고 나온다 — 대사와 장애 분석이 그것으로 본다', async () => {
    const result = await gateway().inquire('pk_1');
    expect(result.raw).toMatchObject({ paymentKey: 'pk_1', totalAmount: 289_000 });
  });
});

/**
 * **200 인데 몸통이 깨진 경우.**
 *
 * 전에는 `json as TossPayment` 였다. 네 갈래를 실제로 먹여 보니 둘은 날것의 오류로 터지고
 * (`TypeError`·`MoneyError`) 둘은 **그냥 성공했다** — 결제 키 없는 PAID 주문과 계좌번호 없는
 * 가상계좌다. 앞 둘은 PaymentError 가 아니라서 부르는 쪽의 "돈이 움직였으면 남긴다" 가 돌지
 * 않았고, 뒤 둘은 아무도 몰랐다.
 */
describe('깨진 200 을 어떻게 읽는가', () => {
  const broken = async (body: unknown) => {
    fetchMock.mockResolvedValue(ok(body as Record<string, unknown>));
    return gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000) });
  };

  it.each([
    ['몸통이 JSON 이 아니다', null],
    ['빈 객체', {}],
    ['금액이 글자', payment({ totalAmount: '289000' })],
    ['금액이 소수', payment({ totalAmount: 289_000.5 })],
    ['결제 키가 없다 — 취소·환불을 그 키로 한다', payment({ paymentKey: undefined })],
    ['결제 키가 빈 글자', payment({ paymentKey: '' })],
    ['상태가 없다', payment({ status: undefined })],
    ['가상계좌에 계좌번호가 없다', payment({ status: 'WAITING_FOR_DEPOSIT', virtualAccount: {} })],
  ])('%s → 모양이 깨졌다고 말한다', async (_name, body) => {
    await expect(broken(body)).rejects.toMatchObject({ name: 'PaymentError', code: 'BAD_RESPONSE' });
  });

  it('승인은 다시 보내라고 하지 않는다 — 이미 났을 수 있다', async () => {
    /*
     * 같은 결제 키로 다시 부르면 토스가 "이미 승인된 결제" 로 거절한다. 재시도를 권하면 손님은
     * 막다른 길로 가고, 그 사이 돈은 빠져 있다. 답은 대사다.
     */
    await expect(broken(null)).rejects.toMatchObject({ retryable: false });
  });

  /**
   * **다시 보내도 되는 호출인지는 호출마다 다르다.**
   *
   * 조회는 묻기만 한다. 입금 웹훅이 이 길로 오는데, 거기서 "다시 보내지 마라" 고 하면 토스가
   * 재전송을 멈추고 **들어온 돈이 반영되지 않은 채** 남는다.
   */
  it('조회는 다시 물어도 된다고 말한다', async () => {
    fetchMock.mockResolvedValue(ok(null as unknown as Record<string, unknown>));
    await expect(gateway().inquire('pk_1')).rejects.toMatchObject({ code: 'BAD_RESPONSE', retryable: true });
  });

  it('멱등키를 든 취소도 다시 보내도 된다고 말한다', async () => {
    fetchMock.mockResolvedValue(ok(null as unknown as Record<string, unknown>));
    await expect(
      gateway().cancel({ paymentKey: 'pk_1', amount: null, reason: '고객 요청', idempotencyKey: 'idem-1' }),
    ).rejects.toMatchObject({ retryable: true });
  });

  /*
   * 멱등키 **없는** 취소는 재 보지 않는다 — `PaymentCancelRequest` 가 키를 필수로 들고 있어
   * 타입으로 만들 수 없다. 그 조건이 결정하는 것은 승인(키를 안 보내는 유일한 POST)이고,
   * 위의 "승인은 다시 보내라고 하지 않는다" 가 그 자리를 잰다.
   */

  it('읽지 못한 몸통을 그대로 들고 간다 — 대사의 출발점이다', async () => {
    await expect(broken({ 어라: '모르는 모양' })).rejects.toMatchObject({ raw: { 어라: '모르는 모양' } });
  });

  it('모르는 칸은 버리지 않는다 — rawResponse 에 그대로 남는다', async () => {
    fetchMock.mockResolvedValue(ok(payment({ receipt: { url: 'https://dashboard.tosspayments.com/receipt/x' } })));
    const result = await gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000) });
    expect(result.raw, '스키마가 모르는 칸을 걸러 버리면 대사할 자료가 사라진다').toMatchObject({
      receipt: { url: 'https://dashboard.tosspayments.com/receipt/x' },
    });
  });

  it('승인 시각이 날짜가 아니면 시각 없이 받는다 — 그 하나로 결제를 잃지 않는다', async () => {
    fetchMock.mockResolvedValue(ok(payment({ approvedAt: '어제' })));
    const result = await gateway().confirm({ paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000) });
    // Invalid Date 를 그대로 저장하면 Prisma 가 쓰기에서 던진다 — 승인 뒤에 무너지는 쪽이다
    expect(result.approvedAt).toBeNull();
    expect(result.status, '시각 때문에 상태를 잃지는 않는다').toBe('DONE');
  });

  it('실패 몸통의 코드가 글자가 아니면 HTTP 상태로 적는다', async () => {
    fetchMock.mockResolvedValue(fail(400, { code: 4000, message: 7 }));
    await expect(broken2()).rejects.toMatchObject({ code: 'HTTP_400', message: 'PG 요청이 실패했습니다.' });
  });
});

/** 위 검사 하나가 실패 몸통을 쓰므로 호출만 따로 둔다 */
async function broken2() {
  return createTossGateway('test_sk_abc').confirm({
    paymentKey: 'pk_1', orderNo: '20260903-0000001', amount: won(289_000),
  });
}
