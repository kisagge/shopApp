import 'server-only';
import { prisma, type Prisma } from '@shop/db';

/**
 * **세고 나서 쓰는 일**을 같은 범위 안에서 한 줄로 세운다.
 *
 * `count` 를 읽어 그 값으로 무언가를 정하고 쓰는 코드는, 두 요청이 겹치면 **둘 다 같은 값을
 * 본다.** 상한을 하나 넘기는 것은 애교다 — 진짜 고장은 그 셈으로 **자리를 정할 때** 난다:
 *
 *   · 배너의 `sortOrder: count` — 둘이 같은 자리 번호를 갖는다
 *   · 상품 이미지의 `sortOrder` — 같은 모양
 *   · 주소의 `count === 0` — 둘 다 "내가 첫 배송지" 라고 보고 **기본이 둘**이 된다
 *
 * 읽기 격리 수준으로는 못 막는다(다른 트랜잭션이 **새로 넣는** 줄은 막아 주지 않는다). 그래서
 * 범위를 글자로 적어 그 범위에 **자문 잠금**을 건다 — 트랜잭션이 끝나면 저절로 풀린다.
 *
 * 범위는 다툼이 나는 만큼만 좁게 적는다: 회원 한 사람(`address:<userId>`), 상품 하나
 * (`product-image:<productId>`), 전체 하나(`banner`). 좁게 적을수록 남을 기다리게 하지 않는다.
 *
 * **긴 일을 이 안에서 하지 않는다.** 파일 올리기 같은 바깥일을 트랜잭션 안에 두면 그동안 연결을
 * 쥐고 있게 된다 — 올리기는 밖에서 끝내고, 세고 쓰는 짧은 일만 여기 둔다.
 */
export async function withScopeLock<T>(
  scope: string,
  run: (tx: Prisma.TransactionClient) => Promise<T>,
): Promise<T> {
  return prisma.$transaction(async (tx) => {
    /*
     * `hashtextextended` 는 글자를 64비트 수로 바꾼다(PostgreSQL 11+). 자문 잠금은 수로만 걸 수
     * 있어 한 번 접는 것인데, 충돌이 나도 **남의 범위를 기다릴 뿐** 틀린 답이 나오지는 않는다.
     */
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${scope}, 0))`;
    return run(tx);
  });
}
