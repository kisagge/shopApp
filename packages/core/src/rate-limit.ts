/**
 * 요청 제한 정책.
 *
 * **여기에는 세는 코드가 없다.** 얼마나 허용할지와 남은 시간을 어떻게 셈할지만
 * 정한다 — 정책은 core, 실행은 바깥이라는 이 저장소의 결이다.
 *
 * 인증 경로는 Better Auth 가 자체 제한을 갖고 있다. 여기서 다루는 것은 그
 * 밖의 **로그인 없이도 두드릴 수 있는 쓰기 창구**다.
 */

export interface RateLimitPolicy {
  /** 창 하나에서 허용하는 횟수 */
  readonly limit: number;
  /** 창 길이(ms) */
  readonly windowMs: number;
}

const SECOND = 1000;
const MINUTE = 60 * SECOND;

/**
 * 창구마다 다른 값을 쓴다.
 *
 * 한 값으로 묶으면 어느 쪽이든 틀린다 — 이벤트 수집은 화면을 한 번 보는
 * 동안에도 여러 번 오지만, 쿠폰 발급은 사람이 한 번 누르는 동작이다.
 */
export const RATE_LIMIT = {
  /**
   * 분석 이벤트. 페이지 이동·조회·담기가 모두 여기로 온다.
   * 넉넉하게 두되, 스크립트가 테이블을 불리는 것은 막는다.
   */
  events: { limit: 120, windowMs: MINUTE },

  /**
   * 장바구니 견적. 수량을 바꿀 때마다 다시 계산한다.
   */
  quote: { limit: 60, windowMs: MINUTE },

  /**
   * 네이티브 셸이 토큰을 세션 쿠키로 되돌리는 창구.
   *
   * **앱이 뜰 때 한 번 부르는 것이 전부다.** 그러니 분당 다섯이면 넉넉하고,
   * 남는 여유는 재시도 몫이다.
   *
   * 촘촘해야 하는 이유가 따로 있다 — 여기는 **토큰을 넣어 보는 자리**다.
   * 넉넉히 열어 두면 서명을 맞혀 보는 일을 여기서 하게 된다. 서명 검증이
   * 이미 막지만, 시도 횟수를 묶어 두는 편이 낫다.
   */
  nativeSession: { limit: 5, windowMs: MINUTE },

  /**
   * 리뷰 작성. 사람이 글을 쓰는 동작이라 분당 몇 번이면 충분하다.
   * 사진이 붙으면 업로드까지 따라오므로 더더욱 촘촘할 이유가 없다.
   */
  review: { limit: 5, windowMs: MINUTE },

  /**
   * 쿠폰 발급. **선착순 쿠폰을 스크립트가 쓸어 가는 것**을 막는 자리다.
   * 초과 발급 자체는 원자적 갱신이 막지만, 남보다 빨리 여러 장을 집는 것은
   * 그것으로 막히지 않는다.
   */
  coupon: { limit: 10, windowMs: MINUTE },

  /**
   * 카탈로그 읽기. 지금은 최근 본 상품이 쓴다.
   *
   * 로그인 없이 열려 있는 읽기 창구라 값을 두긴 해야 하지만, 사람이 화면을
   * 옮길 때마다 한 번씩 부르는 정도다. 촘촘하게 잡으면 뒤로 가기를 몇 번
   * 누른 사람이 막힌다.
   */
  catalog: { limit: 60, windowMs: MINUTE },

  /**
   * 리뷰에 도움이 됐다고 누르는 것.
   *
   * 로그인해야 하고 한 글에 한 번뿐이라 크게 남길 것은 없지만, 목록을
   * 훑으며 여러 개를 누르는 것은 자연스러운 동작이라 촘촘하게 잡지 않는다.
   */
  vote: { limit: 30, windowMs: MINUTE },

  /**
   * 리뷰 신고. 사유를 고르고 누르는 동작이라 잦을 이유가 없다.
   *
   * 여기가 헐거우면 **신고가 곧 소음**이 된다 — 대기줄이 한 사람의 클릭으로
   * 채워지면 운영진이 진짜 건을 못 찾는다. 같은 리뷰 중복은 유니크 제약이
   * 막지만, 여러 리뷰를 훑으며 누르는 것은 그것으로 막히지 않는다.
   */
  report: { limit: 10, windowMs: MINUTE },

  /**
   * 상품 문의. 사람이 글을 쓰는 동작이라 리뷰와 같은 결이다.
   * 조금 더 여유를 두는 것은 사기 전에 여러 상품을 놓고 묻는 일이 있어서다.
   */
  inquiry: { limit: 8, windowMs: MINUTE },

  /**
   * CSP 위반 신고.
   *
   * **브라우저가 보내는 것이라 사람의 속도가 아니다.** 화면 하나가 막히면
   * 한 번 여는 동안 수십 건이 몰릴 수 있다. 그렇다고 조이면 정작 알아야 할
   * 첫 신고를 놓치므로, 첫 몇 건만 받고 나머지는 흘린다 — 같은 위반이
   * 백 번 와도 우리가 아는 것은 첫 번째와 같다.
   */
  cspReport: { limit: 20, windowMs: MINUTE },

  /**
   * 브라우저에서 난 오류를 받는 자리.
   *
   * **한 화면이 무너지면 오류가 몰려서 난다** — 렌더 하나가 깨지면 리렌더마다 같은 것이 또 난다. 그래서 촘촘하게
   * 잡는다: 우리가 알아야 할 것은 "이 오류가 났다" 이지 몇 번 났는지를 브라우저가 세어 주는 것이 아니다(횟수는
   * 지문별로 서버가 센다). 창구가 열려 있으므로 아무나 두드릴 수 있다는 점에서도 넉넉할 이유가 없다.
   */
  browserError: { limit: 10, windowMs: MINUTE },

  /**
   * 주문 생성.
   *
   * **여기가 헐거우면 매대가 빈다.** 주문을 만드는 순간 재고를 깎는데,
   * 결제하지 않고 버려진 주문의 재고를 되돌리는 배치는 하루에 한 번
   * 돈다(무료 요금제가 크론을 그렇게 묶는다). 기한은 30분인데 회수는
   * 24시간마다니, 그 사이에 쌓인 것은 그대로 묶여 있다.
   *
   * 사람이 결제하려고 누르는 동작이라 분당 열 번이면 넘치도록 넉넉하다.
   *
   * **다만 이것으로 다 막히지는 않는다.** 분당 열 번도 하루로 치면
   * 많다 — 진짜 상한은 회수 주기다. 요금제가 허락해 배치를 시간마다
   * 돌리면 묶이는 창이 24시간에서 1시간으로 줄어든다.
   */
  order: { limit: 10, windowMs: MINUTE },

  /**
   * 로그인한 사람의 가벼운 쓰기 — 지금은 배송지.
   *
   * 찜·재입고·장바구니는 여기 없다. (사용자, 대상) 유니크 제약이 있어
   * **몇 번을 불러도 줄이 늘지 않기 때문**이다. 배송지에는 그 제약이
   * 없어서 부르는 만큼 쌓인다.
   *
   * 사람이 주소록을 고치는 속도와는 상관없이 넉넉하게 둔다. 여기서
   * 막을 것은 사람이 아니라 줄을 불리는 스크립트다.
   */
  write: { limit: 60, windowMs: MINUTE },

  /**
   * 주문 내려받기.
   *
   * **개인정보를 한 번에 가장 많이 가져가는 창구다** — 한 파일에 수천 명의 이름·
   * 연락처·주소가 들어 있다. 사람이 누르는 속도로는 분당 몇 번이면 충분하고, 그보다
   * 잦으면 사람이 아니거나 계정이 넘어간 것이다.
   */
  orderExport: { limit: 5, windowMs: MINUTE },

  /**
   * 송장 일괄 올리기. 한 번에 수백 줄이 들어오므로 호출 자체는 드물다.
   */
  shipmentBulk: { limit: 5, windowMs: MINUTE },

  /**
   * 재고 내려받기와 일괄 수정. 옵션 수천 개를 한 번에 읽고 쓰는 창구다 — 사람은 파일을 받아
   * 고치고 올리는 데 분 단위가 걸리고, 그보다 잦으면 누가 되풀이 누르는 것이다.
   */
  stockExport: { limit: 10, windowMs: MINUTE },
  stockBulk: { limit: 5, windowMs: MINUTE },

  /** 정산 내역 내려받기. 기간·가맹점마다 한 번씩 받는 창구라 이보다 잦을 일이 없다 */
  settlementExport: { limit: 20, windowMs: MINUTE },

  /**
   * 감사 로그 내려받기. 운영진의 행적과 변경 전후 값(회원 권한·정지 사유 등)이 한 파일에 담긴다 — 주문 내려받기와
   * 같은 선으로 막는다.
   */
  auditExport: { limit: 5, windowMs: MINUTE },

  /**
   * 쇼핑 도우미. 질문 하나에 모델 호출이 일곱 번까지 나간다.
   *
   * **비용의 벽은 이것이 아니라 하루 상한이다**(apps/web 의 assistant/config) — 이 제한기는 인스턴스마다
   * 메모리에 있어 짧은 연타만 막는다. 사람이 대화하는 속도로는 분당 열이면 넉넉하다.
   */
  assistant: { limit: 10, windowMs: MINUTE },
} as const satisfies Record<string, RateLimitPolicy>;

