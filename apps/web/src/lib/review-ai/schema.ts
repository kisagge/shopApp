import { z } from 'zod';

/**
 * 모델이 돌려줄 모양.
 *
 * 라벨 이름은 `ReportReason` 에서 OTHER 를 뺀 넷과 같게 맞춘다 — 관리자가 AI 판정을 보고
 * 기존 신고 사유와 바로 대응시킬 수 있어야 한다.
 */
export const VERDICT_LABELS = ['OK', 'SPAM', 'ABUSE', 'PRIVACY', 'IRRELEVANT'] as const;
export type VerdictLabel = (typeof VERDICT_LABELS)[number];

export const verdictOutputSchema = z.object({
  label: z.enum(VERDICT_LABELS),
  /** 판정 근거. 리뷰 본문에서 그대로 옮긴 부분이어야 한다(OK 면 빈 문자열) */
  evidence: z.string(),
  reason: z.string(),
});
export type VerdictOutput = z.infer<typeof verdictOutputSchema>;

export const digestPointSchema = z.object({
  text: z.string(),
  /** 이 문장의 근거 리뷰. 입력에 있던 id 여야 한다 — 저장 전에 코드가 확인한다 */
  reviewIds: z.array(z.string()),
});
export type DigestPoint = z.infer<typeof digestPointSchema>;

export const digestSectionSchema = z.object({
  pros: z.array(digestPointSchema),
  cons: z.array(digestPointSchema),
  size: z.array(digestPointSchema),
});
export type DigestSection = z.infer<typeof digestSectionSchema>;

/** 세 언어를 한 번에 받는다. eval 은 ko 만 채점한다 */
export const digestOutputSchema = z.object({
  ko: digestSectionSchema,
  en: digestSectionSchema,
  ja: digestSectionSchema,
});
export type DigestBody = z.infer<typeof digestOutputSchema>;

export type DigestLocale = keyof DigestBody;
export const DIGEST_LOCALES: readonly DigestLocale[] = ['ko', 'en', 'ja'];
