import {
  DIGEST_LOCALES, type DigestBody, type DigestPoint, type DigestSection, type VerdictOutput,
} from './schema';

/**
 * 리뷰 AI 의 결정적인 규칙들. **모델 출력을 믿지 않는 자리**가 여기 모여 있다.
 *
 * 전부 순수 함수다 — DB 도 모델도 모른다. 그래서 단위 검사와 돌연변이로 고정할 수 있고,
 * eval 은 이 자리를 재지 않는다(설계 6.5 "그물 나누기").
 */

/**
 * 요약 입력 고르기. 최근 것과 도움순을 섞는다 — 최근 것만 보면 오래 쌓인 평판을 놓치고,
 * 도움순만 보면 최근의 변화(공급처가 바뀌어 사이즈가 달라졌다 같은)를 놓친다.
 *
 * 객체 하나로 둔다. eval 돌연변이가 이 한 줄을 바꿔 입력을 줄인다.
 */
export const DIGEST_INPUT_LIMITS = { recent: 60, helpful: 40, max: 100 } as const;

/** 요약을 만드는 최소 OK 리뷰 수. 이보다 적으면 요약이 리뷰 몇 개를 다시 읽어 주는 것에 그친다 */
export const DIGEST_MIN_REVIEWS = 5;

/** 판정이 연속으로 이만큼 실패하면 프롬프트가 바뀔 때까지 쉰다 */
export const VERDICT_MAX_ATTEMPTS = 3;

/** 요약에 보내는 리뷰. **이 넷뿐이다** — 이름·체형·사진은 보내지 않는다 */
export interface DigestCandidate {
  readonly id: string;
  readonly rating: number;
  readonly sizeFit: string | null;
  readonly content: string;
}

export function pickDigestInput(
  recent: readonly DigestCandidate[],
  helpful: readonly DigestCandidate[],
): DigestCandidate[] {
  const seen = new Set<string>();
  const picked: DigestCandidate[] = [];
  for (const review of [...recent, ...helpful]) {
    if (picked.length >= DIGEST_INPUT_LIMITS.max) break;
    if (seen.has(review.id)) continue;
    seen.add(review.id);
    // 필드를 골라 새로 만든다 — 조회가 더 많이 읽어 와도 밖으로는 넷만 나간다
    picked.push({ id: review.id, rating: review.rating, sizeFit: review.sizeFit, content: review.content });
  }
  return picked;
}

/** 공백을 하나로 접고 NFC 로 맞춘다. 모델은 줄바꿈을 공백으로 바꿔 옮기곤 한다 */
function normalize(text: string): string {
  return text.normalize('NFC').replace(/\s+/g, ' ').trim();
}

/**
 * 판정을 받아들일지. 의심 판정의 근거는 **본문에 실제로 있는 문구**여야 한다 — 그래야
 * 관리자가 그 자리를 보고 판단할 수 있고, 모델이 지어낸 근거로 글이 의심받지 않는다.
 */
export function validateVerdict(out: VerdictOutput, content: string): VerdictOutput | null {
  if (out.label === 'OK') return { ...out, evidence: '' };
  // 프롬프트는 본문의 꺾쇠를 무력화해 보낸다(prompts.ts). 모델은 본 그대로 옮기므로 되돌려 댄다 —
  // 안 되돌리면 태그를 쓴 주입 글이 '의심' 이 아니라 '판정 실패' 로 가고, 세 번이면 쉰다
  const restored = out.evidence.replaceAll('&lt;', '<').replaceAll('&gt;', '>');
  const evidence = normalize(restored);
  if (!evidence) return null;
  if (!normalize(content).includes(evidence)) return null;
  return { ...out, evidence: restored };
}

/**
 * 요약을 받아들일지. 모든 문장은 **입력에 있던 리뷰**를 근거로 가리켜야 한다.
 *
 * 모르는 id 는 빼고, 근거가 하나도 안 남은 문장은 버린다. ko 에 문장이 하나도 안 남으면
 * 요약 전체를 버린다. 두 수는 eval 의 근거 유효율에 쓴다.
 */
export function validateDigest(
  body: DigestBody,
  inputIds: ReadonlySet<string>,
): { body: DigestBody; droppedIds: number; totalIds: number } | null {
  let droppedIds = 0;
  let totalIds = 0;

  const keepPoints = (points: readonly DigestPoint[]): DigestPoint[] =>
    points.flatMap((point) => {
      totalIds += point.reviewIds.length;
      const known = point.reviewIds.filter((id) => inputIds.has(id));
      droppedIds += point.reviewIds.length - known.length;
      return known.length > 0 ? [{ text: point.text, reviewIds: known }] : [];
    });

  const keepSection = (section: DigestSection): DigestSection => ({
    pros: keepPoints(section.pros),
    cons: keepPoints(section.cons),
    size: keepPoints(section.size),
  });

  const kept = Object.fromEntries(
    DIGEST_LOCALES.map((locale) => [locale, keepSection(body[locale])]),
  ) as DigestBody;

  if (pointCount(kept.ko) === 0) return null;
  return { body: kept, droppedIds, totalIds };
}

