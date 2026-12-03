import 'server-only';
import type { ReactNode } from 'react';
import { unstable_rethrow } from 'next/navigation';
import { reportError } from '~/lib/errors';
import { getT } from '~/lib/i18n/server';

/**
 * 곁조각 — **넘어져도 본문을 가져가지 않는다.**
 *
 * 홈과 상품 상세는 아래쪽 조각들을 `Suspense` 로 내려보낸다. 그 감싸기 자체가 "이것 없이도
 * 화면이 쓸모 있다" 는 선언이다 — 먼저 그리고 나중에 채우려고 그렇게 두었다.
 *
 * **그런데 조각이 넘어지면 화면이 통째로 날아갔다.** 조각에서 던진 오류는 가장 가까운 오류
 * 경계까지 올라가고, 가장 가까운 것은 구역 경계(`(shop)/error.tsx`)다. 그래서 리뷰 조회 하나가
 * 실패하면 **이미 그려 보낸 상품 본문까지** "문제가 생겼습니다" 로 바뀐다. 사진도 가격도 담기도
 * 멀쩡한데 아무것도 못 한다.
 *
 * 그래서 곁조각은 자기 자리에서 끝낸다. 그 자리에만 한 줄을 남기고, 본문은 그대로 둔다.
 *
 * **삼키지는 않는다.** 조용히 비어 있으면 아무도 모른다 — 운영 화면(`/admin/errors`)으로
 * 보낸다. 심각도는 `fatal` 이 아니라 `error` 다(화면이 깨진 것과는 다르다).
 */
export async function sideSection(name: string, body: () => Promise<ReactNode>): Promise<ReactNode> {
  try {
    return await body();
  } catch (error) {
    /*
     * **Next 가 흐름을 제어하려고 던진 것은 그대로 넘긴다.** `notFound()` 와 `redirect()` 는
     * 예외로 구현되어 있어서, 통째로 삼키면 넘기려던 화면이 안 넘어가고 그 자리에 "불러오지
     * 못했습니다" 가 그려진다 — getViewer 에서 겪은 그 자리와 같다.
     */
    unstable_rethrow(error);

    await reportError({
      error,
      // 조각마다 한 묶음이 된다 — 같은 조각이 자꾸 넘어지는 것이 보여야 한다
      routePath: `section:${name}`,
      routeType: 'section',
      path: `/section/${name}`,
      method: 'RENDER',
      headers: {},
    });

    return <SectionProblem message={(await getT())('section.loadFailed')} />;
  }
}

/**
 * 조각이 넘어진 자리.
 *
 * **자리를 지키지 않는다.** 뼈대(SectionSkeleton)는 높이를 미리 잡지만 여기는 반대다 — 올 것이
 * 없으니 높이를 잡아 둘 이유가 없고, 빈 상자가 길게 남으면 화면이 깨진 것처럼 보인다.
 *
 * 낭독기에는 알린다. 뼈대와 달리 이것은 **끝난 상태**이고, 보이지 않는 사람에게는 "그 자리에
 * 아무것도 없다" 와 "불러오지 못했다" 가 구분되지 않는다.
 */
function SectionProblem({ message }: { message: string }) {
  return (
    <div className="pt-16">
      <p role="alert" className="text-[13px] text-[var(--fg-muted)]">
        {message}
      </p>
    </div>
  );
}
