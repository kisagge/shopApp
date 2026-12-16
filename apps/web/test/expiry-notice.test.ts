import { describe, it, expect, vi, beforeEach } from 'vitest';

/**
 * 곧 사라질 쿠폰·적립금 알림 — 사람마다 한 통, 표시를 먼저, 한 번만, 쓴 몫은 빼고.
 */

const db = vi.hoisted(() => ({
  userCoupon: { findMany: vi.fn<(...a: any[]) => any>(), updateMany: vi.fn<(...a: any[]) => any>() },
  pointTransaction: { findMany: vi.fn<(...a: any[]) => any>(), updateMany: vi.fn<(...a: any[]) => any>() },
  user: { findUnique: vi.fn<(...a: any[]) => any>() },
  mailTemplate: { findUnique: vi.fn<(...a: any[]) => any>() },
  // 같은 배치가 찜한 상품의 세일 종료도 알린다
  wishlistItem: { findMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])), updateMany: vi.fn<(...a: any[]) => any>() },
  /** 다 산 사람은 부르지 않는다 — 셈은 장바구니·재입고와 같은 함수가 한다 */
  orderItem: { findMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])) },
}));
vi.mock('@shop/db', () => ({ prisma: db }));
const send = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('@shop/mail', () => ({ getMailer: () => ({ name: 'fake', send }) }));
const recordNotification = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/notifications/record', () => ({ recordNotification }));
const recordAudit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/audit', () => ({ recordAudit }));

const { sendExpiryNotices, expiringCouponMail, expiringPointsMail } = await import('~/lib/notifications/expiry-notice');
const { GET } = await import('~/app/api/cron/expiry-notices/route');

const NOW = new Date('2026-09-15T01:00:00Z');
const inDays = (d: number) => new Date(NOW.getTime() + d * 86_400_000);
/** 마케팅 수신에 동의해 둔 사람 — 소멸 안내는 그 동의가 있어야 나간다 */
const KIM = {
  email: 'kim@plain.test', name: '김손님', locale: 'ko',
  marketingAgreedAt: new Date('2026-01-01T00:00:00Z'),
};
/** 수신을 꺼 둔 사람 */
const OPTED_OUT = { ...KIM, marketingAgreedAt: null };

const coupon = (id: string, userId: string, days: number, name = '가을 쿠폰') => ({
  id, userId, expiresAt: inDays(days), coupon: { name }, user: KIM,
});

beforeEach(() => {
  vi.clearAllMocks();
  db.userCoupon.findMany.mockResolvedValue([]);
  db.userCoupon.updateMany.mockResolvedValue({ count: 1 });
  db.pointTransaction.findMany.mockResolvedValue([]);
  db.pointTransaction.updateMany.mockResolvedValue({ count: 1 });
  db.user.findUnique.mockResolvedValue(KIM);
  db.mailTemplate.findUnique.mockResolvedValue(null);
  send.mockResolvedValue(undefined);
});

describe('쿠폰', () => {
  it('7일 안에 기한이 끝나는, 안 쓴·안 알린·살아 있는 쿠폰만 찾는다', async () => {
    await sendExpiryNotices(NOW);
    expect(db.userCoupon.findMany.mock.calls[0]?.[0].where).toEqual({
      usedAt: null, expiryNoticeAt: null, expiresAt: { gt: NOW, lte: inDays(7) },
      coupon: { isActive: true }, user: { deletedAt: null },
    });
  });

  it('사람마다 한 통 — 쿠폰마다 이름과 기한, 알림에는 장수와 가장 빠른 날', async () => {
    db.userCoupon.findMany.mockResolvedValue([coupon('c-1', 'u-1', 2, 'A 쿠폰'), coupon('c-2', 'u-1', 5, 'B 쿠폰'), coupon('c-3', 'u-2', 6)]);
    const r = await sendExpiryNotices(NOW);
    expect(r).toMatchObject({ couponUsers: 2, coupons: 3 });
    expect(send).toHaveBeenCalledTimes(2);
    expect(send.mock.calls[0]![0].text).toContain('A 쿠폰 · 2026-09-17까지');
    expect(recordNotification.mock.calls[0]![0]).toEqual({
      userId: 'u-1', kind: 'COUPON_EXPIRING', params: { count: '2', date: '2026-09-17' }, linkPath: '/mypage/coupons',
    });
  });

  it('보내기 전에 표시한다 — 다른 실행이 먼저 표시했으면 보내지 않는다', async () => {
    const order: string[] = [];
    db.userCoupon.findMany.mockResolvedValue([coupon('c-1', 'u-1', 2)]);
    db.userCoupon.updateMany.mockImplementation(() => { order.push('mark'); return Promise.resolve({ count: 1 }); });
    send.mockImplementation(() => { order.push('send'); return Promise.resolve(); });
    await sendExpiryNotices(NOW);
    expect(order).toEqual(['mark', 'send']);
    expect(db.userCoupon.updateMany.mock.calls[0]?.[0]).toEqual({ where: { id: { in: ['c-1'] }, expiryNoticeAt: null }, data: { expiryNoticeAt: NOW } });

    vi.clearAllMocks();
    db.userCoupon.findMany.mockResolvedValue([coupon('c-1', 'u-1', 2)]);
    db.userCoupon.updateMany.mockResolvedValue({ count: 0 });
    db.pointTransaction.findMany.mockResolvedValue([]);
    await sendExpiryNotices(NOW);
    expect(send).not.toHaveBeenCalled();
  });
});

