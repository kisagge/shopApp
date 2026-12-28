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
  /** 보관함 줄의 품절을 알린다 — 기본은 "알릴 것 없음" 이고, 그 검사만 줄을 돌려준다 */
  cartItem: {
    findMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])),
    updateMany: vi.fn<(...a: any[]) => any>(() => Promise.resolve({ count: 1 })),
  },
  /**
   * **인하 후보는 생 SQL 이 좁힌다.** 찜의 기준값과 상품의 파는 값을 견주는 일이라 Prisma 의
   * `where` 로는 못 적는다 — 흉내도 그 질의를 알아야 한다. 기본은 "후보 없음" 이고, 인하를 보는
   * 검사만 자기 줄을 돌려준다.
   */
  $queryRaw: vi.fn<(...a: any[]) => any>(() => Promise.resolve([])),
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
  /*
   * **배치의 다른 걸음들은 "알릴 것 없음" 이 기본이다.** 만들 때 그렇게 두었지만
   * (`vi.fn(() => [])`) `clearAllMocks` 는 구현을 안 지운다 — 찜 걸음에 세운 줄이 끈끈하게
   * 남아, 쿠폰·적립을 보는 검사들이 **자기가 세우지 않은 알림**을 받는다("안 부른다" 가 깨진다).
   * 걸음이 늘 때마다 여기도 늘어야 한다.
   */
  db.wishlistItem.findMany.mockResolvedValue([]);
  db.cartItem.findMany.mockResolvedValue([]);
  db.cartItem.updateMany.mockResolvedValue({ count: 1 });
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

  /**
   * **보낸 종류를 다 세는가.**
   *
   * 가격 인하를 붙이면서 합계에 안 넣었더니, 인하만 나간 날은 감사 기록이 통째로 안 남았다 —
   * 알림은 갔는데 운영이 보는 자리에는 아무 일도 없던 날로 보인다. 쿠폰 한 종류로만 재면 그
   * 빠짐이 안 보이므로, **쿠폰이 0 인 날**로 잰다.
   */
  it('쿠폰이 없어도 보낸 것이 있으면 남긴다', async () => {
    vi.stubEnv('CRON_SECRET', 's3cret');
    // 한 판만 — `clearAllMocks` 는 구현을 안 지워서 뒤 검사까지 품절 줄을 물려받는다
    db.cartItem.findMany.mockResolvedValueOnce([
      {
        id: 'c-1', userId: 'u-7',
        variant: {
          label: 'M',
          product: { id: 'p-7', name: '울 코트', slug: 'wool-coat', maxPerUser: null },
        },
      },
    ]);

    await GET(new Request('http://localhost/api/cron/expiry-notices', {
      headers: { authorization: 'Bearer s3cret' },
    }));

    expect(recordAudit, '보관함 품절만 나간 날은 기록이 안 남는다').toHaveBeenCalledWith(
      expect.objectContaining({ action: 'notices.expiry', targetId: '1명' }),
    );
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

      /*
       * **그 칸만 본다.** 같은 배치의 가격 인하 쪽도 `updateMany` 로 기준값(`noticedPrice`)을
       * 맞추므로, 호출 자체를 세면 "세일 표시를 안 걸었다" 가 아니라 "아무것도 안 썼다" 를
       * 재게 된다 — 뭉뚱그린 단정은 남의 일로 진다.
       */
      expect(
        db.wishlistItem.updateMany.mock.calls.filter((c: any[]) => 'saleNoticedFor' in c[0].data),
        '세일 표시를 걸었다',
      ).toEqual([]);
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
    expect(
      db.wishlistItem.updateMany.mock.calls.filter((c: any[]) => 'saleNoticedFor' in c[0].data),
      '같은 세일을 두 번 알렸다',
    ).toEqual([]);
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

/**
 * **찜한 상품의 값이 내렸다.**
 *
 * 세일 **종료**는 알리면서 **시작**은 안 알리고 있었다 — 찜은 "나중에 살 것" 이라는 표시인데, 그
 * 나중이 올 때까지 값이 내린 줄 모르면 찜은 아무 일도 하지 않는 목록이다.
 *
 * 견주는 값은 **지난번 알려 준 값**(`noticedPrice`)이다. 정가와 견주면 늘 세일 중인 상품이 매일
 * 울리고, 어제 값과 견주면 100원씩 내릴 때마다 울린다.
 */
describe('찜한 상품의 가격 인하', () => {
  const wish = (over: Record<string, unknown> = {}) => ({
    id: 'w-9', userId: 'u-9', saleNoticedFor: null, noticedPrice: 100_000,
    product: {
      id: 'p-9', name: '램스울 니트', slug: 'lambswool-crewneck',
      listPrice: 129_000, salePrice: null, saleStartsAt: null, saleEndsAt: null, maxPerUser: null,
    },
    ...over,
  });
  const priced = (price: number | null, over: Record<string, unknown> = {}) =>
    wish({ product: { ...wish().product, salePrice: price }, ...over });

  /** 생 SQL 거르개가 그 줄을 후보로 집었다고 둔다 — 값 판정은 아래 코어가 한다 */
  beforeEach(() => {
    db.$queryRaw.mockResolvedValue([{ id: 'w-9' }]);
  });

  it('많이 내렸으면 알리고 기준을 새 값으로 맞춘다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(80_000)]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(1);
    expect(recordNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-9',
        kind: 'WISHLIST_PRICE_DROP',
        params: { productName: '램스울 니트', price: '80,000', percent: '20' },
        linkPath: '/product/lambswool-crewneck',
      }),
    );
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ noticedPrice: 80_000 });
  });

  it('조금 내린 것은 알리지 않는다 — 그래도 기준은 맞춘다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(99_000)]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(0);
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ noticedPrice: 99_000 });
  });

  it('기준이 없는 옛 찜은 조용히 기준만 잡는다 — 본 적 없는 값으로 "내렸다" 고 할 수 없다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(80_000, { noticedPrice: null })]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(0);
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ noticedPrice: 80_000 });
  });

  it('값이 그대로면 쓰지도 않는다 — 매일 도는 배치가 매일 쓸 이유가 없다', async () => {
    // 파는 값이 기준과 같다(세일가 10만 = noticedPrice)
    db.wishlistItem.findMany.mockResolvedValue([priced(100_000)]);

    await sendExpiryNotices(NOW);

    const priceWrites = db.wishlistItem.updateMany.mock.calls
      .filter((c: any[]) => 'noticedPrice' in c[0].data);
    expect(priceWrites).toEqual([]);
  });

  it('다 산 사람에게는 보내지 않는다 — 그래도 기준은 맞춘다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      priced(80_000, { product: { ...wish().product, salePrice: 80_000, maxPerUser: 2 } }),
    ]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });
    db.orderItem.findMany.mockResolvedValue([
      { quantity: 2, order: { userId: 'u-9' }, variant: { productId: 'p-9' } },
    ]);

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(0);
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ noticedPrice: 80_000 });
  });

  /*
   * **올랐으면 기준도 따라 올린다.** 세일이 끝나 값이 제자리로 가면 손님이 보는 값도 그것이다 —
   * 기준을 낮은 채로 두면 다음 세일 때 "내렸습니다" 를 못 듣는다(같은 값인데 기준보다 높으니까).
   */
  it('올랐으면 알리지 않고 기준만 따라 올린다 — 다음 인하를 들을 수 있게', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(120_000)]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(0);
    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].data).toEqual({ noticedPrice: 120_000 });
  });

  /**
   * **한 상품에 두 알림을 보내지 않는다.** 세일이 시작되면 값이 내리고, 그 세일이 곧 끝나면 끝
   * 예고도 뜬다 — 나란히 오면 둘 다 가볍게 읽힌다. 끝 예고를 보낸 줄은 기준만 맞추고 건너뛴다
   * (손님은 이미 그 값을 들었다).
   */
  it('세일 종료 예고를 보낸 줄에는 인하를 또 보내지 않는다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([
      wish({
        product: {
          ...wish().product,
          salePrice: 80_000,
          // 이 묶음의 '지금' 은 2026-09-15 다 — 창도 그 언저리여야 끝 예고가 뜬다
          saleStartsAt: new Date('2026-09-10T00:00:00Z'),
          saleEndsAt: new Date('2026-09-15T20:00:00Z'),
        },
      }),
    ]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    const result = await sendExpiryNotices(NOW);

    expect(result.saleEnding, '끝 예고가 안 갔다 — 이 검사의 전제가 깨졌다').toBe(1);
    expect(result.priceDrop, '같은 줄에 두 알림이 갔다').toBe(0);
    expect(
      recordNotification.mock.calls.filter((c: any[]) => c[0].kind === 'WISHLIST_PRICE_DROP'),
    ).toEqual([]);
  });

  /**
   * **거르개가 DB 에 있어야 한다.** 찜을 전부 읽어 TS 에서 거르면, 찜 줄이 한 판 상한보다 많을 때
   * **아무 순서 없이 잘린 몫만** 보게 된다 — 대부분의 찜은 영영 안 보고 그 사실이 조용하다.
   * e2e 가 그 자리를 먼저 밟아 알려 줬다(알림함이 비어 있었다).
   *
   * 판정은 같은 행의 두 칸을 견주는 일이라(기준값 vs 파는 값) Prisma 의 `where` 로는 못 적는다.
   */
  it('후보를 생 SQL 로 좁힌다 — 전부 읽어 TS 에서 거르면 잘린 몫만 본다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(80_000)]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    await sendExpiryNotices(NOW);

    const sql = (db.$queryRaw.mock.calls[0]?.[0] as readonly string[]).join('?');
    expect(sql, '기준값과 파는 값을 견주지 않는다').toContain('"sellingPrice" <');
    expect(sql, '기준이 없는 줄까지 후보로 본다').toContain('"noticedPrice" IS NOT NULL');
    // 좁힌 id 로만 줄을 읽는다 — 전부 읽으면 좁힌 뜻이 없다
    expect(db.wishlistItem.findMany.mock.calls.at(-1)?.[0].where.id).toEqual({ in: ['w-9'] });
  });

  it('후보가 없으면 줄을 읽지도 않는다', async () => {
    db.$queryRaw.mockResolvedValue([]);
    db.wishlistItem.findMany.mockResolvedValue([]);

    const result = await sendExpiryNotices(NOW);

    expect(result.priceDrop).toBe(0);
  });

  it('기준을 쓸 때 옛 값을 조건으로 건다 — 겹쳐 돌아도 한 번만 바뀐다', async () => {
    db.wishlistItem.findMany.mockResolvedValue([priced(80_000)]);
    db.wishlistItem.updateMany.mockResolvedValue({ count: 1 });

    await sendExpiryNotices(NOW);

    expect(db.wishlistItem.updateMany.mock.calls[0]?.[0].where).toEqual({
      id: 'w-9', noticedPrice: 100_000,
    });
  });
});

