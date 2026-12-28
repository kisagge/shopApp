import { describe, it, expect, vi, beforeEach } from 'vitest';
import { won, PaymentError, type PaymentGateway } from '@shop/core';

const recordServerEvent = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('~/lib/analytics/server', () => ({ recordServerEvent }));

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn<(...a: any[]) => any>(),
  order: { updateMany: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>() },
  orderItem: { updateMany: vi.fn<(...a: any[]) => any>() },
  orderStatusLog: { create: vi.fn<(...a: any[]) => any>() },
  payment: { update: vi.fn<(...a: any[]) => any>() },
}));
const db = vi.hoisted(() => ({
  order: { findFirst: vi.fn<(...a: any[]) => any>() },
  /*
   * **승인 뒤에 붙는 일이 읽는 표들.** 흉내에 없으면 조회가 터지고 그 일들이
   * 조용히 삼켜진다 — 알림함 기록도, 고친 메일 문구도 없던 일이 되고 로그에
   * 줄만 남는다(검사는 초록이다). 승인·전이를 보는 이 파일에서 그 일까지
   * 단정하지는 않지만(`order-mail-send` 가 본다), **삼켜진 채로 두지도 않는다.**
   */
  notification: { createMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ count: 1 })) },
  notificationTemplate: { findMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])) },
  mailTemplate: { findUnique: vi.fn<(...a: any[]) => any>(() => Promise.resolve(null)) },
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('@shop/db', () => ({ prisma: db }));

/*
 * 미루는 자리를 가로챈다. 기본은 예전과 똑같이 **그 자리에서** 돌려서
 * 나머지 검사들이 실제로 일어난 일을 보게 하고, 미루는 검사에서만
 * 붙잡아 둔다.
 */
const deferred: (() => Promise<void>)[] = [];
const afterResponse = vi.hoisted(() => vi.fn<(w: () => Promise<void>) => any>((w) => w()));
vi.mock('~/lib/api/after-response', () => ({ afterResponse }));

const { confirmPayment } = await import('~/lib/orders/confirm-payment');
const { setErrorSinksForTest } = await import('~/lib/errors');

const user = { id: 'u-1' };

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o-1', orderNo: '20260831-1234567', status: 'PENDING', payable: 289_000,
  // 안내 메일이 읽는 값들. 실제 select 와 같은 모양이어야 한다.
  locale: 'ko', recipient: '데모', postalCode: '04524',
  address1: '서울 중구 세종대로 110', address2: '3층',
  items: [{ quantity: 2, productName: '울 코트', optionLabel: 'M / 블랙', unitPrice: 144_500 }],
  payment: { id: 'p-1', status: 'READY', pgPaymentKey: null },
  user: { email: 'demo@plain.test', name: '데모 고객' },
  ...over,
});

const gateway = (over: Partial<PaymentGateway> = {}): PaymentGateway => ({
  provider: 'mock',
  inquire: vi.fn<(...a: any[]) => any>(),
  confirm: vi.fn<(...a: any[]) => any>(async ({ amount }) => ({
    paymentKey: 'pk_1', approvalNo: 'A1', method: 'CARD' as const, status: 'DONE' as const,
    amount: won(amount), approvedAt: new Date('2026-08-31T06:00:00Z'),
    virtualAccount: null, raw: {},
  })),
  cancel: vi.fn<(...a: any[]) => any>(),
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.order.findFirst.mockResolvedValue(order());
  db.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx));
  // 잠근 뒤 다시 읽은 주문. 달리 보이게 할 때만 검사에서 바꾼다
  tx.$queryRaw.mockResolvedValue([{ status: 'PENDING' }]);
  tx.order.updateMany.mockResolvedValue({ count: 1 });
  /*
   * **그 자리에서 돌려주는 것이 기본이다.** 아래 "응답을 막지 않는다" 구역이 이것을 미루게
   * 바꾸는데, 구역이 끝나도 그 구현은 안 지워진다(`clearAllMocks` 는 호출 기록만 지운다) —
   * 그 뒤 검사들은 뒷일이 영영 안 도는 판에서 돈다. 파일 차례로는 그 구역이 끝이라 안 보였고,
   * **차례를 섞어 돌리자 드러났다**(매출 기록을 보는 검사 셋이 쓰러졌다).
   */
  afterResponse.mockImplementation((w) => w());
});

