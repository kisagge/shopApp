/**
 * 장바구니 병합 규칙. 순수 로직만.
 *
 * 비로그인으로 담아 두었다가 로그인하면 두 장바구니가 만난다.
 * 어느 쪽도 버리지 않고 합치되, **수량을 더하지 않는다.**
 */

export const MAX_QUANTITY = 99;
/**
 * 한 장바구니가 가질 수 있는 줄 수. 이보다 많으면 담은 게 아니라 쌓아 둔 것이다.
 *
 * **보관함 줄도 이 수에 든다.** 저장하는 창구와 견적이 줄을 통째로 세기 때문이다 — 보관함만
 * 따로 세려면 그 둘과 병합까지 두 벌로 갈라야 하고, 그러면 한쪽만 고쳐지는 날이 온다.
 * 대신 **쌓아 두면 담을 자리가 준다**는 사실을 화면이 말해야 한다(`cart.full`).
 */
export const MAX_CART_LINES = 50;

export interface CartLineState {
  readonly variantId: string;
  readonly quantity: number;
  readonly selected: boolean;
  /**
   * 나중에 살 것으로 옮겼는가. 없으면 지금 담은 것이다(옛 장바구니가 그렇다).
   *
   * 보관함의 줄은 **견적에 들어가지 않는다** — 그래서 고름(selected)과 함께 다룬다.
   */
  readonly saved?: boolean;
}

/**
 * 한 줄을 보관함으로 옮기거나 되돌린다.
 *
 * **옮기면 고름이 풀린다.** 보관함의 줄은 주문하지 않을 줄인데 고른 채로 두면, 전체 선택이나
 * 금액 셈에 섞여 들어간다 — "안 살 것" 이라고 말해 놓고 계산에 넣는 꼴이다. 되돌리면 다시
 * 고른다: 방금 "살 것" 으로 옮겨 놓고 또 눌러야 하면 한 걸음이 늘 뿐이다.
 */
export function setLineSaved(
  lines: readonly CartLineState[],
  variantId: string,
  saved: boolean,
): CartLineState[] {
  return lines.map((line) =>
    line.variantId === variantId ? { ...line, saved, selected: !saved } : line,
  );
}

/** 지금 담은 줄만 — 견적·주문이 보는 것 */
export const activeLines = (lines: readonly CartLineState[]): CartLineState[] =>
  lines.filter((line) => line.saved !== true);

/** 나중에 살 것 */
export const savedLines = (lines: readonly CartLineState[]): CartLineState[] =>
  lines.filter((line) => line.saved === true);

/**
 * 로컬 장바구니와 서버 장바구니를 합친다.
 *
 * 같은 옵션이 양쪽에 있으면 **큰 쪽을 쓴다. 더하지 않는다.**
 * 폰에서 2개 담고 노트북에서 1개 담았다면 원하는 건 3개가 아니라 2개다.
 * 대개 같은 물건을 다시 담은 것이지 추가로 담은 것이 아니기 때문이다.
 * 더하면 로그인할 때마다 수량이 불어난다.
 *
 * 선택 상태는 로컬을 따른다 — 방금 한 행동이 더 최근의 의사다.
 */
export function mergeCartLines(
  local: readonly CartLineState[],
  server: readonly CartLineState[],
): CartLineState[] {
  const merged = new Map<string, CartLineState>();

  for (const line of server) {
    merged.set(line.variantId, clampLine(line));
  }

  for (const line of local) {
    const existing = merged.get(line.variantId);
    merged.set(
      line.variantId,
      clampLine({
        variantId: line.variantId,
        quantity: existing ? Math.max(existing.quantity, line.quantity) : line.quantity,
        selected: line.selected,
        /*
         * **보관함도 로컬을 따른다.** 고름과 같은 까닭이다 — 방금 한 행동이 더 최근의 의사다.
         * 다른 기기에서 보관함에 넣어 둔 것을 여기서 꺼냈다면, 꺼낸 쪽이 지금 원하는 것이다.
         */
        saved: line.saved ?? false,
      }),
    );
  }

  /*
   * 넘치면 **담은 것부터 남기고, 보관함 줄을 먼저 버린다.**
   *
   * 둘은 급한 정도가 다르다 — 담은 줄은 지금 사려는 것이고 보관함은 "언젠가" 다. 자리 순서대로
   * 자르면 보관함에 쌓아 둔 것이 **지금 사려던 줄을 밀어낸다.**
   *
   * 같은 쪽끼리는 **서버에 있던 것부터 남긴다**(위에서 서버를 먼저 넣었다). 로컬은 방금 담은
   * 것이라 다시 담기 쉽지만, 서버 것은 다른 기기에서 담아 둔 것이라 되찾기 어렵다.
   */
  const all = [...merged.values()];
  return [...all.filter((l) => l.saved !== true), ...all.filter((l) => l.saved === true)]
    .slice(0, MAX_CART_LINES);
}

function clampLine(line: CartLineState): CartLineState {
  return {
    variantId: line.variantId,
    quantity: Math.min(Math.max(1, Math.floor(line.quantity)), MAX_QUANTITY),
    selected: line.selected,
    saved: line.saved ?? false,
  };
}

/** 두 장바구니가 같은 내용인가 — 불필요한 저장 요청을 막는 데 쓴다. */
/**
 * 이 옵션을 담을 자리가 남았는가.
 *
 * **담는 쪽에는 상한이 아예 없었다.** 50줄을 넘기면 견적도 저장도 창구에서 거절되는데(둘 다
 * `MAX_CART_LINES` 로 막는다), 저장 실패는 조용히 넘어가므로 장바구니가 **이 브라우저에만**
 * 남고 서버와 갈라진다 — 다른 기기에서 열면 없다.
 *
 * 이미 있는 줄은 자리를 더 쓰지 않는다. 수량만 올라간다.
 */
export function hasRoomForLine(
  lines: readonly CartLineState[],
  variantId: string,
): boolean {
  if (lines.some((l) => l.variantId === variantId)) return true;
  return lines.length < MAX_CART_LINES;
}

export function sameCart(a: readonly CartLineState[], b: readonly CartLineState[]): boolean {
  if (a.length !== b.length) return false;
  const byId = new Map(b.map((l) => [l.variantId, l]));
  return a.every((line) => {
    const other = byId.get(line.variantId);
    return (
      other?.quantity === line.quantity &&
      other.selected === line.selected &&
      (other.saved ?? false) === (line.saved ?? false)
    );
  });
}