/**
 * **보관함에 둔 상품이 품절됐다.**
 *
 * 담아 둔 사이에 없어지는 것이 그 목록의 고유한 위험이다 — 사러 돌아왔을 때 이미 없다. 값 인하는
 * 찜이 맡고 보관함은 품절을 맡는다: 같은 장치를 두 벌로 깔지 않으면서 각 목록이 자기 위험을 말한다.
 */
describe('보관함 품절', () => {
  /*
   * **품절 줄은 한 판만 준다.** `clearAllMocks` 는 구현을 안 지워서, 끈끈하게 걸면 다른 검사가
   * 도는 판에도 이 배치가 알림을 하나 보낸다 — "안 부른다" 를 보는 검사들이(쿠폰·적립·찜) 전부
   * 쓰러진다. 파일 순서로는 뒤라 평소엔 안 보이고, **차례를 섞어 돌리자 드러났다.**
   */
  const saved = (over: Record<string, unknown> = {}) => ({
    id: 'c-1', userId: 'u-7',
    variant: {
      label: '오트밀 / M',
      product: { id: 'p-7', name: '울 코트', slug: 'wool-coat', maxPerUser: null },
    },
    ...over,
  });

  it('품절이면 알리고 표시를 건다', async () => {
    db.cartItem.findMany.mockResolvedValueOnce([saved()]);

    const result = await sendExpiryNotices(NOW);

    expect(result.cartSoldOut).toBe(1);
    expect(recordNotification).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: 'u-7',
        kind: 'CART_SAVED_SOLD_OUT',
        params: { productName: '울 코트', optionLabel: '오트밀 / M' },
        linkPath: '/product/wool-coat',
      }),
    );
  });

  it('보관함 줄만, 품절만, 아직 안 알린 것만 거른다 — 장바구니를 통째로 읽지 않는다', async () => {
    await sendExpiryNotices(NOW);

    const where = db.cartItem.findMany.mock.calls[0]?.[0].where;
    expect(where.savedAt, '담긴 줄까지 알린다').toEqual({ not: null });
    expect(where.stockNoticedAt, '매일 같은 품절을 다시 알린다').toBeNull();
    expect(where.variant.stock, '품절이 아닌 줄까지 부른다').toEqual({ lte: 0 });
  });

  it('표시를 먼저 걸고 보낸다 — 겹쳐 돌아도 한 번만 간다', async () => {
    db.cartItem.findMany.mockResolvedValueOnce([saved()]);
    /*
     * **한 판만 거짓말한다.** `clearAllMocks` 는 구현을 안 지우므로 `mockResolvedValue` 로 두면
     * 뒤 검사까지 "표시 못 걸었다" 를 물려받는다 — 그 검사는 무엇을 넣어도 통과하는,
     * 아무것도 안 재는 검사가 된다(돌연변이가 그 자리를 짚었다). 비우는 UPDATE 가 먼저 한 번
     * 도므로 둘을 준다.
     */
    db.cartItem.updateMany.mockResolvedValueOnce({ count: 0 }).mockResolvedValueOnce({ count: 0 });

    const result = await sendExpiryNotices(NOW);

    expect(result.cartSoldOut, '다른 실행이 먼저 표시했는데 또 보냈다').toBe(0);

    // 표시를 **조건부로** 건다 — 조건이 없으면 겹쳐 도는 둘이 나란히 보낸다
    const marking = db.cartItem.updateMany.mock.calls
      .map((c: any[]) => c[0])
      .find((arg: any) => arg.data.stockNoticedAt === NOW);
    expect(marking.where, '이미 표시된 줄까지 다시 표시한다').toMatchObject({
      id: 'c-1', stockNoticedAt: null,
    });
  });

  it('재입고된 줄의 표시는 비운다 — 안 비우면 다시 품절돼도 영영 안 알린다', async () => {
    await sendExpiryNotices(NOW);

    const clearing = db.cartItem.updateMany.mock.calls
      .map((c: any[]) => c[0])
      .find((arg: any) => arg.data.stockNoticedAt === null);
    expect(clearing, '되돌아온 줄의 표시를 지우지 않는다').toBeDefined();
    expect(clearing.where.variant.stock).toEqual({ gt: 0 });
  });

  it('다 산 사람에게는 보내지 않는다', async () => {
    db.cartItem.findMany.mockResolvedValueOnce([
      saved({ variant: { ...saved().variant, product: { ...saved().variant.product, maxPerUser: 1 } } }),
    ]);
    db.orderItem.findMany.mockResolvedValue([
      { quantity: 1, order: { userId: 'u-7' }, variant: { productId: 'p-7' } },
    ]);

    expect((await sendExpiryNotices(NOW)).cartSoldOut).toBe(0);
  });
});
