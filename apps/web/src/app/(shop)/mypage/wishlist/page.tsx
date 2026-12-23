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
import { formatMoney } from '@shop/i18n';
import { getLocale } from '~/lib/i18n/server';

export async function generateMetadata(): Promise<Metadata> {
  return { title: (await getT())('my.wishlistHeading'), ...NO_INDEX };
}
export const dynamic = 'force-dynamic';

const dateFormat = new Intl.DateTimeFormat('ko-KR', { dateStyle: 'medium', timeZone: 'Asia/Seoul' });

export default async function WishlistPage() {
  const user = await getViewer();
  if (!user) redirect('/login?next=/mypage/wishlist');

  const [items, locale, t] = await Promise.all([getWishlist(user.id), getLocale(), getT()]);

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

      {items.length === 0 ? (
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
