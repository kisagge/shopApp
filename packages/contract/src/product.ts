import { z } from 'zod';
import { hasValidWindow } from '@shop/core';
import {
  ARCHIVE_ACTION, PRODUCT_NAME_MAX, PRODUCT_SLUG_MAX, PRODUCT_STATUS as CORE_PRODUCT_STATUS, PRODUCT_STATUS_LABEL as CORE_PRODUCT_STATUS_LABEL, PUBLISH_ERROR, STOCK_MAX, VARIANT_SKU_MAX, type ProductStatus as CoreProductStatus,
} from '@shop/core';
import { cuidSchema, wonSchema } from './common';
import { PRODUCT_REPORT_REASON, PRODUCT_REPORT_RESOLUTION } from '@shop/core';

/**
 * 상품 등록·수정 계약.
 *
 * 판매가는 정가보다 클 수 없고, 슬러그는 URL 에 그대로 들어가므로 형식을 제한한다.
 */

/**
 * 상태 목록은 **core 하나만 본다.**
 *
 * 여기 따로 적어 두었더니 core 에 상태를 더할 때 이쪽이 남았다. 그러면
 * 계약이 통과시키는 값과 정책이 아는 값이 갈라지고, 갈라진 줄은 아무도
 * 모른다 — 이 작업이 고치려는 결함과 같은 모양이다.
 */
export const PRODUCT_STATUS = CORE_PRODUCT_STATUS;
export type ProductStatusInput = CoreProductStatus;
export const PRODUCT_STATUS_LABEL = CORE_PRODUCT_STATUS_LABEL;

const slugSchema = z
  .string()
  .trim()
  .min(2, 'valid.tooShortChars')
  .max(PRODUCT_SLUG_MAX, 'valid.tooLongChars')
  // URL 에 그대로 들어간다. 한글·공백·대문자를 허용하면 인코딩된 주소가 되고
  // 공유했을 때 읽을 수 없다.
  .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'valid.slugFormat');

/**
 * 상품 필드. **기본값을 여기 두지 않는다.**
 *
 * 부분 수정 스키마는 이 모양에 .partial() 을 씌워 만드는데, Zod 의 .partial()
 * 은 .default() 를 걷어내지 않는다. 기본값을 여기 두면 이름만 고치는 요청에도
 * `salePrice: null`, `description: ''` 이 딸려 들어가 **보내지 않은 필드가
 * 조용히 지워진다.** 기본값은 등록 스키마에만 붙인다.
 */
const productShape = {
  slug: slugSchema,
  name: z.string().trim().min(1, 'valid.productNameRequired').max(PRODUCT_NAME_MAX, 'valid.tooLongChars'),
  description: z.string().trim().max(4000, 'valid.tooLongChars'),
  brandId: cuidSchema,
  categoryId: cuidSchema,
  listPrice: wonSchema,
  /** null 이면 할인 없이 정가로 판다 */
  salePrice: wonSchema.nullable(),
  /**
   * 예약 할인(타임세일)의 창. **얼마에** 는 `salePrice`, **언제** 는 이 둘이다.
   *
   * 구간은 `[시작, 끝)` — 끝 시각 그 순간부터 정가다. 시작이 null 이면 "지금부터"(예전처럼 바로
   * 걸린 할인), 끝이 null 이면 "끝이 없다". 판정은 core 의 `sellingPriceOf` 한 곳에 있다.
   */
  saleStartsAt: z.string().datetime({ offset: true, error: 'valid.dateFormat' }).nullable(),
  saleEndsAt: z.string().datetime({ offset: true, error: 'valid.dateFormat' }).nullable(),
  /**
   * 한 주문에 살 수 있는 최대 수량. null 이면 한도가 없다.
   *
   * **0 은 받지 않는다** — 그것은 "못 산다" 이고, 그 말은 판매 상태(HIDDEN·SOLD_OUT)가 한다.
   * 한도를 0 으로 적어 두면 장바구니에서는 품절처럼 보이는데 상품은 매대에 서 있다.
   */
  maxPerOrder: z.int().min(1, 'valid.tooSmall').max(STOCK_MAX, 'valid.tooBig').nullable(),
  /**
   * 한 계정이 **통틀어** 살 수 있는 최대 수량. null 이면 한도가 없다.
   *
   * 1회 한도와 함께 적을 수 있다 — "한 번에 2개, 통틀어 4개" 는 흔한 조합이다.
   */
  maxPerUser: z.int().min(1, 'valid.tooSmall').max(STOCK_MAX, 'valid.tooBig').nullable(),
  status: z.enum(PRODUCT_STATUS),
};

const priceRule = {
  check: (v: { listPrice: number; salePrice: number | null }) =>
    v.salePrice === null || v.salePrice <= v.listPrice,
  message: 'valid.salePriceOverList',
  path: ['salePrice'] as const,
};

/**
 * 창의 규칙 — 등록과 수정이 같은 것을 쓴다.
 *
 * **글자로 견주지 않는다.** ISO 는 `+09:00` 과 `Z` 가 같은 시각을 다르게 적으므로 사전순 비교가
 * 틀릴 수 있다 — 시각으로 읽어서 견준다.
 */
