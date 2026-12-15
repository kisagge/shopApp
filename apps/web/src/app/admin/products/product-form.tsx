'use client';

import { useId, useState } from 'react';
import Link from 'next/link';
import type { Route } from 'next';
import { useRouter } from 'next/navigation';
import { Button, Field } from '@shop/ui';
// 계약을 거치면 Zod 가 딸려 온다. 이 값들은 core 의 것을 계약이 다시 내보낼 뿐이다.
import { PRODUCT_STATUS, PRODUCT_STATUS_LABEL } from '@shop/core'
import type { ProductStatusInput } from '@shop/contract';
import { MERCHANT_SELECTABLE_STATUS, isSaleBound } from '@shop/core';
import { returnAddressPath } from '~/lib/admin/return-address-path';
import { discountRateOf, won } from '@shop/core';
import { fromKstInput } from '~/lib/admin/kst-input';

export interface ProductFormOption {
  readonly id: string;
  readonly label: string;
}

/**
 * 고를 수 있는 브랜드 — 그리고 **그 브랜드 상품을 팔 수 있는가.**
 *
 * 반품지가 없는 판매처의 상품은 매대에 올릴 수 없다(서버 assertReturnAddress). 고를 수 있게 두면
 * 폼을 다 채워 저장한 뒤에야 안 된다는 것을 알게 된다 — 그래서 여기서도 감춘다.
 */
export interface BrandOption extends ProductFormOption {
  /** 자사 브랜드면 null. 반품지를 등록하러 갈 곳이 갈린다 */
  readonly merchantId?: string | null;
  /** 돌려받을 곳이 있는가. 안 주면 막지 않는다 — 막는 것은 서버의 일이고 여기는 안내다 */
  readonly canSell?: boolean;
}

export interface ProductFormValues {
  readonly slug: string;
  readonly name: string;
  readonly description: string;
  readonly brandId: string;
  readonly categoryId: string;
  readonly listPrice: string;
  readonly salePrice: string;
  /** `datetime-local` 글자(KST). 빈 칸이면 창이 없다 */
  readonly saleStartsAt: string;
  readonly saleEndsAt: string;
  /** 빈 칸이면 한도가 없다 */
  readonly maxPerOrder: string;
  readonly maxPerUser: string;
  readonly status: ProductStatusInput;
}

interface Props {
  readonly mode: 'create' | 'edit';
  readonly productId?: string;
  readonly brands: readonly BrandOption[];
  readonly categories: readonly ProductFormOption[];
  readonly initial: ProductFormValues;
  /**
   * 매대에 직접 올릴 수 있는 사람인가(product:publish).
   *
   * 없으면 고를 수 있는 상태가 줄고 대신 검수를 요청한다. 서버도 같은
   * 검사를 하므로 여기서는 **고를 수 없는 것을 감출 뿐**이다 — 누를 수
   * 있게 두면 눌러 본 뒤에야 안 된다는 것을 안다.
   */
  readonly canPublish: boolean;
  /** 지난 반려 사유. 무엇을 고쳐야 하는지 폼 안에서 보여야 한다. */
  readonly rejection?: string | null;
}

type FieldErrors = Readonly<Record<string, string>>;

const EMPTY: FieldErrors = {};

/**
 * 상품 등록·수정 폼.
 *
 * 서버가 돌려준 필드 에러를 그대로 각 입력 옆에 붙인다. 클라이언트에서
 * 한 번 더 검증하지 않는 이유는 **계약이 서버에 있기 때문**이다. 두 벌로
 * 두면 반드시 어긋난다.
 */
