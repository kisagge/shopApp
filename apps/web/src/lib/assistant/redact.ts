import 'server-only';
import type { getOrderForUser } from '~/lib/queries/orders';
import type { OrderInfo } from './port';

export type OrderForUser = NonNullable<Awaited<ReturnType<typeof getOrderForUser>>>;

/**
 * 주문을 모델에 보낼 모양으로 — **남길 필드를 골라 새로 만든다**(허용 목록).
 *
 * 주문에는 수령인·전화·주소·배송 메모·가상계좌가 들어 있다. 빼는 목록(`delete order.recipient`)으로
 * 만들면 주문 조회에 필드가 하나 늘어날 때 그대로 모델에 새어 나간다. 그래서 뺄 것을 적지 않고
 * 남길 것을 적는다.
 */
export function redactOrder(order: OrderForUser, trackingUrl: string | null): OrderInfo {
  return {
    orderNo: order.orderNo,
    status: order.status,
    placedAt: order.placedAt.toISOString(),
    items: order.items.map((item) => ({
      name: item.productName,
      option: item.optionLabel,
      quantity: item.quantity,
      subtotal: item.subtotal,
    })),
    payable: order.payable,
    carrier: order.shipment?.carrier ?? null,
    trackingNumber: order.shipment?.trackingNumber ?? null,
    trackingUrl,
  };
}
