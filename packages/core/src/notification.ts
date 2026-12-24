/**
 * 알림 규칙. 순수 로직만, I/O 없음.
 *
 * **문구는 여기 없다.** 알림은 나중에 읽는 글이고 그 사이에 사용자가 언어를
 * 바꿀 수 있다 — 만들 때의 말로 굳혀 두면 그때 어긋난다. 무슨 일이 있었는지와
 * 끼울 값만 정하고, 문장은 화면이 만든다.
 */

export const NOTIFICATION_KIND = [
  /**
   * 주문이 접수됐다 / 입금 계좌를 받았다 / 입금이 확인됐다.
   *
   * **이 셋만 메일로만 나가고 있었다.** 배송·취소·환불·반품은 전부 알림함에도
   * 남는데, 가장 많이 오가고 가장 마음 졸이며 확인하는 세 가지가 빠져 있었다 —
   * 알림함을 만든 이유가 "메일은 스팸함으로 가기도 한다"(deliver.ts)인데, 정작
   * 돈이 오가는 자리에는 그 대비가 없었던 것이다.
   *
   * 가상계좌(ORDER_PENDING)가 특히 그렇다. 그 메일을 놓치면 어디로 입금할지
   * 알 길이 없었다 — 알림을 누르면 계좌가 적힌 주문 화면으로 간다.
   */
  'ORDER_PAID',
  'ORDER_PENDING',
  'ORDER_DEPOSITED',
  'ORDER_SHIPPED',
  'ORDER_DELIVERED',
  'INQUIRY_ANSWERED',
  'RESTOCKED',
  /** 운영진이 지급한 쿠폰. 받은 줄 모르면 쿠폰은 없는 것과 같다. */
  'COUPON_ISSUED',
  /**
   * 가맹점 상품의 옵션 재고가 기준 아래로 내려갔다.
   *
   * 대시보드에도 "재고 부족" 이 뜨지만 **열어야 안다.** 품절은 곧바로 매출
   * 손실이고, 재입고에는 며칠이 걸린다 — 알아채는 시점이 늦을수록 비는 날이 길다.
   */
  'STOCK_LOW',
  /**
   * 올린 상품이 매대에 올라갔다 / 되돌아왔다.
   *
   * **되돌릴 때 사유는 이미 받고 있었다.** reviewProduct 는 사유 없는 반려를
   * 막고(REJECT_REASON_REQUIRED) 그 글을 상품 행에 적어 두는데, 적어 두기만
   * 했다 — 가맹점은 자기 상품을 다시 열어 봐야 그것을 본다. 검수는 며칠 걸리는
   * 일이라 다시 열어 볼 이유가 없고, 그래서 사유를 쓴 뜻("무엇을 고쳐야 할지
   * 알려 준다")이 닿지 않았다. 사유를 알림에 실어 보낸다.
   */
  'PRODUCT_APPROVED',
  'PRODUCT_REJECTED',
  /**
   * 입점 신청이 승인됐다 / 반려됐다.
   *
   * **사유는 진작 받고 있었는데 감사 로그에만 남았다.** 상태를 바꾸는 계약은 승인이
   * 아닌 처분에 사유를 강제하는데(불이익을 주는 처분에는 이유를 남긴다), 그 글이
   * 신청한 사람에게는 한 번도 가지 않았다. 승인도 마찬가지다 — 계정과 브랜드까지
   * 만들어 놓고 아무 말도 안 해서, 신청자는 로그인해 보고서야 알았다.
   *
   * **매장 알림함으로 간다.** 반려된 사람에게는 운영 화면이 아예 없고, 승인된
   * 사람도 신청은 매장에서 했다 — 결과를 보러 갈 자리가 거기다.
   */
  'MERCHANT_APPROVED',
  'MERCHANT_REJECTED',
  /**
   * 장사하던 가게가 멈췄다 / 끝났다. 사유를 함께 싣는다.
   *
   * **멈춘 쪽이 까닭을 몰랐다.** 처분에는 사유를 받아 왔는데 그 글은 감사 로그에만 남았고, 가맹점 계정은
   * 어느 날 콘솔이 닫힌 것만 보았다. 매장 알림함으로 간다 — 그 사람들에게는 이제 운영 화면이 없다.
   */
  'MERCHANT_SUSPENDED',
  'MERCHANT_TERMINATED',
  /** 내 리뷰에 판매자가 답했다. 답은 늦게 달리는 일이 많아, 알리지 않으면 쓴 사람은 다시 와서 볼 일이 없다 */
  'REVIEW_REPLIED',
  /**
   * 교환한 상품을 보냈다. 손님은 신청한 뒤 승인·회수·발송을 기다리는데, 알리지 않으면 주문 화면을 다시 열어 봐야
   * 교환이 끝났는지 안다 — 그 사이 송장이 움직여도 모른다.
   */
  'EXCHANGE_SHIPPED',
  /** 주문(의 일부)이 취소됐다 — 운영진·배치가 했을 때. 돈이 돌아가는 일이다 */
  'ORDER_CANCELLED',
  /** 반품·교환 신청이 승인됐다 — 이제 물건을 보내면 된다 */
  'RETURN_APPROVED',
  /** 반품·교환 신청이 반려됐다 — 사유는 주문 화면에 */
  'RETURN_REJECTED',
  /**
   * 승인했던 반품·교환을 물렀다. 반려와 다른 말이다 — 손님은 승인을 받고 기다리던 중이었다.
   *
   * 교환은 승인하는 순간 바꿀 옵션의 재고를 잡으므로, 물건이 오지 않으면 그 재고가 묶인다. 무를 길을 열면서
   * 손님에게도 그 사실이 가야 한다 — 기다리던 교환이 아무 말 없이 사라지면 안 된다.
   */
  'RETURN_WITHDRAWN',
  /** 환불이 끝났다 */
  'REFUND_COMPLETED',
  /** 운영진이 적립금을 줬다 / 뺐다 — 잔액이 왜 바뀌었는지 */
  'POINTS_GRANTED',
  'POINTS_DEDUCTED',
  /** 이용 정지가 풀렸다. 정지 자체는 알림함에 남기지 않는다(core account-notice) */
  'ACCOUNT_RESTORED',
  /** 쿠폰·적립금이 한 주 안에 사라진다 — 들어와야 보이는 것을 미리 알린다 */
  'COUPON_EXPIRING',
  'POINTS_EXPIRING',
  /**
   * 찜해 둔 상품의 **기간 한정 할인이 곧 끝난다.**
   *
   * 찜은 "나중에 살 것" 이라는 표시인데, 그 나중이 **세일이 끝난 뒤**면 손님은 더 비싸게 산다.
   * 예약 할인이 생기면서 비로소 "곧 끝난다" 를 말할 수 있게 됐다 — 끝이 없는 할인에는 할 말이
   * 없다. 들어와야 보이는 것을 미리 알리는 쪽은 쿠폰·적립금 소멸과 같은 갈래라 같은 배치가 돈다.
   */
  'WISHLIST_SALE_ENDING',
  /**
   * 찜해 둔 상품의 **값이 내렸다.**
   *
   * 세일 **종료**는 알리면서 **시작**은 안 알리고 있었다 — 찜은 "나중에 살 것" 이라는 표시인데,
   * 그 나중이 올 때까지 값이 내린 줄 모르면 찜은 아무 일도 하지 않는 목록이다.
   *
   * **지난번 알려 준 값과 견준다**(찜할 때 값으로 시작한다). "정가보다 싸다" 로 재면 늘 세일
   * 중인 상품이 매일 울리고, "어제보다 싸다" 로 재면 야금야금 내릴 때마다 울린다.
   */
  'WISHLIST_PRICE_DROP',
  /**
   * **보관함("나중에 살 것")에 둔 상품이 품절됐다.**
   *
   * 담아 둔 사이에 없어지는 것이 그 목록의 고유한 위험이다 — 사러 돌아왔을 때 이미 없다.
   * 값 인하는 찜이 맡고(WISHLIST_PRICE_DROP) 보관함은 품절을 맡는다: 같은 장치를 두 벌로
   * 깔지 않으면서 각 목록이 자기 위험을 말한다.
   */
  'CART_SAVED_SOLD_OUT',
  /**
   * 지난달 정산이 확정됐다 / 지급이 나갔다.
   *
   * **돈이 오갔는데 아무 말도 하지 않았다.** 마감은 배치가 새벽에 돌고, 지급은
   * 운영진이 누른다 — 둘 다 가맹점이 없는 자리에서 일어나는 일이라, 가맹점은
   * 정산 화면을 열어 뱃지가 "지급됨" 으로 바뀐 것을 보고서야 알았다. 그래서
   * "들어왔나" 를 확인하러 며칠씩 화면을 여닫게 된다.
   *
   * **금액을 알림에 싣는다.** "정산이 확정되었습니다" 만으로는 결국 화면을 열게
   * 되고, 그러면 알린 뜻이 없다.
   */
  'SETTLEMENT_CLOSED',
  'SETTLEMENT_PAID',
  /*
   * 처리할 일이 들어왔다 — 반품·교환 신청, 상품 문의, 고객센터 문의, 입점 신청.
   *
   * **운영 알림함에 처리할 일이 오지 않았다.** 알림은 가맹점에게 가는 소식(재고·검수·정산)뿐이라, 손님이 반품을
   * 신청하거나 문의를 남기거나 새 가맹점이 신청해도 누군가 목록을 열어 보기 전까지 아무도 몰랐다. 대기가 길어지는
   * 것은 대개 이 때문이다. 받는 사람은 그 일을 **처리할 수 있는 사람**이다(console-audience).
   */
  'RETURN_REQUESTED',
  'INQUIRY_RECEIVED',
  'SUPPORT_INQUIRY_RECEIVED',
  'MERCHANT_APPLIED',
  /*
   * 취소한 주문에 입금이 들어왔다 / 그 돈을 돌려주었다 — 손님에게.
   *
   * **돈을 보낸 사람이 아무 말도 듣지 못했다.** 주문은 취소된 채이고 돈은 빠져나갔는데, 돌려받으려면 계좌를
   * 알려야 한다는 것(가상계좌 환불의 PG 규칙)을 알 길이 없었다. 금액을 싣는다 — 얼마가 묶였는지가 첫 질문이다.
   */
  'LATE_DEPOSIT_RECEIVED',
  'LATE_DEPOSIT_REFUNDED',
  /** 돌려줄 입금이 생겼다 — 환불할 수 있는 운영진에게. 대시보드를 열어야만 보였다 */
  'LATE_DEPOSIT_FOUND',
  /**
   * 출고 준비 중인 주문의 배송지가 바뀌었다 — 물건을 내보내는 사람에게.
   *
   * **셋을 두었는데 셋 다 열어 봐야 보였다** — 목록의 표시, 상세의 안내, 송장 등록의 확인. 피킹을
   * 시작한 사람은 목록을 다시 열 이유가 없고, 라벨을 이미 찍었다면 그 셋을 모두 지나친다. 알림함은
   * 열어 보지 않아도 뱃지가 뜨는 유일한 자리다.
   */
  'ORDER_ADDRESS_CHANGED',
  /**
   * 보낼 반품지가 바뀌었다 — **그 주소로 보내라고 안내받은 손님에게.**
   *
   * 승인하면 주문 화면에 "이 주소로 보내 주세요" 가 뜨고 사람은 그것을 상자에 적는다. 그 뒤에 반품지가
   * 바뀌면 화면의 주소는 조용히 바뀌는데, 이미 적어 둔 사람에게는 아무 말도 가지 않았다 — 물건은 옛
   * 창고로 가고 아무도 그것을 기다리지 않는다.
   */
  'RETURN_ADDRESS_CHANGED',
  /**
   * 반품 신청이 들어왔는데 **보낼 곳이 없다** — 등록할 수 있는 사람에게.
   *
   * 반품지가 없으면 승인할 수 없다(missingReturnAddresses). 그런데 그 사실은 승인을 누르려다 막히고
   * 나서야 드러났고, 누를 생각을 안 하면 영영 드러나지 않았다 — 그사이 손님의 신청은 대기열에 갇혀
   * 있고, 손님 화면에는 "승인을 기다리는 중" 만 뜬다.
   */
  'RETURN_ADDRESS_MISSING',
] as const;
export type NotificationKind = (typeof NOTIFICATION_KIND)[number];

