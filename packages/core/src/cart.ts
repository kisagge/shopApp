import {
  type Won, won, ZERO, add, multiply, min, subtractToZero, percentOf, MoneyError,
} from './money';
import { calculateShipping, type ShippingPolicy, type ShippingResult } from './shipping';
import { GRADE_REWARD_PERCENT } from './grade';
import { allocateOrderLines, type LineShare } from './partial-cancel';

export interface CartLine {
  readonly variantId: string;
  readonly productName: string;
  /** 정가. 취소선으로 보여 주는 값 */
  readonly listPrice: Won;
  /**
   * 실제 판매 단가. 할인이 없으면 listPrice 와 같다.
   *
   * 할인율이 아니라 판매가를 받는다. 할인율에서 판매가를 계산하면
   * 413,000 의 30% 는 289,100 이 되는데, 국내 커머스는 289,000 처럼
   * 딱 떨어지는 값을 판매가로 정하고 할인율을 거기서 표시한다.
   */
  readonly salePrice: Won;
  readonly quantity: number;
  /** 쿠폰 적용 대상 판정에 쓴다. 전체 대상 쿠폰만 쓸 때는 없어도 된다. */
  readonly productId?: string | undefined;
  readonly brandId?: string | undefined;
  readonly categoryId?: string | undefined;
}

/**
 * 쿠폰이 어디에 붙는가.
 *
 * `null` 이면 장바구니 전체. 아니면 그 목록에 해당하는 줄에만 붙는다.
 */
export interface CouponScope {
  readonly productIds?: readonly string[] | undefined;
  readonly brandIds?: readonly string[] | undefined;
  readonly categoryIds?: readonly string[] | undefined;
}

interface CouponBase {
  readonly code: string;
  readonly minimumOrder: Won;
  /** 없으면 전체 대상 */
  readonly scope?: CouponScope | undefined;
}

export type Coupon =
  | ({ readonly kind: 'amount'; readonly value: Won } & CouponBase)
  | ({ readonly kind: 'percent'; readonly percent: number; readonly maxDiscount: Won | null } & CouponBase);

export interface CartInput {
  readonly lines: readonly CartLine[];
  readonly coupon?: Coupon | undefined;
  /** 사용하려는 포인트 */
  readonly pointsToUse?: Won | undefined;
  /** 보유 포인트 */
  readonly pointsAvailable?: Won | undefined;
  readonly isRemoteArea?: boolean | undefined;
  readonly shippingPolicy?: ShippingPolicy | undefined;
  /** 구매 확정 시 적립률(%). 기본 1% */
  readonly rewardPercent?: number | undefined;
}

export interface CartLineTotal {
  readonly variantId: string;
  readonly listSubtotal: Won;
  readonly discount: Won;
  readonly subtotal: Won;
}

export interface CartTotals {
  readonly lines: readonly CartLineTotal[];
  /** 정가 합계 */
  readonly listTotal: Won;
  /** 상품 할인 합계 */
  readonly productDiscount: Won;
  /** 상품 할인 적용 후 */
  readonly merchandiseTotal: Won;
  readonly couponDiscount: Won;
  readonly pointsUsed: Won;
  readonly shipping: ShippingResult;
  /** 실제 결제 금액 */
  readonly payable: Won;
  /** 구매 확정 시 적립 예정 포인트 */
  readonly rewardPoints: Won;
  /**
   * 줄마다 나눈 쿠폰·포인트·적립. `lines` 와 같은 순서다.
   *
   * 주문을 만들 때 줄에 박아 둔다. 나중에 줄 하나를 취소할 때 그 줄 몫을 알아야 하는데,
   * 그때 가서 나누면 어느 줄이 쿠폰 대상이었는지 이미 알 수 없다(상품의 분류가 바뀐다).
   */
  readonly allocations: readonly LineShare[];
}

/** 포인트 최소 사용 단위 */
export const MIN_POINTS_USE = won(1000);
/**
 * 등급을 모를 때 쓰는 적립률.
 *
 * 숫자를 여기 다시 적지 않는다 — 기본 등급의 적립률이 곧 이 값이다.
 * 따로 적어 두면 등급표를 고친 날 이 줄만 옛날 값으로 남고, 화면과 실제
 * 적립이 갈라진다. 그 어긋남을 한 번 겪었다.
 */
const DEFAULT_REWARD_PERCENT = GRADE_REWARD_PERCENT.BASIC;

