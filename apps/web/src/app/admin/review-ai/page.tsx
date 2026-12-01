import type { Metadata } from 'next';
import Link from 'next/link';
import { requireAdmin } from '~/lib/admin/guard';
import { adminDateTime } from '~/lib/admin/date-format';
import {
  getAiUsage, getDigestStatus, getFailedVerdicts, getSuspectVerdicts, SUSPECT_PAGE_SIZE,
} from '~/lib/queries/admin-review-ai';
import { ReviewAiRunButton } from '~/components/admin/review-ai-run-button';
import { PageNav } from '~/components/page-nav';

export const metadata: Metadata = { title: 'AI 검수' };
export const dynamic = 'force-dynamic';

const LABEL_TEXT: Readonly<Record<string, string>> = {
  SPAM: '광고',
  ABUSE: '욕설·모욕',
  PRIVACY: '개인정보',
  IRRELEVANT: '상품과 무관',
};

/** 근거 문구를 본문에서 찾아 강조한다. 못 찾으면 강조하지 않는다 — 엉뚱한 자리를 칠하지 않는다 */
function Highlighted({ content, evidence }: { content: string; evidence: string }) {
  const at = evidence ? content.indexOf(evidence) : -1;
  if (at < 0) return <>{content}</>;
  return (
    <>
      {content.slice(0, at)}
      <mark className="bg-accent/15 text-[var(--fg)]">{evidence}</mark>
      {content.slice(at + evidence.length)}
    </>
  );
}

/**
 * 리뷰 AI 관리 — 의심 목록, 판정 실패, 요약 상태, 호출 비용.
 *
 * **AI 는 표시만 한다.** 여기서 글을 내리지 않는다 — 처리는 기존 리뷰 관리 화면에서 사람이 한다.
 * 그 화면에는 리뷰 하나를 가리키는 주소가 없어서 상품명으로 거른 주소로 보낸다.
 *
 * 운영진만 들어온다(review:moderate). 가맹점도 review:read 를 갖고 있지만, 여기는 모든 가맹점의
 * 의심 리뷰와 플랫폼 전체의 비용을 보인다.
 */