/**
 * **어느 화면의 알림함에 뜨는가.**
 *
 * 가맹점 계정도 사용자라 매장에 로그인할 수 있다. 가르지 않으면 매장 머리의
 * 알림 뱃지에 "재고 부족" 이 뜨는데, 그건 **손님으로 온 자리에서 들을 말이
 * 아니다.** 반대로 운영 알림함에 "배송이 시작됐습니다" 가 뜨면 그 사람이
 * 무엇을 해야 하는지 알 수 없다.
 *
 * 둘은 겹치지 않고, 합치면 전체와 같아야 한다 — 검사가 지킨다.
 */
export const CONSOLE_NOTIFICATION_KIND = [
  'STOCK_LOW',
  // 검수 결과는 상품을 올린 사람이 들을 말이다 — 손님으로 온 자리에 뜰 것이 아니다
  'PRODUCT_APPROVED',
  'PRODUCT_REJECTED',
  // 정산은 장사의 일이다. 누르면 정산 화면으로 가니 운영 알림함이 아니면 갈 곳이 없다
  'SETTLEMENT_CLOSED',
  'SETTLEMENT_PAID',
  // 처리할 일 — 처리하는 자리가 운영 화면이다
  'RETURN_REQUESTED',
  'INQUIRY_RECEIVED',
  'SUPPORT_INQUIRY_RECEIVED',
  'MERCHANT_APPLIED',
  'LATE_DEPOSIT_FOUND',
  // 물건을 내보내는 자리에서 들을 말이다 — 손님으로 온 자리에 뜰 것이 아니다
  'ORDER_ADDRESS_CHANGED',
  // 반품지를 등록하는 자리가 운영 화면이다
  'RETURN_ADDRESS_MISSING',
] as const satisfies readonly NotificationKind[];
/**
 * 운영 알림함 안의 **할 일** — 사람이나 코드가 닫아야 끝나는 것.
 *
 * **한 알림함에 두 가지가 섞여 있다.** 하나는 할 일이고(반품 신청이 들어왔다, 재고가 비어 간다),
 * 하나는 소식이다(검수 결과, 정산 확정·지급). 둘을 같게 다루면 어느 쪽이든 손해다:
 *
 * · 열면 전부 읽음으로 만들면 **아직 처리하지 않은 일**까지 사라진다 — 뱃지가 "할 일이 몇 개" 가
 *   아니라 "들여다봤는가" 가 된다(그래서 열어도 읽음을 찍지 않게 했다)
 * · 그렇다고 전부 남기면 **소식이 영영 안 읽음으로 쌓인다** — 검수 결과·정산은 아무도 "닫을" 일이
 *   아니라서 한 줄씩 눌러 주지 않으면 그대로다. 보존 규칙도 읽은 것만 지우므로(90일) 그 줄들은
 *   영구히 남고, 뱃지는 다시 아무도 보지 않는 숫자가 된다.
 *
 * 그래서 가른다: **할 일은 남고, 소식은 열면 읽힌다.**
 */