/**
 * 할인 적용 순서는 금액이 달라지므로 정책이다.
 * 상품 할인 → 쿠폰 → 포인트 순으로 적용한다. 쿠폰은 배송비에 붙지 않고,
 * 무료배송 판정은 쿠폰·포인트 차감 전 금액(merchandiseTotal)으로 한다 —
 * 쿠폰 때문에 배송비가 되살아나면 고객이 납득하지 못한다.
 */
export function calculateCart(input: CartInput): CartTotals {
  if (input.lines.length === 0) {
    const shipping = calculateShipping({ merchandiseTotal: ZERO, isRemoteArea: false });
    return {
      lines: [], listTotal: ZERO, productDiscount: ZERO, merchandiseTotal: ZERO,
      couponDiscount: ZERO, pointsUsed: ZERO,
      shipping: { ...shipping, fee: ZERO, remainingForFree: ZERO },
      payable: ZERO, rewardPoints: ZERO, allocations: [],
    };
  }

  const lines = input.lines.map<CartLineTotal>((line) => {
    if (line.quantity < 1) {
      throw new MoneyError(`수량은 1개 이상이어야 합니다: ${line.productName}`);
    }
    if (line.salePrice > line.listPrice) {
      throw new MoneyError(`판매가가 정가보다 클 수 없습니다: ${line.productName}`);
    }
    const listSubtotal = multiply(line.listPrice, line.quantity);
    const subtotal = multiply(line.salePrice, line.quantity);
    return {
      variantId: line.variantId,
      listSubtotal,
      discount: won(listSubtotal - subtotal),
      subtotal,
    };
  });

  const listTotal = add(...lines.map((l) => l.listSubtotal));
  const productDiscount = add(...lines.map((l) => l.discount));
  const merchandiseTotal = won(listTotal - productDiscount);

  /**
   * 쿠폰이 붙는 금액.
   *
   * 대상이 정해진 쿠폰은 **그 상품 줄의 합계**에만 붙는다. 장바구니 전체를
   * 기준으로 삼으면 두 가지가 한꺼번에 잘못된다.
   * 1) 5,000원짜리 티셔츠 전용 10,000원 쿠폰이 다른 상품 값까지 깎는다.
   * 2) 최소 주문 금액을 대상 아닌 상품으로 채울 수 있다.
   */
  const couponBase = couponBaseOf(input.coupon, input.lines, lines);
  const couponDiscount = couponDiscountOf(input.coupon, couponBase);
  const afterCoupon = subtractToZero(merchandiseTotal, couponDiscount);

  const pointsUsed = resolvePoints(input.pointsToUse, input.pointsAvailable, afterCoupon);
  const afterPoints = subtractToZero(afterCoupon, pointsUsed);

  const shipping = calculateShipping({
    merchandiseTotal,
    isRemoteArea: input.isRemoteArea ?? false,
    ...(input.shippingPolicy ? { policy: input.shippingPolicy } : {}),
  });

  const payable = add(afterPoints, shipping.fee);

  // 적립은 실제로 현금이 오간 상품 금액 기준. 포인트로 결제한 몫은 적립하지 않는다.
  const rewardBase = afterPoints;
  const rewardPoints = percentOf(rewardBase, input.rewardPercent ?? DEFAULT_REWARD_PERCENT);

  const eligible = couponEligibility(input.coupon, input.lines);
  const allocations = allocateOrderLines(
    lines.map((l, i) => ({ subtotal: l.subtotal, couponEligible: eligible[i]! })),
    { couponDiscount, pointsUsed, rewardPoints },
  );

  return {
    lines, listTotal, productDiscount, merchandiseTotal,
    couponDiscount, pointsUsed, shipping, payable, rewardPoints, allocations,
  };
}

/**
 * 줄마다 쿠폰 대상인가. 대상이 정해지지 않은 쿠폰(또는 쿠폰 없음)이면 모든 줄이다.
 *
 * 합계를 내는 곳(couponBaseOf)과 줄마다 할인을 나누는 곳(allocateOrderLines)이 같은 판정을
 * 써야 한다 — 따로 판정하면 나눈 할인의 합이 실제 할인과 어긋난다.
 */
