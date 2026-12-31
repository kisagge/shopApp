import 'server-only';
import type { MailMessage, MailTemplateKind } from '@shop/core';
import type { Locale } from '@shop/i18n';
import { getMailer } from '@shop/mail';
import { getMailWording, type MailWording } from '~/lib/mail/templates';
import { recordNotification, type NoticeInput } from './record';

/**
 * 손님에게 알리기 — 메일 한 통과 알림함 한 줄.
 *
 * 교환 발송·취소·환불·문의 답변이 같은 순서를 따로 적고 있었다: 운영이 고친 문구를 읽고, 메일을 만들어 보내고, 실패하면
 * 적어 두고, 알림함에 남긴다. 한 곳이 순서를 바꾸면(알림을 메일 실패에 묶는 식) 다른 곳과 갈린다.
 *
 * **던지지 않는다.** 부르는 자리에서 본 일(발송·환불·답변)은 이미 끝났다. 메일이 실패해도 알림함에는 남긴다 — 메일은
 * 스팸함으로 가기도 해서, 다시 들어온 사람이 볼 자리가 있어야 한다. 알림 남기기는 스스로 실패를 삼킨다(record).
 */
export async function deliverNotice(input: {
  /**
   * 보낼 메일. 문구는 받는 사람의 말로 읽어 build 에 넘긴다. **null 이면 메일 없이 알림만.**
   *
   * **어느 쪽인지 고르는 규칙이 자리마다 한 줄씩 흩어져 있었다.** 지금 서 있는 선은 이렇다:
   *
   *   · **메일도 보낸다 — 내 것이 사라질 때.** 쿠폰 소멸, 적립금 소멸. 가만히 두면 잃고, 날짜가
   *     지나면 되돌릴 수 없다. 받는 사람이 알림함을 안 열어도 알아야 하는 쪽이다.
   *   · **알림함에만 남긴다 — 시장이 움직였을 때.** 세일 종료 임박, 가격 인하, 보관함 품절.
   *     잃는 것이 아니라 기회가 생기거나 사라진 것이고, 손님이 할 일은 "들어가서 본다" 다 —
   *     알림함이 그 자리로 데려간다. 이쪽까지 메일로 보내면 받은 편지함이 가게 소식지가 된다.
   *
   * 새 알림을 붙일 때 이 선 어느 쪽인지 먼저 정한다. 애매하면 **알림함만** 쪽이다 — 메일은
   * 되돌릴 수 없고(보낸 것은 못 거둔다) 수신 거부는 그 사람이 다시 믿어 주는 일이다.
   */
  readonly mail: {
    readonly template: MailTemplateKind;
    readonly locale: Locale;
    readonly build: (wording: MailWording) => MailMessage;
  } | null;
  /** 남길 알림. null 이면 메일만 */
  readonly notification: NoticeInput | null;
  /** 실패를 적을 때의 꼬리표 — 어느 알림의 무엇이 실패했는지 로그에서 찾는다 */
  readonly tag: string;
  readonly ref: string;
}): Promise<void> {
  if (input.mail) {
    try {
      const wording = await getMailWording(input.mail.template, input.mail.locale);
      await getMailer().send(input.mail.build(wording));
    } catch (error) {
      console.error(`[${input.tag}] 메일 발송 실패`, input.ref, error);
    }
  }
  if (input.notification) await recordNotification(input.notification);
}
