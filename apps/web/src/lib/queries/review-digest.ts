import 'server-only';
import { prisma } from '@shop/db';
import { isAiConfigured } from '~/lib/ai/client';
import { filterSectionForDisplay, isVerdictCurrent } from '~/lib/review-ai/rules';
import { digestOutputSchema, type DigestLocale, type DigestSection } from '~/lib/review-ai/schema';

export interface DigestExcerpt {
  readonly id: string;
  readonly rating: number;
  readonly content: string;
}

export interface VisibleDigest {
  readonly section: DigestSection;
  readonly excerpts: Readonly<Record<string, DigestExcerpt>>;
  readonly generatedAt: Date;
}

/**
 * 상품 상세에 보일 요약. 없거나 보일 것이 없으면 null — 화면은 자리를 통째로 그리지 않는다.
 *
 * **그리는 순간에 한 번 더 거른다.** 요약을 만든 뒤 운영진이 내린 리뷰나 나중에 의심 판정을
 * 받은 리뷰가 다음 배치 전까지 근거 발췌로 보이면 안 된다. 근거가 다 빠진 문장은 뺀다.
 *
 * **다른 언어로 대신 보이지 않는다.** 그 언어 칸이 비었으면 null 이다 — 영어 화면에 한국어
 * 요약이 섞이는 것보다 요약이 없는 편이 낫다.
 */
export async function getVisibleDigest(productId: string, locale: DigestLocale): Promise<VisibleDigest | null> {
  if (!isAiConfigured()) return null;

  const stored = await prisma.reviewDigest.findUnique({
    where: { productId },
    select: { body: true, generatedAt: true },
  });
  if (!stored) return null;

  const parsed = digestOutputSchema.safeParse(stored.body);
  if (!parsed.success) return null;
  const section = parsed.data[locale];

  const ids = [...new Set([...section.pros, ...section.cons, ...section.size].flatMap((point) => point.reviewIds))];
  if (ids.length === 0) return null;

  const reviews = await prisma.review.findMany({
    where: { id: { in: ids }, productId, deletedAt: null, verdict: { is: { status: 'judged', label: 'OK' } } },
    select: { id: true, rating: true, content: true, editedAt: true, verdict: { select: { reviewEditedAt: true } } },
  });
  // OK 를 받은 뒤 고쳐서 아직 다시 판정되지 않은 글은 근거로 보이지 않는다
  const shown = reviews.filter((review) => review.verdict && isVerdictCurrent(review, review.verdict));

  const visible = filterSectionForDisplay(section, new Set(shown.map((review) => review.id)));
  if (!visible) return null;

  return {
    section: visible,
    excerpts: Object.fromEntries(shown.map((r) => [r.id, { id: r.id, rating: r.rating, content: r.content }])),
    generatedAt: stored.generatedAt,
  };
}
