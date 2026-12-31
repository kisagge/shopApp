import 'server-only';
import { prisma } from '@shop/db';
import {
  expiryNoticeUntil, kstDate, kstDateTime, mailButton, mailLead, mailList, mailShell, mayMail, pointsExpiringSoon,
  saleNoticeUntil, shouldNoticeSaleEnd, shouldNoticePriceDrop, priceDropPercent, sellingPriceOf, purchaseHeadroom,
  type MailMessage,
} from '@shop/core';
import { onDisplay } from '~/lib/queries/catalog/shelf';
import { purchasedKey, purchasedQuantities } from '~/lib/catalog/purchase-limit';
import { formatNumber, type Locale } from '@shop/i18n';
import { createTranslator } from '@shop/i18n/all';
import { localeOf } from '~/lib/mail/recipient';
import { wordOf, type MailWording } from '~/lib/mail/templates';
import { deliverNotice } from './deliver';
import { absoluteUrl } from '~/lib/urls';

/** 한 번에 알릴 사람 수. 서버리스 실행 시간이 유한하다 — 남은 사람은 다음 날 실행이 잡는다(한 번만 알리기는 표시가 지킨다) */
const BATCH = 200;

export interface ExpiringCouponMailInput {
  readonly to: string;
  readonly name: string;
  readonly locale: Locale;
  readonly coupons: readonly { readonly name: string; readonly date: string }[];
}

/** 곧 사라지는 쿠폰 메일 — 쿠폰마다 이름과 기한 */
export function expiringCouponMail(input: ExpiringCouponMailInput, wording?: MailWording): MailMessage {
  const t = createTranslator(input.locale);
  const vars = { name: input.name, count: input.coupons.length, date: input.coupons[0]?.date ?? '' };
  const lead = wordOf(t, wording, 'lead', 'mail.couponExpiring.lead', vars);
  const lines = input.coupons.map((c) => `${c.name} · ${t('mail.couponExpiring.until', { date: c.date })}`);
  const url = absoluteUrl('/mypage/coupons');
  return {
    to: input.to,
    subject: wordOf(t, wording, 'subject', 'mail.couponExpiring.subject', vars),
    text: [lead, '', ...lines.map((l) => `- ${l}`), '', url].join('\n'),
    html: mailShell({
      heading: wordOf(t, wording, 'heading', 'mail.couponExpiring.heading'),
      bodyHtml: [mailLead(lead), mailList(lines), mailButton(url, t('mail.couponExpiring.view'))].join(''),
      footer: t('mail.footer'),
    }),
  };
}

export interface ExpiringPointsMailInput {
  readonly to: string;
  readonly name: string;
  readonly locale: Locale;
  readonly amount: number;
  readonly days: readonly { readonly date: string; readonly amount: number }[];
}

/** 곧 사라지는 적립금 메일 — 날마다 얼마가 사라지는지 */
export function expiringPointsMail(input: ExpiringPointsMailInput, wording?: MailWording): MailMessage {
  const t = createTranslator(input.locale);
  const vars = { name: input.name, points: formatNumber(input.locale, input.amount), date: input.days[0]?.date ?? '' };
  const lead = wordOf(t, wording, 'lead', 'mail.pointsExpiring.lead', vars);
  const lines = input.days.map((d) => `${d.date} · ${formatNumber(input.locale, d.amount)}P`);
  const url = absoluteUrl('/mypage/points');
  return {
    to: input.to,
    subject: wordOf(t, wording, 'subject', 'mail.pointsExpiring.subject', vars),
    text: [lead, '', ...lines.map((l) => `- ${l}`), '', url].join('\n'),
    html: mailShell({
      heading: wordOf(t, wording, 'heading', 'mail.pointsExpiring.heading'),
      bodyHtml: [mailLead(lead), mailList(lines), mailButton(url, t('mail.pointsExpiring.view'))].join(''),
      footer: t('mail.footer'),
    }),
  };
}