describe('적립금', () => {
  it('쓴 몫을 빼고 날마다 얼마가 사라지는지 — 한 통, 알린 적립에 표시', async () => {
    db.pointTransaction.findMany
      .mockResolvedValueOnce([{ userId: 'u-1' }])
      .mockResolvedValueOnce([
        { amount: 3000, createdAt: new Date('2026-01-01'), expiresAt: inDays(3) },
        { amount: 2000, createdAt: new Date('2026-01-02'), expiresAt: inDays(5) },
        { amount: -1000, createdAt: new Date('2026-02-01'), expiresAt: null },
      ]);
    const r = await sendExpiryNotices(NOW);
    expect(r).toMatchObject({ pointUsers: 1, points: 4000 });
    expect(db.pointTransaction.updateMany.mock.calls[0]?.[0]).toEqual({
      where: { userId: 'u-1', amount: { gt: 0 }, expiryNoticeAt: null, expiresAt: { gt: NOW, lte: inDays(7) } },
      data: { expiryNoticeAt: NOW },
    });
    expect(send.mock.calls[0]![0].subject).toBe('[PLAIN] 적립금 4,000P가 곧 사라집니다');
    expect(send.mock.calls[0]![0].text).toContain('2026-09-18 · 2,000P');
    expect(recordNotification.mock.calls[0]![0]).toMatchObject({ kind: 'POINTS_EXPIRING', params: { points: '4,000', date: '2026-09-18' } });
  });

  it('이미 다 써서 사라질 것이 없으면 표시만 하고 알리지 않는다 — 매일 다시 계산하지 않게', async () => {
    db.pointTransaction.findMany
      .mockResolvedValueOnce([{ userId: 'u-1' }])
      .mockResolvedValueOnce([
        { amount: 1000, createdAt: new Date('2026-01-01'), expiresAt: inDays(3) },
        { amount: -1000, createdAt: new Date('2026-02-01'), expiresAt: null },
      ]);
    await sendExpiryNotices(NOW);
    expect(db.pointTransaction.updateMany).toHaveBeenCalled();
    expect(send).not.toHaveBeenCalled();
    expect(recordNotification).not.toHaveBeenCalled();
  });
});

describe('메일', () => {
  it('받는 사람의 말로, 고친 문구로', () => {
    expect(expiringCouponMail({ to: 'a', name: 'Kim', locale: 'en', coupons: [{ name: 'Fall', date: '2026-09-20' }] }).subject).toBe('[PLAIN] 1 coupon expires soon');
    expect(expiringPointsMail({ to: 'a', name: '김', locale: 'ko', amount: 500, days: [{ date: '2026-09-20', amount: 500 }] }, { subject: '{points}P 곧 사라져요' }).subject).toBe('500P 곧 사라져요');
  });
});

describe('GET /api/cron/expiry-notices', () => {
  it('비밀 없이는 돌지 않는다', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    const res = await GET(new Request('http://localhost/api/cron/expiry-notices'));
    expect(res.status).toBe(401);
    expect(db.userCoupon.findMany).not.toHaveBeenCalled();
    vi.unstubAllEnvs();
  });

  it('알린 날만 감사 로그에 남긴다', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    const call = () => GET(new Request('http://localhost/api/cron/expiry-notices', { headers: { authorization: 'Bearer s3cret' } }));
    await call();
    expect(recordAudit).not.toHaveBeenCalled();
    db.userCoupon.findMany.mockResolvedValue([coupon('c-1', 'u-1', 2)]);
    await call();
    expect(recordAudit.mock.calls[0]![0]).toMatchObject({ action: 'notices.expiry' });
    vi.unstubAllEnvs();
  });
});