export const CONSOLE_TODO_KIND = [
  'STOCK_LOW',
  'RETURN_REQUESTED',
  'INQUIRY_RECEIVED',
  'SUPPORT_INQUIRY_RECEIVED',
  'MERCHANT_APPLIED',
  'LATE_DEPOSIT_FOUND',
  'ORDER_ADDRESS_CHANGED',
  'RETURN_ADDRESS_MISSING',
] as const satisfies readonly (typeof CONSOLE_NOTIFICATION_KIND)[number][];

/**
 * 운영 알림함 안의 **소식** — 보고 지나가는 것. 할 일의 나머지다.
 *
 * 빼서 만든다(손으로 적지 않는다): 둘을 각자 적으면 종류를 새로 더할 때 어느 쪽에도 안 들어가거나
 * 양쪽에 들어가는 칸이 생긴다 — 검사가 그것을 보지만, 애초에 그럴 수 없게 두는 편이 낫다.
 */
export const CONSOLE_NEWS_KIND = CONSOLE_NOTIFICATION_KIND.filter(
  (kind): kind is Exclude<(typeof CONSOLE_NOTIFICATION_KIND)[number], (typeof CONSOLE_TODO_KIND)[number]> =>
    !(CONSOLE_TODO_KIND as readonly string[]).includes(kind),
);