export interface ExpiryNoticeResult {
  readonly couponUsers: number;
  readonly coupons: number;
  readonly pointUsers: number;
  readonly points: number;
  /** 찜한 상품의 세일이 곧 끝난다고 알린 찜의 수 */
  readonly saleEnding: number;
  /** 찜한 상품의 값이 내렸다고 알린 찜의 수 */
  readonly priceDrop: number;
  /** 보관함에 둔 상품이 품절됐다고 알린 줄의 수 */
  readonly cartSoldOut: number;
}

/**
 * 곧 사라질 쿠폰·적립금을 알린다 — 사람마다 쿠폰 한 통, 적립금 한 통.
 *
 * **표시를 먼저 하고 보낸다.** 반대로 하면 보내고 나서 표시가 실패했을 때 다음 날 또 보낸다. 표시가 먼저면 최악의 경우
 * 알림 하나를 못 받는데, 같은 알림을 매일 받는 것보다 낫다(재입고 알림과 같은 판단). 표시는 조건부로 한다 — 두 실행이
 * 겹쳐도 먼저 표시한 쪽만 보낸다.
 *
 * 탈퇴한 계정은 건너뛰고, 쓸 수 없게 된 쿠폰(운영이 내린 쿠폰·이미 쓴 쿠폰)은 알리지 않는다.
 */
export async function sendExpiryNotices(now: Date = new Date()): Promise<ExpiryNoticeResult> {
  const until = expiryNoticeUntil(now);
  const [coupons, points] = [await noticeCoupons(now, until), await noticePoints(now, until)];
  const saleEnding = await noticeEndingSales(now);
  /*
   * **한 상품에 두 알림을 보내지 않는다.** 세일이 시작되면 값이 내리고, 그 세일이 곧 끝나면
   * 끝 예고도 뜬다 — 같은 상품을 두고 "싸졌습니다" 와 "곧 끝납니다" 가 나란히 오면 둘 다
   * 가볍게 읽힌다. 끝 예고를 보낸 줄은 **기준만 지금 값으로 맞추고** 건너뛴다(손님은 이미 그
   * 값을 들었다).
   */
  const priceDrop = await noticePriceDrops(now, saleEnding.noticedIds);
  const cartSoldOut = await noticeSavedSoldOut(now);
  return {
    couponUsers: coupons.users, coupons: coupons.items,
    pointUsers: points.users, points: points.amount,
    saleEnding: saleEnding.notified,
    priceDrop,
    cartSoldOut,
  };
}

/**
 * 찜한 상품의 **기간 한정 할인이 곧 끝난다**고 알린다.
 *
 * 찜은 "나중에 살 것" 이라는 표시인데, 그 나중이 세일이 끝난 뒤면 손님은 더 비싸게 산다.
 *
 * **거친 선별만 DB 가 한다.** 끝 시각이 창 안에 드는 찜을 모아 오고, "지금 열려 있는 세일인가"
 * 는 코어가 판정한다(`shouldNoticeSaleEnd`) — 창 판정을 쿼리로 옮겨 적으면 규칙이 둘이 된다.
 *
 * **표시를 먼저 하고 보낸다.** 위의 둘과 같은 판단이다 — 못 받는 쪽이 매일 받는 쪽보다 낫다.
 * 표시는 그 세일의 **끝 시각**이라, 다음 세일이 걸리면 다시 알린다.
 *
 * **다 산 사람은 부르지 않는다.** 1인 누적 한도를 다 쓴 사람에게 "곧 끝납니다" 는 헛걸음이다 —
 * 눌러서 와도 담기지 않는다(장바구니가 "다 샀습니다" 를 말한다). 재입고 알림과 같은 규칙이고
 * 세는 함수도 하나다. 그런 줄은 **표시도 걸지 않는다** — 취소·반품으로 몫이 돌아오면 아직 열려
 * 있는 그 세일을 두고 다시 부를 수 있어야 한다.
 */