export function ProductForm({
  mode, productId, brands, categories, initial, canPublish, rejection = null,
}: Props) {
  const router = useRouter();
  const [values, setValues] = useState<ProductFormValues>(initial);
  const [errors, setErrors] = useState<FieldErrors>(EMPTY);
  const [formError, setFormError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  const brandId = useId();
  const categoryId = useId();
  const statusId = useId();
  const descriptionId = useId();

  const list = Number(values.listPrice);
  const sale = values.salePrice === '' ? null : Number(values.salePrice);

  /*
   * **창을 적었으면 판매가가 있어야 한다.** 서버도 막지만(계약과 쓰기 경로) 화면에서 먼저
   * 말해 준다 — 할인가 없는 창은 아무 일도 하지 않으면서 "할인 예약됨" 처럼 보인다.
   */
  const hasWindow = values.saleStartsAt !== '' || values.saleEndsAt !== '';
  const windowNeedsPrice = hasWindow && sale === null;
  const windowOutOfOrder =
    values.saleStartsAt !== '' &&
    values.saleEndsAt !== '' &&
    new Date(values.saleEndsAt).getTime() <= new Date(values.saleStartsAt).getTime();
  const rate =
    sale !== null && Number.isInteger(list) && Number.isInteger(sale) && sale > 0 && sale <= list
      ? discountRateOf(won(list), won(sale))
      : 0;

  /**
   * **판매가는 정가보다 클 수 없다.**
   *
   * 계약이 막는다(`createProductSchema` 의 priceRule). 그런데 화면은 눌러 본 뒤에야 알려
   * 줬고, 그 사이에 **엉뚱한 말을 적고 있었다** — 할인율은 이 경우 0 으로 떨어지므로 칸 아래에
   * "비워 두면 정가로 판매합니다" 가 뜬다. 90,000 을 적어 둔 칸 밑에서 비우라는 말을 하는 셈이고,
   * 정작 무엇이 잘못됐는지는 어디에도 없다.
   */
  const saleOverList = sale !== null && Number.isFinite(sale) && Number.isFinite(list) && sale > list;

  /*
   * **고른 브랜드에 돌려받을 곳이 있는가.**
   *
   * 없으면 매대로 가는 상태(검수 대기·판매중·품절)를 내놓지 않는다 — 지금 값은 남긴다. 이미 팔고 있는
   * 상품(반품지가 생기기 전에 올라간 것)의 설명을 고치러 온 사람에게서 그 상태를 빼앗으면, 저장하는
   * 순간 조용히 다른 상태가 된다.
   */
  const brand = brands.find((b) => b.id === values.brandId);
  const canSell = brand?.canSell ?? true;
  const statuses = (canPublish ? PRODUCT_STATUS : MERCHANT_SELECTABLE_STATUS).filter(
    (s) => canSell || !isSaleBound(s) || s === initial.status,
  );

  function set<K extends keyof ProductFormValues>(key: K, value: ProductFormValues[K]) {
    setValues((v) => ({ ...v, [key]: value }));
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPending(true);
    setErrors(EMPTY);
    setFormError(null);

    const payload = {
      slug: values.slug,
      name: values.name,
      description: values.description,
      brandId: values.brandId,
      categoryId: values.categoryId,
      listPrice: Number(values.listPrice),
      salePrice: values.salePrice === '' ? null : Number(values.salePrice),
      saleStartsAt: fromKstInput(values.saleStartsAt),
      saleEndsAt: fromKstInput(values.saleEndsAt),
      maxPerOrder: values.maxPerOrder === '' ? null : Number(values.maxPerOrder),
      maxPerUser: values.maxPerUser === '' ? null : Number(values.maxPerUser),
      status: values.status,
    };

    try {
      const response = await fetch(
        mode === 'create' ? '/api/admin/products' : `/api/admin/products/${productId}`,
        {
          method: mode === 'create' ? 'POST' : 'PATCH',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(payload),
        },
      );
      const data: unknown = await response.json().catch(() => ({}));

      if (!response.ok) {
        const body = data as {
          message?: string;
          fields?: readonly { path: string; message: string }[];
        };
        if (body.fields?.length) {
          setErrors(Object.fromEntries(body.fields.map((f) => [f.path, f.message])));
        }
        setFormError(body.message ?? '저장하지 못했습니다.');
        return;
      }

      const created = data as { id: string };
      router.push(`/admin/products/${mode === 'create' ? created.id : productId}`);
      router.refresh();
    } catch {
      setFormError('네트워크 오류로 저장하지 못했습니다.');
    } finally {
      setPending(false);
    }
  }

  return (
    <form onSubmit={(e) => onSubmit(e)} noValidate className="flex flex-col gap-8">
      {rejection && (
        // 반려 사유가 폼 밖에 있으면 고치는 동안 보이지 않는다
        <section
          aria-labelledby="rejection-title"
          className="rounded-sm border border-accent/40 bg-accent/8 px-4 py-3"
        >
          <h2 id="rejection-title" className="text-[13px] font-semibold text-accent">
            게시가 반려되었습니다
          </h2>
          <p className="mt-1 text-[13px] leading-relaxed">{rejection}</p>
        </section>
      )}

      {formError && (
        // 폼 전체 에러는 제출 직후 읽혀야 한다
        <p
          role="alert"
          className="rounded-sm border border-accent bg-accent-soft px-4 py-3 text-[13px] text-accent"
        >
          {formError}
        </p>
      )}

      <fieldset className="flex flex-col gap-5 border-0 p-0">
        <legend className="pb-1 text-xs font-semibold tracking-wide text-[var(--fg-secondary)]">
          기본 정보
        </legend>

        <Field
          label="상품명"
          required
          value={values.name}
          onChange={(e) => set('name', e.target.value)}
          error={errors.name}
          maxLength={120}
        />

        <Field
          label="슬러그"
          required
          value={values.slug}
          onChange={(e) => set('slug', e.target.value)}
          error={errors.slug}
          hint="주소에 그대로 들어갑니다. 영소문자·숫자·하이픈만."
          maxLength={80}
        />

        <div className="flex flex-col gap-2">
          <label htmlFor={descriptionId} className="text-xs font-medium text-[var(--fg-secondary)]">
            상품 설명
          </label>
          <textarea
            id={descriptionId}
            value={values.description}
            onChange={(e) => set('description', e.target.value)}
            rows={4}
            maxLength={4000}
            aria-invalid={errors.description ? true : undefined}
            aria-describedby={errors.description ? `${descriptionId}-error` : undefined}
            className="rounded-sm border border-[var(--border-strong)] bg-[var(--bg)] px-3.5 py-3 text-sm text-[var(--fg)]"
          />
          {errors.description && (
            <p id={`${descriptionId}-error`} role="alert" className="text-[11px] text-accent">
              {errors.description}
            </p>
          )}
        </div>

        <div className="grid gap-5 sm:grid-cols-2">
          <div className="flex flex-col gap-2">
            <label htmlFor={brandId} className="text-xs font-medium text-[var(--fg-secondary)]">
              브랜드
              <span className="ml-1 text-accent" aria-hidden="true">*</span>
              <span className="sr-only"> (필수)</span>
            </label>
            <select
              id={brandId}
              required
              value={values.brandId}
              onChange={(e) => set('brandId', e.target.value)}
              aria-invalid={errors.brandId ? true : undefined}
              aria-describedby={errors.brandId ? `${brandId}-error` : undefined}
              className="h-12 rounded-sm border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-sm text-[var(--fg)]"
            >
              <option value="">선택하세요</option>
              {brands.map((b) => (
                <option key={b.id} value={b.id}>{b.label}</option>
              ))}
            </select>
            {/*
              **무엇이 잘못됐는지 적는다.** aria-invalid 만 붙어 있어서 낭독기는 "브랜드, 콤보 상자,
              잘못된 값" 까지만 읽고 이유를 말하지 않았다 — 눈으로 보는 사람에게는 아무 표시도 없었다.
            */}
            {errors.brandId && (
              <p id={`${brandId}-error`} role="alert" className="text-[11px] text-accent">
                {errors.brandId}
              </p>
            )}
          </div>

          <div className="flex flex-col gap-2">
            <label htmlFor={categoryId} className="text-xs font-medium text-[var(--fg-secondary)]">
              카테고리
              <span className="ml-1 text-accent" aria-hidden="true">*</span>
              <span className="sr-only"> (필수)</span>
            </label>
            <select
              id={categoryId}
              required
              value={values.categoryId}
              onChange={(e) => set('categoryId', e.target.value)}
              aria-invalid={errors.categoryId ? true : undefined}
              aria-describedby={errors.categoryId ? `${categoryId}-error` : undefined}
              className="h-12 rounded-sm border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-sm text-[var(--fg)]"
            >
              <option value="">선택하세요</option>
              {categories.map((c) => (
                <option key={c.id} value={c.id}>{c.label}</option>
              ))}
            </select>
            {errors.categoryId && (
              <p id={`${categoryId}-error`} role="alert" className="text-[11px] text-accent">
                {errors.categoryId}
              </p>
            )}
          </div>
        </div>
      </fieldset>

      <fieldset className="flex flex-col gap-5 border-0 p-0">
        <legend className="pb-1 text-xs font-semibold tracking-wide text-[var(--fg-secondary)]">
          가격과 노출
        </legend>

        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="정가 (원)"
            required
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={values.listPrice}
            onChange={(e) => set('listPrice', e.target.value)}
            error={errors.listPrice}
            className="tnum"
          />
          <Field
            label="판매가 (원)"
            type="number"
            inputMode="numeric"
            min={0}
            step={1}
            value={values.salePrice}
            onChange={(e) => set('salePrice', e.target.value)}
            error={saleOverList ? '판매가는 정가보다 클 수 없습니다.' : errors.salePrice}
            hint={rate > 0 ? `${rate}% 할인으로 표시됩니다` : '비워 두면 정가로 판매합니다'}
            className="tnum"
          />
        </div>

        {/*
          **예약 할인(타임세일).** 비워 두면 예전처럼 바로 걸린 할인이다. 종료 시각 **그 순간부터**
          정가로 돌아가므로, 화면에 "까지" 로 적고 싶은 시각의 다음 순간을 넣는다.
        */}
        <div className="grid gap-5 sm:grid-cols-2">
          <Field
            label="할인 시작"
            type="datetime-local"
            value={values.saleStartsAt}
            onChange={(e) => set('saleStartsAt', e.target.value)}
            error={windowNeedsPrice ? '할인 기간을 적었으면 판매가도 입력하세요.' : errors.saleStartsAt}
            hint="비워 두면 지금부터 할인입니다"
          />
          <Field
            label="할인 종료"
            type="datetime-local"
            value={values.saleEndsAt}
            onChange={(e) => set('saleEndsAt', e.target.value)}
            error={windowOutOfOrder ? '종료는 시작보다 뒤여야 합니다.' : errors.saleEndsAt}
            hint="비워 두면 끝나지 않습니다 · 이 시각부터 정가로 돌아갑니다"
          />
        </div>

        {/*
          **한도는 재고가 아니다.** 재고는 기다리면 풀리고 한도는 안 풀린다 — 장바구니가 둘을
          다르게 말한다. 0 은 받지 않는다: "못 산다" 는 판매 상태가 할 말이다.
        */}
        <div className="grid gap-5 sm:grid-cols-2">
        <Field
          label="1회 구매 수량 한도"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          value={values.maxPerOrder}
          onChange={(e) => set('maxPerOrder', e.target.value)}
          error={errors.maxPerOrder}
          hint="비워 두면 한도가 없습니다 · 한 주문에 살 수 있는 최대 수량입니다"
          className="tnum"
        />
        <Field
          label="1인 구매 수량 한도"
          type="number"
          inputMode="numeric"
          min={1}
          step={1}
          value={values.maxPerUser}
          onChange={(e) => set('maxPerUser', e.target.value)}
          error={errors.maxPerUser}
          hint="통틀어 살 수 있는 수량입니다 · 취소·반품한 몫은 되돌아갑니다"
          className="tnum"
        />
        </div>

        <div className="flex flex-col gap-2">
          <label htmlFor={statusId} className="text-xs font-medium text-[var(--fg-secondary)]">
            판매 상태
          </label>
          <select
            id={statusId}
            value={values.status}
            onChange={(e) => set('status', e.target.value as ProductStatusInput)}
            aria-describedby={canPublish && canSell ? undefined : `${statusId}-hint`}
            className="h-12 w-full rounded-sm border border-[var(--border-strong)] bg-[var(--bg)] px-3 text-sm text-[var(--fg)] sm:w-56"
          >
            {statuses.map((s) => (
              <option key={s} value={s}>{PRODUCT_STATUS_LABEL[s]}</option>
            ))}
          </select>
          {(!canPublish || !canSell) && (
            <p id={`${statusId}-hint`} className="text-[11px] text-[var(--fg-muted)]">
              {!canSell ? (
                <>
                  이 브랜드의 반품지가 없어 매대에 올릴 수 없습니다. 팔린 물건이 돌아올 곳을 먼저{' '}
                  <Link
                    href={returnAddressPath(brand?.merchantId ?? null) as Route}
                    className="text-[var(--fg)] underline underline-offset-2"
                  >
                    등록해 주세요
                  </Link>
                  .
                </>
              ) : (
                <>
                  매대에 올리는 것은 운영진이 확인한 뒤에 됩니다. 준비가 되면 &lsquo;검수
                  대기&rsquo;로 저장해 주세요.
                </>
              )}
            </p>
          )}
        </div>
      </fieldset>

      <div className="flex gap-3">
        <Button type="submit" disabled={pending || saleOverList}>
          {pending ? '저장 중…' : mode === 'create' ? '상품 등록' : '변경 사항 저장'}
        </Button>
        <Button type="button" variant="ghost" onClick={() => router.back()}>
          취소
        </Button>
      </div>
    </form>
  );
}
