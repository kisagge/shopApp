/**
 * `datetime-local` 입력과 ISO 사이의 변환 — **KST 로 읽고 KST 로 보여 준다.**
 *
 * 운영진은 한국 시간으로 예약한다. `datetime-local` 은 시간대를 모르는 글자(`YYYY-MM-DDTHH:mm`)를
 * 주므로, 그것을 KST 로 해석해 ISO 로 바꾸고 되돌릴 때 다시 KST 로 민다. 브라우저의 시간대를
 * 쓰면 **운영자가 어디서 접속하느냐에 따라 같은 입력이 다른 시각이 된다.**
 *
 * **같은 변환이 세 화면에 흩어져 있었다**(배너·쿠폰·기획전) — 배너는 9시간을 더해 자르고 쿠폰은
 * 접미사를 붙이는 식으로 모양도 달랐다. 여기 한 벌을 두고 셋이 가져다 쓴다. 예약 할인이 네
 * 번째였고, 네 번째를 또 적는 대신 모았다.
 */

/** ISO(또는 null)를 `datetime-local` 이 쓰는 KST 글자로 */
export function toKstInput(iso: string | Date | null | undefined): string {
  if (iso === null || iso === undefined || iso === '') return '';
  const at = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(at.getTime())) return '';
  return new Date(at.getTime() + 9 * 60 * 60 * 1000).toISOString().slice(0, 16);
}

/** `datetime-local` 글자를 KST 로 읽어 ISO 로. 빈 칸은 null 이다 */
export function fromKstInput(value: string): string | null {
  if (value === '') return null;
  const at = new Date(`${value}:00+09:00`);
  return Number.isNaN(at.getTime()) ? null : at.toISOString();
}
