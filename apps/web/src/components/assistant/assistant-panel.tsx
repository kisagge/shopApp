'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { MessageKey } from '@shop/i18n';
import { createEventDecoder } from '~/lib/assistant/events';
import type { AssistantRequest } from '~/lib/assistant/request';
import { useLocale, useT } from '~/lib/i18n/client';
import { historyForRequest, useAssistantStore } from '~/stores/assistant';
import { useCartStore } from '~/stores/cart';
import { AssistantCardView } from './assistant-cards';

/** 경로가 상품 화면이면 그 slug — "이거 사이즈 어때요" 가 통하게 대화에 같이 넘긴다 */
function productSlugOf(pathname: string): string | null {
  return /^\/product\/([^/?#]+)/.exec(pathname)?.[1] ?? null;
}

/**
 * 도우미 옆 패널. **모달이 아니다** — 대화하며 상품 화면을 같이 보고 눌러야 하므로 보조 영역(aside)이다.
 *
 * - 대화 목록은 `role=log`. 흐르는 말풍선은 `aria-busy` 라 화면 낭독기가 조각마다 읽지 않고, 끝나면
 *   상태 줄(`role=status`)이 한 번 알린다.
 * - 비로그인 손님에게는 로그인 안내만 있다. 창구를 부르지 않는다.
 * - 열면 입력란에 초점, Esc 로 닫는다(초점을 단추로 돌려주는 것은 단추 쪽이 한다).
 */
export function AssistantPanel({ id, loggedIn, onClose }: { id: string; loggedIn: boolean; onClose: () => void }) {
  const t = useT();
  const locale = useLocale();
  const pathname = usePathname() ?? '/';
  const input = useRef<HTMLInputElement>(null);
  const [question, setQuestion] = useState('');
  const { messages, status, progressKey, error, dailyLimited, lastQuestion } = useAssistantStore();
  const store = useAssistantStore;

  useEffect(() => {
    input.current?.focus();
  }, []);

  /*
   * Esc 는 패널 안에서 눌렀을 때만 닫는다 — 문서 전체에 걸면 상품 화면의 다른 Esc(메뉴 닫기)까지 가로챈다.
   * aside 에 onKeyDown 을 달면 "상호작용 없는 요소에 손잡이" 로 lint 가 막는다. 안의 입력·단추에서
   * 올라오는 키를 받는 것이라 같은 일을 ref 로 건다.
   */
  const panel = useRef<HTMLElement>(null);
  useEffect(() => {
    const el = panel.current;
    if (!el) return;
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    el.addEventListener('keydown', onKeyDown);
    return () => el.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  async function send(text: string) {
    const trimmed = text.trim();
    if (!trimmed) return;
    const history = historyForRequest(store.getState().messages);
    store.getState().ask(trimmed);
    const body: AssistantRequest = {
      messages: history,
      question: trimmed,
      productSlug: productSlugOf(pathname),
      cart: useCartStore.getState().items.map((i) => ({ variantId: i.variantId, quantity: i.quantity })),
      locale,
    };
    try {
      const res = await fetch('/api/assistant', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (!res.ok || !res.body) {
        const data = (await res.json().catch(() => null)) as { code?: string; message?: string } | null;
        if (data?.code === 'ASSISTANT_DAILY_LIMIT') {
          store.getState().limit();
          return;
        }
        store.getState().setError(data?.message ?? t('assistant.suggest.failed'), res.status === 429 || res.status >= 500);
        return;
      }
      const decode = createEventDecoder();
      const reader = res.body.getReader();
      const text = new TextDecoder();
      let ended = false;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        for (const event of decode(text.decode(value, { stream: true }))) {
          store.getState().apply(event);
          if (event.type === 'done' || event.type === 'error') ended = true;
        }
      }
      // 끝 이벤트 없이 닫혔으면 여기서 닫는다 — 말풍선이 영영 흐르는 중으로 남지 않게
      if (!ended) store.getState().apply({ type: 'done' });
    } catch {
      store.getState().setError(t('assistant.suggest.failed'), true);
    }
  }

  function submit(e: FormEvent) {
    e.preventDefault();
    const text = question;
    setQuestion('');
    void send(text);
  }

  function retry() {
    if (!lastQuestion) return;
    store.getState().dropLastTurn();
    void send(lastQuestion);
  }

  const streaming = status === 'streaming';
  const statusText = progressKey ? t(progressKey as MessageKey) : status === 'done' ? t('assistant.done') : '';

  return (
    <aside
      ref={panel}
      id={id}
      aria-labelledby={`${id}-title`}
      className="fixed inset-0 z-40 flex flex-col bg-[var(--bg)] md:inset-y-0 md:left-auto md:right-0 md:w-[400px] md:border-l md:border-[var(--border)]"
    >
      <header className="flex h-13 items-center justify-between border-b border-[var(--border)] px-4">
        <h2 id={`${id}-title`} className="text-[15px] font-semibold">{t('assistant.title')}</h2>
        <button type="button" onClick={onClose} className="h-9 px-2 text-[13px]">{t('assistant.close')}</button>
      </header>

      {!loggedIn ? (
        <div className="p-4 text-[13px]">
          <p>{t('assistant.loginRequired')}</p>
          <p className="mt-2">
            <Link href={`/login?next=${encodeURIComponent(pathname)}`}>{t('assistant.login')}</Link>
          </p>
        </div>
      ) : (
        <>
          {/* role=log 는 감싸는 div 에 — ol 에 얹으면 목록의 뜻(항목 수, li)이 사라진다 */}
          <div role="log" aria-live="polite" className="flex-1 overflow-y-auto p-4">
            <ol className="space-y-4 text-[14px] leading-relaxed">
              {messages.map((m) => (
                <li key={m.id} aria-busy={m.streaming ? 'true' : 'false'} className={m.role === 'user' ? 'text-right' : ''}>
                  <span className="sr-only">{t(m.role === 'user' ? 'assistant.from.user' : 'assistant.from.assistant')}: </span>
                  {m.text && <p className="whitespace-pre-wrap">{m.text}</p>}
                  {m.cards.length > 0 && (
                    <ul className="mt-2 space-y-2">
                      {m.cards.map((card, i) => <li key={i}><AssistantCardView card={card} /></li>)}
                    </ul>
                  )}
                  {m.notices.map((key) => (
                    <p key={key} className="mt-1 text-[12px] text-[var(--fg-secondary)]">{t(key as MessageKey)}</p>
                  ))}
                </li>
              ))}
            </ol>
          </div>

          <p role="status" className="min-h-6 px-4 text-[12px] text-[var(--fg-secondary)]">{statusText}</p>

          {error && (
            <div role="alert" className="px-4 text-[12px] text-accent">
              {error.message}
              {error.retryable && (
                <button type="button" onClick={retry} className="ml-2 underline">{t('assistant.retry')}</button>
              )}
            </div>
          )}
          {dailyLimited && <p className="px-4 text-[12px] text-accent">{t('assistant.dailyLimit')}</p>}

          <form onSubmit={submit} className="flex gap-2 border-t border-[var(--border)] p-3">
            <label htmlFor={`${id}-input`} className="sr-only">{t('assistant.placeholder')}</label>
            <input
              ref={input}
              id={`${id}-input`}
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              placeholder={t('assistant.placeholder')}
              maxLength={2_000}
              disabled={dailyLimited || streaming}
              className="h-10 min-w-0 flex-1 rounded-sm border border-[var(--border-strong)] px-3 text-[14px]"
            />
            <button type="submit" disabled={dailyLimited || streaming} className="h-10 rounded-sm bg-[var(--fg)] px-4 text-[13px] text-[var(--bg)] disabled:opacity-50">
              {t('assistant.send')}
            </button>
          </form>
        </>
      )}
    </aside>
  );
}
