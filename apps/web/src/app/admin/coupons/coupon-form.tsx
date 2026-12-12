'use client';

import { useState, type FormEvent } from 'react';
import { useRemovalFocus } from '~/lib/a11y/use-removal-focus';
import { failureMessage } from '~/lib/client/failure-message';
import { Button, Field } from '@shop/ui';
import { generateCouponCode, COUPON_KIND, COUPON_KIND_LABEL } from '@shop/core';
import type { CouponRow, NamedOption, Target } from './types';
import { fromKstInput } from '~/lib/admin/kst-input';

/** KST 변환은 공유 자리가 한다 — 빈 칸을 null 로 주므로 여기서는 반드시 값이 있을 때만 부른다 */
const toIso = (value: string) => fromKstInput(value) ?? '';

/**
 * 새 쿠폰.
 *
 * **자기 상태만 들고 있다.** 만드는 동안의 입력값·검증 오류·대상 목록은
 * 목록 쪽에서 볼 일이 없고, 취소하면 통째로 버려진다 — 화면을 닫으면
 * 상태도 함께 사라지는 편이 남겨 두는 것보다 정확하다.
 *
 * 오류 문구만 위로 올린다. 화면 맨 위 한 자리에서 읽히는 편이 낫다.
 */
export function CouponForm({
  brands, categories, canCancel, onCreated, onError, onCancel,
}: {
  brands: readonly NamedOption[];
  categories: readonly NamedOption[];
  canCancel: boolean;
  onCreated: (coupon: CouponRow) => void;
  onError: (message: string | null) => void;
  onCancel: () => void;
}) {
  const [kind, setKind] = useState<'AMOUNT' | 'PERCENT'>('AMOUNT');
  const [code, setCode] = useState('');
  const [pending, setPending] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({});

  /**
   * 쿠폰이 붙을 대상.
   *
   * 비워 두면 장바구니 전체다. 지정하면 그 줄에만 붙고 **최소 주문 금액도
   * 그 줄들의 합계로 잰다** — 5,000원짜리 티셔츠 전용 쿠폰을 다른 상품으로
   * 기준을 채워 쓰는 일이 없어야 한다.
   */
  const [targets, setTargets] = useState<Target[]>([]);
  /*
   * 대상을 빼면 그 칩과 버튼이 함께 사라진다. 챙기지 않으면 초점이 body 로
   * 떨어져, 여럿을 정리할 때마다 탭으로 처음부터 다시 내려와야 한다.
   */
  const { listRef, rememberRemoval } = useRemovalFocus(targets.length);
  const [productQuery, setProductQuery] = useState('');
  const [productHits, setProductHits] = useState<NamedOption[]>([]);
  const [searching, setSearching] = useState(false);
  const [searchFailure, setSearchFailure] = useState<string | null>(null);
  /** 한 번이라도 찾아봤는가. "아직 안 찾음" 과 "찾았는데 없음" 은 다른 말이다 */
  const [searched, setSearched] = useState(false);

  /**
   * 고른 상품의 이름.
   *
   * **이름을 검색 결과에서만 읽고 있었다.** 그런데 그 목록은 다음 검색에 통째로 갈린다 —
   * "코트" 로 찾아 하나 고르고 "니트" 로 다시 찾는 순간, 앞서 고른 칩이 `clx8…` 이라는
   * 날것의 id 로 바뀌었다. 지우는 단추의 이름표까지 "clx8… 대상에서 빼기" 가 된다.
   *
   * 쿠폰이 어디에 붙는지 정하는 화면이다. 무엇을 골랐는지 못 읽으면 엉뚱한 상품에 할인이
   * 붙고, 그건 돈이다. 고르는 순간 이름을 함께 적어 둔다.
   */
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});

  const has = (t: Target) =>
    targets.some((x) => x.targetType === t.targetType && x.targetId === t.targetId);
  const toggleTarget = (t: Target) =>
    setTargets((list) =>
      has(t)
        ? list.filter((x) => !(x.targetType === t.targetType && x.targetId === t.targetId))
        : [...list, t],
    );

  const nameOf = (t: Target) => {
    if (t.targetType === 'BRAND') return brands.find((b) => b.id === t.targetId)?.name ?? t.targetId;
    if (t.targetType === 'CATEGORY') {
      return categories.find((c) => c.id === t.targetId)?.name ?? t.targetId;
    }
    return pickedNames[t.targetId] ?? productHits.find((p) => p.id === t.targetId)?.name ?? t.targetId;
  };

  /**
   * 상품 찾기.
   *
   * **셋을 똑같은 침묵으로 답하고 있었다** — 결과가 없을 때, 서버가 거절할 때, 길이 끊길 때.
   * 결과 칸은 하나라도 있어야 그려지므로(`productHits.length > 0`) 어느 쪽이든 화면이 그대로다.
   * 누른 사람은 "그런 상품이 없구나" 와 "검색이 고장났구나" 를 가릴 방법이 없었다. 게다가
   * catch 가 없어 망이 끊기면 처리되지 않은 거절로 조용히 샜다.
   */
  async function searchProducts() {
    const q = productQuery.trim();
    if (!q) return;
    setSearching(true);
    setSearchFailure(null);
    try {
      const response = await fetch(`/api/admin/products/search?q=${encodeURIComponent(q)}`);
      if (!response.ok) {
        // 서버가 한 말을 먼저 쓴다 — 502 가 HTML 을 주면 json() 이 터지는 것도 그쪽이 받아 낸다
        setSearchFailure(await failureMessage(response, '상품을 찾지 못했습니다.'));
        return;
      }
      const data = (await response.json()) as { products: NamedOption[] };
      setProductHits(data.products);
      setSearched(true);
    } catch {
      setSearchFailure('네트워크 오류로 상품을 찾지 못했습니다.');
    } finally {
      setSearching(false);
    }
  }

  async function onCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    onError(null);
    setFieldErrors({});

    const data = new FormData(event.currentTarget);
    const text = (key: string) => {
      const v = data.get(key);
      return typeof v === 'string' ? v.trim() : '';
    };
    const num = (key: string) => Number(text(key) || 0);

    const body = {
      code: text('code'),
      name: text('name'),
      kind,
      value: kind === 'AMOUNT' ? num('value') : 0,
      percent: kind === 'PERCENT' ? num('percent') : 0,
      maxDiscount: kind === 'PERCENT' && text('maxDiscount') ? num('maxDiscount') : null,
      minimumOrder: num('minimumOrder'),
      issueLimit: text('issueLimit') ? num('issueLimit') : null,
      startsAt: toIso(text('startsAt')),
      endsAt: toIso(text('endsAt')),
      targets,
      downloadable: data.get('downloadable') === 'on',
    };

    try {
      const response = await fetch('/api/admin/coupons', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      /*
       * 앞단이 502 HTML 을 주면 `json()` 이 던진다. 그대로 두면 아래 catch 가 받아
       * **서버가 답했는데 "네트워크 오류" 라고 적는다** — `failureMessage` 가 겪고 생긴 일이다.
       */
      const result = (await response.json().catch(() => ({}))) as {
        coupon?: CouponRow;
        message?: string;
        fields?: Record<string, string>;
      };
      if (!response.ok || !result.coupon) {
        onError(result.message ?? '쿠폰을 만들지 못했습니다.');
        setFieldErrors(result.fields ?? {});
        return;
      }
      setCode('');
      setTargets([]);
      setProductHits([]);
      setProductQuery('');
      onCreated(result.coupon);
    } catch {
      onError('네트워크 오류로 만들지 못했습니다.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(e) => onCreate(e)}
      className="flex flex-col gap-4 rounded-md border border-[var(--border)] bg-[var(--bg)] p-6"
    >
      <h2 className="text-base font-semibold">새 쿠폰</h2>

      <div className="grid gap-4 md:grid-cols-2">
        <div className="flex items-end gap-2">
          <Field
            label="코드"
            name="code"
            required
            maxLength={20}
            placeholder="WELCOME10"
            className="w-[200px] uppercase"
            value={code}
            onChange={(e) => setCode(e.target.value.toUpperCase())}
            error={fieldErrors['code']}
          />
          <Button type="button" variant="secondary" onClick={() => setCode(generateCouponCode())}>
            생성
          </Button>
        </div>
        <Field label="쿠폰 이름" name="name" required maxLength={60} error={fieldErrors['name']} />
      </div>

      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1.5 text-xs font-medium text-[var(--fg-secondary)]">할인 방식</legend>
        <div className="flex gap-2">
          {/* 종류는 core 가 들고 있다 — 여기 다시 적으면 종류가 늘어도 이 화면에는 안 뜬다 */}
          {COUPON_KIND.map((k) => (
            <label
              key={k}
              className="flex cursor-pointer items-center gap-2 rounded-sm border border-[var(--border)] px-3.5 py-2.5 text-[13px] has-[:checked]:border-[var(--brand)]"
            >
              <input
                type="radio"
                name="kind"
                value={k}
                checked={kind === k}
                onChange={() => setKind(k)}
                className="accent-[var(--brand)]"
              />
              {COUPON_KIND_LABEL[k]}
            </label>
          ))}
        </div>
      </fieldset>

      <div className="grid gap-4 md:grid-cols-3">
        {kind === 'AMOUNT' ? (
          <Field
            label="할인 금액 (원)"
            name="value"
            required
            inputMode="numeric"
            error={fieldErrors['value']}
          />
        ) : (
          <>
            <Field
              label="할인율 (%)"
              name="percent"
              required
              inputMode="numeric"
              error={fieldErrors['percent']}
            />
            <Field
              label="할인 상한 (원)"
              name="maxDiscount"
              inputMode="numeric"
              hint="비우면 상한 없음"
              error={fieldErrors['maxDiscount']}
            />
          </>
        )}
        <Field
          label="최소 주문 금액 (원)"
          name="minimumOrder"
          inputMode="numeric"
          defaultValue="0"
          error={fieldErrors['minimumOrder']}
        />
        <Field
          label="발급 수량"
          name="issueLimit"
          inputMode="numeric"
          hint="비우면 무제한"
          error={fieldErrors['issueLimit']}
        />
      </div>

      <fieldset className="flex flex-col gap-3 rounded-sm border border-[var(--border)] p-4">
        <legend className="px-1 text-xs font-medium text-[var(--fg-secondary)]">
          사용 대상
        </legend>
        <p className="text-[12px] leading-relaxed text-[var(--fg-muted)]">
          아무것도 고르지 않으면 <b>모든 상품</b>에 쓸 수 있습니다. 고르면 그 상품 줄에만
          할인이 붙고, <b>최소 주문 금액도 그 줄들의 합계로 잽니다</b> — 대상이 아닌 상품으로
          기준을 채울 수 없습니다.
        </p>

        {targets.length > 0 && (
          <ul ref={listRef as React.RefObject<HTMLUListElement>} className="flex flex-wrap gap-1.5">
            {targets.map((t, index) => (
              <li key={`${t.targetType}-${t.targetId}`}>
                <button
                  type="button"
                  data-remove-row=""
                  onClick={() => {
                    // 빼는 순간 이 버튼도 사라진다. 어느 자리였는지 먼저 기억한다.
                    rememberRemoval(index);
                    toggleTarget(t);
                  }}
                  aria-label={`${nameOf(t)} 대상에서 빼기`}
                  className="flex items-center gap-1.5 rounded-full border border-[var(--border-strong)] bg-[var(--surface)] px-3 py-1 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ring)]"
                >
                  {nameOf(t)}
                  <span aria-hidden="true" className="text-[var(--fg-muted)]">×</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        <div className="grid gap-4 md:grid-cols-2">
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--fg-muted)]">브랜드</span>
            <div className="flex flex-wrap gap-1.5">
              {brands.map((b) => (
                <label
                  key={b.id}
                  className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-[var(--border)] px-2.5 py-1.5 text-[12px] has-[:checked]:border-[var(--brand)]"
                >
                  <input
                    type="checkbox"
                    checked={has({ targetType: 'BRAND', targetId: b.id })}
                    onChange={() => toggleTarget({ targetType: 'BRAND', targetId: b.id })}
                    className="accent-[var(--brand)]"
                  />
                  {b.name}
                </label>
              ))}
            </div>
          </div>
          <div className="flex flex-col gap-1.5">
            <span className="text-[11px] font-medium text-[var(--fg-muted)]">카테고리</span>
            {/*
              **내려온 것은 말단 분류뿐이다**(page.tsx). 상품은 말단에만 붙고 적용 판정은 정확히
              일치할 때만 맞다고 보므로, 상위를 고르면 저장도 발급도 되는데 어떤 상품에도 안 붙는다.
            */}
            <div className="flex flex-wrap gap-1.5">
              {categories.map((c) => (
                <label
                  key={c.id}
                  className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-[var(--border)] px-2.5 py-1.5 text-[12px] has-[:checked]:border-[var(--brand)]"
                >
                  <input
                    type="checkbox"
                    checked={has({ targetType: 'CATEGORY', targetId: c.id })}
                    onChange={() => toggleTarget({ targetType: 'CATEGORY', targetId: c.id })}
                    className="accent-[var(--brand)]"
                  />
                  {c.name}
                </label>
              ))}
            </div>
          </div>
        </div>

        <div className="flex flex-col gap-2">
          <span className="text-[11px] font-medium text-[var(--fg-muted)]">개별 상품</span>
          <div className="flex items-center gap-2">
            {/*
              상품은 많아서 목록으로 못 편다. 찾아서 고른다.
              이 폼 안에 또 form 을 둘 수 없으므로(중첩 form 은 HTML 이
              허용하지 않는다) Enter 는 직접 처리한다.
            */}
            <label htmlFor="product-q" className="sr-only">상품 검색</label>
            <input
              id="product-q"
              value={productQuery}
              onChange={(e) => setProductQuery(e.target.value)}
              /*
               * **이 칸은 쿠폰 폼 안에 있다.** 막지 않으면 브라우저가 Enter 로 그 폼을
               * 보내서, 상품을 찾으려던 누름이 코드도 이름도 비어 있는 쿠폰을 창구로
               * 보낸다. jsdom 은 그 암묵적 제출을 하지 않아 단위 검사로는 이 줄을 잴 수
               * 없다 — 재는 자리는 e2e(`admin.spec.ts` 의 "쿠폰 대상도 같은 창구를 쓴다")다.
               *
               * 못 재는 자리다 — tooling/unmeasurable.json 의 `jsdom-implicit-submit` 에 까닭을 적었다.
               */
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  void searchProducts();
                }
              }}
              placeholder="상품명으로 검색"
              className="h-10 w-[240px] rounded-sm border border-[var(--border)] bg-[var(--bg)] px-3 text-sm focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--ring)]"
            />
            <Button type="button" variant="secondary" size="md" onClick={() => searchProducts()}>
              {searching ? '찾는 중…' : '검색'}
            </Button>
          </div>
          {searchFailure && (
            <p role="alert" className="text-[12px] text-accent">{searchFailure}</p>
          )}
          {/* 찾았는데 없는 것과 아직 안 찾은 것은 다른 말이다 */}
          {searched && !searchFailure && productHits.length === 0 && (
            <p className="text-[12px] text-[var(--fg-muted)]">
              그 이름으로 찾은 상품이 없습니다. 다른 말로 찾아 보세요.
            </p>
          )}
          {productHits.length > 0 && (
            <ul className="flex flex-wrap gap-1.5">
              {productHits.map((p) => (
                <li key={p.id}>
                  <label className="flex cursor-pointer items-center gap-1.5 rounded-sm border border-[var(--border)] px-2.5 py-1.5 text-[12px] has-[:checked]:border-[var(--brand)]">
                    <input
                      type="checkbox"
                      checked={has({ targetType: 'PRODUCT', targetId: p.id })}
                      onChange={() => {
                        // 다음 검색이 이 이름을 지운다 — 고르는 순간 적어 둔다
                        setPickedNames((names) => ({ ...names, [p.id]: p.name }));
                        toggleTarget({ targetType: 'PRODUCT', targetId: p.id });
                      }}
                      className="accent-[var(--brand)]"
                    />
                    {p.name}
                  </label>
                </li>
              ))}
            </ul>
          )}
        </div>
      </fieldset>

      <div className="grid gap-4 md:grid-cols-2">
        <Field label="시작" name="startsAt" type="datetime-local" required error={fieldErrors['startsAt']} />
        <Field label="종료" name="endsAt" type="datetime-local" required error={fieldErrors['endsAt']} />
      </div>

      <div className="flex flex-col gap-1">
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" name="downloadable" aria-describedby="coupon-downloadable-hint" />
          누구나 받기 — 쿠폰 받기 화면과 대상 상품 화면에 받기 단추로 보입니다
        </label>
        <p id="coupon-downloadable-hint" className="pl-6 text-[12px] text-[var(--fg-muted)]">
          끄면 코드를 아는 사람과 운영 지급으로만 받습니다. 보상용·특정인용 쿠폰은 켜지 마세요.
        </p>
      </div>

      <p className="text-[12px] leading-relaxed text-[var(--fg-muted)]">
        할인 내용은 <b>한 장이라도 발급되면 고칠 수 없습니다.</b> 받은 사람은 그때 조건으로
        쓸 수 있다고 믿고 있기 때문입니다. 바꿔야 하면 중지하고 새로 만들어 주세요.
      </p>

      <div className="flex items-center gap-2">
        <Button type="submit" disabled={pending}>
          {pending ? '만드는 중…' : '쿠폰 만들기'}
        </Button>
        {canCancel && (
          <Button type="button" variant="secondary" onClick={onCancel}>
            취소
          </Button>
        )}
      </div>
    </form>
  );
}
