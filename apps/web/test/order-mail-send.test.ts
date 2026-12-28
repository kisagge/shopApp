import { describe, it, expect, vi, beforeEach } from 'vitest';
import { won, type PaymentGateway } from '@shop/core';

/**
 * 안내 메일이 **결제가 성립한 순간에** 나가는가.
 *
 * 주문을 만들 때 보내면 결제 화면에서 떠난 사람에게도 "주문이 완료되었습니다"
 * 가 간다 — 그런 주문이 재고를 물고 있었던 것을 앞서 봤다.
 */

const send = vi.hoisted(() => vi.fn<(...a: any[]) => any>(() => Promise.resolve()));
vi.mock('@shop/mail', () => ({ getMailer: () => ({ name: 'fake', send }) }));
vi.mock('~/lib/analytics/server', () => ({ recordServerEvent: vi.fn(() => Promise.resolve()) }));

const tx = vi.hoisted(() => ({
  $queryRaw: vi.fn<(...a: any[]) => any>(() => Promise.resolve([{ status: 'PENDING' }])),
  order: { updateMany: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>() },
  orderItem: { updateMany: vi.fn<(...a: any[]) => any>() },
  orderStatusLog: { create: vi.fn<(...a: any[]) => any>() },
  payment: { update: vi.fn<(...a: any[]) => any>() },
}));
const db = vi.hoisted(() => ({
  order: { findFirst: vi.fn<(...a: any[]) => any>() },
  // 알림함에도 남는다 — 흉내에 이 표가 없으면 기록이 조용히 삼켜진다(record 가 삼킨다)
  notification: { createMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ count: 1 })) },
  notificationTemplate: { findMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])) },
  /*
   * **메일 문구도 표에서 읽는다.** 이 표가 흉내에 없으면 조회가 터지고 발송은 기본
   * 문구로 물러난다(`getMailWording` 가 삼킨다) — 그러면 "운영자가 고친 문구로
   * 나간다" 를 재는 자리가 사라진다. 로그에 줄만 남고 검사는 초록이었다.
   */
  mailTemplate: { findUnique: vi.fn<(...a: any[]) => any>(() => Promise.resolve(null)) },
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { confirmPayment } = await import('~/lib/orders/confirm-payment');

const order = (over: Record<string, unknown> = {}) => ({
  id: 'o-1', orderNo: '20260906-1234567', status: 'PENDING', payable: 289_000,
  browserSessionId: 'sess-1',
  locale: 'en', recipient: 'Demo', postalCode: '04524',
  address1: '110 Sejong-daero', address2: null,
  items: [{ quantity: 2, productName: 'Wool coat', optionLabel: 'M / Black', unitPrice: 144_500 }],
  payment: { id: 'p-1', status: 'READY', pgPaymentKey: null },
  user: { id: 'u-1', email: 'demo@plain.test', name: 'Demo' },
  ...over,
});

const gateway = (over: Partial<PaymentGateway> = {}): PaymentGateway => ({
  provider: 'mock',
  inquire: vi.fn<(...a: any[]) => any>(),
  confirm: vi.fn<(...a: any[]) => any>(async ({ amount }) => ({
    paymentKey: 'pk_1', approvalNo: 'A1', method: 'CARD' as const, status: 'DONE' as const,
    amount: won(amount), approvedAt: new Date('2026-09-06T06:00:00Z'),
    virtualAccount: null, raw: {},
  })),
  cancel: vi.fn<(...a: any[]) => any>(),
  ...over,
});

const sent = () => send.mock.calls[0]![0] as { to: string; subject: string; text: string };
const noticed = () => db.notification.createMany.mock.calls[0]?.[0]?.data as
  | { userId: string; kind: string; params: Record<string, string>; linkPath: string | null }[]
  | undefined;

beforeEach(() => {
  vi.clearAllMocks();
  db.order.findFirst.mockResolvedValue(order());
  /*
   * **고친 문구는 없는 것이 기본이다.** 만들 때 그렇게 두었는데(`vi.fn(() => null)`)
   * `clearAllMocks` 는 구현을 안 지워서, 아래 "고친 메일 문구" 구역이 건 한국어 제목이 그 뒤
   * 검사들로 샌다 — 영어 주문에 한국어 제목이 나가는데도 통과했다(차례를 섞자 드러났다).
   */
  db.mailTemplate.findUnique.mockResolvedValue(null);
  db.$transaction.mockImplementation((fn: (t: typeof tx) => unknown) => fn(tx));
  tx.order.updateMany.mockResolvedValue({ count: 1 });
});

