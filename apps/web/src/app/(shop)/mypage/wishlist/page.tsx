import Image from 'next/image';
import { getViewer } from '~/lib/viewer';
import type { Metadata } from 'next';
import { redirect } from 'next/navigation';
import { TrackedLink as Link } from '~/components/tracked-link';
import { getWishlist } from '~/lib/wishlist/wishlist';
import { WishlistButton } from '~/components/wishlist-button';
import { AppLink } from '~/components/app-link';
import { getT } from '~/lib/i18n/server';
import { NO_INDEX } from '~/lib/no-index';
import { formatMoney, type MessageKey } from '@shop/i18n';
import { getLocale } from '~/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('my.wishlistHeading'), ...NO_INDEX };
}
export const dynamic = 'force-dynamic';

const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeZone: 'Asia/Seoul' });

/** 거르는 칸의 이름과, 걸렀는데 아무것도 없을 때의 말 */
const TAB_KEY = {
  dropped: 'my.wishlistOnlyDropped',
  unbuyable: 'my.wishlistOnlyUnbuyable',
} as const satisfies Record<string, MessageKey>;
const EMPTY_KEY = {
  dropped: 'my.wishlistNoDropped',
  unbuyable: 'my.wishlistNoUnbuyable',
} as const satisfies Record<string, MessageKey>;

/** 지금 보고 있는 칸은 굵게만이 아니라 밑줄로도 말한다 — 색만으로는 못 읽는 사람이 있다 */
const tabClass = (here: boolean) =>
  `inline-flex h-11 items-center px-3 text-[13px] no-underline ${
    here
      ? 'font-semibold text-[var(--fg)] shadow-[inset_0_-2px_0_var(--fg)]'
      : 'text-[var(--fg-muted)]'
  }`;