function couponEligibility(
  coupon: Coupon | undefined,
  inputLines: readonly CartLine[],
): boolean[] {
  const scope = coupon?.scope;
  if (!scope) return inputLines.map(() => true);

  const has = (list: readonly string[] | undefined, value: string | undefined) =>
    list !== undefined && list.length > 0 && value !== undefined && list.includes(value);

  // 셋 중 하나라도 걸리면 대상이다. 브랜드 전체를 열어 두고 그중 한 상품을
  // 따로 지정하는 식으로 겹쳐 쓸 수 있어야 한다.
  return inputLines.map(
    (line) =>
      has(scope.productIds, line.productId) ||
      has(scope.brandIds, line.brandId) ||
      has(scope.categoryIds, line.categoryId),
  );
}

/**
 * 이 장바구니에서 쿠폰이 걸리는 **대상 줄의 수와 그 판매가 합계**.
 *
 * 쿠폰을 왜 못 쓰는지 말하는 자리(coupon-pick 의 couponBlocker)가 쓴다. 할인을 셈하는 것과 **같은 판정**으로
 * 세야 "3,000원 더 담으면 됩니다" 가 실제로 맞는다 — 따로 세면 더 담았는데도 못 쓰는 날이 온다.
 */
export function couponCoverage(
  coupon: Coupon,
  inputLines: readonly CartLine[],
): { readonly eligibleLines: number; readonly base: Won } {
  const totals = calculateCart({ lines: inputLines }).lines;
  const eligible = couponEligibility(coupon, inputLines);
  return {
    eligibleLines: eligible.filter(Boolean).length,
    base: couponBaseOf(coupon, inputLines, totals),
  };
}

/** 쿠폰 대상 줄들의 판매가 합계. 대상이 없으면 전체 합계. */
function couponBaseOf(
  coupon: Coupon | undefined,
  inputLines: readonly CartLine[],
  totals: readonly CartLineTotal[],
): Won {
  const eligible = couponEligibility(coupon, inputLines);
  return add(...totals.filter((_, i) => eligible[i]).map((l) => l.subtotal));
}

function couponDiscountOf(coupon: Coupon | undefined, base: Won): Won {
  if (!coupon) return ZERO;
  if (base < coupon.minimumOrder) return ZERO;

  if (coupon.kind === 'amount') return min(coupon.value, base);

  const raw = percentOf(base, coupon.percent);
  const capped = coupon.maxDiscount === null ? raw : min(raw, coupon.maxDiscount);
  return min(capped, base);
}

/**
 * 실제로 쓸 포인트.
 *
 * **하한이 요청에만 걸려 있었다.** 999P 를 가진 사람이 1,000P 를 요청하면 보유한 만큼
 * 깎여 **999P 가 쓰였다** — 999P 를 그대로 요청하면 거절되는데, 1,000P 라고 적으면 통과하는
 * 셈이다. 결제 화면은 "1,000P 부터" 라고 적는다(checkout-form). 하한은 요청을 받는 창구의
 * 규칙이 아니라 **포인트를 쓸 수 있는 조건**이므로 보유에도 걸어야 한다.
 *
 * **결제할 금액까지 줄이는 것은 그대로 둔다.** 500원짜리 주문을 500P 로 전액 결제하는 길은
 * 막지 않는다 — 하한은 "잔돈처럼 쓰지 말라" 는 뜻이고, 낼 돈 전부를 포인트로 내는 것은
 * 거기에 어긋나지 않는다. 막으면 적은 금액의 주문에서는 포인트를 아예 못 쓴다.
 */
function resolvePoints(
  requested: Won | undefined,
  available: Won | undefined,
  base: Won,
): Won {
  if (requested === undefined || requested <= 0) return ZERO;
  if (requested < MIN_POINTS_USE) return ZERO;
  const owned = available ?? ZERO;
  if (owned < MIN_POINTS_USE) return ZERO;
  return min(min(requested, owned), base);
}

/**
 * 장바구니 줄에 생길 수 있는 문제.
 *
 * **계약이 아니라 여기 둔다.** 이건 값 목록이지 주고받는 모양이 아니고,
 * 화면이 이 목록으로 문구를 고른다. 계약에 두었더니 장바구니 화면이 그
 * 배열 하나 때문에 Zod 를 통째로 받고 있었다.
 *
 * 문구는 여기 없다 — 화면이 세 나라 말로 나가므로 뭐라고 부를지는 화면이
 * 정한다.
 */
