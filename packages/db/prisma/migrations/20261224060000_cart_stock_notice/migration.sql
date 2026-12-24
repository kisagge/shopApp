-- 보관함 줄의 품절을 알린 시각. 표시가 없으면 매일 같은 품절을 다시 알린다.
-- 재입고되면 비운다(또 품절되면 그때 다시 알려야 한다).
ALTER TABLE "cart_items" ADD COLUMN "stockNoticedAt" TIMESTAMP(3);

ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'CART_SAVED_SOLD_OUT';
