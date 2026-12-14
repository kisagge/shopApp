-- 찜한 상품의 기간 한정 할인이 곧 끝난다는 알림.
ALTER TYPE "NotificationKind" ADD VALUE 'WISHLIST_SALE_ENDING';

-- 어느 세일까지 알렸는가 — 그 세일의 끝 시각. 끝 시각이 달라지면 다시 알린다.
ALTER TABLE "wishlist_items" ADD COLUMN "saleNoticedFor" TIMESTAMP(3);