function pointCount(section: DigestSection): number {
  return section.pros.length + section.cons.length + section.size.length;
}

export interface VerdictState {
  readonly status: 'judged' | 'failed';
  readonly attempts: number;
  readonly promptVersion: string;
  readonly reviewEditedAt: Date | null;
}

function sameTime(a: Date | null, b: Date | null): boolean {
  if (a === null || b === null) return a === b;
  return a.getTime() === b.getTime();
}

/**
 * 이 리뷰를 (다시) 판정해야 하는가.
 *
 * `updatedAt` 은 쓰지 않는다 — 도움돼요 표가 오갈 때도 갱신돼 "고쳐졌는가" 와 "건드려졌는가"
 * 가 섞인다. 글쓴이가 고친 시각인 `editedAt` 만 본다.
 */
export function needsVerdict(
  review: { readonly editedAt: Date | null },
  verdict: VerdictState | null,
  promptVersion: string,
): boolean {
  if (!verdict) return true;
  if (verdict.promptVersion !== promptVersion) return true;
  if (verdict.status === 'failed') return verdict.attempts < VERDICT_MAX_ATTEMPTS;
  return !sameTime(review.editedAt, verdict.reviewEditedAt);
}

export interface DigestState {
  readonly sourceReviewCount: number;
  readonly inputReviewIds: readonly string[];
  readonly promptVersion: string;
  readonly generatedAt: Date;
}

/**
 * 그 판정이 **지금 글**에 대한 것인가. OK 를 받은 뒤 글쓴이가 고쳤는데 아직 다시 판정되지
 * 않았으면, 지금 글은 아무도 확인하지 않은 것이다 — 광고나 개인정보로 고쳤을 수 있다.
 * 재판정은 밀릴 수 있다(한 번에 max 개, 시한). 그 사이 요약 재료로 들어가거나 근거 발췌로
 * 보이면 안 된다.
 */
export function isVerdictCurrent(review: { readonly editedAt: Date | null }, verdict: { readonly reviewEditedAt: Date | null }): boolean {
  return sameTime(review.editedAt, verdict.reviewEditedAt);
}

/**
 * 판정이 끝난 것만 라벨로 친다. 재판정에 실패하면 행에 예전 라벨이 남는데, 그 글은 지금
 * 내용으로는 아무도 확인하지 않았다. 요약 저장과 관리자 화면이 같은 기준을 쓴다.
 */
export function judgedLabel(verdict: { readonly status: string; readonly label: string | null } | null): string | null {
  return verdict?.status === 'judged' ? verdict.label : null;
}

/** 요약 입력이었던 리뷰의 지금 상태. 판정이 없으면 label 은 null */
export interface DigestInputState {
  readonly id: string;
  readonly editedAt: Date | null;
  readonly deletedAt: Date | null;
  readonly label: string | null;
}

/**
 * 요약이 낡았는가. 리뷰 수가 바뀌었거나, 프롬프트가 바뀌었거나, 입력이었던 리뷰 중 하나가
 * 고쳐지거나 지워지거나 OK 가 아니게 됐으면 낡았다. `inputs` 에 없는 입력 id 는 DB 에서
 * 사라진 것이니 지워진 것으로 본다.
 */
export function isDigestStale(
  digest: DigestState | null,
  reviewCount: number,
  inputs: readonly DigestInputState[],
  promptVersion: string,
): boolean {
  if (!digest) return true;
  if (digest.sourceReviewCount !== reviewCount) return true;
  if (digest.promptVersion !== promptVersion) return true;

  const byId = new Map(inputs.map((input) => [input.id, input]));
  return digest.inputReviewIds.some((id) => {
    const input = byId.get(id);
    if (!input) return true;
    if (input.deletedAt) return true;
    if (input.label !== 'OK') return true;
    return input.editedAt !== null && input.editedAt > digest.generatedAt;
  });
}

/**
 * 그리는 순간에 한 번 더 거른다 — 다음 배치까지 기다리지 않는다. 지워졌거나 지금 OK 가
 * 아닌 리뷰는 근거에서 빼고, 근거가 다 빠진 문장은 그리지 않는다. 남은 것이 없으면 null.
 */
export function filterSectionForDisplay(
  section: DigestSection,
  visibleIds: ReadonlySet<string>,
): DigestSection | null {
  const keep = (points: readonly DigestPoint[]): DigestPoint[] =>
    points.flatMap((point) => {
      const visible = point.reviewIds.filter((id) => visibleIds.has(id));
      return visible.length > 0 ? [{ text: point.text, reviewIds: visible }] : [];
    });

  const filtered = { pros: keep(section.pros), cons: keep(section.cons), size: keep(section.size) };
  return pointCount(filtered) > 0 ? filtered : null;
}
