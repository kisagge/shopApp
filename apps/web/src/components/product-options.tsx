'use client';

import { useEffect, useMemo, useState } from 'react';
import { MAX_CART_LINES, stockLevel } from '@shop/core';
import { Button, Price } from '@shop/ui';
import { RestockButton } from '~/components/restock-button';
import { track } from '~/lib/analytics/client';
import { useCartStore, type CartItem } from '~/stores/cart';
import { useBuyNowStore } from '~/stores/buy-now';
import { useRadioGroup } from '~/lib/a11y/use-radio-group';
import type { ProductDetail } from '~/lib/queries/catalog/products';
import { useT } from '~/lib/i18n/client';

/**
 * 옵션 선택과 장바구니 담기.
 *
 * 변형(variant)은 옵션 값들의 조합이다. 사용자가 그룹마다 하나씩 고르면
 * 그 조합에 해당하는 변형을 찾는다. **재고는 변형 단위**라, 색을 고른
 * 순간 어떤 사이즈가 품절인지 달라진다 — 그걸 반영해 버튼을 비활성화한다.
 */
export function ProductOptions({
  product,
  loggedIn,
  restockOn,
  remaining,
}: {
  product: ProductDetail;
  loggedIn: boolean;
  /** 이미 재입고 알림을 걸어 둔 옵션 id 들 */
  restockOn: readonly string[];
  /**
   * 이 사람이 **더 살 수 있는 수**. 한도가 없으면 null.
   *
   * 서버가 센다 — 상품 읽기는 캐시를 지나므로 사람마다 다른 값은 캐시 밖에서 온다. 0 이면
   * 물건은 매대에 있어도 이 사람은 못 산다(품절과 다른 말이다).
   */
  remaining: number | null;
}) {
  const t = useT();
  const [picked, setPicked] = useState<Record<string, string>>({});
  const [quantity, setQuantity] = useState(1);
  const [added, setAdded] = useState(false);
  // 자리가 없어 못 담았다 — 보관함에 둔 것도 같은 50 을 쓴다
  const [full, setFull] = useState(false);
  const add = useCartStore((s) => s.add);
  const setBuyNow = useBuyNowStore((s) => s.set);

  useEffect(() => {
    track('view_item', { productId: product.id });
  }, [product.id]);

  const selected = useMemo(() => {
    const ids = Object.values(picked);
    if (ids.length !== product.optionGroups.length) return null;
    return (
      product.variants.find(
        (v) => ids.every((id) => v.optionValueIds.includes(id)),
      ) ?? null
    );
  }, [picked, product]);

  /** 어떤 옵션 값이 고를 수 있는가 — 이미 고른 다른 그룹의 값과 조합해 재고를 본다 */
  const availability = useMemo(() => {
    const map = new Map<string, boolean>();
    for (const group of product.optionGroups) {
      const others = Object.entries(picked)
        .filter(([g]) => g !== group.id)
        .map(([, id]) => id);
      for (const value of group.values) {
        const candidates = product.variants.filter(
          (v) => v.optionValueIds.includes(value.id) && others.every((id) => v.optionValueIds.includes(id)),
        );
        map.set(value.id, candidates.some((v) => v.stock > 0));
      }
    }
    return map;
  }, [picked, product]);

  const canAdd = selected !== null && selected.stock > 0;

  /** 담기와 바로 구매가 같은 줄을 만든다 — 한쪽만 고치면 결제 화면에 다른 이름·사진이 뜬다 */
  const lineOf = (variant: NonNullable<typeof selected>): Omit<CartItem, 'quantity' | 'selected'> => ({
    variantId: variant.id,
    productId: product.id,
    productName: product.name,
    brand: product.brand,
    optionLabel: variant.label,
    listPrice: product.listPrice,
    // 금액은 서버(/api/cart/quote)가 다시 계산한다. 여기 값은 화면 표시용이다.
    salePrice: variant.price,
    // 장바구니·결제 화면을 열자마자 흐린 사진부터 보이게. 견적이 오면 그 값으로 바뀐다
    imageUrl: product.images[0]?.url ?? null,
    blurDataUrl: product.images[0]?.blurDataUrl ?? null,
  });

  /*
   * **수량은 고른 옵션의 재고를 넘지 않는다.** 화살표로 옵션을 옮기면 옮기는 순간 골라진다(라디오 규칙) — M 에서 4 개로
   * 올려 두고 재고 1 개인 L 로 지나가면 "4" 가 그대로 남아 담겼다. 키보드 사용자는 사이즈를 훑기만 해도 이 상태가 된다.
   * 상태를 고쳐 쓰지 않고 그릴 때 잘라 쓴다 — 다시 재고 많은 옵션으로 돌아가면 올려 둔 수량이 살아 있는 편이 낫다.
   */
  /*
   * 재고와 같은 까닭으로 **남은 몫도 수량을 자른다.** 재고는 옵션 단위, 한도는 상품 단위라 둘
   * 다 본다 — 담고 나서 장바구니가 줄이면 손님은 고르고 누른 뒤에 알게 된다.
   */
  const room = remaining ?? Number.POSITIVE_INFINITY;
  const shownQuantity =
    selected && selected.stock > 0
      ? Math.max(1, Math.min(quantity, selected.stock, room))
      : quantity;

  return (
    <div className="flex flex-col gap-6">
      {product.optionGroups.map((group) => (
        <OptionGroup
          key={group.id}
          group={group}
          picked={picked[group.id] ?? null}
          availability={availability}
          onPick={(valueId) => {
            setPicked((prev) => ({ ...prev, [group.id]: valueId }));
            setAdded(false);
          }}
        />
      ))}

      {/* 품절을 고르면 수량을 고를 것이 없다 — 아래 재입고 알림이 그 자리를 대신한다 */}
      {selected && selected.stock > 0 && (
        <div className="flex items-center justify-between gap-4 rounded-sm border border-[var(--border)] bg-[var(--surface)] p-3.5">
          <div className="flex flex-col gap-1">
            <p className="text-xs text-[var(--fg-secondary)]">{selected.label}</p>
            <Price amount={selected.price} size="sm" />
            {stockLevel(selected.stock) === 'LOW' && (
              <p className="text-[11px] text-accent">{t('opt.stockLeft', { count: selected.stock })}</p>
            )}
          </div>
          <div className="flex items-center rounded-sm border border-[var(--border-strong)] bg-[var(--bg)]">
            <button
              type="button" aria-label={t('cart.decrease')}
              /*
               * **1 아래로 내려가지 않는 것은 여기와 shownQuantity 둘이 막는다.**
               * 그릴 때 한 번 더 자르므로(위의 Math.max) 이 자리의 조임을 떼어
               * 내도 화면과 담기는 그대로다 — 돌연변이로 판별하면 살아남는다.
               * 떼지 않는 까닭은 상태에 0 이나 음수를 담아 두지 않기 위해서다.
               */
              onClick={() => setQuantity(Math.max(1, shownQuantity - 1))}
              className="flex h-9 w-9 items-center justify-center text-[var(--fg-secondary)]"
            >
              −
            </button>
            <span aria-label={t('cart.quantityOf', { count: shownQuantity })} className="tnum w-8 text-center text-sm font-semibold">
              {shownQuantity}
            </span>
            <button
              type="button" aria-label={t('cart.increase')}
              onClick={() => setQuantity(Math.min(selected.stock, shownQuantity + 1))}
              className="flex h-9 w-9 items-center justify-center"
            >
              ＋
            </button>
          </div>
        </div>
      )}

      {/*
        **고른 조합이 품절이 되면 말로 알린다.** 색을 화살표로 옮기면 이미 골라 둔 사이즈가 그 색에서는 품절일 수 있다 —
        담기 단추가 재입고 알림으로 바뀌지만 초점은 색에 있어 낭독기는 아무 말도 하지 않았다. 이 자리는 늘 그려 두고 글만
        바꾼다: 새로 생긴 알림 영역은 읽히지 않는다.
      */}
      <p role="status" className="sr-only">
        {selected && selected.stock <= 0 ? t('opt.soldOutSelected', { option: selected.label }) : ''}
      </p>

      {/*
        품절된 옵션을 고르면 담기 대신 재입고 알림을 준다.
        살 수 없는 화면에서 할 수 있는 일이 아무것도 없으면 그냥 떠난다.
      */}
      {/*
        **이미 좀 산 사람에게는 남은 수를 말한다.** 상세 위쪽은 "1인 3개 한정" 이라고 적는데, 그
        사람에게 쓸모 있는 숫자는 **남은 수**다 — 둘을 겹쳐 말하지 않도록 한도를 다 쓰지 않은
        사람에게만, 그리고 산 적이 있을 때만 적는다(아직 하나도 안 샀으면 위의 한 줄로 충분하다).
      */}
      {remaining !== null && remaining > 0 && remaining < (product.maxPerUser ?? Infinity) && (
        <p className="text-[13px] text-[var(--fg-secondary)]">
          {t('product.limitRemaining', { count: remaining })}
        </p>
      )}

      {/*
        **몫을 다 쓴 사람에게는 담기를 내밀지 않는다.** 물건은 매대에 있지만 이 사람은 못 산다 —
        담아도 장바구니가 0 으로 줄이고, 재입고 알림은 더더욱 뜻이 없다(재고가 아니라 그 사람의
        몫이 끝났으니 들어와도 못 산다). 품절보다 먼저 보는 까닭은, 품절이라고 말하면 손님이
        재입고 알림을 걸러 가기 때문이다.
      */}
      {remaining !== null && remaining <= 0 ? (
        <p role="status" className="rounded-md bg-[var(--surface-2)] px-4 py-3 text-[13px] text-[var(--fg-secondary)]">
          {t('product.limitUsedUp')}
        </p>
      ) : selected && selected.stock <= 0 ? (
        <RestockButton
          variantId={selected.id}
          optionLabel={selected.label}
          subscribed={restockOn.includes(selected.id)}
          loggedIn={loggedIn}
        />
      ) : (
      <>
      {/* flex 행 안에서는 block(w-full) 을 쓰지 않는다. 두 버튼이 모두
          100% 너비를 요구하면 비율(flex-[1.3])이 눌려 글자가 잘린다. */}
      {/*
        **좁으면 접는다.** 두 버튼은 글자보다 좁아지지 못한다(flex 항목의
        min-width 가 auto 다). 한국어에서는 둘이 320px 화면의 본문 288px 에
        들어갔지만, 일본어는 `カートに入れる` 와 `オプションを選択してください`
        가 나란히 서서 최소 폭이 346px 이 됐다 — 그만큼 **화면 전체가 가로로
        밀렸다.** 상품 상세만 그런 것이 아니라 페이지가 통째로 넘친다.

        비율을 없애는 대신 접히게 둔다. 들어갈 때는 지금 그대로 1 : 1.3 이고,
        안 들어가면 각자 한 줄을 차지한다. 글자를 줄이거나 자르지 않는다 —
        말이 길어지는 것은 번역의 정상적인 결과다.
      */}
      <div className="flex flex-wrap gap-2">
        <Button
          variant="secondary"
          className="flex-1"
          aria-disabled={!canAdd}
          /*
           * 옆의 구매하기는 못 누를 때 이름 자체가 '옵션을 선택하세요' 로
           * 바뀌는데 이쪽은 안 바뀌었다. 낭독기에는 "장바구니 담기, 사용
           * 불가" 만 들리고 왜인지는 어디에도 없었다. 이름은 그대로 두고
           * 이유만 덧붙인다 — 담는 버튼과 가는 버튼을 이름으로 구분해야
           * 하기 때문이다.
           */
          aria-describedby={canAdd ? undefined : 'add-blocked'}
          onClick={() => {
            /*
             * **`aria-disabled` 는 클릭을 막지 않는다** — 막는 것은 이 한 줄이다.
             * 떼어 내면 옵션을 고르기 전에 눌러도 `lineOf(null)` 이 터진다.
             * 그 예외는 손잡이 안에서 나므로 검사 실패로도 안 보인다(검사가
             * 터진 것을 세어서 단정한다 — product-options-keyboard).
             *
             * `!canAdd` 쪽은 **닿을 수 없다.** 이 단추는 고른 것이 없거나 재고가
             * 있을 때만 그려지고(품절이면 위에서 재입고 알림이 그 자리를 대신한다)
             * 그러면 `!selected` 가 먼저 잡는다. 돌연변이로 떼어 보면 살아남는다.
             * 그래도 두는 까닭은 옆의 구매하기와 같은 모양을 지키기 위해서다.
             */
            if (!canAdd || !selected) return;
            /*
             * **거절을 삼키지 않는다.** 장바구니는 50줄에서 막히는데(보관함에 둔 것도 그 수에
             * 든다) 담는 쪽에는 상한이 아예 없었다 — 넘기면 견적과 저장이 창구에서 거절되고,
             * 저장 실패는 조용히 넘어가 **이 브라우저에만 남은 장바구니**가 된다. 누른 사람은
             * 아무 일도 안 일어난 것으로 본다.
             */
            if (!add(lineOf(selected), shownQuantity)) {
              setFull(true);
              return;
            }
            setFull(false);
            track('add_to_cart', {
              productId: product.id,
              variantId: selected.id,
              quantity: shownQuantity,
            });
            setAdded(true);
          }}
        >
          {/*
            헤더의 장바구니 링크와 이름이 같으면 낭독기로 훑을 때 어느 쪽이
            가는 것이고 어느 쪽이 담는 것인지 구분되지 않는다. 사전에는
            제대로 된 말이 이미 있었는데 쓰이지 않고 있었다.
          */}
          {t('product.addToCart')}
        </Button>
        {/*
          **한동안 눌러도 아무 일도 없었다** — 단추만 있고 동작이 없었다. 상품 화면의 주 단추인데.
          장바구니는 건드리지 않고 이것 하나를 곧장 결제 화면으로 가져간다(stores/buy-now).
        */}
        <Button
          aria-disabled={!canAdd}
          className="flex-[1.3]"
          onClick={() => {
            if (!canAdd || !selected) return;
            setBuyNow(lineOf(selected), shownQuantity);
            track('begin_checkout', { itemCount: 1 });
            // 대입이 아니라 호출로 옮긴다 — 장바구니의 결제 단추와 같다
            window.location.assign('/checkout?now=1');
          }}
        >
          {canAdd ? t('product.buyNow') : t('opt.selectFirst')}
        </Button>
      </div>

      {!canAdd && (
        <p id="add-blocked" className="sr-only">
          {t('opt.selectFirst')}
        </p>
      )}

      {/* 담긴 결과를 시각적으로만 알리면 스크린리더 사용자가 모른다 */}
      <p role="status" aria-live="polite" className="text-center text-xs text-success">
        {added ? t('opt.added') : ''}
      </p>

      {/* 자리가 없어 못 담았으면 그렇게 말한다 — 조용한 실패가 가장 나쁘다 */}
      {full && (
        <p role="alert" className="text-center text-xs text-accent">
          {t('cart.full', { max: MAX_CART_LINES })}
        </p>
      )}
      </>
      )}
    </div>
  );
}