export const LINE_ISSUE = [
  'NOT_FOUND', 'INACTIVE', 'SOLD_OUT', 'STOCK_REDUCED',
  /** 한 주문에 살 수 있는 수를 넘겼다 — 재고와 달리 **기다려도 안 풀린다** */
  'LIMIT_EXCEEDED',
  /** 이 계정이 살 수 있는 **누적** 수를 다 썼다 — 다음 주문에도 못 산다 */
  'USER_LIMIT_EXCEEDED',
] as const;
export type LineIssue = (typeof LINE_ISSUE)[number];

/**
 * 한 줄에서 **실제로 살 수 있는 수**와, 깎였다면 무엇 때문인가.
 *
 * 수를 깎는 것이 셋이고 **셋 다 다른 말**이다:
 *
 *   · **재고** — 기다리면 풀린다(재입고 알림이 그 자리다)
 *   · **1회 한도** — 이번 주문에서만 막힌다. 다음에 또 사면 된다
 *   · **1인 누적 한도** — 다음 주문에도 못 산다. 할 수 있는 일이 없다
 *
 * "2개 남았습니다"·"한 번에 5개까지"·"이미 다 사셨습니다" 는 손님이 할 일이 완전히 다르다.
 * 그래서 **무엇이 깎았는지**를 말한다. 둘 이상이 걸리면 **더 작은 쪽**이, 같으면 **더 풀기 쉬운
 * 쪽**이 깎은 것으로 말한다(재고 → 1회 → 누적) — 기다리면 되는 일을 "영영 안 됩니다" 로
 * 말하지 않는다.
 *
 * **누적 한도를 다 쓴 줄은 품절이 아니다.** 물건은 매대에 있다 — 그 손님만 못 사는 것이고,
 * 품절이라고 말하면 재입고 알림을 걸러 간다(그래도 안 온다).
 */
/**
 * 이 계정이 **더 살 수 있는 수** — 누적 한도가 없으면 `Infinity`.
 *
 * 수를 깎는 자리와 **재입고 알림**이 같은 규칙을 봐야 한다. 다 산 사람에게 "다시 들어왔습니다"
 * 를 보내면 알림은 가고, 사러 와서는 못 산다 — 헛걸음이다. 두 곳이 각자 세면 언젠가 어긋난다.
 */
export function purchaseHeadroom(input: {
  readonly maxPerUser?: number | null;
  readonly purchased?: number;
}): number {
  if (input.maxPerUser === null || input.maxPerUser === undefined) return Number.POSITIVE_INFINITY;
  return input.maxPerUser - (input.purchased ?? 0);
}

export function clampLineQuantity(input: {
  readonly requested: number;
  readonly stock: number;
  /** null 이면 한도가 없다 */
  readonly maxPerOrder: number | null;
  /** null 이면 누적 한도가 없다 */
  readonly maxPerUser?: number | null;
  /** 이 계정이 이미 산 수량(취소·반품으로 돌아간 것은 빼고) */
  readonly purchased?: number;
}): { readonly quantity: number; readonly issue: LineIssue | null } {
  const stock = input.stock;
  const perOrder = input.maxPerOrder ?? Number.POSITIVE_INFINITY;
  const headroom = purchaseHeadroom(input);

  const quantity = Math.min(input.requested, stock, perOrder, headroom);

  /*
   * **한 개도 못 담는 자리에서도 까닭을 가린다.**
   *
   * 한동안 여기서 품절이라고만 말했다 — 그런데 같은 상품의 다른 옵션이 1회 한도를 다 써서 0 이
   * 된 줄에도 "품절" 이 붙었다. 물건은 매대에 있고, 그 사람의 몫이나 이번 주문의 몫이 없을 뿐이다.
   * 아래 깎인 줄과 **같은 차례**로 가린다(재고 → 1회 → 누적).
   */
  if (quantity <= 0) {
    if (stock <= 0) return { quantity: 0, issue: 'SOLD_OUT' };
    if (perOrder <= 0) return { quantity: 0, issue: 'LIMIT_EXCEEDED' };
    return { quantity: 0, issue: 'USER_LIMIT_EXCEEDED' };
  }
  if (quantity >= input.requested) return { quantity, issue: null };

  // 더 풀기 쉬운 쪽부터 — 기다리면 되는 일을 "영영 안 됩니다" 로 말하지 않는다
  if (stock <= perOrder && stock <= headroom) return { quantity, issue: 'STOCK_REDUCED' };
  if (perOrder <= headroom) return { quantity, issue: 'LIMIT_EXCEEDED' };
  return { quantity, issue: 'USER_LIMIT_EXCEEDED' };
}
