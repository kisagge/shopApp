/**
 * 로컬 시드 계정.
 *
 * 시드 스크립트와 E2E 테스트가 **같은 곳을 본다.** 양쪽에 따로 적어 두면
 * 비밀번호를 바꿨을 때 테스트가 이유 없이 깨지고, 왜 깨졌는지 찾는 데
 * 시간이 든다.
 *
 * 이 파일에는 부작용이 없다 — seed-users.ts 는 임포트만 해도 시드가 돌아서
 * 테스트에서 가져올 수 없다.
 *
 * **비밀이 아니다.** 개발용 데이터베이스를 채우기 위한 고정값이고,
 * 운영 계정과는 아무 관계가 없다.
 */
export const SEED_PASSWORD = 'plain1234!';

export const SEED_ACCOUNT = {
  customer: 'demo@plain.test',
  admin: 'admin@plain.test',
  superAdmin: 'super@plain.test',
  merchant: 'contact@studionoon.test',

  /*
   * **장바구니를 쥐는 검사는 저마다 자기 손님을 쓴다.**
   *
   * 서버 장바구니는 계정에 하나뿐이고, 저장은 통째로 바꾸는 방식이다 —
   * 마지막에 보낸 목록이 곧 결과다. 그래서 두 검사가 한 계정을 나눠 쓰면
   * 한쪽이 비우는 순간 다른 쪽 장바구니가 사라진다. 그런데 이 검사들은
   * 하나같이 "먼저 비우고 담는" 것으로 시작한다.
   *
   * 실제 실패의 흔적이 그대로 남아 있다. 담기 저장은 200 으로 성공했는데,
   * 그 100ms 뒤부터 2초 동안 읽기가 계속 빈 목록이었다 — 같은 쿠키, 같은
   * 계정이다. 그 사이 어드민 검사들은 2초 안에 통과하고 있었으니 서버가
   * 느린 것도 아니었다. 누군가 지운 것이다.
   *
   * 워커를 줄여 가리는 방법도 있지만 그건 증상만 덮는다. 두 사람이 장바구니
   * 하나를 같이 쓰지 않는다는 것이 원래 규칙이다.
   */
  cartOrdering: 'cart-ordering@plain.test',
  cartPayment: 'cart-payment@plain.test',
  cartA11y: 'cart-a11y@plain.test',
  cartBudget: 'cart-budget@plain.test',
  cartLayout: 'cart-layout@plain.test',
  cartLifecycle: 'cart-lifecycle@plain.test',
  cartDeposit: 'cart-deposit@plain.test',
  cartTotal: 'cart-total@plain.test',
  cartCallback: 'cart-callback@plain.test',
  /** 줄을 고르고 수량을 바꾸고 지운다 — cart-lines */
  cartLines: 'cart-lines@plain.test',
  /**
   * **창구가 실패했을 때 빠져나갈 수 있는가** — failure-escape.
   *
   * 화면 검사가 창구를 실패시켜 본 적이 거의 없었다(명세 94개 중 하나). 그런데 이
   * 저장소에서 되풀이된 결함이 바로 거기다 — 실패가 "불러오는 중" 으로 보이고,
   * 보내는 중 표시가 안 풀리고, 금액이 없는 까닭이 둘인데 하나로 보였다.
   */
  failureEscaper: 'failure-escape@plain.test',

  /*
   * **마지막 한 개를 두 사람이 동시에 산다.** 이 둘만은 서로를 상대로 쓰는
   * 계정이라, 하나로는 검사가 성립하지 않는다 — 같은 사람이 두 번 보내는
   * 것은 경쟁이 아니라 중복이고, 그건 다른 자리(order-idempotency)가 본다.
   */
  raceBuyerA: 'race-a@plain.test',
  raceBuyerB: 'race-b@plain.test',

  /*
   * **같은 쿠폰과 같은 포인트로 두 번 결제해 본다.** 이쪽은 한 사람이다 —
   * 쿠폰도 포인트도 계정에 붙어 있어서, 두 사람으로는 겨룰 것이 없다.
   */
  doubleSpender: 'double-spend@plain.test',

  /** 주문 내역을 검색·기간으로 좁혀 본다 — 자기 주문을 만들고 찾는다 */
  orderSearch: 'order-search@plain.test',

  /** 남이 자기 주문을 열 수 있는지 본다 — order-privacy. 자기 주문을 만들어야 하므로 자기 장바구니를 쥔다 */
  orderPrivacy: 'order-privacy@plain.test',

  /** 재고를 기준 너머로 내려 가맹점 알림을 부른다 */
  lowStockBuyer: 'low-stock-buyer@plain.test',

  /** 두 줄을 사서 한 줄만 취소한다 — 자기 주문과 자기 장바구니가 있어야 한다 */
  partialCanceler: 'partial-cancel@plain.test',

  /** 한 줄짜리 주문을 통째로 무른다 — order-cancel. 자기 주문과 자기 장바구니가 있어야 한다 */
  orderCanceler: 'order-cancel@plain.test',

  /**
   * 1인 누적 한도를 **다 쓰고**, 취소해서 **몫이 돌아오는지** 본다 — purchase-limit.
   *
   * 자기 주문을 만들고 자기가 되돌리므로 남의 명세를 건드리지 않는다. 한도가 걸린 상품
   * (시드의 머플러)을 사는 유일한 계정이라, 다른 검사의 셈에 끼지도 않는다.
   */
  limitBuyer: 'limit-buyer@plain.test',

  /**
   * 찜해 둔 상품의 **값이 내리면 알림이 오고 목록이 말하는지** 본다 — price-drop.
   *
   * 자기 찜만 건드리고 끝나면 지운다. 장바구니는 쥐지 않는다.
   */
  priceWatcher: 'price-watcher@plain.test',

  /**
   * 담은 것을 **나중에 살 것**으로 옮겼다 되돌린다 — cart-saved. 자기 장바구니를 쥔다.
   */
  cartSaver: 'cart-saver@plain.test',

  /**
   * 보관함에 둔 것이 품절되면 알림을 받는다 — cart-saved-sold-out. 자기 장바구니를 쥔다.
   *
   * cartSaver 와 나누는 까닭: 둘 다 자기 장바구니를 통째로 비우고 시작하므로, 한 계정을 나눠
   * 쓰면 다른 파일이 그 사이에 비워 버린다(명세 파일끼리는 나란히 돈다).
   */
  savedStockWatcher: 'saved-stock-watcher@plain.test',

  /** 두 줄을 받고 한 줄만 반품한다 */
  partialReturner: 'partial-return@plain.test',

  /** 가맹점 상품을 받아 반품한다 — 가맹점이 승인·회수 확인하고 운영진이 환불한다 */
  merchantReturner: 'merchant-return@plain.test',

  /** 찜하고 풀고, 품절 옵션에 재입고 알림을 걸어 알림을 받는다 — wishlist-restock */
  wishlistRestock: 'wishlist-restock@plain.test',

  /** 받은 상품을 다른 사이즈로 교환한다 — exchange */
  exchanger: 'exchange@plain.test',

  /** 받은 주문을 스스로 구매확정한다 — purchase-confirm */
  purchaseConfirmer: 'purchase-confirm@plain.test',

  /** 출고 전 주문의 배송지를 고친다 — order-address. 자기 주문을 만들어야 하므로 자기 장바구니를 쥔다 */
  orderAddressEditor: 'order-address@plain.test',

  /** 장바구니에서 옵션을 바꾸고, 지난 주문을 다시 담는다 — cart-reorder. 둘 다 자기 장바구니를 쥔다 */
  reorderer: 'cart-reorder@plain.test',

  /** 자기 리뷰를 쓰고 고친다 — review-edit. 주문을 만들어야 하므로 자기 장바구니를 쥔다 */
  reviewEditor: 'review-edit@plain.test',

  /**
   * 운영진이 적립금을 손으로 지급·차감한다 — point-adjust-admin. 장바구니를 쥐지 않는다(결제에 포인트를 안 쓴다).
   * 저장된 세션은 손님 적립금 내역에 사유가 보이는지 보는 데 쓴다.
   */
  pointAdjustTarget: 'point-adjust@plain.test',

  /** 배송지를 넣고 고치고 지운다 — address-edit. 장바구니를 쥐지 않는다 */
  addressEditor: 'address-edit@plain.test',

  /** 쿠폰 받기 화면에서 쿠폰을 받는다 — coupon-download. 결제에 쓰지 않아 다른 명세의 쿠폰 고르기를 흔들지 않는다 */
  couponCollector: 'coupon-download@plain.test',

  /**
   * 운영진이 지급 창구에서 쿠폰을 **손으로 쥐어 주는** 상대 — coupon-grant-admin.
   *
   * **저장된 세션을 만들지 않는다**(STATE_FILE 에 없다). 받는 쪽 화면은 coupon-download 가 보고,
   * 여기서 보는 것은 운영 쪽 창구이므로 이 계정으로 로그인할 일이 없다 — 찾고, 고르고, 받았는지만
   * 확인한다. 쿠폰함을 보는 손님(couponCollector)과 나눠 쓰지 않는 까닭은, 거기 쿠폰이 하나 더
   * 늘면 그 명세가 보던 목록이 달라지기 때문이다.
   */
  couponGrantTarget: 'coupon-grant@plain.test',

  /**
   * 운영진이 이용 정지했다가 푼다 — user-suspension-admin.
   *
   * **저장된 세션을 만들지 않는다**(STATE_FILE 에 없다). 정지하면 세션이 지워지므로 미리 만든 세션은
   * 다른 검사에서 쓸 수 없고, 로그인 화면이 막는지가 곧 검사 대상이다.
   */
  suspendTarget: 'suspend-target@plain.test',

  /**
   * 정지된 가맹점의 담당자 — merchant-suspended.
   *
   * **저장된 세션을 만들지 않는다**(STATE_FILE 에 없다). 이 계정이 보는 것은 "콘솔이 없는 화면" 이고,
   * 명세 안에서 로그인해 그것을 본다. 승인된 가맹점(스튜디오눈)을 정지시켜 보면 그 가맹점을 쓰는
   * 다른 명세가 함께 무너진다 — 정지된 가맹점을 따로 하나 둔다.
   */
  suspendedMerchant: 'suspended-merchant@plain.test',

  /**
   * 검사가 멈춰 보는 가게("잠깐가게")의 담당자 — merchant-suspension-admin.
   *
   * **저장된 세션을 만들지 않는다**(STATE_FILE 에 없다). 검사 도중 이 계정의 콘솔이 닫히므로 미리 만든
   * 세션은 다른 검사에서 쓸 수 없고, 닫히는 그 순간이 곧 검사 대상이다.
   */
  pausableMerchant: 'pausable-merchant@plain.test',
} as const;

/** 장바구니를 쥐는 계정들. 시드와 E2E 가드가 같은 것을 본다. */
export const CART_ACCOUNTS = [
  'cartOrdering', 'cartPayment', 'cartA11y', 'cartBudget', 'cartLayout', 'cartLifecycle',
  'cartDeposit', 'cartTotal', 'cartCallback', 'cartLines', 'failureEscaper', 'raceBuyerA', 'raceBuyerB', 'doubleSpender', 'orderSearch', 'lowStockBuyer',
  'partialCanceler', 'orderCanceler', 'partialReturner', 'merchantReturner', 'wishlistRestock', 'exchanger',
  'purchaseConfirmer', 'reviewEditor', 'reorderer', 'orderPrivacy', 'orderAddressEditor',
  'limitBuyer',
  'cartSaver',
  'savedStockWatcher',
] as const satisfies readonly (keyof typeof SEED_ACCOUNT)[];