export default async function WishlistPage({
  searchParams,
}: {
  searchParams: Promise<{ filter?: string }>;
}) {
  const user = await getViewer();
  if (!user) redirect('/login?next=/mypage/wishlist');

  const [{ filter }, all, locale, t] = await Promise.all([
    searchParams, getWishlist(user.id), getLocale(), getT(),
  ]);

  /*
   * **값이 내린 것만 본다.**
   *
   * 알림은 한 번 가고 지나간다. 그 알림을 받고 들어온 사람이 쉰 줄 가운데에서 어느 것이
   * 내렸는지 눈으로 찾아야 했다 — 목록이 표시는 하는데 **모아 주지는 않았다.**
   *
   * **거르기는 여기서 한다.** 찜은 상한(MAX_WISHLIST_ITEMS)까지만 담기고 조회가 그만큼을
   * 통째로 읽으므로, 여기서 걸러도 보는 것이 전부다 — 한 판 상한에 잘린 몫만 보게 되는
   * 함정(배치에서 겪었다)이 여기에는 없다. DB 로 내리면 전체 수를 세려고 한 번 더 읽어야 한다.
   *
   * 알 수 없는 값이 오면 거르지 않는다. 주소를 만져 본 사람에게 오류 화면을 띄우는 것은 과하다.
   */
  /*
   * 거를 수 있는 것들. **"품절" 이 아니라 "못 사는 것" 이다** — 줄은 품절과 판매중지를 나눠
   * 적지만(둘은 기다리면 풀리는지가 다르다) 거를 때의 질문은 "지금 못 사는 게 뭐지" 하나다.
   */
  const VIEW = {
    dropped: (i: (typeof all)[number]) => i.droppedPercent > 0,
    unbuyable: (i: (typeof all)[number]) => i.soldOut || i.unavailable,
  } as const;
  const view = filter === 'dropped' || filter === 'unbuyable' ? filter : null;
  const counts = {
    dropped: all.filter(VIEW.dropped).length,
    unbuyable: all.filter(VIEW.unbuyable).length,
  };
  const items = view === null ? all : all.filter(VIEW[view]);

  return (
    <div className="mx-auto w-full max-w-[900px] px-4 pb-24 md:px-10">
      <header className="flex flex-col gap-2 py-8">
        <nav aria-label={t('nav.breadcrumb')}>
          <Link href="/mypage" className="text-xs text-[var(--fg-muted)]">
            {t('nav.mypage')}
          </Link>
        </nav>
        <div className="flex items-baseline gap-3">
          <h1 className="text-xl font-semibold tracking-tight md:text-2xl">{t('my.wishlistHeading')}</h1>
          <p className="text-[13px] text-[var(--fg-muted)]">
            {t('catalog.count', { count: items.length })}
          </p>
        </div>
      </header>

      {/*
        **거를 것이 있을 때만 고를 거리가 된다.** 하나도 없는데 탭을 두면 눌러도 빈 목록이고,
        늘 서 있는 칸은 읽히지 않는다 — 탭이 셋으로 느는 것이 쓸모보다 큰지 묻다가 정한 규칙이다.
        주소를 손으로 적어 들어왔으면(지금 거르는 중이면) 돌아갈 길이 있어야 하므로 그때도 둔다.
      */}
      {(counts.dropped > 0 || counts.unbuyable > 0 || view !== null) && (
        <nav aria-label={t('my.wishlistFilter')} className="-mt-2 mb-2">
          <ul className="flex items-center gap-1">
            <li>
              <Link
                href="/mypage/wishlist"
                {...(view === null ? { 'aria-current': 'page' as const } : {})}
                className={tabClass(view === null)}
              >
                {t('my.wishlistAll')}
              </Link>
            </li>
            {(['dropped', 'unbuyable'] as const)
              // 지금 보고 있는 칸은 비어도 남긴다 — 사라지면 어디에 서 있는지 알 수 없다
              .filter((key) => counts[key] > 0 || view === key)
              .map((key) => (
                <li key={key}>
                  <Link
                    href={`/mypage/wishlist?filter=${key}`}
                    {...(view === key ? { 'aria-current': 'page' as const } : {})}
                    className={tabClass(view === key)}
                  >
                    {t(TAB_KEY[key], { count: counts[key] })}
                  </Link>
                </li>
              ))}
          </ul>
        </nav>
      )}

      {items.length === 0 && view !== null ? (
        <div className="flex flex-col items-center gap-3 py-24">
          <p className="text-[15px] font-medium">{t(EMPTY_KEY[view])}</p>
          <Link
            href="/mypage/wishlist"
            className="mt-2 inline-flex h-11 items-center rounded-sm border border-[var(--border-strong)] px-5 text-[13px] text-[var(--fg)] no-underline hover:bg-[var(--surface-2)]"
          >
            {t('my.wishlistAll')}
          </Link>
        </div>
      ) : items.length === 0 ? (
        <div className="flex flex-col items-center gap-3 py-24">
          <p className="text-[15px] font-medium">{t('my.wishlistEmpty')}</p>
          <p className="text-[13px] text-[var(--fg-muted)]">
            {t('my.wishlistEmptyHint')}
          </p>
          <Link
            href="/"
            className="mt-2 inline-flex h-11 items-center rounded-sm border border-[var(--border-strong)] px-5 text-[13px] text-[var(--fg)] no-underline hover:bg-[var(--surface-2)]"
          >
            {t('my.wishlistGo')}
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col">
          {items.map((item) => (
            <li key={item.productId} className="border-t border-[var(--border)] py-5 last:border-b">
              <article className="flex items-center gap-4">
                <AppLink
                  href={`/product/${item.slug}`}
                  className="flex min-w-0 flex-1 items-center gap-4 no-underline"
                >
                  {item.imageUrl ? (
                    <Image
                      src={item.imageUrl} alt={item.imageAlt ?? ''}
                      // 크기가 고정이라 sizes 를 주지 않는다 — 1x·2x 두 벌만 만들어진다
                      width={64} height={80}
                      className="h-20 w-16 shrink-0 rounded-xs bg-[var(--surface-2)] object-cover"
                    />
                  ) : (
                    <span aria-hidden="true" className="h-20 w-16 shrink-0 rounded-xs bg-ph-sand" />
                  )}

                  <div className="flex min-w-0 flex-col gap-0.5">
                    <span className="text-[11px] text-[var(--fg-muted)]">{item.brand}</span>
                    <span className="text-[14px] text-[var(--fg)]">{item.name}</span>
                    <span className="tnum text-[14px] font-semibold">{formatMoney(locale, item.price)}</span>
                    {/*
                      **찜은 "나중에 살 것" 이라는 표시다.** 그 나중이 올 때까지 값이 내린 줄
                      모르면 목록은 아무 일도 하지 않는다 — 알림은 한 번 가고 지나가지만, 이
                      줄은 들어올 때마다 보인다.

                      기준은 **찜할 때의 값**이다(알림의 기준은 알릴 때마다 움직여서, 그걸로
                      적으면 알림을 받고 들어온 사람에게 뱃지가 안 보인다).
                    */}
                    {item.droppedPercent > 0 && (
                      <span className="text-[11px] font-medium text-accent">
                        {t('my.wishlistDropped', { percent: item.droppedPercent })}
                      </span>
                    )}
                    <span className="text-[11px] text-[var(--fg-muted)]">
                      <time dateTime={item.addedAt.toISOString()}>
                        {dateFormat.format(item.addedAt)}
                      </time>{' '}
                      {t('my.wishlist')}
                    </span>
                  </div>
                </AppLink>

                <div className="flex shrink-0 flex-col items-end gap-2">
                  {/* 상태를 색이 아니라 글로 알린다 */}
                  {item.unavailable ? (
                    <span className="text-[11px] font-medium text-accent">{t('my.discontinued')}</span>
                  ) : item.soldOut ? (
                    <span className="text-[11px] font-medium text-[var(--fg-muted)]">{t('catalog.soldOut')}</span>
                  ) : null}
                  <WishlistButton
                    productId={item.productId}
                    productName={item.name}
                    initialWishlisted
                    loggedIn
                  />
                </div>
              </article>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
