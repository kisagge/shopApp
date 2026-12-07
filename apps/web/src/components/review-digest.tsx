import { getVisibleDigest } from '~/lib/queries/review-digest';
import { getT } from '~/lib/i18n/server';
import { ReviewDigestView } from './review-digest-view';
import { sideSection } from './side-section';

/**
 * 리뷰 요약을 읽어 와 그리는 껍데기. 보일 것이 없으면 아무것도 그리지 않는다 —
 * 빈 제목만 남은 자리는 "요약할 것이 없다" 가 아니라 "고장 났다" 로 읽힌다.
 */
export async function ReviewDigest({ productId }: { productId: string }) {
  // 곁조각이다 — 요약 조회가 넘어져도 상품 본문은 지킨다
  return await sideSection('review-digest', async () => {
    const t = await getT();
    const digest = await getVisibleDigest(productId, t.locale);
    if (!digest) return null;
    return <ReviewDigestView digest={digest} t={t} />;
  });
}
