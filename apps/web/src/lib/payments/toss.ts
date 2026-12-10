import 'server-only';
import { z } from 'zod';
import { won, PaymentError, type PaymentGateway, type PaymentResult } from '@shop/core';

/**
 * 토스페이먼츠 어댑터.
 *
 * 테스트 키로 동작한다. 실제 돈은 움직이지 않지만 API 왕복과 에러 처리는
 * 실제와 같다 — 여기서 잘라 먹으면 프로덕션에서 처음 만나게 된다.
 */

const BASE = 'https://api.tosspayments.com/v1';

/**
 * 토스가 주는 결제 몸통. **`as` 로 믿지 않는다.**
 *
 * 전에는 `json as TossPayment` 였다. 200 인데 몸통이 깨진 경우를 실제로 먹여 보니 네 갈래였다:
 *
 *   · 몸통이 `null`(200 에 JSON 이 아닌 본문) → `TypeError`
 *   · 빈 객체·금액이 글자 → `MoneyError`
 *   · **결제 키가 없다 → 그냥 성공한다.** 주문은 PAID 가 되고 `pgPaymentKey` 는 undefined 라
 *     Prisma 가 "안 고침" 으로 읽어 null 로 남는다 — 취소·환불은 그 키로 하니 **돌려줄 길이
 *     없는 결제**가 된다.
 *   · **가상계좌가 빈 객체 → 그냥 성공한다.** 손님에게 보여 줄 계좌번호가 없다.
 *
 * 앞 둘은 PaymentError 가 아니라 날것의 오류라, 부르는 쪽의 "돈이 움직였으면 반드시 남긴다" 가
 * 발동하지 않았다. 200 이 왔다는 것은 토스가 무언가 했다는 뜻이다 — 모양이 깨졌으면 **모른다**고
 * 말해야 한다.
 *
 * `looseObject` 다 — 모르는 칸은 버리지 않는다. `rawResponse` 에 그대로 남겨야 대사할 수 있다.
 */
const tossPaymentSchema = z.looseObject({
  paymentKey: z.string().min(1),
  orderId: z.string().min(1),
  status: z.string().min(1),
  method: z.string().optional(),
  // 원화는 정수다. 소수가 오면 아래의 `won()` 이 던지는데, 그때는 이미 트랜잭션 안이다
  totalAmount: z.number().int(),
  approvedAt: z.string().nullish(),
  card: z.looseObject({ approveNo: z.string().optional() }).nullish(),
  virtualAccount: z
    .looseObject({
      bankCode: z.string().optional(),
      bank: z.string().optional(),
      // 계좌번호가 없는 가상계좌는 가상계좌가 아니다
      accountNumber: z.string().min(1),
      dueDate: z.string().optional(),
    })
    .nullish(),
});

type TossPayment = z.infer<typeof tossPaymentSchema>;

/** 실패 몸통도 믿지 않는다 — 코드가 수였던 적이 있으면 그대로 손님 화면까지 간다 */
const tossErrorSchema = z.looseObject({
  code: z.string().optional(),
  message: z.string().optional(),
});

/** 토스는 한글 method 문자열을 준다. 우리 코드값으로 좁힌다. */
function toMethod(method: string | undefined): PaymentResult['method'] {
  if (!method) return 'CARD';
  if (method.includes('가상계좌')) return 'VIRTUAL_ACCOUNT';
  if (method.includes('계좌이체')) return 'TRANSFER';
  if (method.includes('간편결제')) return 'EASY_PAY';
  return 'CARD';
}

/**
 * 날짜 글자를 날짜로. **모양이 틀리면 날짜가 없는 것으로 둔다.**
 *
 * `new Date('어제')` 는 Invalid Date 를 내는데, 그대로 저장하면 Prisma 가 쓰기에서 던진다 —
 * 승인은 났는데 반영이 실패하는 쪽으로 간다. 시각 하나 때문에 결제를 잃지 않는다. 승인 시각이
 * 비면 부르는 쪽이 `?? new Date()` 로 지금을 적는다.
 */
function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

const STATUSES = new Set([
  'READY', 'IN_PROGRESS', 'WAITING_FOR_DEPOSIT', 'DONE',
  'CANCELED', 'PARTIAL_CANCELED', 'ABORTED', 'EXPIRED',
]);

function toStatus(status: string): PaymentResult['status'] {
  return STATUSES.has(status) ? (status as PaymentResult['status']) : 'FAILED';
}