async function noticeEndingSales(now: Date): Promise<{ notified: number; noticedIds: Set<string> }> {
  const until = saleNoticeUntil(now);
  const candidates = await prisma.wishlistItem.findMany({
    where: {
      user: { deletedAt: null },
      product: { saleEndsAt: { gt: now, lte: until }, salePrice: { not: null }, ...onDisplay() },
    },
    take: BATCH,
    select: {
      id: true, userId: true, saleNoticedFor: true,
      product: {
        select: {
          id: true, name: true, slug: true, listPrice: true, salePrice: true,
          saleStartsAt: true, saleEndsAt: true,
          // 다 산 사람에게는 보내지 않는다 — 안 읽으면 '한도 없음' 으로 보인다
          maxPerUser: true,
        },
      },
    },
  });

  /*
   * 창 판정을 먼저 끝내고, **이미 산 수량은 한 번에 묻는다.** 줄마다 물으면 한 판에 수백 번
   * 왕복이 난다 — 한도가 걸린 상품만 묻는 것도 재입고·장바구니와 같다.
   */
  const due = candidates.filter((item) =>
    shouldNoticeSaleEnd({ ...item.product, saleNoticedFor: item.saleNoticedFor }, now),
  );
  const limited = due.filter((item) => item.product.maxPerUser != null);
  const purchased = await purchasedQuantities(
    [...new Set(limited.map((item) => item.userId))],
    [...new Set(limited.map((item) => item.product.id))],
  );

  let notified = 0;
  const noticedIds = new Set<string>();
  for (const item of due) {
    // 몫이 없으면 표시도 걸지 않는다 — 몫이 돌아오면 같은 세일을 두고 다시 부른다
    const headroom = purchaseHeadroom({
      maxPerUser: item.product.maxPerUser,
      purchased: purchased.get(purchasedKey(item.userId, item.product.id)) ?? 0,
    });
    if (headroom <= 0) continue;

    const endsAt = item.product.saleEndsAt!;
    const { count } = await prisma.wishlistItem.updateMany({
      where: { id: item.id, saleNoticedFor: item.saleNoticedFor },
      data: { saleNoticedFor: endsAt },
    });
    if (count === 0) continue; // 다른 실행이 먼저 알렸다

    await deliverNotice({
      tag: 'sale:ending',
      ref: item.id,
      // 시장이 움직인 것이라 알림함에만 남긴다(deliverNotice 의 `mail` 주석에 선이 적혀 있다)
      mail: null,
      notification: {
        userId: item.userId,
        kind: 'WISHLIST_SALE_ENDING',
        params: { productName: item.product.name, date: kstDateTime(endsAt) },
        linkPath: `/product/${item.product.slug}`,
      },
    });
    notified += 1;
    noticedIds.add(item.id);
  }
  return { notified, noticedIds };
}

/**
 * 찜한 상품의 **값이 내렸다**고 알린다.
 *
 * 세일 **종료**는 알리면서 **시작**은 안 알리고 있었다 — 찜은 "나중에 살 것" 이라는 표시인데,
 * 그 나중이 올 때까지 값이 내린 줄 모르면 찜은 아무 일도 하지 않는 목록이다.
 *
 * **지난번 알려 준 값과 견준다**(`noticedPrice`, 찜할 때 값으로 시작). 정가와 견주면 늘 세일
 * 중인 상품이 매일 울리고, 어제 값과 견주면 100원씩 내릴 때마다 울린다. 판정은 코어가 한다
 * (`shouldNoticePriceDrop`) — 거친 선별만 DB 가 한다.
 *
 * **기준이 없는 옛 줄은 조용히 기준만 잡는다.** 본 적 없는 값을 두고 "내렸습니다" 라고 할 수
 * 없다. 알린 줄과 건너뛴 줄 모두 기준을 지금 값으로 맞춘다 — 그래야 다음 인하가 **그 값 기준**
 * 으로 재어진다.
 *
 * 다 산 사람에게는 보내지 않는다(세일 종료 예고와 같은 규칙).
 */