const confirm = (gw: PaymentGateway) =>
  confirmPayment({ orderNo: '20260906-1234567', paymentKey: 'pk_1', amount: 289_000 }, { id: 'u-1' }, gw);

describe('결제가 확정되면 안내가 나간다', () => {
  it('구매자에게 보낸다', async () => {
    await confirm(gateway());

    expect(send).toHaveBeenCalledOnce();
    expect(sent().to).toBe('demo@plain.test');
  });

  it('주문에 남은 말로 보낸다 — 주문서를 본 말이어야 대조할 수 있다', async () => {
    await confirm(gateway());
    expect(sent().subject).toContain('Your order is confirmed');
  });

  it('가상계좌는 아직 입금 전이라 다른 말을 보낸다', async () => {
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(async ({ amount }) => ({
        paymentKey: 'pk_1', approvalNo: null, method: 'VIRTUAL_ACCOUNT' as const,
        status: 'WAITING_FOR_DEPOSIT' as const, amount: won(amount), approvedAt: null,
        virtualAccount: { bank: '국민', accountNumber: '12345678901234', dueDate: null },
        raw: {},
      })),
    });

    await confirm(gw);

    expect(sent().subject).toContain('Waiting for your deposit');
    // 계좌번호가 없으면 화면을 닫는 순간 어디로 넣을지 알 수 없다
    expect(sent().text).toContain('12345678901234');
  });

  /**
   * **메일이 결제를 되돌릴 수는 없다.** 승인은 이미 났고 돈은 빠져나갔다.
   */
  it('메일이 실패해도 결제 확정은 성립한다', async () => {
    send.mockRejectedValueOnce(new Error('메일 서버 장애'));

    await expect(confirm(gateway())).resolves.toMatchObject({ orderStatus: 'PAID' });
  });

  it('승인이 실패하면 아무것도 보내지 않는다', async () => {
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(async () => {
        throw new Error('PG 거절');
      }),
    });

    await expect(confirm(gw)).rejects.toThrow();
    expect(send).not.toHaveBeenCalled();
  });
});

describe('알림함에도 남는다', () => {
  /*
   * **한동안 메일로만 나갔다.** 배송·취소·환불·반품은 전부 알림함에도 남는데, 가장
   * 많이 오가고 가장 마음 졸이며 확인하는 세 가지가 빠져 있었다 — 알림함을 만든
   * 이유가 "메일은 스팸함으로 가기도 한다" 인데 정작 돈이 오가는 자리에 그 대비가 없었다.
   */
  const virtualGateway = () =>
    gateway({
      confirm: vi.fn<(...a: any[]) => any>(async ({ amount }) => ({
        paymentKey: 'pk_1', approvalNo: null, method: 'VIRTUAL_ACCOUNT' as const,
        status: 'WAITING_FOR_DEPOSIT' as const, amount: won(amount), approvedAt: null,
        virtualAccount: { bank: '국민', accountNumber: '12345678901234', dueDate: null },
        raw: {},
      })),
    });

  it('결제가 끝나면 주문한 사람의 알림함에 남는다', async () => {
    await confirm(gateway());

    expect(noticed()).toEqual([
      expect.objectContaining({ userId: 'u-1', kind: 'ORDER_PAID' }),
    ]);
  });

  it('가상계좌는 계좌가 적힌 주문 화면으로 데려간다', async () => {
    /*
     * 이 알림의 값은 여기에 있다 — 메일을 놓친 사람이 어디로 입금할지 찾는 길이다.
     * 주문 화면에 계좌가 적혀 있다(order/[orderNo] 의 입금할 곳).
     */
    await confirm(virtualGateway());

    expect(noticed()?.[0]).toMatchObject({
      kind: 'ORDER_PENDING',
      params: { orderNo: '20260906-1234567' },
      linkPath: '/order/20260906-1234567',
    });
  });

  it('메일이 실패해도 알림함에는 남는다 — 그러라고 있는 자리다', async () => {
    send.mockRejectedValueOnce(new Error('메일 서버 장애'));

    await confirm(gateway());

    expect(noticed()).toHaveLength(1);
  });

  it('승인이 실패하면 알림도 남기지 않는다', async () => {
    const gw = gateway({
      confirm: vi.fn<(...a: any[]) => any>(async () => {
        throw new Error('PG 거절');
      }),
    });

    await expect(confirm(gw)).rejects.toThrow();
    expect(db.notification.createMany).not.toHaveBeenCalled();
  });
});

