-- 가격 인하 알림의 기준값. 찜할 때의 파는 값으로 시작하고 알릴 때마다 갱신한다.
-- 옛 줄은 null — 배치가 첫 판에 조용히 기준만 잡는다(그 판에는 알리지 않는다).
ALTER TABLE "wishlist_items" ADD COLUMN "noticedPrice" INTEGER;

-- 알림 종류 하나 추가
ALTER TYPE "NotificationKind" ADD VALUE IF NOT EXISTS 'WISHLIST_PRICE_DROP';