export const CUSTOMER_NOTIFICATION_KIND = NOTIFICATION_KIND.filter(
  (kind): kind is Exclude<NotificationKind, (typeof CONSOLE_NOTIFICATION_KIND)[number]> =>
    !(CONSOLE_NOTIFICATION_KIND as readonly string[]).includes(kind),
);

/**
 * 재고 부족 기준. **이 이하면 부족이다.**
 *
 * 한동안 5 가 세 곳에 따로 박혀 있었다 — 상품 화면의 "N개 남음", 대시보드의
 * 재고 부족 수, 운영 상품 목록의 경고색. 알림까지 넷째로 박으면 기준을 바꿀 때
 * 반드시 갈린다: 화면은 7개부터 경고하는데 알림은 5개에서 온다.
 */
export const LOW_STOCK_THRESHOLD = 5;

/**
 * 한 옵션의 재고가 어느 칸에 있는가 — 품절 / 임박 / 넉넉.
 *
 * **숫자만 한 곳에 두는 것으로는 부족했다.** 기준(5)은 여기 모았는데 경계를 쓰는
 * 식은 저마다 적었다: 상품 목록의 "임박" 은 `0 < 재고 ≤ 5` 였고 대시보드의 "품절
 * 임박" 은 `재고 ≤ 5` 여서, 대시보드만 **이미 품절된 옵션까지** 셌다. 둘이 다른
 * 수를 말하는데 같은 이름을 달고 있었다. 품절과 임박은 할 일도 다르다 — 품절은
 * 지금 팔 수 없는 것이고, 임박은 곧 그렇게 될 것이다.
 */
