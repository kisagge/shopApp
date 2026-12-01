'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { failureMessage } from '~/lib/client/failure-message';

interface RunReport {
  verdicts: { judged: number; failed: number; deferred: number };
  digests: { generated: number; failed: number; deferred: number };
}

/**
 * 리뷰 AI 를 지금 돌린다. 시연할 때 다음 배치를 기다리지 않으려는 단추다.
 *
 * 도는 동안은 다시 못 누른다 — 두 번 누르면 같은 리뷰를 두 번 판정하며 돈을 쓴다. 끝나면 한
 * 일을 알리고 화면을 다시 읽는다. 시한에 걸려 미룬 것도 적는다 — 다음 실행이 마저 한다.
 */
export function ReviewAiRunButton() {
  const router = useRouter();
  const [running, setRunning] = useState(false);
  const [done, setDone] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setDone(null);
    setError(null);
    try {
      const response = await fetch('/api/admin/review-ai/run', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({}),
      });
      if (!response.ok) {
        setError(await failureMessage(response, '실행하지 못했습니다.'));
        return;
      }
      const { verdicts: v, digests: d } = (await response.json()) as RunReport;
      setDone(
        `판정 ${v.judged}건 · 실패 ${v.failed + d.failed}건 · 요약 ${d.generated}건 · 미룸 ${v.deferred + d.deferred}건`,
      );
      router.refresh();
    } catch {
      setError('네트워크 오류로 실행하지 못했습니다.');
    } finally {
      setRunning(false);
    }
  }

  return (
    <div className="flex flex-wrap items-center gap-3">
      <button
        type="button"
        onClick={() => void run()}
        disabled={running}
        className="h-9 rounded-sm bg-[var(--fg)] px-3.5 text-[12px] font-medium text-[var(--bg)] disabled:opacity-50"
      >
        {running ? '실행 중…' : '지금 실행'}
      </button>
      <p role="status" className="text-[12px] text-[var(--fg-secondary)]">{done}</p>
      {error && <p role="alert" className="text-[12px] text-accent">{error}</p>}
    </div>
  );
}