/**
 * 옵션 한 묶음.
 *
 * **컴포넌트로 뺀 이유는 훅 때문이다.** 키보드 규칙은 묶음마다 자기 항목
 * 목록을 알아야 하는데, 그리는 자리가 map 안이라 거기서는 훅을 부를 수 없다.
 */
function OptionGroup({
  group,
  picked,
  availability,
  onPick,
}: {
  group: ProductDetail['optionGroups'][number];
  picked: string | null;
  availability: ReadonlyMap<string, boolean>;
  onPick: (valueId: string) => void;
}) {
  const t = useT();

  /*
   * **품절 옵션도 고를 수 있다.** 예전에는 막아 두었는데(aria-disabled, 클릭 무시), 그러면 품절 옵션을 고른
   * 순간에만 뜨는 재입고 알림 신청이 **어디서도 열리지 않았다** — 품절 사이즈를 기다리는 사람이 할 수 있는 일이
   * 하나도 없었다. 고르면 담기 대신 재입고 알림을 준다. 품절이라는 것은 이름에 넣어 함께 읽힌다.
   */
  const { groupProps, radioProps } = useRadioGroup({
    items: group.values.map((v) => ({ id: v.id })),
    checked: picked,
    onSelect: onPick,
  });

  return (
    <section aria-labelledby={`opt-${group.id}`}>
      <h2 id={`opt-${group.id}`} className="mb-2.5 text-[13px] font-semibold">
        {group.name}
      </h2>
      {/*
        목록이 아니라 라디오 그룹이다.
        전에는 <ul role="radiogroup"> 이었는데, role 을 얹는 순간 ul 의 목록
        의미가 사라져서 그 안의 li 가 **목록 없는 항목**이 된다. 낭독기에는
        "라디오 그룹" 과 "목록" 이 겹쳐 들리고, 검사는 li 가 갈 곳이 없다고
        말한다. 라디오 그룹은 애초에 목록이 아니므로 껍데기를 걷어냈다.
      */}
      <div
        role="radiogroup"
        aria-labelledby={`opt-${group.id}`}
        className="grid grid-cols-4 gap-2"
        {...groupProps}
      >
        {group.values.map((value) => {
          const on = picked === value.id;
          const available = availability.get(value.id) ?? false;
          return (
            <div key={value.id}>
              <button
                type="button"
                role="radio"
                aria-checked={on}
                // 화면 검사가 재고 있는 옵션을 고를 때 쓰는 표시. 뜻은 이름("… 품절")이 말한다
                data-sold-out={available ? undefined : ''}
                {...radioProps(value.id)}
                onClick={() => onPick(value.id)}
                className={[
                  'flex h-12 w-full flex-col items-center justify-center rounded-sm border text-sm leading-tight',
                  on
                    ? 'border-[var(--brand)] bg-[var(--brand)] font-semibold text-[var(--bg)]'
                    : !available
                      ? 'border-[var(--border)] bg-[var(--surface)] text-[var(--fg-muted)]'
                      : 'border-[var(--border-strong)] bg-[var(--bg)] text-[var(--fg)]',
                ].join(' ')}
              >
                {/*
                  **줄을 긋지 않는다.** 줄만으로는 못 보는 사람에게 아무 말도 안 해서 "품절" 을 함께 적어 두었는데,
                  그 줄이 짧은 글자 위를 지나며 **글자를 다른 글자로 만들었다** — L 에 줄이 그어지면 ㄴ 으로 읽힌다.
                  품절이라는 사실은 옅은 색과 아래 "품절" 이 이미 말하고, 이름은 이름대로 읽혀야 한다.
                */}
                <span>{value.value}</span>
                {/* 사이 공백은 화면에는 안 보이고(세로 배치) 이름을 "XL 품절" 로 띄어 읽게 한다 */}
                {!available && <>{' '}<span className="text-[10px] font-normal">{t('catalog.soldOut')}</span></>}
              </button>
            </div>
          );
        })}
      </div>
    </section>
  );
}