async function noticePriceDrops(now: Date, alreadyNoticed: ReadonlySet<string>): Promise<number> {
  /*
   * **거르개가 DB 에 있어야 한다.** 처음에는 찜을 전부 읽어 TS 에서 걸렀는데, 찜 줄이 `BATCH`
   * 보다 많으면 **아무 순서 없이 잘린 몫만** 보게 된다 — 대부분의 찜은 영영 안 보고, 그 사실이
   * 조용하다(알림이 안 갈 뿐이다). e2e 가 그 자리를 먼저 밟아 알려 줬다.
   *
   * 그런데 판정은 **같은 행의 두 칸을 견주는 것**이라(찜의 기준값 vs 상품의 파는 값) Prisma 의
   * `where` 로는 못 적는다 — 쿠폰 한도(`issuedCount + n <= issueLimit`)와 같은 자리다. 그래서
   * 생 SQL 로 **후보의 id 만** 받아 오고, 값 판정과 알림은 그대로 코어·Prisma 가 한다.
   *
   * `sellingPrice` 는 저장해 둔 파생값이다(정렬·범위 필터 때문에 둔 칸이고, 창이 열리고 닫힐 때
   * 경계 배치가 맞춘다). 여기서는 **거르개로만** 쓰고, 실제 값은 아래에서 코어가 다시 센다.
   */
  const narrowed = await prisma.$queryRaw<{ id: string }[]>`
    SELECT w.id
      FROM wishlist_items w
      JOIN products p ON p.id = w."productId"
      JOIN users u ON u.id = w."userId"
     WHERE w."noticedPrice" IS NOT NULL
       AND p."sellingPrice" < w."noticedPrice"
       AND u."deletedAt" IS NULL
       AND p."deletedAt" IS NULL
     LIMIT ${BATCH}
  `;
  if (narrowed.length === 0) return 0;

  const candidates = await prisma.wishlistItem.findMany({
    where: { id: { in: narrowed.map((row) => row.id) }, product: { ...onDisplay() } },
    select: {
      id: true, userId: true, noticedPrice: true,
      product: {
        select: {
          id: true, name: true, slug: true, listPrice: true, salePrice: true,
          saleStartsAt: true, saleEndsAt: true, maxPerUser: true,
        },
      },
    },
  });

  const priced = candidates.map((item) => ({ item, price: sellingPriceOf(item.product, now) }));
  const due = priced.filter(
    ({ item, price }) =>
      !alreadyNoticed.has(item.id) && shouldNoticePriceDrop({ noticedPrice: item.noticedPrice, price }),
  );
  const limited = due.filter(({ item }) => item.product.maxPerUser != null);
  const purchased = await purchasedQuantities(
    [...new Set(limited.map(({ item }) => item.userId))],
    [...new Set(limited.map(({ item }) => item.product.id))],
  );

  const dueIds = new Set(due.map(({ item }) => item.id));

  let notified = 0;
  for (const { item, price } of priced) {
    const tell =
      dueIds.has(item.id) &&
      purchaseHeadroom({
        maxPerUser: item.product.maxPerUser,
        purchased: purchased.get(purchasedKey(item.userId, item.product.id)) ?? 0,
      }) > 0;

    /*
     * **기준은 알리든 말든 맞춘다.** 기준이 없던 줄은 여기서 처음 생기고(그 판에는 안 알린다),
     * 알린 줄은 새 값이 다음 기준이 된다. 다 산 사람의 줄도 맞춘다 — 그 사람은 지금 값을 볼 수
     * 있고, 몫이 돌아온 뒤에 **그때 값에서 또 내렸을 때** 들으면 된다.
     */
    if (item.noticedPrice !== price) {
      await prisma.wishlistItem.updateMany({
        where: { id: item.id, noticedPrice: item.noticedPrice },
        data: { noticedPrice: price },
      });
    }
    if (!tell) continue;

    await deliverNotice({
      tag: 'wishlist:price-drop',
      ref: item.id,
      // 시장이 움직인 것이라 알림함에만 남긴다(deliverNotice 의 `mail` 주석에 선이 적혀 있다)
      mail: null,
      notification: {
        userId: item.userId,
        kind: 'WISHLIST_PRICE_DROP',
        params: {
          productName: item.product.name,
          price: formatNumber('ko', price),
          percent: String(priceDropPercent(item.noticedPrice!, price)),
        },
        linkPath: `/product/${item.product.slug}`,
      },
    });
    notified += 1;
  }
  return notified;
}