export default async function AdminReviewAiPage({
  searchParams,
}: {
  searchParams: Promise<{ page?: string }>;
}) {
  await requireAdmin('review:moderate');
  const params = await searchParams;
  const page = Math.max(Number.parseInt(params.page ?? '1', 10) || 1, 1);

  const [suspects, failed, digests, usage] = await Promise.all([
    getSuspectVerdicts(page),
    getFailedVerdicts(),
    getDigestStatus(),
    getAiUsage(7),
  ]);


  return (
    <>
      <header className="flex min-h-17 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 sm:py-0 border-b border-[var(--border)] bg-[var(--bg)] px-4 sm:px-8">
        <div className="flex items-baseline gap-3">
          <h1 className="shrink-0 text-[19px] font-semibold tracking-tight">AI 검수</h1>
          <p className="text-[13px] text-[var(--fg-muted)]">
            AI 는 표시만 합니다 — 글을 내리는 것은 리뷰 관리에서 사람이 합니다
          </p>
        </div>
        <ReviewAiRunButton />
      </header>

      <div className="flex flex-col gap-10 p-8">
        <section aria-labelledby="usage-title">
          <h2 id="usage-title" className="mb-3 text-[15px] font-semibold">최근 7일 호출</h2>
          <dl className="grid grid-cols-2 gap-4 sm:grid-cols-4">
            {[
              ['호출', `${usage.calls.toLocaleString('ko-KR')}회`],
              ['토큰(입력/출력)', `${usage.inputTokens.toLocaleString('ko-KR')} / ${usage.outputTokens.toLocaleString('ko-KR')}`],
              ['추정 비용', usage.costUsd === null ? '알 수 없음(단가 없는 모델)' : `$${usage.costUsd.toFixed(2)}`],
              ['지연 p50 / p95', usage.p50Ms === null ? '—' : `${usage.p50Ms}ms / ${usage.p95Ms}ms`],
            ].map(([term, value]) => (
              <div key={term} className="rounded-sm border border-[var(--border)] p-3">
                <dt className="text-[11px] text-[var(--fg-secondary)]">{term}</dt>
                <dd className="mt-1 text-[14px] font-medium">{value}</dd>
              </div>
            ))}
          </dl>
          {Object.keys(usage.byOutcome).length > 0 && (
            <p className="mt-2 text-[12px] text-[var(--fg-muted)]">
              결과별: {Object.entries(usage.byOutcome).map(([outcome, n]) => `${outcome} ${n}`).join(' · ')}
            </p>
          )}
        </section>

        <section aria-labelledby="digest-title">
          <h2 id="digest-title" className="mb-3 text-[15px] font-semibold">리뷰 요약</h2>
          <p className="text-[13px]">
            최신 {digests.fresh}개 · 낡음 {digests.stale}개 · 마지막 시도 실패 {digests.failed}개
          </p>
        </section>

        <section aria-labelledby="suspect-title">
          <h2 id="suspect-title" className="mb-3 text-[15px] font-semibold">
            의심 리뷰 <span className="text-[var(--fg-muted)]">{suspects.total}건</span>
          </h2>
          {suspects.items.length === 0 ? (
            <p className="text-[13px] text-[var(--fg-muted)]">의심 판정을 받은 리뷰가 없습니다.</p>
          ) : (
            <ul className="divide-y divide-[var(--border)] border-y border-[var(--border)]">
              {suspects.items.map((item) => (
                <li key={item.reviewId} className="flex flex-col gap-2 py-4">
                  <p className="flex flex-wrap items-baseline gap-x-3 text-[12px] text-[var(--fg-secondary)]">
                    <strong className="text-accent">{LABEL_TEXT[item.label] ?? item.label}</strong>
                    <span>{item.productName}</span>
                    <time dateTime={item.createdAt.toISOString()}>{adminDateTime.format(item.createdAt)}</time>
                  </p>
                  <p className="text-[13px] leading-relaxed">
                    <Highlighted content={item.content} evidence={item.evidence} />
                  </p>
                  <p className="text-[12px] text-[var(--fg-secondary)]">AI 판단: {item.reason}</p>
                  <p className="flex gap-4 text-[12px]">
                    <Link href={`/product/${item.productSlug}`}>상품 화면에서 보기</Link>
                    <Link href={{ pathname: '/admin/reviews', query: { tab: 'all', q: item.productName } }}>
                      리뷰 관리에서 처리
                    </Link>
                  </p>
                </li>
              ))}
            </ul>
          )}
          <PageNav
            page={page}
            total={suspects.total}
            pageSize={SUSPECT_PAGE_SIZE}
            label="의심 리뷰 쪽 이동"
            hrefOf={(n) => ({ pathname: '/admin/review-ai' as const, query: n > 1 ? { page: String(n) } : {} })}
          />
        </section>

        <section aria-labelledby="failed-title">
          <h2 id="failed-title" className="mb-3 text-[15px] font-semibold">판정 실패</h2>
          {failed.length === 0 ? (
            <p className="text-[13px] text-[var(--fg-muted)]">실패한 판정이 없습니다.</p>
          ) : (
            <table className="w-full text-left text-[12px]">
              <caption className="sr-only">판정에 실패한 리뷰 — 세 번 실패하면 프롬프트가 바뀔 때까지 쉰다</caption>
              <thead>
                <tr className="border-b border-[var(--border)] text-[var(--fg-secondary)]">
                  <th scope="col" className="px-3 py-2 text-left font-medium">상품</th>
                  <th scope="col" className="px-3 py-2 text-left font-medium">시도</th>
                  <th scope="col" className="px-3 py-2 text-left font-medium">마지막 오류</th>
                </tr>
              </thead>
              <tbody>
                {failed.map((row) => (
                  <tr key={row.reviewId} className="border-b border-[var(--border)]">
                    <td className="px-3 py-2">{row.productName}</td>
                    <td className="px-3 py-2">{row.attempts}회</td>
                    <td className="px-3 py-2 text-[var(--fg-secondary)]">{row.lastError}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </section>
      </div>
    </>
  );
}
