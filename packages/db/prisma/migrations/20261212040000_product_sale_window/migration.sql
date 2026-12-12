-- 예약 할인(타임세일)의 창. salePrice 는 "얼마에", 이 둘은 "언제" 그 값으로 파는지다.
-- 구간은 [saleStartsAt, saleEndsAt) — 끝 시각 그 순간부터 정가다.
ALTER TABLE "products" ADD COLUMN "saleStartsAt" TIMESTAMP(3);
ALTER TABLE "products" ADD COLUMN "saleEndsAt" TIMESTAMP(3);

-- 경계에서 sellingPrice 칸을 뒤집는 배치와 "곧 끝나는 세일" 이 읽는다.
CREATE INDEX "products_saleEndsAt_idx" ON "products"("saleEndsAt");