/**
 * **꺼 둔 스위치가 지켜지는가.**
 *
 * 마이페이지에는 마케팅 수신 스위치가 있는데 끄든 켜든 아무것도 달라지지 않았다 — 판단 함수까지 만들어
 * 두고 부르는 곳이 없었다. 꺼 둔 사람에게도 소멸 안내가 그대로 나갔고, 끈 것이 지켜지지 않으면 손님은
 * 그 스위치를 다시 믿지 않는다.
 *
 * **알림함에는 남긴다.** 수신 거부는 메일을 그만 받겠다는 것이지, 자기 쿠폰이 언제 사라지는지 몰라도
 * 좋다는 뜻이 아니다 — 다시 들어온 사람은 볼 수 있어야 한다.
 */
describe('마케팅 수신 거부', () => {
  it('꺼 둔 사람에게는 쿠폰 소멸 메일을 보내지 않는다', async () => {
    db.userCoupon.findMany.mockResolvedValue([
      { ...coupon('uc-1', 'u-1', 3), user: OPTED_OUT },
    ]);

    await sendExpiryNotices(NOW);

    expect(send, '수신을 껐는데 메일이 나갔다').not.toHaveBeenCalled();
  });

  it('그래도 알림함에는 남긴다 — 자기 쿠폰이 사라지는 것은 알아야 한다', async () => {
    db.userCoupon.findMany.mockResolvedValue([
      { ...coupon('uc-1', 'u-1', 3), user: OPTED_OUT },
    ]);

    await sendExpiryNotices(NOW);

    expect(recordNotification).toHaveBeenCalledWith(
      expect.objectContaining({ userId: 'u-1', kind: 'COUPON_EXPIRING' }),
    );
  });

  it('켜 둔 사람에게는 그대로 간다', async () => {
    db.userCoupon.findMany.mockResolvedValue([coupon('uc-1', 'u-1', 3)]);

    await sendExpiryNotices(NOW);

    expect(send).toHaveBeenCalledTimes(1);
  });

  it('적립금 소멸도 같다', async () => {
    db.pointTransaction.findMany
      .mockResolvedValueOnce([{ userId: 'u-1' }])
      .mockResolvedValue([{ amount: 1000, createdAt: inDays(-300), expiresAt: inDays(3) }]);
    db.user.findUnique.mockResolvedValue(OPTED_OUT);

    await sendExpiryNotices(NOW);

    expect(send).not.toHaveBeenCalled();
    expect(recordNotification).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'POINTS_EXPIRING' }),
    );
  });
});

/**
 * **찜한 상품의 세일이 곧 끝난다.**
 *
 * 찜은 "나중에 살 것" 이라는 표시인데, 그 나중이 세일이 끝난 뒤면 손님은 더 비싸게 산다.
 * 예약 할인이 생기면서 비로소 "곧 끝난다" 를 말할 수 있게 됐다 — 끝이 없는 할인에는 할 말이 없다.
 */