const windowNeedsPrice = {
  check: (v: {
    salePrice?: number | null | undefined;
    saleStartsAt?: string | null | undefined;
    saleEndsAt?: string | null | undefined;
  }) =>
    v.salePrice !== null || ((v.saleStartsAt ?? null) === null && (v.saleEndsAt ?? null) === null),
  message: 'valid.saleWindowNeedsPrice',
  path: ['salePrice'] as const,
};

const windowOrder = {
  /*
   * **규칙은 한 곳에 있다.** 배너·기획전이 쓰는 그 규칙이다(`hasValidWindow`) — 세 군데에 따로
   * 적혀 있던 것을 모았다. 칸 이름만 여기서 맞춰 준다.
   */
  check: (v: { saleStartsAt?: string | null | undefined; saleEndsAt?: string | null | undefined }) =>
    hasValidWindow({ startsAt: v.saleStartsAt, endsAt: v.saleEndsAt }),
  message: 'valid.saleWindowOrder',
  path: ['saleEndsAt'] as const,
};

export const createProductSchema = z
  .object({
    ...productShape,
    description: productShape.description.default(''),
    salePrice: productShape.salePrice.default(null),
    saleStartsAt: productShape.saleStartsAt.default(null),
    saleEndsAt: productShape.saleEndsAt.default(null),
    maxPerOrder: productShape.maxPerOrder.default(null),
    maxPerUser: productShape.maxPerUser.default(null),
  })
  .refine(priceRule.check, { message: priceRule.message, path: [...priceRule.path] })
  .refine(windowNeedsPrice.check, { message: windowNeedsPrice.message, path: [...windowNeedsPrice.path] })
  .refine(windowOrder.check, { message: windowOrder.message, path: [...windowOrder.path] });
export type CreateProductInput = z.infer<typeof createProductSchema>;

/** 수정은 부분 갱신을 허용한다. 보내지 않은 필드는 그대로 둔다. */
export const updateProductSchema = z
  .object(productShape)
  .partial()
  .refine(
    (v) =>
      v.listPrice === undefined ||
      v.salePrice === undefined ||
      v.salePrice === null ||
      v.salePrice <= v.listPrice,
    { message: priceRule.message, path: [...priceRule.path] },
  )
  /*
   * **부분 수정은 보낸 것만 본다.** 창만 보내고 할인가는 안 보낸 요청은 여기서 판단할 수 없다 —
   * 저장된 값과 합친 뒤에야 알 수 있고, 그 판단은 쓰기 경로가 한다(`manage-product`).
   */
  .refine((v) => v.salePrice === undefined || windowNeedsPrice.check(v), {
    message: windowNeedsPrice.message,
    path: [...windowNeedsPrice.path],
  })
  .refine(windowOrder.check, { message: windowOrder.message, path: [...windowOrder.path] });
export type UpdateProductInput = z.infer<typeof updateProductSchema>;

/** 재고는 상품과 따로 고친다. 가격 수정과 재고 조정은 성격이 다른 일이다. */
export const updateStockSchema = z.object({
  variants: z
    .array(
      z.object({
        variantId: cuidSchema,
        stock: z.int().min(0, 'valid.stockMin').max(STOCK_MAX, 'valid.tooBig'),
        isActive: z.boolean().optional(),
        /**
         * 읽었을 때의 재고. 주면 **지금도 이 값일 때만** 쓴다 — 읽은 뒤 팔린 수량을 덮어써서 없는
         * 물건을 만들지 않게. 안 주면 덮어쓴다(실사 결과를 그대로 넣는 경우).
         */
        expectedStock: z.int().min(0, 'valid.stockMin').max(STOCK_MAX, 'valid.tooBig').optional(),
      }),
    )
    .min(1, 'valid.tooFewItems')
    .max(200, 'valid.tooManyItems'),
});
export type UpdateStockInput = z.infer<typeof updateStockSchema>;

/**
 * 옵션(변형) 추가.
 *
 * 옵션이 하나도 없는 상품은 살 수 없다. 등록 직후 반드시 하나는 만들어야 하므로
 * 재고 조정과 별개의 계약으로 둔다.
 */
export const createVariantSchema = z.object({
  // SKU 는 창고·정산에서 사람이 읽고 옮겨 적는 값이다. 대소문자가 섞이면
  // 같은 물건이 두 개로 갈린다.
  sku: z
    .string()
    .trim()
    .min(2, 'valid.tooShortChars')
    .max(VARIANT_SKU_MAX, 'valid.tooLongChars')
    .regex(/^[A-Z0-9][A-Z0-9-]*$/, 'valid.upperSlugFormat'),
  optionLabel: z.string().trim().min(1, 'valid.optionNameRequired').max(60, 'valid.tooLongChars'),
  stock: z.int().min(0, 'valid.stockMin').max(STOCK_MAX, 'valid.tooBig').default(0),
});

