'use client';

import { kstDayIndex } from '@shop/core';
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { AssistantCard } from '~/lib/assistant/cards';
import type { AssistantEvent } from '~/lib/assistant/events';

/**
 * 도우미 대화. **브라우저만 들고 있다** — 서버에 저장하지 않는다. 탭을 닫으면 사라진다(sessionStorage).
 *
 * 매 질문에는 글만 실어 보낸다. 카드는 화면에만 남는다 — 서버는 이전 질문의 도구 결과를 믿지 않는다.
 */

export interface AssistantMessage {
  readonly id: string;
  readonly role: 'user' | 'assistant';
  readonly text: string;
  readonly cards: readonly AssistantCard[];
  readonly notices: readonly string[];
  /** 아직 흐르는 중인가 — 화면 낭독기가 끝날 때까지 기다리게 한다 */
  readonly streaming: boolean;
}

interface AssistantState {
  messages: AssistantMessage[];
  status: 'idle' | 'streaming' | 'done' | 'error';
  progressKey: string | null;
  error: { message: string; retryable: boolean } | null;
  /**
   * 하루 상한에 닿은 KST 날짜(일 번호). 참·거짓으로 두면 자정이 지나도 막힌 채 남는다 — 탭을 닫기 전까지.
   * 막혔는지는 `isLimitedToday` 로 본다.
   */
  limitedDay: number | null;
  /**
   * 이 대화의 주인. 대화에는 주문 카드(주문번호·금액·운송장)가 실려 있다 — 같은 탭에서 다른 사람이
   * 로그인하면 지우고 시작한다.
   */
  ownerId: string | null;
  /** 다시 시도할 마지막 질문 */
  lastQuestion: string | null;
  ask: (question: string) => void;
  apply: (event: AssistantEvent) => void;
  /** 요청이 실패했다 — 패널의 role=alert 가 그 문구를 보인다 */
  setError: (message: string, retryable: boolean) => void;
  limit: () => void;
  /** 손님이 닫아 요청을 끊었다 — 실패가 아니다. 흐르던 말풍선만 닫는다 */
  stop: () => void;
  /** 이 사람의 대화로 쓴다. 다른 사람의 대화가 남아 있으면 지운다 */
  claim: (userId: string) => void;
  /** 실패한 마지막 질문과 그 빈 답을 지운다 — 다시 시도할 때 기록에 겹쳐 남지 않게 */
  dropLastTurn: () => void;
  reset: () => void;
}

const initial = {
  messages: [] as AssistantMessage[],
  status: 'idle' as const,
  progressKey: null,
  error: null,
  limitedDay: null,
  ownerId: null,
  lastQuestion: null,
};

let seq = 0;
const nextId = () => `m${Date.now()}-${(seq += 1)}`;

/** 마지막 도우미 말풍선을 고친다 */
function updateLast(messages: AssistantMessage[], change: (m: AssistantMessage) => AssistantMessage): AssistantMessage[] {
  const last = messages.at(-1);
  if (!last || last.role !== 'assistant') return messages;
  return [...messages.slice(0, -1), change(last)];
}

export const useAssistantStore = create<AssistantState>()(
  persist(
    (set) => ({
      ...initial,

      ask: (question) =>
        set((s) => ({
          status: 'streaming',
          progressKey: null,
          error: null,
          lastQuestion: question,
          messages: [
            ...s.messages,
            { id: nextId(), role: 'user', text: question, cards: [], notices: [], streaming: false },
            { id: nextId(), role: 'assistant', text: '', cards: [], notices: [], streaming: true },
          ],
        })),

      apply: (event) =>
        set((s) => {
          switch (event.type) {
            case 'text':
              return { messages: updateLast(s.messages, (m) => ({ ...m, text: m.text + event.delta })) };
            case 'tool-start':
              return { progressKey: event.progressKey };
            case 'tool-end':
              return {};
            case 'card':
              return { messages: updateLast(s.messages, (m) => ({ ...m, cards: [...m.cards, event.card] })) };
            case 'notice':
              return { messages: updateLast(s.messages, (m) => ({ ...m, notices: [...m.notices, event.key] })) };
            case 'error':
              return {
                status: 'error',
                progressKey: null,
                error: { message: event.message, retryable: event.retryable },
                messages: updateLast(s.messages, (m) => ({ ...m, streaming: false })),
              };
            case 'done':
              return { status: 'done', progressKey: null, messages: updateLast(s.messages, (m) => ({ ...m, streaming: false })) };
          }
        }),

      setError: (message, retryable) =>
        set((s) => ({
          status: 'error',
          progressKey: null,
          error: { message, retryable },
          messages: updateLast(s.messages, (m) => ({ ...m, streaming: false })),
        })),

      limit: () =>
        set((s) => ({
          status: 'idle',
          progressKey: null,
          limitedDay: kstDayIndex(new Date()),
          // 답이 없는 빈 말풍선은 지운다
          messages: s.messages.at(-1)?.role === 'assistant' && s.messages.at(-1)?.text === '' ? s.messages.slice(0, -1) : s.messages,
        })),

      stop: () =>
        set((s) => ({
          status: 'idle',
          progressKey: null,
          messages: updateLast(s.messages, (m) => ({ ...m, streaming: false })),
        })),

      claim: (userId) =>
        set((s) => (s.ownerId === userId ? {} : { ...initial, ownerId: userId })),

      dropLastTurn: () =>
        set((s) => {
          const last = s.messages.at(-1);
          const cut = last?.role === 'assistant' ? 2 : last?.role === 'user' ? 1 : 0;
          return { messages: s.messages.slice(0, s.messages.length - cut), error: null, status: 'idle' };
        }),

      reset: () => set({ ...initial }),
    }),
    {
      name: 'plain-assistant',
      storage: createJSONStorage(() => sessionStorage),
      // 흐르던 상태는 다시 열 때 이어지지 않는다 — 기록과 상한만 남긴다
      partialize: (s) => ({
        messages: s.messages.map((m) => ({ ...m, streaming: false })),
        limitedDay: s.limitedDay,
        ownerId: s.ownerId,
      }),
    },
  ),
);

/** 오늘(KST) 하루 상한에 닿았는가 */
export function isLimitedToday(limitedDay: number | null, now: Date = new Date()): boolean {
  return limitedDay !== null && limitedDay === kstDayIndex(now);
}

/** 다음 질문에 실을 앞선 대화 — 글만, 빈 말풍선 빼고, 최근 20개, 2,000자 */
export function historyForRequest(messages: readonly AssistantMessage[]): { role: 'user' | 'assistant'; text: string }[] {
  return messages
    .filter((m) => m.text.trim() !== '')
    .slice(-20)
    .map((m) => ({ role: m.role, text: m.text.slice(0, 2_000) }));
}
