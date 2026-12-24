-- 나중에 살 것으로 옮긴 시각. null 이면 지금 담은 것이다.
-- 보관함의 줄은 견적에 들어가지 않고 주문되지도 않는다. 줄 수 상한은 함께 센다.
ALTER TABLE "cart_items" ADD COLUMN "savedAt" TIMESTAMP(3);