export const PRODUCT_ERROR = [
  'SLUG_TAKEN', 'BRAND_NOT_ALLOWED', 'PRODUCT_NOT_FOUND', 'CATEGORY_NOT_FOUND', 'SKU_TAKEN',
  'PUBLISH_NOT_ALLOWED', 'NOT_AWAITING_REVIEW', 'REJECT_REASON_REQUIRED', 'RETURN_ADDRESS_REQUIRED',
  'ALREADY_ARCHIVED', 'NOT_ARCHIVED', 'RESTORE_NOT_ALLOWED',
  'STOCK_CHANGED', 'SALE_WINDOW_INVALID', 'SALE_PRICE_ABOVE_LIST',
] as const;
export type ProductErrorCode = (typeof PRODUCT_ERROR)[number];

export const PRODUCT_ERROR_MESSAGE: Readonly<Record<ProductErrorCode, string>> = {
  SLUG_TAKEN: '이미 사용 중인 슬러그입니다',
  BRAND_NOT_ALLOWED: '이 브랜드에 상품을 등록할 권한이 없습니다',
  PRODUCT_NOT_FOUND: '상품을 찾을 수 없습니다',
  CATEGORY_NOT_FOUND: '카테고리를 찾을 수 없습니다',
  SKU_TAKEN: '이미 사용 중인 SKU 입니다',
  PUBLISH_NOT_ALLOWED: PUBLISH_ERROR.PUBLISH_NOT_ALLOWED,
  NOT_AWAITING_REVIEW: PUBLISH_ERROR.NOT_AWAITING_REVIEW,
  REJECT_REASON_REQUIRED: PUBLISH_ERROR.REJECT_REASON_REQUIRED,
  RETURN_ADDRESS_REQUIRED: PUBLISH_ERROR.RETURN_ADDRESS_REQUIRED,
  ALREADY_ARCHIVED: '이미 보관한 상품입니다',
  NOT_ARCHIVED: '보관함에 없는 상품입니다',
  RESTORE_NOT_ALLOWED: '운영진이 보관한 상품은 운영진만 되돌릴 수 있습니다',
  SALE_WINDOW_INVALID: '할인 기간을 적었으면 할인가도 있어야 합니다',
  SALE_PRICE_ABOVE_LIST: '할인가는 정가보다 클 수 없습니다',
  STOCK_CHANGED: '읽은 뒤 재고가 바뀌었습니다(그사이 팔렸거나 누가 고쳤습니다). 새로 불러와 다시 고쳐 주세요',
};

/** 상품 보관·되돌리기. 무엇을 하는지만 받는다 — 누가 했는지는 세션이 말한다 */
export const archiveProductSchema = z.object({
  action: z.enum(ARCHIVE_ACTION),
});

/** 게시 검수 결정 */
export const reviewProductSchema = z.object({
  approve: z.boolean(),
  /** 반려할 때만 쓴다. 승인에는 필요 없다. */
  reason: z.string().trim().max(500, 'valid.tooLongChars').nullable().default(null),
});

/**
 * 재고 일괄 수정 — 내려받은 재고 파일을 고쳐 올린다.
 *
 * 1MB 면 옵션 수만 줄이다. 그보다 크면 재고 파일이 아니라 다른 파일을 고른 것이다.
 */
export const bulkStockSchema = z.object({
  csv: z.string().min(1, 'valid.fileRequired').max(1_000_000, 'valid.tooLongChars'),
});

/**
 * 상품 신고.
 *
 * 사유는 고르게 한다 — 자유 입력만 받으면 분류가 안 되고, 무엇이 문제인지 매번 읽어야
 * 처리 순서를 정할 수 있다. 설명은 선택이다. 리뷰 신고와 같은 모양이고, 다른 것은 사유
 * 집합뿐이다(`PRODUCT_REPORT_REASON` — 글이 아니라 파는 물건을 가리킨다).
 */
export const reportProductSchema = z.object({
  reason: z.enum(PRODUCT_REPORT_REASON, { error: 'valid.reportReasonRequired' }),
  detail: z
    .string()
    .trim()
    .max(500, 'valid.tooLongChars')
    .nullable()
    .default(null),
});
export type ReportProductInput = z.infer<typeof reportProductSchema>;

/**
 * 상품 신고 처리.
 *
 * 둘 중 하나를 고른다 — 문제없음(`kept`)이거나 상품을 내린다(`archived`). 자유 입력을
 * 받지 않는 까닭은 이 값이 나중에 "전에 한 번 보고 넘긴 상품" 을 가리는 근거가 되기
 * 때문이다. 글자가 제각각이면 그 판정을 할 수 없다.
 */
export const resolveProductReportSchema = z.object({
  resolution: z.enum(PRODUCT_REPORT_RESOLUTION, { error: 'valid.required' }),
});
/*
 * 추론 타입은 내보내지 않는다 — 부르는 자리가 없다. 처리 창구는 스키마가 좁혀 준 값을
 * 그대로 넘기고, 받는 쪽은 core 의 `ProductReportResolution` 을 쓴다. 미리 내보내면
 * `dead-exports` 가 잡는다(실제로 잡혔다).
 */
