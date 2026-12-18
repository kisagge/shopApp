import { Suspense } from 'react';
import { notFound, permanentRedirect } from 'next/navigation';
import { TrackedLink as Link } from '~/components/tracked-link';
import type { Metadata } from 'next';
import { Badge, Price } from '@shop/ui';
import {
  GRADE_REWARD_PERCENT, percentOf,
  productStructuredData, breadcrumbStructuredData,
  purchaseHeadroom,
} from '@shop/core';
import { formatDateTime, formatMoney, formatNumber } from '@shop/i18n';
import { getViewer } from '~/lib/viewer';
import { purchasedKey, purchasedQuantities } from '~/lib/catalog/purchase-limit';
import { absoluteUrl } from '~/lib/urls';
import { getSubscribedVariantIds } from '~/lib/restock/query';
import { getProductBySlug, getProductSlugMovedTo } from '~/lib/queries/catalog/products';
import { ProductOptions } from '~/components/product-options';
import { ProductGallery } from '~/components/product-gallery';
import { ProductReviews } from '~/components/product-reviews';
import { ReviewDigest } from '~/components/review-digest';
import { ProductInquiries } from '~/components/product-inquiries';
import { SectionSkeleton, StripSkeleton } from '~/components/section-skeleton';
import { WishlistButton } from '~/components/wishlist-button';
import { ShareButton } from '~/components/share-button';
import { RecordRecentView } from '~/components/record-recent-view';
import { ProductReport } from '~/components/product-report';
import { RecentlyViewed } from '~/components/recently-viewed';
import { Recommendations } from '~/components/recommendations';
import { getWishlistedIds } from '~/lib/wishlist/wishlist';
import { getEffectiveGrade } from '~/lib/grade/effective';
import { getLocale, getT } from '~/lib/i18n/server';
import { getShippingPolicy } from '~/lib/shipping-policy';
import { reviewListQuerySchema } from '@shop/contract';
import { CouponDownloads } from '~/components/coupon-downloads';
import { listDownloadableCoupons } from '~/lib/coupons/downloadable';

export const dynamic = 'force-dynamic';

