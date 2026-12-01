/**
 * 리뷰 AI 시연 데이터만 넣는다.
 *
 * `db:seed` 는 상품·쿠폰·공지까지 전부 다시 쓴다. 시연 리뷰 몇백 개를 넣으려고 운영자가
 * 어드민에서 고친 상품을 시드 값으로 되돌릴 수는 없다. 먼저 `db:seed` 가 한 번은 돌아 있어야
 * 한다(리뷰어 계정과 상품이 필요하다).
 */
import { resolve } from 'node:path';
import { config } from 'dotenv';

// seed.ts 와 같은 방식으로 저장소 루트의 .env 를 읽는다. 환경변수로 준 값이 이긴다.
config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

import { prisma } from './client';
import { seedReviewAi } from './seed-review-ai';

/** 어느 DB 를 건드리는지 먼저 밝힌다 */
function announceTarget(): void {
  let where = '(DATABASE_URL 없음)';
  try {
    const url = new URL(process.env['DATABASE_URL'] ?? '');
    where = `${url.host}${url.pathname}`;
  } catch {
    // 형식이 이상해도 여기서 멈추지 않는다. Prisma 가 곧 제대로 된 오류를 낸다.
  }
  console.log(`DB: ${where}\n`);
}

announceTarget();
console.log(JSON.stringify(await seedReviewAi()));
await prisma.$disconnect();
