-- 한 계정이 통틀어 살 수 있는 최대 수량. null 이면 한도가 없다.
-- 이미 산 수량은 취소·반품으로 돌아간 줄(order_items.canceledAt)을 뺀 수다.
ALTER TABLE "products" ADD COLUMN "maxPerUser" INTEGER;