export type RateLimitSurface = keyof typeof RATE_LIMIT;

/** 한 열쇠의 현재 상태 */
export interface RateLimitState {
  /** 이 창에서 지금까지 센 횟수 */
  readonly count: number;
  /** 창이 시작된 시각 */
  readonly windowStart: number;
}

export interface RateLimitResult {
  readonly allowed: boolean;
  /** 이번 요청까지 포함한 상태. 저장소에 그대로 다시 넣는다. */
  readonly next: RateLimitState;
  /** 남은 허용 횟수 */
  readonly remaining: number;
  /** 다시 시도해도 되는 시각까지의 초. 허용됐으면 0 */
  readonly retryAfterSeconds: number;
}

/**
 * 한 요청을 센다.
 *
 * **고정 창(fixed window)이다.** 슬라이딩 창이 더 고르지만 요청마다 시각
 * 목록을 들고 있어야 하고, 그 목록이 곧 메모리다. 창 경계에서 두 배까지
 * 몰릴 수 있다는 것을 알고 고른다 — 여기서 막으려는 것은 정교한 공격이
 * 아니라 **끊임없이 두드리는 것**이다.
 */
export function consume(
  state: RateLimitState | undefined,
  now: number,
  policy: RateLimitPolicy,
): RateLimitResult {
  const fresh = !state || now - state.windowStart >= policy.windowMs;
  const windowStart = fresh ? now : state.windowStart;
  const count = (fresh ? 0 : state.count) + 1;

  const allowed = count <= policy.limit;
  const elapsed = now - windowStart;

  return {
    allowed,
    next: { count, windowStart },
    remaining: Math.max(0, policy.limit - count),
    // 올림한다. 0.2초 남았는데 0 을 주면 곧바로 다시 두드린다.
    retryAfterSeconds: allowed ? 0 : Math.ceil((policy.windowMs - elapsed) / SECOND),
  };
}

/** 오래된 상태인가. 저장소를 비울 때 쓴다. */
export function isExpired(
  state: RateLimitState,
  now: number,
  policy: RateLimitPolicy,
): boolean {
  return now - state.windowStart >= policy.windowMs;
}
