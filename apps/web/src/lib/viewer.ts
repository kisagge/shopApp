import 'server-only';
import { cache } from 'react';
import { headers } from 'next/headers';
import { unstable_rethrow } from 'next/navigation';
import { getCurrentUser, getSessionUser, type CurrentUser, type SessionUser } from '@shop/auth/session';

/**
 * 이번 요청을 보낸 사람.
 *
 * **요청 안에서 한 번만 읽는다.** 헤더와 장바구니 동기화와 목록의 찜 표시가
 * 저마다 물으면 한 화면에 세션 조회가 세 번 나간다.
 *
 * 요청 맥락이 없으면 비로그인으로 본다 — `getLocale` 과 같은 결이다. 다만
 * Next 가 흐름을 제어하려고 던지는 것은 그대로 넘긴다.
 *
 * 못 재는 자리다 — tooling/unmeasurable.json 의 `request-scope-cache` 에 까닭을 적었다.
 */
export const getViewer = cache(async (): Promise<SessionUser | null> => {
  try {
    return await getSessionUser(await headers());
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
});

/**
 * 이 요청의 사람을 **지금 상태로** 한 번만 읽는다.
 *
 * 헤더의 역할 뱃지와 어드민 가드가 같은 것을 묻는다. 그런데 **가드는 묶여 있지 않았다** —
 * 어드민 화면 한 장을 그릴 때 레이아웃과 페이지가 저마다 `requireAdmin` 을 불러 같은 질의가
 * 두 번 나갔다(가드의 주석이 "레이아웃에서 한 번, 동작마다 또 한 번" 이라고 적은 그 구조다).
 *
 * 읽기를 여기 하나로 모으고 **넘어질 때 무엇을 할지는 부르는 쪽이 정한다** — 그 둘이 다르다.
 */
const liveUser = cache(async (): Promise<CurrentUser | null> => getCurrentUser(await headers()));

/**
 * 화면을 막는 쪽이 쓴다(어드민 가드).
 *
 * **못 읽으면 그대로 넘어진다.** 여기서 null 로 바꾸면 DB 가 한 번 흔들린 것이 "로그인하지
 * 않았다" 가 되어, 일하던 운영자가 까닭 없이 로그인 화면으로 간다 — 가드는 그 null 을 보고
 * 리다이렉트한다. 못 읽은 것과 없는 것은 다르다.
 */
export const getLiveUser = (): Promise<CurrentUser | null> => liveUser();

/**
 * 헤더가 쓰는 사람 — 역할을 **지금 상태로** 본다.
 *
 * 헤더의 역할 뱃지는 콘솔로 가는 문이다. 세션에 실린 역할로 그리면 정지된 가맹점에게 문이 그대로 남고, 눌러 보면
 * 말없이 튕긴다. 가맹점 계정일 때만 왕복이 하나 더 는다(getCurrentUser).
 *
 * **머리말 때문에 화면을 잃지 않는다.** 못 읽으면 비로그인으로 그린다 — 가드와 반대의 선택이고,
 * 그래서 같은 읽기를 쓰면서 이쪽만 삼킨다.
 */
export const getNavUser = async (): Promise<CurrentUser | null> => {
  try {
    return await liveUser();
  } catch (error) {
    unstable_rethrow(error);
    return null;
  }
};