/**
 * **운영자가 고친 문구가 실제로 나가는가.**
 *
 * 문구를 고치는 화면과 저장 창구에는 검사가 있고(`mail-template-form`·
 * `notification-templates`), 문구를 고르는 규칙에도 있다(`mail-templates`의
 * `wordOf`). 그런데 **발송이 그 표를 읽는지**는 아무도 보지 않았다 — 흉내에
 * 표가 없어 조회가 터지고, 발송은 조용히 기본 문구로 물러났다. 고친 문구가
 * 영영 안 쓰이게 되어도 로그에 한 줄 남을 뿐이다.
 */
describe('고친 메일 문구', () => {
  const template = (over: Record<string, unknown> = {}) => ({
    subject: 'PLAIN · 주문 {orderNo} 결제 완료', heading: null, lead: null, ...over,
  });

  it('고친 문구가 있으면 그 제목으로 나간다', async () => {
    db.mailTemplate.findUnique.mockResolvedValue(template());

    await confirm(gateway());

    expect(sent().subject).toBe('PLAIN · 주문 20260906-1234567 결제 완료');
  });

  it('그 주문의 말로 찾는다 — 영어 주문에 한국어 문구를 쓰지 않는다', async () => {
    db.mailTemplate.findUnique.mockResolvedValue(null);

    await confirm(gateway());

    expect(db.mailTemplate.findUnique.mock.calls[0]![0].where).toEqual({
      kind_locale: { kind: 'ORDER_PAID', locale: 'en' },
    });
  });

  it('고친 문구가 없으면 사전의 기본 문구로 나간다', async () => {
    db.mailTemplate.findUnique.mockResolvedValue(null);

    await confirm(gateway());

    expect(sent().subject).toContain('20260906-1234567');
    expect(sent().subject).not.toContain('{orderNo}');
  });

  it('한 칸만 고쳐 두면 그 칸만 바뀐다 — 나머지는 기본 문구다', async () => {
    db.mailTemplate.findUnique.mockResolvedValue(template({ subject: '결제가 끝났습니다' }));

    await confirm(gateway());

    expect(sent().subject).toBe('결제가 끝났습니다');
    // 본문은 그대로 사전에서 온다 — 주문번호와 금액이 들어 있어야 대조할 수 있다
    expect(sent().text).toContain('20260906-1234567');
  });

  it('끼울 값이 없는 문구는 쓰지 않는다 — {name} 이 글자로 받은편지함에 뜨면 안 된다', async () => {
    /*
     * 자리값 이름은 아스키만 자리값으로 본다(`/\{(\w+)\}/`). 한글 이름은 애초에
     * 자리값이 아니라 그냥 글자이므로, 여기서 보는 것은 **아는 이름인데 값이
     * 없는 경우**다 — 옛 알림처럼 값이 빠진 자리를 글자로 내보내지 않는다.
     */
    db.mailTemplate.findUnique.mockResolvedValue(template({ subject: '{customerName} 님 결제 완료' }));

    await confirm(gateway());

    expect(sent().subject).not.toContain('{customerName}');
    expect(sent().subject).toContain('20260906-1234567');
  });

  it('문구 표를 못 읽어도 메일은 나간다 — 기본 문구로 물러난다', async () => {
    /* 삼키는 것이 의도다. 문구 하나 때문에 결제 안내를 못 보내면 안 된다 */
    db.mailTemplate.findUnique.mockRejectedValueOnce(new Error('표가 없다'));

    await confirm(gateway());

    expect(send).toHaveBeenCalledOnce();
    expect(sent().subject).toContain('20260906-1234567');
  });
});