describe('금액 검증 — 여기가 뚫리면 1원으로 물건을 산다', () => {
  it('주문 금액과 다르면 승인하지 않는다', async () => {
    const gw = gateway();
    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 1 }, user, gw),
    ).rejects.toBeInstanceOf(PaymentError);
    expect(gw.confirm).not.toHaveBeenCalled();
  });

  it('PG 에는 요청 금액이 아니라 주문에 저장된 금액을 넘긴다', async () => {
    const gw = gateway();
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gw);
    expect(gw.confirm).toHaveBeenCalledWith({
      paymentKey: 'pk_1', orderNo: '20260831-1234567', amount: 289_000,
    });
  });
});

describe('멱등 — 결제창이 콜백을 두 번 부르는 일은 흔하다', () => {
  it('같은 paymentKey 로 다시 오면 PG 를 부르지 않고 성공을 돌려준다', async () => {
    db.order.findFirst.mockResolvedValue(
      order({ status: 'PAID', payment: { id: 'p-1', status: 'DONE', pgPaymentKey: 'pk_1' } }),
    );
    const gw = gateway();
    const r = await confirmPayment(
      { orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gw,
    );
    expect(r.alreadyConfirmed).toBe(true);
    expect(gw.confirm).not.toHaveBeenCalled();
  });

  it('이미 처리된 주문에 다른 결제로 오면 거절한다', async () => {
    db.order.findFirst.mockResolvedValue(
      order({ status: 'PAID', payment: { id: 'p-1', status: 'DONE', pgPaymentKey: 'pk_old' } }),
    );
    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_new', amount: 289_000 }, user, gateway()),
    ).rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
  });

  /*
   * **승인은 주문을 잠근 뒤에 부른다.** 예전에는 "아직 대기인가" 를 잠그기 전에 보고 승인을 먼저 불렀다.
   * 그 사이 결제 대기 주문을 푸는 배치가 이 주문을 취소하면 카드는 긁혔는데 쓰기는 0건이 되어, 결제 키조차
   * 남지 않았다 — 돌려주려면 PG 기록을 뒤져야 했다.
   */
  it('잠근 뒤 보니 대기가 아니면 승인을 부르지 않는다 — 긁고 나서 버리지 않는다', async () => {
    tx.$queryRaw.mockResolvedValue([{ status: 'CANCELLED' }]);
    const g = gateway();

    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, g),
    ).rejects.toMatchObject({ code: 'ALREADY_PROCESSED' });
    expect(g.confirm).not.toHaveBeenCalled();
    expect(tx.payment.update).not.toHaveBeenCalled();
  });

  /**
   * **"부른다" 와 "잠근다" 는 다른 말이다.**
   *
   * 아래 검사는 질의를 **부르는 차례**만 본다 — `FOR UPDATE` 를 지워도 그 차례는 그대로다.
   * 잠그지 않으면 두 요청이 둘 다 `PENDING` 을 읽고 **둘 다 승인**을 부른다(PG 는 한 번만
   * 받아 주지만, 그 사이 우리 쪽 기록이 엇갈린다). 글자를 직접 본다.
   */
  it('주문 줄을 잠그고 읽는다', async () => {
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway());

    const sql = (tx.$queryRaw.mock.calls[0]?.[0] as readonly string[]).join('?');
    expect(sql, '잠그지 않으면 둘 다 PENDING 을 보고 둘 다 승인한다').toContain('FOR UPDATE');
  });

  it('잠근 다음에 승인을 부른다 — 부르는 동안 배치가 기다린다', async () => {
    const g = gateway();
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, g);

    expect(tx.$queryRaw).toHaveBeenCalledOnce();
    expect(tx.$queryRaw.mock.invocationCallOrder[0]!)
      .toBeLessThan((g.confirm as ReturnType<typeof vi.fn>).mock.invocationCallOrder[0]!);
  });

  it('그사이 주문이 사라졌으면 승인을 부르지 않는다', async () => {
    tx.$queryRaw.mockResolvedValue([]);
    const g = gateway();

    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, g),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND' });
    expect(g.confirm).not.toHaveBeenCalled();
  });
});

