-- 한 주문에 살 수 있는 최대 수량. null 이면 한도가 없다.
-- 재고와 다른 말이다 — 재고는 기다리면 풀리고 한도는 기다려도 안 풀린다.
ALTER TABLE "products" ADD COLUMN "maxPerOrder" INTEGER;
