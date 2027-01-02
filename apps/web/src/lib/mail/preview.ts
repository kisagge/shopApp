import 'server-only';
import type { MailMessage, MailTemplateKind } from '@shop/core';
import type { Locale } from '@shop/i18n';
import { orderMail } from '~/lib/orders/notify';
import { restockMail, inquiryAnswerMail } from './notices';
import { exchangeShippedMail } from '~/lib/orders/notify-exchange';
import { orderShippedMail, orderDeliveredMail } from '~/lib/orders/notify-shipment';
import { afterSaleMail } from '~/lib/orders/notify-after-sale';
import { accountMail } from '~/lib/account/notify-account';
import { expiringCouponMail, expiringPointsMail } from '~/lib/notifications/expiry-notice';
import type { MailWording } from './templates';

/**
 * 메일 미리보기 — **실제로 보내는 함수로** 예시 주문·상품을 넣어 만든다.
 *
 * 화면에서 문구를 흉내 내 그리면 실제 메일과 어긋나도 모른다(금액 줄이 제목 아래 어디 붙는지, 이름이 빠지면 무엇이
 * 되는지). 보내는 코드가 만든 그대로를 보여 준다. 받는 주소는 쓰지 않는다 — 보내지 않는다.
 */
/*
 * **예시 날짜는 오늘에서 센다.**
 *
 * 못 박아 두었더니 해가 지나며 전부 과거가 됐다 — 운영자가 문구를 고치러 들어오면 "입금 기한
 * 2026-09-18", "쿠폰이 2026-09-22 에 사라집니다" 같은 지난 날짜를 본다. 문구가 틀린 것으로
 * 보이고, 진짜 메일이 어떻게 나가는지는 여전히 안 보인다(이 화면의 쓸모가 그것인데).
 *
 * 시드의 창과 같은 규칙이다(seed.ts 의 `seededAt`). 그물이 양쪽을 본다 — test/seed-windows.
 */
const inDays = (days: number): Date => new Date(Date.now() + days * 24 * 60 * 60 * 1000);
const dayAfter = (days: number): string => inDays(days).toISOString().slice(0, 10);

export function previewMail(kind: MailTemplateKind, locale: Locale, wording: MailWording): MailMessage {
  const order = {
    to: 'preview@plain.test',
    buyerName: '홍길동',
    orderNo: '20260915-1234567',
    locale,
    items: [{ productName: '울 코트', optionLabel: '오트 / M', quantity: 1, unitPrice: 289_000 }],
    payable: 289_000,
    shipTo: '홍길동 · (04524) 서울 중구 세종대로 110',
  };
  switch (kind) {
    case 'ORDER_PAID':
      return orderMail('paid', order, wording);
    case 'ORDER_PENDING':
      return orderMail('pending', {
        ...order,
        virtualAccount: { bank: '국민은행', accountNumber: '123456-01-234567', dueDate: inDays(3) },
      }, wording);
    case 'ORDER_DEPOSITED':
      return orderMail('deposited', order, wording);
    case 'ORDER_SHIPPED':
      return orderShippedMail({
        to: order.to, name: order.buyerName, orderNo: order.orderNo, locale,
        shipment: { carrier: 'CJ', trackingNumber: '123456789012' },
      }, wording);
    case 'ORDER_DELIVERED':
      return orderDeliveredMail({ to: order.to, name: order.buyerName, orderNo: order.orderNo, locale }, wording);
    case 'RESTOCK':
      return restockMail({ to: order.to, productName: '울 코트', optionLabel: '오트 / M', url: 'https://plain.test/product/wool-coat', locale }, wording);
    case 'INQUIRY_ANSWERED':
      return inquiryAnswerMail({
        to: order.to, productName: '울 코트', question: 'M 사이즈 어깨 너비가 궁금합니다.',
        answer: '어깨 너비는 48cm 입니다.', url: 'https://plain.test/product/wool-coat', locale,
      }, wording);
    case 'EXCHANGE_SHIPPED':
      return exchangeShippedMail({
        to: order.to, name: order.buyerName, orderNo: order.orderNo, locale, carrier: 'CJ', trackingNumber: '123456789012',
        lines: [{ productName: '울 코트', fromOptionLabel: '오트 / M', toOptionLabel: '오트 / L', quantity: 1 }],
      }, wording);
    case 'ORDER_CANCELLED':
    case 'RETURN_APPROVED':
    case 'RETURN_REJECTED':
    case 'RETURN_WITHDRAWN':
    case 'REFUND_COMPLETED':
      return afterSaleMail({
        kind, to: order.to, name: order.buyerName, orderNo: order.orderNo, locale,
        items: [{ productName: '울 코트', optionLabel: '오트 / M', quantity: 1 }],
        ...(kind === 'RETURN_REJECTED' ? { reason: '착용 흔적이 있어 반품을 받을 수 없습니다.' } : {}),
        ...(kind === 'RETURN_WITHDRAWN' ? { reason: '보내 주신 물건이 오지 않아 신청을 무릅니다.' } : {}),
        ...(kind === 'RETURN_APPROVED' || kind === 'RETURN_REJECTED' || kind === 'RETURN_WITHDRAWN'
          ? { returnType: 'RETURN' as const } : {}),
        ...(kind === 'RETURN_APPROVED'
          ? { returnTo: ['스튜디오눈 반품담당 · (04799) 서울 성동구 성수이로 00 스튜디오눈 물류창고 1층 · 010-0000-0101'] }
          : {}),
        ...(kind === 'ORDER_CANCELLED' || kind === 'REFUND_COMPLETED'
          ? { money: { refunded: 289_000, pointsReturned: 1_000, shippingDeducted: 0 } }
          : {}),
      }, wording);
    case 'POINTS_GRANTED':
    case 'POINTS_DEDUCTED':
      return accountMail({
        kind, to: order.to, name: order.buyerName, locale, points: 3_000, balance: 12_500, reason: '배송 지연 보상',
        ...(kind === 'POINTS_GRANTED' ? { expiresAt: inDays(365) } : {}),
      }, wording);
    case 'ACCOUNT_SUSPENDED':
    case 'ACCOUNT_RESTORED':
      return accountMail({
        kind, to: order.to, name: order.buyerName, locale,
        ...(kind === 'ACCOUNT_SUSPENDED' ? { reason: '결제 도용이 의심되어 확인 중입니다.' } : {}),
      }, wording);
    case 'COUPON_EXPIRING':
      return expiringCouponMail({
        to: order.to, name: order.buyerName, locale,
        coupons: [{ name: '시즌 10% 쿠폰', date: dayAfter(2) }, { name: '무료배송 쿠폰', date: dayAfter(4) }],
      }, wording);
    case 'POINTS_EXPIRING':
      return expiringPointsMail({
        to: order.to, name: order.buyerName, locale, amount: 4_500,
        days: [{ date: dayAfter(3), amount: 3_000 }, { date: dayAfter(5), amount: 1_500 }],
      }, wording);
  }
}
