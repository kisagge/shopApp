import { formatDate, type MessageKey, type Translator } from '@shop/i18n';
import type { VisibleDigest } from '~/lib/queries/review-digest';
import type { DigestPoint, DigestSection } from '~/lib/review-ai/schema';
import { ReviewStars } from './review-stars';

const GROUPS: readonly { key: keyof DigestSection; label: MessageKey }[] = [
  { key: 'pros', label: 'reviewDigest.pros' },
  { key: 'cons', label: 'reviewDigest.cons' },
  { key: 'size', label: 'reviewDigest.size' },
];

/**
 * 리뷰 요약을 그리기만 한다 — 값을 받아 그려야 검사에서 그릴 수 있다(조회는 ReviewDigest).
 *
 * **문장마다 근거를 펼쳐 볼 수 있다.** 요약을 믿을지는 읽는 사람이 정한다 — 그러려면 무엇을
 * 보고 쓴 문장인지 볼 수 있어야 한다. 펼침은 `<details>` 다. 스크립트 없이 열리고 닫히며,
 * 열림 상태는 브라우저가 보조 기술에 알린다.
 *
 * AI 가 쓴 글이라는 것과 언제 만들었는지를 적는다. 리뷰 목록과 섞여 손님 글처럼 읽히면 안 된다.
 */
export function ReviewDigestView({ digest, t }: { digest: VisibleDigest; t: Translator }) {
  const groups = GROUPS.filter((group) => digest.section[group.key].length > 0);

  return (
    <section
      aria-labelledby="review-digest-title"
      className="mb-10 rounded-[var(--radius-lg)] border border-[var(--border)] bg-[var(--surface-1)] p-5"
    >
      <h2 id="review-digest-title" className="text-[15px] font-semibold tracking-tight">
        {t('reviewDigest.heading')}
      </h2>

      <div className="mt-4 grid gap-6 md:grid-cols-3">
        {groups.map((group) => (
          <div key={group.key}>
            <h3 className="mb-2 text-xs font-semibold text-[var(--fg-secondary)]">{t(group.label)}</h3>
            <ul className="space-y-3">
              {digest.section[group.key].map((point) => (
                <DigestPointItem key={point.text} point={point} digest={digest} t={t} />
              ))}
            </ul>
          </div>
        ))}
      </div>

      <p className="mt-5 text-[11px] text-[var(--fg-muted)]">
        {t('reviewDigest.disclosure', { date: formatDate(t.locale, digest.generatedAt) })}
      </p>
    </section>
  );
}

function DigestPointItem({ point, digest, t }: { point: DigestPoint; digest: VisibleDigest; t: Translator }) {
  return (
    <li className="text-[13px] leading-relaxed">
      <p>{point.text}</p>
      <details className="mt-1">
        <summary className="cursor-pointer text-[11px] text-[var(--fg-secondary)] underline-offset-2 hover:underline">
          {t('reviewDigest.evidence', { count: point.reviewIds.length })}
        </summary>
        <ul className="mt-2 space-y-2 border-l border-[var(--border)] pl-3">
          {point.reviewIds.map((id) => {
            const excerpt = digest.excerpts[id];
            if (!excerpt) return null;
            return (
              <li key={id} className="text-[12px] text-[var(--fg-secondary)]">
                <ReviewStars rating={excerpt.rating} />
                <p className="mt-0.5 line-clamp-3">{excerpt.content}</p>
              </li>
            );
          })}
        </ul>
      </details>
    </li>
  );
}
