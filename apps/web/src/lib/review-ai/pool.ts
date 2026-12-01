/**
 * 작은 작업 풀. 동시에 `size` 개까지 돌리고, **시한이 지나면 새 일을 시작하지 않는다.**
 *
 * 하던 일은 마친다 — 반쯤 저장된 판정을 남기지 않으려는 것이다. 시작하지 못한 수는
 * `deferred` 로 돌려준다. 남은 일은 다음 실행이 한다(판정·요약 모두 여러 번 돌아도 같다).
 *
 * `work` 의 예외는 `work` 안에서 잡는 것이 원칙이다. 그래도 새어 나오면 삼키고 다음으로
 * 간다 — 하나 때문에 묶음 전체가 멈추면 안 된다.
 */
export async function runPool<T>(
  items: readonly T[],
  size: number,
  deadline: number,
  work: (item: T) => Promise<void>,
): Promise<{ done: number; deferred: number }> {
  let next = 0;
  let done = 0;

  const worker = async (): Promise<void> => {
    while (next < items.length && Date.now() < deadline) {
      const item = items[next]!;
      next += 1;
      try {
        await work(item);
      } catch {
        // 새어 나온 예외는 여기서 끊는다
      }
      done += 1;
    }
  };

  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
  return { done, deferred: items.length - next };
}
