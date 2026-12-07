import { describe, it, expect } from 'vitest';
import { renderedSections } from './support/page-sections';

/**
 * `Suspense` 로 내려보낸 조각은 스스로 넘어짐을 막는다.
 *
 * **`Suspense` 로 감싼다는 것은 "이것 없이도 화면이 쓸모 있다" 는 선언이다** — 먼저 그리고
 * 나중에 채우려고 그렇게 둔다. 그런데 그 조각이 던지면 오류는 가장 가까운 경계까지 올라가고,
 * 가장 가까운 것은 구역 경계(`(shop)/error.tsx`)다. 그래서 리뷰 조회 하나가 실패하면 **이미
 * 그려 보낸 상품 본문까지** "문제가 생겼습니다" 로 바뀐다. 선언과 실제가 어긋나 있었다.
 *
 * 그 선언을 지키는 자리는 `sideSection` 하나다(side-section.tsx). 여기서는 **감싸 보낸 조각이
 * 전부 그 길을 지나는지**만 본다 — 조각이 늘어나는 것은 쉽고, 그때 감싸는 것을 잊는 것도 쉽다.
 *
 * **화면이 Suspense 에 직접 넘긴 것만 본다.** 한 겹 거쳐 감싸인 안쪽 조각은 감싸는 쪽이 이미
 * 막고 있다(`<Suspense><Collections/></Suspense>` 안의 `<CollectionStrip/>`) — 안쪽까지
 * 요구하면 같은 것을 두 번 감싸게 된다. 반대쪽(막는 조각)은 `blocking-section-queries` 가 본다.
 *
 * 면제는 두지 않았다. 둘 이유가 생기면 까닭과 함께 적는다.
 */
const streamed = renderedSections().filter((section) => section.wrapped === 'direct');

describe('흘려보낸 조각', () => {
  it('감싸 보낸 조각을 실제로 찾아냈다 — 못 찾으면 아래가 헛돈다', () => {
    expect(streamed.length).toBeGreaterThan(5);
    // 조각의 소스를 못 읽었으면 아래 단정이 조용히 통과한다
    expect(streamed.filter((s) => s.source === null).map((s) => `${s.page}:${s.name}`)).toEqual([]);
  });

  it('전부 스스로 넘어짐을 막는다', () => {
    const naked = streamed
      .filter((s) => !(s.source ?? '').includes('sideSection('))
      .map((s) => `${s.page} 의 <${s.name}>`);

    expect(
      naked,
      `Suspense 로 내려보냈는데 스스로 막지 않는다:\n${naked.join('\n')}\n` +
        'sideSection(이름, async () => …) 으로 감싼다 — 넘어지면 그 자리에만 남기고 본문은 지킨다.',
    ).toEqual([]);
  });
});
