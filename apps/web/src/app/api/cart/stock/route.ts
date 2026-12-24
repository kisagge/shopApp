import { NextResponse } from 'next/server';
import { cartStockQuerySchema } from '@shop/contract';
import { getSessionUser } from '@shop/auth/session';
import { enforceRateLimit } from '~/lib/rate-limit';
import { getCartStock } from '~/lib/cart/stock';
import { validationFailed } from '~/lib/i18n/validation';

/**
 * 보관함 줄이 아직 살 수 있는가.
 *
 * 로그인 없이 연다 — 비회원도 장바구니를 쓴다. 읽기뿐이고 견적과 같은 칸으로 센다
 * (옵션 목록과 같은 자리다).
 *
 * **이름만 받는다.** 누구의 보관함인지 묻지 않고 받은 옵션의 재고만 답한다 — 남의 장바구니를
 * 엿볼 수 있는 답이 아니다(옵션 id 는 상품 화면에 이미 있다).
 */
export async function GET(request: Request): Promise<NextResponse> {
  const user = await getSessionUser(request.headers);
  const limited = await enforceRateLimit('quote', request, user?.id ?? null);
  if (limited) return limited;

  const parsed = cartStockQuerySchema.safeParse({
    variantIds: new URL(request.url).searchParams.getAll('variantId'),
  });
  if (!parsed.success) return validationFailed(parsed.error);

  return NextResponse.json(await getCartStock(parsed.data.variantIds), {
    // 재고가 담긴 답이다. 남의 캐시에 남으면 곧바로 틀린다
    headers: { 'cache-control': 'no-store' },
  });
}
