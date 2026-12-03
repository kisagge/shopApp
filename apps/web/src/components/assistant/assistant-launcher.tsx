'use client';

import { useRef, useState } from 'react';
import { useT } from '~/lib/i18n/client';
import { AssistantPanel } from './assistant-panel';

const PANEL_ID = 'assistant-panel';

/**
 * 머리줄의 "도우미" 단추와 옆 패널. 도우미가 꺼져 있으면 머리줄이 이것을 그리지 않는다.
 *
 * 패널을 닫으면 초점을 이 단추로 돌려준다 — 키보드로 쓰는 사람이 닫은 뒤에 길을 잃지 않게.
 */
export function AssistantLauncher({ loggedIn }: { loggedIn: boolean }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);

  function close() {
    setOpen(false);
    button.current?.focus();
  }

  return (
    <>
      <button
        ref={button}
        type="button"
        aria-expanded={open}
        aria-controls={open ? PANEL_ID : undefined}
        onClick={() => (open ? close() : setOpen(true))}
        className="h-9 rounded-sm px-2 text-[13px] text-[var(--fg-secondary)] hover:text-[var(--fg)]"
      >
        {t('assistant.open')}
      </button>
      {open && <AssistantPanel id={PANEL_ID} loggedIn={loggedIn} onClose={close} />}
    </>
  );
}