/**
 * **보관함("나중에 살 것")에 둔 상품이 품절됐다**고 알린다.
 *
 * 담아 둔 사이에 없어지는 것이 그 목록의 고유한 위험이다 — 사러 돌아왔을 때 이미 없다. 값 인하는
 * 찜이 맡고 보관함은 품절을 맡는다: 같은 장치를 두 벌로 깔지 않으면서 각 목록이 자기 위험을 말한다.
 *
 * **거르개가 DB 에 있다.** 보관함 줄만, 그중 재고가 0 인 옵션만, 아직 안 알린 것만 — 장바구니를
 * 통째로 받아 와 TS 에서 거르면 한 판 상한에 잘린 몫만 보게 된다(가격 인하에서 겪었다).
 *
 * **재입고되면 표시를 비운다.** 안 비우면 다시 품절돼도 영영 안 알린다 — 그래서 알리는 줄과 같은
 * 판에서 되돌아온 줄의 표시를 지운다.
 */
async function noticeSavedSoldOut(now: Date): Promise<number> {
  /*
   * 보관함에 들어 있고, 그 옵션이 품절이고(`stock <= 0`), 아직 안 알린 줄. 상품이 내려간 것은
   * 품절이 아니라 다른 일이라 여기서 말하지 않는다(매대에 서 있는 것만 본다).
   */
  const due = await prisma.cartItem.findMany({
    where: {
      savedAt: { not: null },
      stockNoticedAt: null,
      variant: { stock: { lte: 0 }, isActive: true, product: { ...onDisplay() } },
      user: { deletedAt: null },
    },
    take: BATCH,
    select: {
      id: true, userId: true,
      variant: {
        select: {
          label: true,
          product: { select: { id: true, name: true, slug: true, maxPerUser: true } },
        },
      },
    },
  });

  /*
   * **재입고된 줄의 표시를 비운다.** 알릴 것이 없는 판에도 돈다 — 품절 알림을 받은 뒤 물건이
   * 돌아오고 또 품절되면 그때 다시 알려야 한다.
   */
  await prisma.cartItem.updateMany({
    where: { savedAt: { not: null }, stockNoticedAt: { not: null }, variant: { stock: { gt: 0 } } },
    data: { stockNoticedAt: null },
  });

  if (due.length === 0) return 0;

  // 다 산 사람에게는 보내지 않는다 — 재입고·세일 예고와 같은 규칙이다
  const limited = due.filter((row) => row.variant.product.maxPerUser != null);
  const purchased = await purchasedQuantities(
    [...new Set(limited.map((row) => row.userId))],
    [...new Set(limited.map((row) => row.variant.product.id))],
  );

  let notified = 0;
  for (const row of due) {
    const product = row.variant.product;
    if (
      purchaseHeadroom({
        maxPerUser: product.maxPerUser,
        purchased: purchased.get(purchasedKey(row.userId, product.id)) ?? 0,
      }) <= 0
    ) {
      continue;
    }

    /*
     * **표시를 먼저 건다.** 겹쳐 돌아도 한 번만 간다(조건부 UPDATE). 재입고 알림·세일 예고와 같은
     * 판단이다 — 못 받는 쪽이 매일 받는 쪽보다 낫다.
     */
    const { count } = await prisma.cartItem.updateMany({
      where: { id: row.id, stockNoticedAt: null },
      data: { stockNoticedAt: now },
    });
    if (count === 0) continue;

    await deliverNotice({
      tag: 'cart:saved-sold-out',
      ref: row.id,
      // 시장이 움직인 것이라 알림함에만 남긴다(deliverNotice 의 `mail` 주석에 선이 적혀 있다)
      mail: null,
      notification: {
        userId: row.userId,
        kind: 'CART_SAVED_SOLD_OUT',
        params: { productName: product.name, optionLabel: row.variant.label },
        linkPath: `/product/${product.slug}`,
      },
    });
    notified += 1;
  }
  return notified;
}

