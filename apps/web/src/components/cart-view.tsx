'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { TrackedLink as Link } from '~/components/tracked-link';
import Image from 'next/image';
import { Badge, Button, Price } from '@shop/ui';
import { won, isBlurDataUrl, MAX_CART_LINES } from '@shop/core';
import type { CartQuoteLine } from '@shop/contract';
import { formatMoney, formatNumber } from '@shop/i18n';
import { track } from '~/lib/analytics/client';
import { useCartQuote } from '~/lib/use-cart-quote';
import { useRemovalFocus } from '~/lib/a11y/use-removal-focus';
import { useCartStore, type CartItem } from '~/stores/cart';
import { useSavedStock } from '~/lib/use-saved-stock';
import { useRouter } from 'next/navigation';
// 502 가 HTML 을 주면 json() 이 던진다 — 서버가 답했는데 "네트워크 오류" 로 보이지 않게
import { failureMessage } from '~/lib/client/failure-message';
import { useLocale, useT } from '~/lib/i18n/client';
import { CART_ISSUE_KEY } from '~/lib/i18n/cart-issue';
import { CartOptionChange } from '~/components/cart-option-change';

export function CartView() {
  const t = useT();
  const locale = useLocale();
  const items = useCartStore((s) => s.items);
  const { toggleSelected, setAllSelected, removeSelected, remove, increment, decrement, setSaved } =
    useCartStore.getState();
  const router = useRouter();

  /**
   * 파생값은 셀렉터가 아니라 여기서 만든다.
   *
   * useCartStore((s) => s.items.filter(...)) 처럼 쓰면 셀렉터가 렌더마다 **새 배열**을
   * 돌려주고, 스토어는 스냅샷이 계속 바뀐다고 판단해 무한 렌더에 빠진다.
   * (React 가 "getServerSnapshot should be cached" 로 경고하는 그 상황이다.)
   * 스토어에서는 참조가 안정된 items 만 구독하고 나머지는 useMemo 로 만든다.
   */
  /*
   * **보관함은 금액에 섞이지 않는다.** "나중에 사기" 는 지우기와 담아 두기 사이가 없어서 생긴
   * 자리다 — 지금 안 살 물건을 지우거나, 금액에 섞인 채 두거나 뿐이었다. 그래서 견적에 넣는
   * 줄과 눈에만 보이는 줄을 여기서 가른다.
   */
  const active = useMemo(() => items.filter((i) => i.saved !== true), [items]);
  const saved = useMemo(() => items.filter((i) => i.saved === true), [items]);

  /*
   * **보관함 줄도 살 수 있는지 말해야 한다.** 금액에 안 들어가서 견적을 타지 않으니 재고를 따로
   * 묻는다 — 품절 알림을 받고 들어온 사람이 보는 첫 화면이 여기인데, 아무 말도 없으면 알림과
   * 화면이 어긋난다.
   */
  const savedIds = useMemo(() => saved.map((i) => i.variantId), [saved]);
  const savedStock = useSavedStock(savedIds);
  const savedIssue = useMemo(
    () => new Map((savedStock.data?.variants ?? []).map((v) => [v.variantId, v.issue])),
    [savedStock.data],
  );
  const selected = useMemo(() => active.filter((i) => i.selected), [active]);
  const allSelected = active.length > 0 && selected.length === active.length;

  const quote = useCartQuote({ items: selected });

  useEffect(() => {
    track('view_cart', { itemCount: items.length });
    // 장바구니 진입은 한 번만 기록한다. 수량을 바꿀 때마다 찍으면 노이즈다.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const byVariant = useMemo(() => {
    const map = new Map<string, CartQuoteLine>();
    for (const l of quote.data?.lines ?? []) map.set(l.variantId, l);
    return map;
  }, [quote.data]);

  /*
   * 줄을 지우면 그 줄의 ✕ 버튼도 함께 사라진다. 챙기지 않으면 초점이 body 로
   * 떨어져, 세 줄을 지우려면 탭으로 문서 맨 앞부터 세 번 내려와야 한다.
   */
  const { listRef, emptyRef, rememberRemoval } = useRemovalFocus(items.length);
  // 옵션을 바꾼 결과. 바꾼 줄은 새로 그려지므로 알림은 줄 바깥에 둔다
  const [announcement, setAnnouncement] = useState('');

  /*
   * **보관함에서 찜으로.** 담을 자리는 쉰 줄뿐이고 보관함도 그 수를 쓴다 — "쌓아 두면 담을
   * 자리가 준다" 고 말해 놓고 **옮길 데가 없으면** 손님이 할 수 있는 일은 지우는 것뿐이다.
   *
   * 둘은 다른 목록이다. 보관함은 **고른 옵션**을 든 채 "곧 살 것" 이고, 찜은 상품 단위로 "언젠가"
   * 다 — 그래서 옮기면 옵션은 버려진다. 대신 자리를 돌려받고 값이 내리면 알림이 온다.
   *
   * **비회원은 로그인으로 보낸다.** 찜은 계정에 매이는 기능이라 그것이 자연스러운 다음 걸음이다
   * (상품 화면의 찜 단추와 같은 판단). 막아 두면 왜 안 되는지 알 수 없다.
   */
  /*
   * **보내는 중인지는 ref 로 쥔다.** state 로 두면 빠른 두 번 누름이 다시 그리기 전에 둘 다 옛
   * 값을 읽어 둘 다 나간다 — 찜은 몇 번을 넣어도 같지만(upsert), 두 번째 답이 오기 전에 줄을
   * 지우면 무엇을 지웠는지 꼬인다.
   */
  const sendingRef = useRef(false);
  const [moveError, setMoveError] = useState<string | null>(null);

  async function moveToWishlist(item: CartItem) {
    if (sendingRef.current) return;
    sendingRef.current = true;
    setMoveError(null);
    try {
      const response = await fetch(`/api/wishlist/${item.productId}`, { method: 'PUT' });
      if (response.status === 401) {
        router.push(`/login?next=${encodeURIComponent('/cart')}`);
        return;
      }
      if (!response.ok) {
        // 찜도 상한이 있다(200). 그 말을 그대로 옮긴다 — 자리가 없다는 것은 손님이 알아야 한다
        setMoveError(await failureMessage(response, t('common.failed')));
        return;
      }
      // 서버가 받은 뒤에 지운다. 먼저 지우면 실패한 날 양쪽 목록에서 다 사라진다
      remove(item.variantId);
      setAnnouncement(t('cart.movedToWishlist', { name: item.productName }));
    } catch {
      setMoveError(t('common.networkError'));
    } finally {
      sendingRef.current = false;
    }
  }

  if (items.length === 0) return <EmptyCart headingRef={emptyRef} />;

  const buyableCount = (quote.data?.lines ?? []).filter((l) => l.quantity > 0).length;

  return (
    <div className="pb-32">
      <div className="flex items-center justify-between border-b border-[var(--border)] px-4 py-3.5 md:px-0">
        <button
          type="button"
          role="checkbox"
          aria-checked={allSelected}
          onClick={() => setAllSelected(!allSelected)}
          className="flex min-h-11 items-center gap-2.5"
        >
          <Check on={allSelected} />
          <span className="text-[13px]">
            {t('cart.selectAll')}{' '}
            <span className="tnum">
              ({selected.length}/{items.length})
            </span>
          </span>
        </button>
        <button
          type="button"
          onClick={() => removeSelected()}
          className="py-1.5 text-xs text-[var(--fg-muted)]"
        >
          {t('cart.deleteSelected')}
        </button>
      </div>

      <p role="status" className="sr-only">{announcement}</p>

      {/*
        **자리가 없다는 것은 여기서 말해야 한다.** 상품 화면은 "못 담았다" 고 알려 주지만, 왜
        그런지는 이 목록을 봐야 안다 — 보관함에 쌓아 둔 줄도 같은 수를 쓴다(그 목록이 바로 아래
        있다). 누르고 나서가 아니라 **들어왔을 때 서 있는 상태**라 alert 가 아니라 status 다.
      */}
      {items.length >= MAX_CART_LINES && (
        <p
          role="status"
          className="mx-4 mt-3 rounded-sm bg-[var(--surface-2)] px-3 py-2 text-[12px] text-[var(--fg-secondary)] md:mx-0"
        >
          {t('cart.full', { max: MAX_CART_LINES })}
        </p>
      )}

      <ul ref={listRef as React.RefObject<HTMLUListElement>} className="flex flex-col">
        {active.map((item, index) => (
          <li key={item.variantId} className="border-b border-[var(--border)] px-4 py-5 md:px-0">
            <CartRow
              item={item}
              line={byVariant.get(item.variantId)}
              loading={quote.isPending && item.selected}
              onToggle={() => toggleSelected(item.variantId)}
              onSave={() => setSaved(item.variantId, true)}
              onRemove={() => {
                // 어느 자리였는지 먼저 기억한다. 지운 뒤에는 알 방법이 없다.
                rememberRemoval(index);
                remove(item.variantId);
                track('remove_from_cart', {
                  productId: item.productId,
                  variantId: item.variantId,
                  quantity: item.quantity,
                });
              }}
              onIncrement={() => increment(item.variantId)}
              onDecrement={() => decrement(item.variantId)}
              onOptionChanged={setAnnouncement}
            />
          </li>
        ))}
      </ul>

      {/*
        **나중에 살 것.** 금액에도 주문에도 들어가지 않는다 — 눈에만 둔다. 비면 아예 그리지
        않는다: 빈 칸은 "여기 뭔가 있어야 하나" 를 묻게 만든다.
      */}
      {saved.length > 0 && (
        <section aria-labelledby="cart-saved" className="mt-10 border-t border-[var(--border)] pt-6">
          <h2 id="cart-saved" className="px-4 text-[13px] font-semibold md:px-0">
            {t('cart.savedHeading')}{' '}
            <span className="tnum font-normal text-[var(--fg-muted)]">
              {t('cart.savedCount', { count: saved.length })}
            </span>
          </h2>
          {/*
            **"나중에" 목록이 둘인데 어느 쪽에 둘지 말해 준 적이 없었다.** 여기 한 줄이 그 답이다 —
            금액에서 빠진다는 것(눈에만 둔다)과, 자리를 담은 줄과 나눠 쓴다는 것. 옆의 "찜으로"
            단추가 왜 거기 있는지도 이 줄이 말한다.

            경고가 아니라 이 목록이 무엇인지에 대한 설명이라 늘 둔다 — 가득 찼을 때만 뜨는 말은
            위에 따로 있다.
          */}
          <p className="px-4 pt-1 text-[11px] text-[var(--fg-muted)] md:px-0">
            {t('cart.savedHint')}
          </p>

          {/* 옮기지 못한 까닭은 그 목록 옆에 둔다 — 찜도 상한이 있다 */}
          {moveError !== null && (
            <p role="alert" className="px-4 pt-2 text-[12px] text-accent md:px-0">{moveError}</p>
          )}

          <ul className="flex flex-col">
            {saved.map((item) => (
              <li
                key={item.variantId}
                className="flex items-center gap-3 border-b border-[var(--border)] px-4 py-4 last:border-0 md:px-0"
              >
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="truncate text-[13px]">{item.productName}</span>
                  <span className="text-[11px] text-[var(--fg-muted)]">{item.optionLabel}</span>
                  <span className="tnum text-[13px] font-semibold">
                    {formatMoney(locale, item.salePrice * item.quantity)}
                  </span>
                  {/* 담긴 줄과 **같은 표**로 말한다 — 같은 줄이 옮기기 전후로 다른 말을 하면 안 된다 */}
                  {savedIssue.get(item.variantId) != null && (
                    <>
                      <p role="status" className="w-fit pt-0.5">
                        <Badge tone="danger">{t(CART_ISSUE_KEY[savedIssue.get(item.variantId)!])}</Badge>
                      </p>
                      {/*
                        **여기서 고칠 수 있어야 한다.** 품절인 줄을 되돌리면 담긴 목록에서 또
                        막힌다 — 되돌렸다가 바꾸고 다시 보관하는 세 걸음이 된다. 담긴 줄과 같은
                        조각을 쓰고, 바꿔도 **보관함에 남는다**(규칙은 core 의 swapLineVariant).
                      */}
                      <CartOptionChange item={item} prominent onChanged={setAnnouncement} />
                    </>
                  )}
                </div>

                {/*
                  **수도 여기서 고친다.** 둘 살 것을 하나로 줄이려고 되돌렸다 고치고 다시
                  보관하지 않는다 — 옵션 바꾸기와 같은 자리다. 금액에는 여전히 안 들어가고,
                  위의 값이 그 수로 다시 적힌다.
                */}
                <QuantityStepper
                  count={item.quantity}
                  onIncrement={() => increment(item.variantId)}
                  onDecrement={() => decrement(item.variantId)}
                />

                <button
                  type="button"
                  onClick={() => setSaved(item.variantId, false)}
                  className="h-8 shrink-0 rounded-sm border border-[var(--border-strong)] px-3 text-[12px]"
                >
                  {t('cart.moveToCart')}
                </button>
                <button
                  type="button"
                  onClick={() => void moveToWishlist(item)}
                  className="h-8 shrink-0 rounded-sm border border-[var(--border)] px-3 text-[12px] text-[var(--fg-secondary)]"
                >
                  {t('cart.moveToWishlist')}
                </button>
                <button
                  type="button"
                  aria-label={t('cart.removeItem', { name: item.productName })}
                  onClick={() => remove(item.variantId)}
                  className="flex h-7 w-7 shrink-0 items-center justify-center text-[var(--fg-muted)]"
                >
                  ✕
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}

      <Summary quote={quote} selectedCount={selected.length} />

      <div className="safe-b fixed inset-x-0 bottom-0 border-t border-[var(--border)] bg-[var(--bg)] px-4 pt-2.5 pb-5 md:static md:mt-8 md:border-0 md:px-0 md:pb-0">
        <div className="mx-auto max-w-[720px]">
          <Button
            block
            aria-disabled={buyableCount === 0}
            onClick={() => {
              if (buyableCount === 0) return;
              track('begin_checkout', { itemCount: buyableCount });
              // 대입이 아니라 호출로 옮긴다 — 동작은 같고, 바깥 값을 고치지
              // 말라는 규칙에 걸리지 않는다
              window.location.assign('/checkout');
            }}
          >
            {buyableCount === 0
              ? t('cart.nothingBuyable')
              : t('cart.checkoutCount', { count: buyableCount })}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Check({ on }: { on: boolean }) {
  return (
    <span
      aria-hidden="true"
      className={[
        'flex h-5 w-5 shrink-0 items-center justify-center rounded-xs text-[11px] font-semibold',
        on ? 'bg-[var(--brand)] text-[var(--bg)]' : 'border border-[var(--border-strong)]',
      ].join(' ')}
    >
      {on ? '✓' : ''}
    </span>
  );
}

/**
 * 수를 고치는 칸.
 *
 * **담긴 줄과 보관함 줄이 같은 것을 쓴다.** 보관함에는 이 칸이 없어서, 둘 살 것을 하나로
 * 고치려면 되돌렸다 고치고 다시 보관하는 세 걸음이었다 — 옵션 바꾸기와 같은 자리다.
 * 두 벌로 두면 한쪽만 고쳐지고, 그 어긋남은 "여기서는 왜 안 되지" 로 나타난다.
 */
function QuantityStepper({
  count, onIncrement, onDecrement,
}: {
  count: number;
  onIncrement: () => void;
  onDecrement: () => void;
}) {
  const t = useT();
  return (
    <div className="flex items-center rounded-sm border border-[var(--border)]">
      <button
        type="button" aria-label={t('cart.decrease')} onClick={onDecrement}
        className="flex h-8 w-8 items-center justify-center text-[var(--fg-secondary)]"
      >
        −
      </button>
      <span
        aria-label={t('cart.quantityOf', { count })}
        className="tnum w-7 text-center text-[13px] font-semibold"
      >
        {count}
      </span>
      <button
        type="button" aria-label={t('cart.increase')} onClick={onIncrement}
        className="flex h-8 w-8 items-center justify-center"
      >
        ＋
      </button>
    </div>
  );
}

function CartRow({
  item, line, loading, onToggle, onRemove, onSave, onIncrement, onDecrement, onOptionChanged,
}: {
  item: CartItem;
  line: CartQuoteLine | undefined;
  loading: boolean;
  onToggle: () => void;
  onRemove: () => void;
  onSave: () => void;
  onIncrement: () => void;
  onDecrement: () => void;
  onOptionChanged: (message: string) => void;
}) {
  const t = useT();
  const locale = useLocale();
  const unavailable = line !== undefined && line.quantity === 0;

  return (
    <article className="flex gap-3">
      <button
        type="button"
        role="checkbox"
        aria-checked={item.selected}
        aria-label={t('cart.selectItem', { name: item.productName })}
        onClick={onToggle}
        className="mt-0.5 shrink-0"
      >
        <Check on={item.selected} />
      </button>

      {/*
        담은 것이 무엇인지 눈으로 확인할 수 있어야 한다. 옵션이 비슷한 상품을 여럿 담으면 사진
        말고는 구별할 방법이 없다.

        **사진은 견적이 먼저, 없으면 담을 때 적어 둔 것.** 예전에는 견적만 봐서, 견적이 오기
        전까지 "IMG" 라고 적힌 칸이 먼저 떴다. 담을 때 본 사진과 흐린 미리보기를 스토어가 들고
        있으니 열자마자 흐린 사진이 뜨고 선명해진다.

        그래도 모르면: 견적을 기다리는 중이면 글자 없는 빈 자리, 사진이 정말 없는 상품이면 톤
        블록이다. 둘 다 "IMG" 같은 글자는 넣지 않는다 — 읽는 사람에게 뜻이 없다.
      */}
      {(() => {
        const imageUrl = line?.imageUrl ?? item.imageUrl ?? null;
        const blur = line ? line.blurDataUrl : (item.blurDataUrl ?? null);
        const label = line?.imageAlt ?? t('cart.itemImage', { name: item.productName });
        if (imageUrl) {
          return (
            <div className="relative h-[95px] w-[76px] shrink-0 overflow-hidden rounded-sm bg-[var(--surface-2)]">
              <Image
                src={imageUrl}
                alt={label}
                fill
                // 크기가 고정이라 기기 크기 목록 전체로 후보를 만들 이유가 없다
                sizes="76px"
                {...(isBlurDataUrl(blur) ? { placeholder: 'blur' as const, blurDataURL: blur } : {})}
                className="object-cover"
              />
            </div>
          );
        }
        return (
          <div
            role="img"
            aria-label={label}
            {...(loading && !line ? { 'aria-busy': true } : {})}
            className={`h-[95px] w-[76px] shrink-0 rounded-sm ${
              loading && !line ? 'bg-[var(--surface-2)] motion-safe:animate-pulse' : 'bg-ph-sand'
            }`}
          />
        );
      })()}

      <div className="flex flex-1 flex-col gap-1.5">
        <div className="flex items-start justify-between gap-2">
          <div className="flex flex-col gap-0.5">
            <p className="text-[10px] font-medium tracking-[0.08em] text-[var(--fg-muted)]">
              {item.brand}
            </p>
            <h3 className={unavailable ? 'text-[13px] text-[var(--fg-muted)]' : 'text-[13px]'}>
              <Link href={`/product/${line?.productSlug ?? ''}`} className="text-inherit no-underline">
                {item.productName}
              </Link>
            </h3>
          </div>
          <button
            type="button"
            aria-label={t('cart.removeItem', { name: item.productName })}
            // 지운 뒤 옆 줄을 찾는 표시. 클래스 이름에 기대면 스타일을 바꿀 때 끊긴다.
            data-remove-row=""
            onClick={onRemove}
            className="-mt-1 -mr-1.5 flex h-7 w-7 shrink-0 items-center justify-center text-[var(--fg-muted)]"
          >
            ✕
          </button>
        </div>

        <p className="text-[11px] text-[var(--fg-muted)]">{item.optionLabel}</p>

        {/*
          **품절 줄에서 할 수 있는 일이 지우기뿐이었다.** 같은 상품의 다른 옵션으로 바꾸는
          길을 줄 안에 둔다. 살 수 없는 줄이면 눈에 띄게 — 그게 이 줄의 다음 할 일이다.
        */}
        {/*
          **지우기와 담아 두기 사이.** 지금 안 살 물건을 지우면 다시 찾아야 하고, 둔 채로 두면
          금액에 섞인다. 옮기면 고름이 풀려 계산에서 빠진다(규칙은 core 의 setLineSaved).
        */}
        <button
          type="button"
          onClick={onSave}
          className="w-fit text-[11px] text-[var(--fg-muted)] underline underline-offset-2"
        >
          {t('cart.saveForLater')}
        </button>

        <CartOptionChange
          item={item}
          prominent={line !== undefined && (line.issue === 'SOLD_OUT' || line.issue === 'INACTIVE')}
          onChanged={onOptionChanged}
        />

        {/* 문제는 색이 아니라 문장으로 알린다 */}
        {line?.issue && (
          <p role="status" className="w-fit">
            <Badge tone={line.quantity === 0 ? 'danger' : 'neutral'}>
              {t(CART_ISSUE_KEY[line.issue])}
              {/* 수를 깎았으면 "몇에서 몇으로" 를 함께 말한다 — 까닭이 무엇이든(재고·1회·누적) */}
              {line.quantity > 0 && line.quantity < line.requestedQuantity && (
                <span className="tnum ml-1">({line.requestedQuantity}→{line.quantity})</span>
              )}
            </Badge>
          </p>
        )}

        <div className="flex items-end justify-between gap-2 pt-0.5">
          <QuantityStepper count={item.quantity} onIncrement={onIncrement} onDecrement={onDecrement} />

          {loading ? (
            <span className="text-xs text-[var(--fg-muted)]">{t('cart.calculating')}</span>
          ) : line && line.quantity > 0 ? (
            <p className="flex flex-col items-end gap-0.5">
              {line.discountPercent > 0 && (
                <span className="tnum text-[11px] text-[var(--fg-muted)] line-through">
                  {formatMoney(locale, line.listPrice * line.quantity)}
                </span>
              )}
              <span className="tnum text-[15px] font-semibold">
                {formatMoney(locale, line.subtotal)}
              </span>
            </p>
          ) : (
            <span className="text-xs text-[var(--fg-muted)]">
              {item.selected ? '—' : t('cart.selectToCalculate')}
            </span>
          )}
        </div>
      </div>
    </article>
  );
}

function Summary({
  quote, selectedCount,
}: {
  quote: ReturnType<typeof useCartQuote>;
  selectedCount: number;
}) {
  const t = useT();
  const locale = useLocale();
  const money = (amount: number) => formatMoney(locale, amount);

  if (selectedCount === 0) {
    return (
      <p className="px-4 py-10 text-center text-[13px] text-[var(--fg-muted)] md:px-0">
        {t('cart.selectSomething')}
      </p>
    );
  }
  if (quote.isError) {
    return (
      <p role="alert" className="mx-4 my-6 rounded-sm bg-accent-soft px-4 py-3 text-[13px] text-accent-hover md:mx-0">
        {t('cart.quoteFailed')}
      </p>
    );
  }

  const q = quote.data;
  const row = (label: string, value: string, tone?: 'accent') => (
    <div key={label} className="flex items-center justify-between">
      <dt className="text-[13px] text-[var(--fg-secondary)]">{label}</dt>
      <dd className={`tnum text-[13px] ${tone === 'accent' ? 'text-accent' : ''}`}>{value}</dd>
    </div>
  );

  return (
    <section aria-labelledby="cart-summary" className="mt-3 px-4 py-6 md:px-0">
      <h2 id="cart-summary" className="mb-3.5 text-sm font-semibold">
        {t('cart.summary')}
      </h2>
      {quote.isPending || !q ? (
        <p className="text-[13px] text-[var(--fg-muted)]">{t('cart.calculating')}</p>
      ) : (
        <>
          <dl className="flex flex-col gap-2.5">
            {row(t('cart.subtotal'), money(q.listTotal))}
            {q.productDiscount > 0 &&
              row(t('cart.productDiscount'), `-${money(q.productDiscount)}`, 'accent')}
            {/*
              **장바구니에도 쿠폰이 붙는다.** 견적에 코드를 보내지 않으면 서버가
              가장 많이 깎이는 것을 붙이므로, 여기 보이는 값이 곧 지금 사면 낼
              값이다. 어느 쿠폰인지 이름을 함께 적는다 — 이름 없이 금액만
              줄어들면 사람은 왜 싸졌는지 모른 채 결제로 넘어간다.
              바꾸는 것은 주문서에서 한다. 장바구니는 담는 자리지 고르는
              자리가 아니다.
            */}
            {q.couponDiscount > 0 &&
              row(
                q.couponName
                  ? t('cart.couponDiscountNamed', { name: q.couponName })
                  : t('cart.couponDiscount'),
                `-${money(q.couponDiscount)}`,
                'accent',
              )}
            {q.pointsUsed > 0 && row(t('cart.pointsUsed'), `-${money(q.pointsUsed)}`, 'accent')}
            {row(
              t('cart.shippingFee'),
              q.shippingFee === 0 ? t('cart.freeShipping') : money(q.shippingFee),
            )}
            <div className="mt-1 flex items-baseline justify-between border-t border-[var(--border)] pt-3.5">
              <dt className="text-[15px] font-semibold">{t('cart.payable')}</dt>
              <dd>
                <Price amount={won(q.payable)} size="md" locale={locale} />
              </dd>
            </div>
          </dl>

          {!q.isFreeShipping && q.remainingForFreeShipping > 0 && (
            <p className="mt-3 rounded-sm bg-info-soft px-3 py-2.5 text-xs text-info">
              <span className="tnum font-semibold">
                {money(q.remainingForFreeShipping)}
              </span>{' '}
              {t('cart.freeShippingLeft')}
            </p>
          )}
          <p className="mt-2.5 text-right text-[11px] text-[var(--fg-muted)]">
            {t('cart.rewardPreview', { amount: formatNumber(locale, q.rewardPoints) })}
          </p>
        </>
      )}
    </section>
  );
}

function EmptyCart({ headingRef }: { headingRef?: React.RefObject<HTMLElement | null> }) {
  const t = useT();

  return (
    <div className="flex flex-col items-center gap-6 px-4 py-24">
      {/*
        마지막 줄을 지우면 목록이 통째로 이 화면으로 바뀐다. 초점이 갈 곳이
        없으면 body 로 떨어지고, 낭독기는 장바구니가 비었다는 말을 하지 않는다.
        tabIndex -1 이라 평소 탭 순서에는 걸리지 않는다.
      */}
      <p
        ref={headingRef as React.RefObject<HTMLParagraphElement>}
        tabIndex={-1}
        role="status"
        className="text-[15px] text-[var(--fg-muted)] focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[var(--fg)]"
      >
        {t('cart.empty')}
      </p>
      <Link
        href="/"
        className="inline-flex h-12 items-center rounded-sm bg-[var(--brand)] px-7 text-sm font-medium text-[var(--bg)] no-underline"
      >
        {t('cart.goShopping')}
      </Link>
    </div>
  );
}