interface Params {
  params: Promise<{ slug: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}

export async function generateMetadata({ params }: Pick<Params, 'params'>): Promise<Metadata> {
  const { slug } = await params;
  const product = await getProductBySlug(slug);
  if (!product) return { title: (await getT())('product.notFound') };
  const summary = product.description.slice(0, 120);
  const path = `/product/${slug}`;

  return {
    title: product.name,
    description: summary,
    // 같은 상품이 여러 주소로 잡히지 않게 정본을 알려 준다
    alternates: { canonical: path },
    openGraph: {
      type: 'website',
      url: path,
      title: `${product.brand} ${product.name}`,
      description: summary,
      // 링크를 붙였을 때 뜨는 그림. 없으면 글자만 나간다.
      ...(product.images[0] ? { images: [{ url: product.images[0].url, alt: product.images[0].alt }] } : {}),
    },
  };
}

export default async function ProductPage({ params, searchParams }: Params) {
  const { slug } = await params;
  /*
   * 정렬은 주소에 남긴다. 잘못된 값이 들어와도 화면이 죽지 않게 계약이
   * 기본값으로 되돌린다(catch).
   *
   * 주소에서는 `reviewSort` 라고 부른다 — 이 화면에 나중에 다른 정렬이
   * 생겨도 서로 부딪히지 않게 하려는 것이다. **계약이 읽는 이름은 `sort`
   * 이므로 여기서 옮겨 담는다.** 그대로 넘겼더니 계약이 값을 못 찾고
   * 기본값으로 되돌려서, 탭은 눌리는데 목록은 그대로였다.
   */
  const reviewSort = reviewListQuerySchema.parse({
    sort: (await searchParams)['reviewSort'],
  }).sort;
  /*
   * **상품과 세션은 서로를 기다릴 이유가 없다.** 예전에는 상품을 받고 나서야
   * 세션을 물어, 왕복 한 번이 그냥 더 붙었다.
   */
  const [movedTo, product, viewer, locale, t, shipping] = await Promise.all([
    // 옮겨진 주소인지는 캐시 없이 먼저 본다 — 이유는 getProductSlugMovedTo 주석에
    getProductSlugMovedTo(slug),
    getProductBySlug(slug),
    // 내가 쓴 리뷰인지 표시하려면 세션이 필요하다. 없어도 페이지는 그려진다.
    getViewer(),
    getLocale(),
    getT(),
    // 화면에 적는 배송 안내도 결제와 같은 정책을 읽어야 한다
    getShippingPolicy(),
  ]);
  /*
   * **없으면 곧바로 404 가 아니다.** slug 는 운영자가 고칠 수 있고, 고치는
   * 순간 그때까지 나간 링크가 전부 이 자리로 온다. 옛 주소면 새 주소로
   * 넘긴다 — 308 이라 검색엔진이 색인을 옮기고, 사람도 찾던 상품을 본다.
   *
   * **캐시에서 옛 상품이 나와도 넘긴다.** 이름을 바꾼 직후에는 캐시가 옛 상품을 들고 있을 수 있다.
   */
  if (movedTo) permanentRedirect(`/product/${movedTo}`);
  if (!product) notFound();

  /*
   * **첫 화면에 필요한 것만 기다린다.**
   *
   * 예전에는 리뷰·문의까지 여기서 함께 받았다. 그래서 상품 사진과 가격이
   * 준비된 뒤에도 **화면 아래쪽 조회가 끝날 때까지 아무 픽셀도 나가지
   * 않았다.** 아래쪽은 Suspense 로 내려보내고 여기서는 히어로만 챙긴다.
   */
  const [wishlisted, restockOn, coupons, grade, purchased] = await Promise.all([
    viewer ? getWishlistedIds(viewer.id, [product.id]) : Promise.resolve(new Set<string>()),
    // 품절 옵션에 이미 알림을 걸어 뒀는지. 옵션마다 물으면 옵션 수만큼 쿼리가 나간다.
    viewer
      ? getSubscribedVariantIds(viewer.id, product.variants.map((v) => v.id))
      : Promise.resolve(new Set<string>()),
    // 이 상품에 쓸 수 있는, 누구나 받는 쿠폰. 못 쓰는 쿠폰을 내밀면 받고 나서 헛걸음한다
    listDownloadableCoupons({ userId: viewer?.id ?? null, product: { id: product.id, brandId: product.brandId, categoryId: product.categoryId } }),
    // 적립률도 이 사람에게 달린 값이다 — 혼자 앞에 세워 두면 왕복이 한 번 더 직렬로 쌓인다
    viewer ? getEffectiveGrade(viewer.id) : Promise.resolve(null),
    /*
     * **이 사람이 이 상품을 얼마나 더 살 수 있는가.**
     *
     * 상세의 상품 읽기는 캐시를 지나므로 사람마다 다른 값을 거기 실을 수 없다 — 대신 **캐시
     * 밖**인 이 묶음에서 묻는다(찜·재입고 신청·쿠폰·등급이 이미 그렇게 온다). 한도가 없는
     * 상품은 묻지 않는다: 대부분이 그렇고, 그때는 이 왕복이 통째로 없다.
     */
    viewer && product.maxPerUser !== null
      ? purchasedQuantities([viewer.id], [product.id])
      : Promise.resolve(new Map<string, number>()),
  ]);

  /** 더 살 수 있는 수 — 한도가 없으면 null(무한) */
  const remaining =
    product.maxPerUser === null
      ? null
      : Math.max(
          0,
          purchaseHeadroom({
            maxPerUser: product.maxPerUser,
            purchased: viewer ? purchased.get(purchasedKey(viewer.id, product.id)) ?? 0 : 0,
          }),
        );
  /**
   * 여기 적는 적립률은 **실제로 붙을 적립률이어야 한다.**
   *
   * 예전에는 1% 라고 못 박혀 있었다. 등급이 올라 2% 를 받는 사람에게도
   * 1% 라고 적혀 있었다는 뜻이다 — 마이페이지에서 고쳤던 것과 같은 어긋남이,
   * 상품 화면에는 그대로 남아 있었다. 등급을 정하는 곳에서 같이 받아 온다.
   */
  const rewardPercent = grade?.rewardPercent ?? GRADE_REWARD_PERCENT.BASIC;

  /*
   * 검색엔진이 읽는 구조화 데이터.
   *
   * 화면이 이미 쓰는 값을 그대로 넘긴다 — 여기서 따로 계산하면 화면과
   * 어긋나고, 어긋난 구조화 데이터는 리치 결과가 통째로 빠지는 이유가 된다.
   */
  const url = absoluteUrl(`/product/${slug}`);
  const jsonLd = [
    productStructuredData({
      url,
      name: product.name,
      description: product.description,
      brand: product.brand,
      images: product.images.map((image) => image.url),
      price: product.price,
      soldOut: product.soldOut,
      rating: product.rating,
      reviewCount: product.reviewCount,
    }),
    breadcrumbStructuredData([
      { name: t('nav.home'), url: absoluteUrl('/') },
      { name: product.categoryName, url: absoluteUrl(`/category/${product.categorySlug}`) },
      { name: product.name, url },
    ]),
  ];

  return (
    <div className="mx-auto w-full max-w-[1280px] px-4 pb-24 md:px-10">
      {/*
        JSON.stringify 의 결과를 그대로 넣는다. 상품명·설명은 운영자가
        입력하는 값이라 </script> 가 들어올 수 있는데, `<` 를 이스케이프하면
        그 자리에서 스크립트가 끊기는 일을 막는다.
      */}
      <script
        type="application/ld+json"
        dangerouslySetInnerHTML={{
          __html: JSON.stringify(jsonLd).replace(/</g, '\\u003c'),
        }}
      />

      <nav aria-label={t('nav.breadcrumb')} className="py-5">
        <ol className="flex items-center gap-2">
          <li>
            <Link href="/" className="text-xs text-[var(--fg-muted)]">
              {t('nav.home')}
            </Link>
          </li>
          <li aria-hidden="true" className="text-[11px] text-n-300">/</li>
          <li>
            <Link href={`/category/${product.categorySlug}`} className="text-xs text-[var(--fg-muted)]">
              {product.categoryName}
            </Link>
          </li>
          <li aria-hidden="true" className="text-[11px] text-n-300">/</li>
          <li><span aria-current="page" className="text-xs font-medium text-[var(--fg-secondary)]">{product.name}</span></li>
        </ol>
      </nav>

      <div className="grid grid-cols-[minmax(0,1fr)] gap-8 lg:grid-cols-[minmax(0,1fr)_452px] lg:gap-10">
        <ProductGallery images={product.images} name={product.name} />

        <div className="flex flex-col gap-5">
          <div className="flex flex-col gap-2.5">
            {/*
              브랜드 이름이 카테고리로 가고 있었다 — 이름은 브랜드인데 데려가는
              곳은 갈래라, 누른 사람이 기대한 것과 다른 화면이 나왔다.
              brandSlug 는 조회가 진작 실어 보내고 있었고 아무도 쓰지 않았다.
            */}
            <Link href={`/brand/${product.brandSlug}`} className="text-[11px] font-medium tracking-[0.1em] text-[var(--fg-secondary)]">
              {product.brand}
            </Link>
            <div className="flex items-start justify-between gap-4">
              <h1 className="text-xl leading-snug font-semibold tracking-tight md:text-[26px]">{product.name}</h1>
              {/* 찜은 계정에 남기는 것, 공유는 밖으로 내보내는 것 — 나란히 둔다 */}
              <span className="flex shrink-0 items-start gap-1.5">
                <ShareButton productId={product.id} productName={product.name} size="md" />
                <WishlistButton
                  productId={product.id}
                  productName={product.name}
                  initialWishlisted={wishlisted.has(product.id)}
                  loggedIn={viewer !== null}
                  size="md"
                />
              </span>
            </div>
            {product.rating !== undefined && (
              <p className="flex items-center gap-1.5 text-[13px] text-[var(--fg-secondary)]">
                <span aria-hidden="true" className="text-warning-graphic">★</span>
                <span className="tnum font-semibold text-[var(--fg)]">{product.rating.toFixed(1)}</span>
                <span aria-hidden="true" className="text-n-300">·</span>
                <span>{t('product.reviewCount', { count: product.reviewCount })}</span>
              </p>
            )}
            {product.soldOut && (
              <Badge tone="danger" className="w-fit">
                {t('product.allSoldOut')}
              </Badge>
            )}
          </div>

          <div className="flex flex-col gap-2 border-b border-[var(--border)] pb-5">
            <Price
              amount={product.price}
              listPrice={product.discountPercent > 0 ? product.listPrice : undefined}
              discountPercent={product.discountPercent > 0 ? product.discountPercent : undefined}
              size="lg"
              locale={locale}
            />
            {/*
              **예약 할인은 끝나는 시각을 말한다.**

              남은 시간을 세는 시계는 두지 않았다 — 손님 시계가 틀리면 "3시간 남음" 이 거짓이 되고,
              1초마다 다시 그리는 조각이 상세에 하나 더 붙는다. 서버가 정한 **그 시각**을 보여 주는
              편이 정확하고, 읽어 주는 기계에도 더 낫다(움직이는 숫자는 계속 다시 읽힌다).

              "전까지" 는 규칙을 사람 말로 옮긴 것이다 — 구간이 `[시작, 끝)` 이라 그 시각부터 정가다.
            */}
            {product.saleEndsAt !== null && (
              <p className="text-[13px] font-medium text-[var(--danger)]">
                {t('product.saleUntil', { when: formatDateTime(locale, product.saleEndsAt) })}
              </p>
            )}
            {/*
              **한도는 담기 전에 알려 준다.** 장바구니에서야 "수량을 줄였습니다" 를 보면, 손님은
              이미 고르고 누른 뒤다. 둘 다 적혀 있으면 둘 다 말한다 — "1인 4개 한정" 과 "1회 2개
              까지" 는 다른 제약이고, 하나만 보여 주면 나머지에서 또 걸린다.

              **사람마다 다른 값(남은 몫)은 여기 없다.** 이 화면은 캐시를 지나므로 그 수를 실으면
              남의 몫을 보여 주게 된다 — 내 몫 이야기는 장바구니가 한다.
            */}
            {(product.maxPerUser !== null || product.maxPerOrder !== null) && (
              <p className="text-[13px] text-[var(--fg-secondary)]">
                {[
                  product.maxPerUser !== null
                    ? t('product.limitPerUser', { count: product.maxPerUser })
                    : null,
                  product.maxPerOrder !== null
                    ? t('product.limitPerOrder', { count: product.maxPerOrder })
                    : null,
                ]
                  .filter((line) => line !== null)
                  .join(' · ')}
              </p>
            )}
          </div>

          <dl className="flex flex-col gap-3">
            <div className="flex gap-3.5">
              <dt className="w-14 shrink-0 text-[13px] text-[var(--fg-muted)]">
                {t('product.rewardLabel')}
              </dt>
              <dd className="tnum text-[13px]">
                {t('product.rewardValue', {
                  points: formatNumber(locale, percentOf(product.price, rewardPercent)),
                  percent: rewardPercent,
                })}
              </dd>
            </div>
            <div className="flex gap-3.5">
              <dt className="w-14 shrink-0 text-[13px] text-[var(--fg-muted)]">
                {t('product.shippingLabel')}
              </dt>
              <dd className="text-[13px] leading-relaxed">
                {t('product.shippingValue', {
                  threshold: formatMoney(locale, shipping.freeThreshold ?? 0),
                  surcharge: formatMoney(locale, shipping.remoteSurcharge),
                })}
              </dd>
            </div>
          </dl>

          {coupons.length > 0 && (
            <section aria-labelledby="product-coupons" className="flex flex-col gap-2">
              <h2 id="product-coupons" className="text-[13px] font-semibold">{t('coupon.productHeading')}</h2>
              <CouponDownloads
                coupons={coupons.map((c) => ({ ...c, endsAt: c.endsAt.toISOString() }))}
                loggedIn={viewer !== null}
                returnTo={`/product/${product.slug}`}
                headingId="product-coupons"
              />
            </section>
          )}

          <ProductOptions
            product={product}
            loggedIn={viewer !== null}
            restockOn={[...restockOn]}
            remaining={remaining}
          />

          {/* 이 상품을 봤다고 기기에 적는다. 화면에는 나오지 않는다. */}
          <RecordRecentView slug={product.slug} />
        </div>
      </div>

      <section aria-labelledby="desc-title" className="pt-16">
        <h2 id="desc-title" className="border-b border-[var(--border)] pb-3 text-[15px] font-semibold">
          {t('product.info')}
        </h2>
        <p className="max-w-[620px] pt-6 text-[15px] leading-loose text-[var(--fg-secondary)]">
          {product.description}
        </p>

        {/*
          **신고는 로그인한 사람에게만 보인다.** 창구가 로그인을 요구하므로 비로그인에게
          보여 주면 눌렀을 때 401 만 돌아온다 — 할 수 없는 일을 권하는 셈이다. 자리는
          설명 끝이다: 찾는 사람은 찾고, 찾지 않는 사람의 눈에는 걸리지 않는다.
        */}
        {viewer !== null && (
          <div className="pt-8">
            <ProductReport productId={product.id} productName={product.name} />
          </div>
        )}
      </section>

      {/*
        여기부터는 **먼저 그리고 나중에 채운다.**
        리뷰와 문의는 첫 화면 밖에 있는데, 예전에는 이것들이 끝나야 상품
        사진 한 장도 나가지 않았다. 각각 따로 감싸는 이유는 하나로 묶으면
        느린 쪽이 빠른 쪽을 붙잡기 때문이다.
      */}
      <div className="pt-16">
        {/* AI 리뷰 요약. 없으면 아무것도 그리지 않으니 자리 표시도 두지 않는다 */}
        <Suspense fallback={null}>
          <ReviewDigest productId={product.id} />
        </Suspense>
        <Suspense fallback={<SectionSkeleton height="420px" label={t('review.heading')} />}>
          <ProductReviews
            productId={product.id}
            slug={slug}
            viewerId={viewer?.id}
            loggedIn={viewer !== null}
            sort={reviewSort}
          />
        </Suspense>
        <Suspense fallback={<SectionSkeleton height="280px" label={t('product.inquiries')} />}>
          <ProductInquiries productId={product.id} viewer={viewer} />
        </Suspense>
      </div>

      {/*
        추천을 최근 본 상품보다 앞에 둔다. 최근 본 것은 이미 아는 상품이고,
        추천은 모르던 것을 보여 준다 — 뒤에 둘 이유가 없다.
      */}
      <Suspense fallback={<StripSkeleton height="360px" />}>
        <Recommendations productId={product.id} categorySlug={product.categorySlug} />
      </Suspense>

      {/* 지금 보고 있는 상품은 빼고 보여 준다 */}
      <RecentlyViewed excludeSlug={product.slug} />
    </div>
  );
}