async function noticeCoupons(now: Date, until: Date): Promise<{ users: number; items: number }> {
  const due = await prisma.userCoupon.findMany({
    where: {
      usedAt: null, expiryNoticeAt: null, expiresAt: { gt: now, lte: until },
      coupon: { isActive: true },
      user: { deletedAt: null },
    },
    orderBy: [{ userId: 'asc' }, { expiresAt: 'asc' }],
    take: BATCH * 5,
    select: {
      id: true, userId: true, expiresAt: true,
      coupon: { select: { name: true } },
      // 마케팅 수신 동의를 함께 읽는다 — 끈 사람에게는 메일을 보내지 않는다(core 의 mayMail)
      user: { select: { email: true, name: true, locale: true, marketingAgreedAt: true } },
    },
  });

  const byUser = new Map<string, typeof due>();
  for (const c of due) byUser.set(c.userId, [...(byUser.get(c.userId) ?? []), c]);

  let users = 0;
  let items = 0;
  for (const [userId, list] of [...byUser].slice(0, BATCH)) {
    const { count } = await prisma.userCoupon.updateMany({
      where: { id: { in: list.map((c) => c.id) }, expiryNoticeAt: null },
      data: { expiryNoticeAt: now },
    });
    if (count === 0) continue; // 다른 실행이 먼저 알렸다
    const user = list[0]!.user;
    const locale = localeOf(user.locale);
    const coupons = list.map((c) => ({ name: c.coupon.name, date: kstDate(c.expiresAt) }));
    await deliverNotice({
      tag: 'expiry:coupon',
      ref: userId,
      mail: mayMail('COUPON_EXPIRING', user)
        ? {
            template: 'COUPON_EXPIRING' as const,
            locale,
            build: (wording: MailWording) =>
              expiringCouponMail({ to: user.email, name: user.name, locale, coupons }, wording),
          }
        : null,
      notification: {
        userId,
        kind: 'COUPON_EXPIRING',
        params: { count: String(coupons.length), date: coupons[0]!.date },
        linkPath: '/mypage/coupons',
      },
    });
    users += 1;
    items += list.length;
  }
  return { users, items };
}

async function noticePoints(now: Date, until: Date): Promise<{ users: number; amount: number }> {
  // 알릴 것이 있을 수 있는 사람만 추린다 — 기한이 7일 안에 드는데 아직 안 알린 적립이 있는 사람
  const candidates = await prisma.pointTransaction.findMany({
    where: { amount: { gt: 0 }, expiryNoticeAt: null, expiresAt: { gt: now, lte: until }, user: { deletedAt: null } },
    distinct: ['userId'],
    take: BATCH,
    select: { userId: true },
  });

  let users = 0;
  let total = 0;
  for (const { userId } of candidates) {
    const [entries, user] = await Promise.all([
      prisma.pointTransaction.findMany({
        where: { userId },
        orderBy: { createdAt: 'asc' },
        select: { amount: true, createdAt: true, expiresAt: true },
      }),
      prisma.user.findUnique({
        where: { id: userId },
        select: { email: true, name: true, locale: true, marketingAgreedAt: true },
      }),
    ]);

    // 창 안의 적립은 이미 다 써서 사라질 것이 없어도 표시한다 — 안 그러면 매일 다시 계산한다
    const { count } = await prisma.pointTransaction.updateMany({
      where: { userId, amount: { gt: 0 }, expiryNoticeAt: null, expiresAt: { gt: now, lte: until } },
      data: { expiryNoticeAt: now },
    });
    if (count === 0 || !user) continue;

    const soon = pointsExpiringSoon(entries, now);
    if (!soon) continue;

    const locale = localeOf(user.locale);
    await deliverNotice({
      tag: 'expiry:points',
      ref: userId,
      mail: mayMail('POINTS_EXPIRING', user)
        ? {
            template: 'POINTS_EXPIRING' as const,
            locale,
            build: (wording: MailWording) =>
              expiringPointsMail({ to: user.email, name: user.name, locale, amount: soon.amount, days: soon.days }, wording),
          }
        : null,
      notification: {
        userId,
        kind: 'POINTS_EXPIRING',
        params: { points: soon.amount.toLocaleString('en-US'), date: soon.firstDate },
        linkPath: '/mypage/points',
      },
    });
    users += 1;
    total += soon.amount;
  }
  return { users, amount: total };
}
