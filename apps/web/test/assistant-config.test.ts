import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { RATE_LIMIT } from '@shop/core';

/**
 * 쇼핑 도우미의 문 — 키만 넣어서는 열리지 않고, 사람마다 하루 상한이 있다.
 *
 * 리뷰 AI 를 돌리려고 크레딧을 넣는 순간 누구나 쓰는 대화창이 같이 열리면, 질문 하나에 모델
 * 호출이 일곱 번까지 나가는 창구가 무방비로 열린다. 전용 스위치가 따로 있어야 한다.
 */

const db = vi.hoisted(() => ({ aiCallLog: { count: vi.fn<(...a: any[]) => any>() } }));
vi.mock('@shop/db', () => ({ prisma: db }));

const {
  ASSISTANT_DAILY_CALL_LIMIT, isAssistantEnabled, startOfKstDay, countTodayCalls,
  AssistantDisabledError, AssistantDailyLimitError,
} = await import('~/lib/assistant/config');

beforeEach(() => {
  vi.clearAllMocks();
  db.aiCallLog.count.mockResolvedValue(3);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('isAssistantEnabled', () => {
  it('키만 있으면 꺼져 있다', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('ASSISTANT_ENABLED', '');
    expect(isAssistantEnabled()).toBe(false);
  });

  it('스위치만 있으면 꺼져 있다', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    vi.stubEnv('ASSISTANT_ENABLED', '1');
    expect(isAssistantEnabled()).toBe(false);
  });

  it('둘 다 있으면 켜진다', () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('ASSISTANT_ENABLED', '1');
    expect(isAssistantEnabled()).toBe(true);
  });

  it("스위치는 '1' 만 켠다 — 'true' 나 'yes' 는 꺼져 있다", () => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
    vi.stubEnv('ASSISTANT_ENABLED', 'true');
    expect(isAssistantEnabled()).toBe(false);
  });
});

describe('startOfKstDay', () => {
  it('KST 0시를 UTC 로 — 14:59Z 는 아직 그날, 15:00Z 는 다음 날', () => {
    expect(startOfKstDay(new Date('2026-12-03T14:59:00Z')).toISOString()).toBe('2026-12-02T15:00:00.000Z');
    expect(startOfKstDay(new Date('2026-12-03T15:00:00Z')).toISOString()).toBe('2026-12-03T15:00:00.000Z');
  });
});

describe('countTodayCalls', () => {
  it('이 사람의 오늘(KST) 도우미 호출만 센다', async () => {
    const now = new Date('2026-12-03T05:00:00Z');
    expect(await countTodayCalls('u1', now)).toBe(3);
    expect(db.aiCallLog.count.mock.calls[0]![0].where).toEqual({
      kind: 'assistant', targetId: 'u1', createdAt: { gte: new Date('2026-12-02T15:00:00Z') },
    });
  });

  it('상한은 100', () => {
    expect(ASSISTANT_DAILY_CALL_LIMIT).toBe(100);
  });
});

describe('오류', () => {
  it('꺼져 있으면 503, 사전 열쇠', () => {
    const e = new AssistantDisabledError();
    expect([e.status, e.code, e.message]).toEqual([503, 'ASSISTANT_DISABLED', 'err.assistant.disabled']);
  });

  it('하루 상한이면 429, 사전 열쇠', () => {
    const e = new AssistantDailyLimitError();
    expect([e.status, e.code, e.message]).toEqual([429, 'ASSISTANT_DAILY_LIMIT', 'err.assistant.dailyLimit']);
  });
});

describe('속도 제한', () => {
  it('도우미 창구는 분당 10', () => {
    expect(RATE_LIMIT.assistant).toEqual({ limit: 10, windowMs: 60_000 });
  });
});