export type StockLevel = 'OUT' | 'LOW' | 'OK';

export function stockLevel(stock: number, threshold: number = LOW_STOCK_THRESHOLD): StockLevel {
  if (stock <= 0) return 'OUT';
  return stock <= threshold ? 'LOW' : 'OK';
}

/**
 * 조회에 거는 같은 경계. stockLevel 과 **한 벌**이어야 대시보드의 숫자와 눌러서
 * 도착한 목록이 맞는다.
 *
 * **내보낸다.** 조회는 판정 함수가 아니라 범위가 필요하다 — Prisma 의 `stock: {...}`
 * 에 그대로 들어간다(REVIEWABLE_STATUS 와 같은 이유).
 */
export const STOCK_LEVEL_RANGE = {
  OUT: { lte: 0 },
  LOW: { gt: 0, lte: LOW_STOCK_THRESHOLD },
} as const satisfies Record<Exclude<StockLevel, 'OK'>, { gt?: number; lte: number }>;

/**
 * 이번 주문으로 **기준을 넘어 내려갔는가.**
 *
 * 넘는 순간 한 번만 알린다. "기준 이하면 알림" 으로 하면 6→5 에서 한 번,
 * 5→4 에서 또 한 번, 품절까지 **주문마다** 알림이 쌓인다 — 다섯 통째에는
 * 아무도 안 읽는다.
 *
 * 품절(0)도 따로 알리지 않는다. 기준을 넘을 때 이미 알렸고, 그 뒤로는
 * 대시보드가 보여 준다.
 */
export function crossedLowStock(
  before: number,
  after: number,
  threshold: number = LOW_STOCK_THRESHOLD,
): boolean {
  return before > threshold && after <= threshold;
}

/**
 * **기준 위로 다시 올라갔는가** — 그 옵션의 "재고 임박" 은 끝난 일이다.
 *
 * 내려갈 때 한 번 알리고(crossedLowStock) 올라올 때 한 번 닫는다. "기준보다 많으면 닫기" 로 하면
 * 10에서 8로 줄이는 평범한 수정에도 닫으려 들고, 그때는 애초에 닫을 알림이 없다.
 */
export function leftLowStock(
  before: number,
  after: number,
  threshold: number = LOW_STOCK_THRESHOLD,
): boolean {
  return before <= threshold && after > threshold;
}

export const isNotificationKind = (value: unknown): value is NotificationKind =>
  typeof value === 'string' && (NOTIFICATION_KIND as readonly string[]).includes(value);

/**
 * 머리에 띄울 개수의 상한.
 *
 * 안 읽은 것이 쌓이면 "99+" 로 접는다. 세 자리 숫자가 뱃지에 들어가면 글자가
 * 깨지고, 그보다 **정확한 개수가 더 이상 정보가 아니다** — 200개든 300개든
 * 사용자가 할 일은 같다.
 */
export const UNREAD_BADGE_MAX = 99;

export const formatUnread = (count: number): string =>
  count > UNREAD_BADGE_MAX ? `${UNREAD_BADGE_MAX}+` : String(count);

/**
 * 목록에 담아 둘 기간.
 *
 * 지난 알림을 영영 쌓아 두면 표가 계속 크고, 오래된 것은 아무도 열지 않는다.
 * 이 기간이 지난 것은 배치가 지운다.
 */
export const NOTIFICATION_RETENTION_DAYS = 90;

/** 이 시각보다 오래된 알림은 지워도 된다 */
export function notificationCutoff(now: Date, days = NOTIFICATION_RETENTION_DAYS): Date {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
}

/**
 * 알림 한 줄에 실을 사유의 길이.
 *
 * **반려 사유는 500자까지 받는다.** 그 길이를 알림 한 줄에 그대로 실으면 목록이
 * 한 건으로 가득 찬다. 알림이 하는 일은 "무슨 일이 있었는지" 를 스치며 알리는
 * 것이고, 전문은 상품 화면에 있다 — 눌러서 간다.
 */
export const NOTICE_REASON_MAX = 80;

/**
 * 사유를 알림에 실을 수 있게 줄인다.
 *
 * **줄였다는 것을 보이게 한다.** 그냥 자르면 문장이 끝난 줄 알고, 뒤에 붙은
 * 조건을 못 보고 같은 실수를 되풀이한다. 줄 바꿈도 한 칸으로 만든다 — 목록의
 * 한 줄에 들어가야 한다.
 */
export function shortenReason(reason: string, max = NOTICE_REASON_MAX): string {
  const flat = reason.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1).trimEnd()}…`;
}
