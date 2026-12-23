-- 찜할 때의 파는 값. 화면이 "찜한 뒤 N% 내렸어요" 를 말하는 기준이라 한 번 적고 안 움직인다.
-- (알림의 기준 noticedPrice 는 알릴 때마다 움직인다 — 하는 일이 다르다)
ALTER TABLE "wishlist_items" ADD COLUMN "wishedPrice" INTEGER;