describe('승인 성공', () => {
  it('주문을 PAID 로 옮기고 이력을 남긴다', async () => {
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway());
    expect(tx.order.updateMany).toHaveBeenCalledWith({
      where: { id: 'o-1' },
      data: { status: 'PAID', paidAt: expect.any(Date) },
    });
    expect(tx.orderStatusLog.create.mock.calls[0]![0].data).toMatchObject({
      from: 'PENDING', to: 'PAID',
    });
  });

  it('PG 응답 원문을 저장한다 — 대사와 장애 분석에 필요하다', async () => {
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway());
    expect(tx.payment.update.mock.calls[0]![0].data).toMatchObject({
      status: 'DONE', pgPaymentKey: 'pk_1', pgApprovalNo: 'A1', pgProvider: 'mock',
    });
    expect(tx.payment.update.mock.calls[0]![0].data.rawResponse).toBeDefined();
  });

  it('purchase 이벤트는 결제가 성립한 순간에만 기록한다', async () => {
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway());
    expect(recordServerEvent).toHaveBeenCalledOnce();
    expect(recordServerEvent.mock.calls[0]![0]).toMatchObject({
      name: 'purchase', orderId: '20260831-1234567', value: 289_000, quantity: 2, userId: 'u-1',
    });
  });
});

describe('가상계좌 — 입금 전이라 아직 결제가 아니다', () => {
  const vaGateway = gateway({
    confirm: vi.fn<(...a: any[]) => any>(async ({ amount }) => ({
      paymentKey: 'pk_va', approvalNo: null, method: 'VIRTUAL_ACCOUNT' as const,
      status: 'WAITING_FOR_DEPOSIT' as const, amount: won(amount), approvedAt: null,
      virtualAccount: { bank: '기업은행', accountNumber: '00012345678', dueDate: new Date('2026-09-03T00:00:00Z') },
      raw: {},
    })),
  });

  it('주문 상태를 PAID 로 옮기지 않는다', async () => {
    const r = await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_va', amount: 289_000 }, user, vaGateway);
    expect(r.orderStatus).toBe('PENDING');
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  it('purchase 이벤트도 아직 찍지 않는다 — 돈이 안 들어왔다', async () => {
    await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_va', amount: 289_000 }, user, vaGateway);
    expect(recordServerEvent).not.toHaveBeenCalled();
  });

  it('입금 계좌를 돌려준다', async () => {
    const r = await confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_va', amount: 289_000 }, user, vaGateway);
    expect(r.virtualAccount).toMatchObject({ bank: '기업은행', accountNumber: '00012345678' });
  });
});

describe('실패', () => {
  it('주문이 없으면 404 로 표시한다', async () => {
    db.order.findFirst.mockResolvedValue(null);
    await expect(
      confirmPayment({ orderNo: 'x', paymentKey: 'pk_1', amount: 1 }, user, gateway()),
    ).rejects.toMatchObject({ code: 'ORDER_NOT_FOUND', status: 404 });
  });

  it('PG 가 거절하면 그대로 전달한다', async () => {
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(() => Promise.reject(new PaymentError('REJECT_CARD_COMPANY', '카드사 거절'))),
    });
    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gw),
    ).rejects.toMatchObject({ code: 'REJECT_CARD_COMPANY' });
    expect(tx.order.updateMany).not.toHaveBeenCalled();
  });

  /**
   * **"수동 대사 필요" 라고 적어 두고 그 대사를 할 자리가 없었다.**
   *
   * 예전에는 `console.error` 한 줄이 전부라, 손님은 문의를 넣고 운영자는 로그를 뒤져야 했다.
   * 이제 오류 수집으로 보낸다 — 운영 화면에 뜨고 메일로도 한 번 알린다.
   */
  it('승인 후 DB 반영이 실패하면 장부 어긋남으로 알린다 — 돈은 이미 빠져나갔다', async () => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const captured: { severity: string; routePath: string; path: string }[] = [];
    setErrorSinksForTest([{
      name: 'spy',
      report: (report: { severity: string; routePath: string; path: string }) => {
        captured.push(report);
        return Promise.resolve();
      },
    }]);

    // 승인이 난 **뒤에** 무너진다 — 그 자리가 돈만 나가고 기록이 없는 자리다
    tx.payment.update.mockRejectedValueOnce(new Error('DB 다운'));
    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway()),
    ).rejects.toThrow('DB 다운');

    expect(captured, '아무 데도 보고되지 않았다 — 로그 한 줄로는 아무도 모른다').toHaveLength(1);
    expect(captured[0]!.routePath, '걸음끼리 묶이지 않는다').toBe('ledger:payment.confirm');
    expect(captured[0]!.severity, '돈이 어긋난 것은 화면이 깨진 것보다 덜하지 않다').toBe('fatal');
    // 운영자가 곧바로 열어 볼 자리를 적는다
    expect(captured[0]!.path).toContain('20260831-1234567');
    // 대사에 필요한 값(승인 키·금액)은 로그에 남는다 — "다시 눌러도 되는가" 를 그 값으로 판단한다
    expect(logged.mock.calls.some((c) => String(c[0]).includes('장부 어긋남'))).toBe(true);

    setErrorSinksForTest(null);
    logged.mockRestore();
  });

  /**
   * **승인이 났는지 모르는 실패에는 기록이 없었다.**
   *
   * 창구가 `result` 를 돌려주기 **전에** 넘어지면 위의 보고가 돌지 않는다. 깨진 200 에
   * `TypeError`·`MoneyError` 가 나던 때는 코드로 가려낼 방법조차 없었다 — 이제 창구가
   * `BAD_RESPONSE` 로 말하고, 그 둘(`NETWORK_ERROR` 포함)만 장부로 간다.
   */
  const sink = () => {
    const captured: { severity: string; routePath: string }[] = [];
    setErrorSinksForTest([{
      name: 'spy',
      report: (report: { severity: string; routePath: string }) => {
        captured.push(report);
        return Promise.resolve();
      },
    }]);
    return captured;
  };

  it.each([
    ['BAD_RESPONSE', 'PG 응답을 읽지 못했습니다.'],
    ['NETWORK_ERROR', 'PG 에 연결하지 못했습니다.'],
  ])('%s 로 넘어지면 승인 결과를 모른 채 남긴다', async (code, message) => {
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {});
    const captured = sink();
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(() => Promise.reject(new PaymentError(code, message))),
    });

    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gw),
    ).rejects.toMatchObject({ code });

    expect(captured, '돈이 움직였는지 모르는데 흔적이 없다 — PG 기록을 뒤져야 한다').toHaveLength(1);
    expect(captured[0]!.routePath).toBe('ledger:payment.confirm');
    // 손님이 보낸 결제 키는 남는다 — 그것만 있어도 PG 에 다시 물어볼 수 있다
    expect(logged.mock.calls.some((c) => JSON.stringify(c).includes('pk_1'))).toBe(true);
    expect(tx.order.updateMany, '모르는 결과로 주문을 옮기지는 않는다').not.toHaveBeenCalled();

    setErrorSinksForTest(null);
    logged.mockRestore();
  });

  it('분명한 거절은 장부로 보내지 않는다 — 그런 줄까지 쌓이면 볼 줄이 묻힌다', async () => {
    const captured = sink();
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(() => Promise.reject(new PaymentError('REJECT_CARD_COMPANY', '카드사 거절'))),
    });

    await expect(
      confirmPayment({ orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gw),
    ).rejects.toMatchObject({ code: 'REJECT_CARD_COMPANY' });

    expect(captured, '한도 초과는 돈이 움직이지 않았다').toEqual([]);
    setErrorSinksForTest(null);
  });
});