describe('찜한 상품의 세일 종료', () => {
  const NOW = new Date('2026-12-24T12:00:00+09:00');
  const SOON = new Date('2026-12-25T00:00:00+09:00');

  const wish = (over: Record<string, unknown> = {}) => ({
    id: 'w-1', userId: 'u-1', saleNoticedFor: null,
    product: {
      id: 'p-1', maxPerUser: null,
      name: '와이드 팬츠', slug: 'wide-pants',
      listPrice: 89_000, salePrice: 71_000,
      saleStartsAt: new Date('2026-12-20T00:00:00+09:00'), saleEndsAt: SOON,
    },
    ...over,
  });

  /**
   * **다 산 사람에게 "곧 끝납니다" 는 헛걸음이다.** 눌러서 와도 담기지 않는다 — 1인 누적 한도를
   * 다 썼으니 세일이 끝나든 말든 그 사람이 할 수 있는 일이 없다. 재입고 알림과 같은 규칙이다.
   *
   * **표시도 걸지 않는다.** 걸어 두면 취소·반품으로 몫이 돌아와도 아직 열려 있는 그 세일을 두고
   * 다시는 못 부른다(표시가 세일의 끝 시각이라 같은 창에서는 한 번뿐이다).
   */
  describe('1인 누적 한도를 다 쓴 사람', () => {
    const bought = (quantity: number, userId = 'u-1') => [
      { quantity, order: { userId }, variant: { productId: 'p-1' } },
    ];

    it('부르지 않는다', async () => {
      db.wishlistItem.findMany.mockResolvedValue([wish({ product: { ...wish().product, maxPerUser: 2 } })]);
      db.orderItem.findMany.mockResolvedValue(bought(2));

      const result = await sendExpiryNotices(NOW);

      expect(result.saleEnding).toBe(0);
      expect(recordNotification).not.toHaveBeenCalled();
    });

    it('표시도 걸지 않는다 — 몫이 돌아오면 같은 세일을 두고 다시 부른다', async () => {
      db.wishlistItem.findMany.mockResolvedValue([wish({ product: { ...wish().product, maxPerUser: 2 } })]);
      db.orderItem.findMany.mockResolvedValue(bought(2));

      await sendExpiryNotices(NOW);

      expect(db.wishlistItem.updateMany).not.toHaveBeenCalled();
    });

    it('몫이 남았으면 부른다', async () => {
      db.wishlistItem.findMany.mockResolvedValue([wish({ product: { ...wish().product, maxPerUser: 3 } })]);
      db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });
      db.orderItem.findMany.mockResolvedValue(bought(2));

      expect((await sendExpiryNotices(NOW)).saleEnding).toBe(1);
    });

    it('다 산 사람만 빼고 나머지는 부른다 — 한 사람이 다른 사람의 알림을 막지 않는다', async () => {
      db.wishlistItem.findMany.mockResolvedValue([
        wish({ id: 'w-full', userId: 'u-full', product: { ...wish().product, maxPerUser: 2 } }),
        wish({ id: 'w-room', userId: 'u-room', product: { ...wish().product, maxPerUser: 2 } }),
      ]);
      db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });
      db.orderItem.findMany.mockResolvedValue(bought(2, 'u-full'));

      const result = await sendExpiryNotices(NOW);

      expect(result.saleEnding).toBe(1);
      expect(recordNotification).toHaveBeenCalledWith(expect.objectContaining({ userId: 'u-room' }));
      expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].where.id).toBe('w-room');
    });

    it('한도가 없으면 세지도 않는다 — 찜 한 판에 왕복이 하나 더 나면 안 된다', async () => {
      db.wishlistItem.findMany.mockResolvedValue([wish()]);
      db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

      await sendExpiryNotices(NOW);

      expect(db.orderItem.findMany).not.toHaveBeenCalled();
    });

    it('한도 칸을 읽는다 — 흉내는 select 를 무시하니 직접 못 박는다', async () => {
      await sendExpiryNotices(NOW);

      const select = db.wishlistItem.findMany.mock.calls[0]?.[0].select.product.select;
      expect(select.maxPerUser).toBe(true);
      expect(select.id, '상품을 모르면 이미 산 수량을 셀 수 없다').toBe(true);
    });
  });

  it('하루 안에 끝나는 세일만 모은다 — 쿠폰과 달리 일주일 전은 이르다', async () => {
    await sendExpiryNotices(NOW);

    const where = db.wishlistItem.findMany.mock.calls[0]?.[0].where;
    expect(where.product.saleEndsAt).toEqual({
      gt: NOW,
      lte: new Date(NOW.getTime() + 24 * 60 * 60 * 1000),
    });
    // 숨긴 상품은 알리지 않는다 — 눌러도 갈 곳이 없다
    expect(where.product.status, '매대 조건이 빠졌다').toBeDefined();
  });

  it('알림함에 무엇이 언제까지인지 적는다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([wish()]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.saleEnding).toBe(1);
    expect(recordNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-1',
        kind: 'WISHLIST_SALE_ENDING',
        params: { productName: '와이드 팬츠', date: '2026-12-25 00:00' },
        linkPath: '/product/wide-pants',
      }),
    );
  });

  it('같은 세일은 두 번 알리지 않는다 — 표시는 그 세일의 끝 시각이다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([wish({ saleNoticedFor: SOON })]);

    const result = await sendExpiryNotices(NOW);

    expect(result.saleEnding).toBe(0);
    expect(db.wishlistItem.updateMany).not.toHaveBeenCalled();
  });

  it('다음 세일은 다시 알린다 — 끝 시각이 다르면 다른 세일이다', async () => {
    const older = new Date('2026-11-01T00:00:00+09:00');
    db.wishlistItem.findMany.mockResolvedValue([wish({ saleNoticedFor: older })]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    expect((await sendExpiryNotices(NOW)).saleEnding).toBe(1);
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ saleNoticedFor: SOON });
  });

  it('아직 시작 안 한 세일은 알리지 않는다 — 끝만 가까운 예약이다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      wish({ product: { ...wish().product, saleStartsAt: new Date('2026-12-24T23:00:00+09:00') } }),
    ]);

    expect((await sendExpiryNotices(NOW)).saleEnding).toBe(0);
  });

  it('표시를 먼저 하고 보낸다 — 다른 실행이 먼저 표시했으면 보내지 않는다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([wish()]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 0 });

    const result = await sendExpiryNotices(NOW);

    expect(result.saleEnding).toBe(0);
    expect(recordNotification).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'WISHLIST_SALE_ENDING' }),
    );
  });

  it('메일은 보내지 않는다 — 누르면 바로 담는 자리다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([wish()]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });
    send.mockClear();

    await sendExpiryNotices(NOW);

    expect(send).not.toHaveBeenCalled();
  });
});