/** 5xx 와 네트워크 오류만 재시도할 만하다. 4xx 는 다시 보내도 같은 답이 온다. */
const RETRYABLE = new Set(['FAILED_INTERNAL_SYSTEM_PROCESSING', 'PROVIDER_ERROR']);

export function createTossGateway(secretKey: string): PaymentGateway {
  // 토스는 시크릿 키를 Basic auth 의 username 으로 쓰고 password 는 빈 값이다
  const auth = `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`;

  async function call(
    path: string,
    body: unknown,
    idempotencyKey?: string,
    method: 'POST' | 'GET' = 'POST',
  ): Promise<TossPayment> {
    let res: Response;
    try {
      res = await fetch(`${BASE}${path}`, {
        method,
        headers: {
          Authorization: auth,
          'Content-Type': 'application/json',
          ...(idempotencyKey ? { 'Idempotency-Key': idempotencyKey } : {}),
        },
        ...(method === 'GET' ? {} : { body: JSON.stringify(body) }),
      });
    } catch (cause) {
      // 요청이 나갔는지 알 수 없다. 재시도 가능으로 표시하되 호출부는
      // 멱등키를 반드시 붙여야 한다.
      throw new PaymentError('NETWORK_ERROR', 'PG 에 연결하지 못했습니다.', true, cause);
    }

    const json: unknown = await res.json().catch(() => null);

    if (!res.ok) {
      const parsed = tossErrorSchema.safeParse(json);
      const err = parsed.success ? parsed.data : {};
      throw new PaymentError(
        err.code ?? `HTTP_${res.status}`,
        err.message ?? 'PG 요청이 실패했습니다.',
        res.status >= 500 || RETRYABLE.has(err.code ?? ''),
        json,
      );
    }

    const payment = tossPaymentSchema.safeParse(json);
    if (!payment.success) {
      /*
       * **다시 보내도 되는 호출인지는 호출마다 다르다.**
       *
       * 승인(POST)은 안 된다. 200 이 왔으니 승인은 이미 났을 수 있고, 같은 결제 키로 다시
       * 부르면 토스가 "이미 승인된 결제" 로 거절한다 — 손님에게는 막다른 길이다. 그 길의 답은
       * 재시도가 아니라 대사이고, 부르는 쪽이 이 코드를 보고 장부에 남긴다.
       *
       * 조회(GET)와 멱등키를 든 취소는 **다시 물어도 같은 일이 한 번만 일어난다.** 입금 웹훅이
       * 이 길로 온다 — 거기서 "다시 보내지 마라" 고 하면 토스가 재전송을 멈추고, 들어온 돈이
       * 반영되지 않은 채로 남는다.
       */
      const repeatable = method === 'GET' || idempotencyKey !== undefined;
      throw new PaymentError('BAD_RESPONSE', 'PG 응답을 읽지 못했습니다.', repeatable, json);
    }
    return payment.data;
  }

  function toResult(p: TossPayment): PaymentResult {
    return {
      paymentKey: p.paymentKey,
      approvalNo: p.card?.approveNo ?? null,
      method: toMethod(p.method),
      status: toStatus(p.status),
      amount: won(p.totalAmount),
      approvedAt: toDate(p.approvedAt),
      virtualAccount: p.virtualAccount
        ? {
            bank: p.virtualAccount.bank ?? p.virtualAccount.bankCode ?? '',
            accountNumber: p.virtualAccount.accountNumber,
            dueDate: toDate(p.virtualAccount.dueDate),
          }
        : null,
      raw: p,
    };
  }

  return {
    provider: 'toss',
    async confirm({ paymentKey, orderNo, amount }) {
      // orderId 에 우리 주문번호를 넣는다. 토스가 중복 승인을 막아 준다.
      return toResult(await call('/payments/confirm', { paymentKey, orderId: orderNo, amount }));
    },
    /**
     * 결제 조회. 웹훅을 받았을 때 진짜로 그런지 확인하는 데 쓴다.
     * 본문이 아니라 이 응답이 진실이다.
     */
    async inquire(paymentKey) {
      return toResult(
        await call(`/payments/${encodeURIComponent(paymentKey)}`, null, undefined, 'GET'),
      );
    },
    async cancel({ paymentKey, amount, reason, idempotencyKey }) {
      return toResult(
        await call(
          `/payments/${encodeURIComponent(paymentKey)}/cancel`,
          { cancelReason: reason, ...(amount === null ? {} : { cancelAmount: amount }) },
          idempotencyKey,
        ),
      );
    },
  };
}
