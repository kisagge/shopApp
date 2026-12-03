'use client';

import { useState } from 'react';
import Link from 'next/link';
import { formatDate, formatMoney } from '@shop/i18n';
import type { AssistantCard, SuggestAction } from '~/lib/assistant/cards';
import type { ProductHit } from '~/lib/assistant/port';
import { failureMessage } from '~/lib/client/failure-message';
import { useLocale, useT } from '~/lib/i18n/client';
import { useCartStore } from '~/stores/cart';

/**
 * 도우미 카드. 서버가 도구 결과로 만든 것만 온다.
 *
 * 제안 카드의 단추는 **기존 화면이 쓰던 길**을 부른다 — 담기는 장바구니 스토어(원본이 브라우저에
 * 있다), 찜·쿠폰·재입고는 기존 창구. 모델은 결과를 모른다.
 */
export function AssistantCardView({ card }: { card: AssistantCard }) {
  switch (card.kind) {
    case 'products':
      return (
        <ul className="grid gap-2">
          {card.items.map((p) => <li key={p.productId}><ProductCard product={p} /></li>)}
        </ul>
      );
    case 'product':
      return <ProductCard product={card.product} />;
    case 'quote':
      return <QuoteCard quote={card.quote} />;
    case 'coupons':
      return <CouponList items={card.items} />;
    case 'order':
      return <OrderCard order={card.order} />;
    case 'suggestion':
      return <SuggestionCard action={card.action} reason={card.reason} />;
  }
}

const box = 'rounded-[var(--radius-md)] border border-[var(--border)] bg-[var(--bg)] p-3 text-[13px]';

function ProductCard({ product }: { product: ProductHit }) {
  const t = useT();
  const locale = useLocale();
  return (
    <article className={box}>
      <h3 className="text-[13px] font-medium">
        <Link href={`/product/${product.slug}`}>
          <span className="block text-[11px] text-[var(--fg-secondary)]">{product.brand}</span>
          {product.name}
        </Link>
      </h3>
      <p className="mt-1 flex items-baseline gap-2">
        <span className="font-medium">{formatMoney(locale, product.price)}</span>
        {product.listPrice > product.price && (
          <del className="text-[11px] text-[var(--fg-muted)]">{formatMoney(locale, product.listPrice)}</del>
        )}
        {product.soldOut && <span className="text-[11px] text-accent">{t('assistant.card.soldOut')}</span>}
      </p>
    </article>
  );
}

function QuoteCard({ quote }: { quote: Extract<AssistantCard, { kind: 'quote' }>['quote'] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <article className={box}>
      <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1">
        {quote.couponDiscount > 0 && (
          <>
            <dt>{t('assistant.card.coupon')}</dt>
            <dd className="text-right">−{formatMoney(locale, quote.couponDiscount)}</dd>
          </>
        )}
        <dt>{t('assistant.card.shipping')}</dt>
        <dd className="text-right">{formatMoney(locale, quote.shippingFee)}</dd>
        <dt className="font-medium">{t('assistant.card.payable')}</dt>
        <dd className="text-right font-medium">{formatMoney(locale, quote.payable)}</dd>
      </dl>
    </article>
  );
}

function CouponList({ items }: { items: Extract<AssistantCard, { kind: 'coupons' }>['items'] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <ul className="grid gap-2">
      {items.map((c) => (
        <li key={c.couponId}>
          <article className={box}>
            <h3 className="font-medium">{c.name}</h3>
            <p>{c.discountText}</p>
            {c.minimumOrder > 0 && (
              <p className="text-[11px] text-[var(--fg-secondary)]">
                {t('assistant.card.minimum', { amount: formatMoney(locale, c.minimumOrder) })}
              </p>
            )}
          </article>
        </li>
      ))}
    </ul>
  );
}

function OrderCard({ order }: { order: Extract<AssistantCard, { kind: 'order' }>['order'] }) {
  const t = useT();
  const locale = useLocale();
  return (
    <article className={box}>
      <h3 className="font-medium">{t('assistant.card.order', { orderNo: order.orderNo })}</h3>
      <p className="text-[11px] text-[var(--fg-secondary)]">{formatDate(locale, order.placedAt)}</p>
      <p className="mt-1">{formatMoney(locale, order.payable)}</p>
      {order.trackingUrl && (
        <p className="mt-1">
          <a href={order.trackingUrl} target="_blank" rel="noopener noreferrer">
            {t('assistant.card.tracking')} <span className="text-[11px]">{t('assistant.card.newWindow')}</span>
          </a>
        </p>
      )}
    </article>
  );
}

const button = 'mt-2 h-9 rounded-sm border border-[var(--border-strong)] px-3 text-[12px] disabled:opacity-50';

function SuggestionCard({ action, reason }: { action: SuggestAction; reason: string }) {
  const t = useT();
  const add = useCartStore((s) => s.add);
  const [done, setDone] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function call(url: string, method: 'PUT' | 'POST') {
    setPending(true);
    setError(null);
    try {
      const res = await fetch(url, { method });
      if (!res.ok) {
        setError(await failureMessage(res, t('assistant.suggest.failed')));
        return;
      }
      setDone(true);
    } catch {
      setError(t('assistant.suggest.failed'));
    } finally {
      setPending(false);
    }
  }

  let control: React.ReactNode;
  switch (action.action) {
    case 'add_to_cart':
      control = action.variantId === null || action.optionLabel === null
        ? <Link href={`/product/${action.product.slug}`}>{t('assistant.suggest.chooseOption')}</Link>
        : (
          <button
            type="button"
            className={button}
            disabled={done}
            onClick={() => {
              add({
                variantId: action.variantId!,
                productId: action.product.productId,
                productName: action.product.name,
                brand: action.product.brand,
                optionLabel: action.optionLabel!,
                listPrice: action.product.listPrice,
                salePrice: action.product.price,
              });
              setDone(true);
            }}
          >
            {t('assistant.suggest.addToCart')}
          </button>
        );
      break;
    case 'wishlist':
      control = (
        <button type="button" className={button} disabled={done || pending} onClick={() => void call(`/api/wishlist/${action.product.productId}`, 'PUT')}>
          {t('assistant.suggest.wishlist')}
        </button>
      );
      break;
    case 'claim_coupon':
      control = (
        <button type="button" className={button} disabled={done || pending} onClick={() => void call(`/api/coupons/${action.coupon.couponId}/download`, 'POST')}>
          {t('assistant.suggest.claimCoupon')}
        </button>
      );
      break;
    case 'restock':
      control = (
        <button type="button" className={button} disabled={done || pending} onClick={() => void call(`/api/restock/${action.variantId}`, 'PUT')}>
          {t('assistant.suggest.restock')}
        </button>
      );
      break;
  }

  return (
    <article className={box}>
      <p>{reason}</p>
      {control}
      {error && <p role="alert" className="mt-1 text-[12px] text-accent">{error}</p>}
    </article>
  );
}
