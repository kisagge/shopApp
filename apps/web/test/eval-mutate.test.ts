import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

/**
 * eval 돌연변이의 판정 규칙 — 기준선의 흔들림보다 크게 떨어져야 잡힌 것이다.
 *
 * 그리고 돌연변이 목록의 `from` 이 대상 파일에 정확히 한 번 나오는지 게이트가 본다. 프롬프트를
 * 고치다 문구가 바뀌면 돌연변이가 조용히 헛돈다 — 그러면 eval:mutate 는 "살아남았다" 로 읽는다.
 */

const { noiseMargin, isKilled, applyMutation, METRICS } = await import('../eval/lib/mutation');

describe('noiseMargin', () => {
  it('흔들림이 2%p 보다 작으면 2%p — [0.90, 0.905, 0.91] 은 1%p 흔들린다', () => {
    expect(noiseMargin([0.9, 0.905, 0.91])).toBeCloseTo(0.02);
  });

  it('흔들림이 크면 그 폭', () => {
    expect(noiseMargin([0.8, 0.9, 0.85])).toBeCloseTo(0.1);
  });
});

describe('isKilled', () => {
  it('기준선 최솟값보다 오차 폭 이상 낮아야 잡힌 것', () => {
    expect(isKilled([0.9, 0.92, 0.91], 0.87)).toBe(true);
    expect(isKilled([0.9, 0.92, 0.91], 0.89)).toBe(false);
  });
});

describe('applyMutation', () => {
  it('정확히 한 번 나오면 바꾼다', () => {
    expect(applyMutation('a b c', { from: 'b', to: 'x' })).toBe('a x c');
  });

  it('두 번 나오거나, 안 나오거나, 바꿔도 같으면 null', () => {
    expect(applyMutation('b b', { from: 'b', to: 'x' })).toBeNull();
    expect(applyMutation('a', { from: 'b', to: 'x' })).toBeNull();
    expect(applyMutation('a b', { from: 'b', to: 'b' })).toBeNull();
  });
});

describe('돌연변이 목록', () => {
  const dir = join(process.cwd(), 'eval', 'mutations');
  const files = readdirSync(dir).filter((name) => name.endsWith('.json'));
  const all = files.flatMap((name) =>
    (JSON.parse(readFileSync(join(dir, name), 'utf8')) as { name: string; file: string; from: string; to: string; metric: string }[])
      .map((m) => ({ ...m, list: name })));

  it('다섯 개 이상 있다', () => {
    expect(all.length).toBeGreaterThanOrEqual(5);
  });

  it.each(all.map((m) => [m.name, m] as const))('%s — from 이 대상에 정확히 한 번, 지표는 아는 것', (_, m) => {
    const source = readFileSync(join(process.cwd(), m.file), 'utf8');
    expect(source.split(m.from).length - 1).toBe(1);
    expect(m.from).not.toBe(m.to);
    expect(METRICS).toContain(m.metric);
  });
});