describe('퍼널을 이어 붙인다', () => {
  it('주문에 담긴 브라우저 세션으로 purchase 를 찍는다', async () => {
    // 다른 세션으로 찍으면 조회·담기와 이어지지 않아 전환율이 영원히 0% 다
    db.order.findFirst.mockResolvedValue(order({ browserSessionId: 'sess_browser01' }));
    await confirmPayment(
      { orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway(),
    );
    expect(recordServerEvent.mock.calls[0]![0]).toMatchObject({
      name: 'purchase', sessionId: 'sess_browser01', anonymousId: 'sess_browser01',
    });
  });

  it('세션을 못 받았으면 주문번호로 대신한다 — 그 건은 퍼널에서 빠진다', async () => {
    db.order.findFirst.mockResolvedValue(order({ browserSessionId: null }));
    await confirmPayment(
      { orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 }, user, gateway(),
    );
    expect(recordServerEvent.mock.calls[0]![0].sessionId).toBe('order-20260831-1234567');
  });
});

/**
 * 승인 뒤에 붙는 일이 **응답 앞을 막지 않는가.**
 *
 * 매출 기록도 안내 메일도 실패한다고 승인된 결제를 되돌리지 않는다. 그런데
 * 둘 다 `await` 로 응답 앞에 서 있었다. 이 배포는 DB 왕복 하나가 141ms 라
 * (질의 내용과 무관하게 고정이었다) 확정 창구 1.3초 중 0.7초가 승인 뒤
 * 몫이었다 — 사용자가 기다릴 이유가 없는 0.7초다.
 *
 * 다른 검사들은 `afterResponse` 가 그 자리에서 돌려 주므로 미루기 전과
 * 똑같이 통과한다. **정말 미뤄지는지는 여기서만 확인된다.**
 */
describe('승인 뒤에 붙는 일은 응답을 막지 않는다', () => {
  beforeEach(() => {
    deferred.length = 0;
    afterResponse.mockImplementation((w) => { deferred.push(w); });
  });

  it('매출 기록을 기다리지 않고 결과를 돌려준다', async () => {
    const r = await confirmPayment(
      { orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 },
      user,
      gateway(),
    );

    expect(r.orderNo).toBe('20260831-1234567');
    // 응답은 나왔는데 매출 기록은 아직이다 — 그게 미뤘다는 뜻이다
    expect(recordServerEvent).not.toHaveBeenCalled();
    expect(deferred).toHaveLength(1);

    await deferred[0]!();
    expect(recordServerEvent).toHaveBeenCalledOnce();
  });

  /**
   * **한 줄에 꿰면 안 된다.** 매출 기록이 던지면 뒤의 안내 메일이 통째로
   * 안 나간다 — 서로 아무 상관이 없는 일이다. 미루면서 하나로 묶었다가
   * 그렇게 엮이면, 미룬 것이 새 고장을 만든 셈이 된다.
   */
  it('매출 기록이 실패해도 미룬 일 전체가 무너지지 않는다', async () => {
    recordServerEvent.mockRejectedValueOnce(new Error('이벤트 저장 실패'));

    await confirmPayment(
      { orderNo: '20260831-1234567', paymentKey: 'pk_1', amount: 289_000 },
      user,
      gateway(),
    );
    // 던지지 않고 끝까지 간다 — 메일 단계가 살아 있다는 뜻이다
    await expect(deferred[0]!()).resolves.toBeUndefined();
  });
});

