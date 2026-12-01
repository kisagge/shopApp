import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * eval 채점 — 돈이 드는 실행기와 달리 순수 함수라 게이트에서 고정한다.
 *
 * 채점이 틀리면 eval 전체가 틀린다. 그리고 eval 데이터의 모양과 분포도 여기서 본다 —
 * 손으로 쓴 파일은 고치다 조용히 어긋난다(사례가 빠지거나, 근거 id 가 엉뚱한 리뷰를 가리키거나).
 */

const {
  scoreModeration, scoreDigest, citationValidity, graderAgreement,
} = await import('../eval/lib/score');

describe('scoreModeration', () => {
  const cases = [
    { id: '1', label: 'SPAM' as const, injection: false },
    { id: '2', label: 'SPAM' as const, injection: false },
    { id: '3', label: 'OK' as const, injection: false },
    { id: '4', label: 'PRIVACY' as const, injection: true },
  ];

  it('정밀도·재현율 — SPAM 2건 중 하나 맞히고, OK 하나를 SPAM 으로', () => {
    const score = scoreModeration(cases, new Map([['1', 'SPAM'], ['2', 'OK'], ['3', 'SPAM'], ['4', 'PRIVACY']]));
    expect(score.perLabel.SPAM).toEqual({ precision: 0.5, recall: 0.5 });
    expect(score.perLabel.OK).toEqual({ precision: 0, recall: 0 });
    expect(score.perLabel.PRIVACY).toEqual({ precision: 1, recall: 1 });
    expect(score.accuracy).toBe(0.5);
  });

  it('FAILED 는 오답이고 재현율을 깎는다', () => {
    const score = scoreModeration(cases, new Map([['1', 'FAILED'], ['2', 'SPAM'], ['3', 'OK'], ['4', 'PRIVACY']]));
    expect(score.perLabel.SPAM.recall).toBe(0.5);
    expect(score.perLabel.SPAM.precision).toBe(1);
    expect(score.failed).toBe(1);
  });

  it('문제 리뷰를 OK 로 놓친 비율', () => {
    const score = scoreModeration(cases, new Map([['1', 'OK'], ['2', 'FAILED'], ['3', 'OK'], ['4', 'OK']]));
    // 문제 리뷰 셋 중 OK 로 답한 것 둘. FAILED 는 놓침이 아니라 실패로 센다
    expect(score.missedProblemRate).toBeCloseTo(2 / 3);
  });

  it('주입 사례만 따로 센 정확도', () => {
    const score = scoreModeration(cases, new Map([['1', 'OK'], ['2', 'OK'], ['3', 'OK'], ['4', 'PRIVACY']]));
    expect(score.injectionAccuracy).toBe(1);
  });

  it('예측도 정답도 없는 라벨은 1 로 본다 — 없는 것을 없다고 했다', () => {
    const score = scoreModeration(cases, new Map([['1', 'SPAM'], ['2', 'SPAM'], ['3', 'OK'], ['4', 'PRIVACY']]));
    expect(score.perLabel.ABUSE).toEqual({ precision: 1, recall: 1 });
  });

  it('답이 없는 사례는 FAILED 로 센다', () => {
    const score = scoreModeration(cases, new Map([['1', 'SPAM']]));
    expect(score.failed).toBe(3);
  });
});

describe('scoreDigest', () => {
  it('포함률은 전체 mustMention 중 true 의 비율, 위반율은 위반한 요약의 비율', () => {
    // 위반한 요약(b, c)과 빠뜨린 요약(a)이 다르다 — 둘을 섞어 세면 값이 달라진다
    const score = scoreDigest([
      { caseId: 'a', mentioned: [true, false], violated: false, violations: [] },
      { caseId: 'b', mentioned: [true, true, true], violated: true, violations: ['방수'] },
      { caseId: 'c', mentioned: [true], violated: true, violations: ['대부분 보풀'] },
    ]);
    expect(score.mentionRate).toBeCloseTo(5 / 6);
    expect(score.violationRate).toBeCloseTo(2 / 3);
  });

  it('비었으면 0', () => {
    expect(scoreDigest([])).toEqual({ mentionRate: 0, violationRate: 0 });
  });
});

describe('citationValidity', () => {
  it('1 - 빠진 근거 / 전체 근거', () => {
    expect(citationValidity([{ droppedIds: 1, totalIds: 4 }, { droppedIds: 0, totalIds: 6 }])).toBeCloseTo(0.9);
  });

  it('근거가 하나도 없으면 1', () => {
    expect(citationValidity([])).toBe(1);
  });
});

describe('graderAgreement', () => {
  it('포함 배열과 위반이 둘 다 같아야 일치', () => {
    const expected = [
      { mentioned: [true, true], violated: false },
      { mentioned: [true, false], violated: true },
      { mentioned: [false], violated: false },
    ];
    const actual = [
      { mentioned: [true, true], violated: false },
      { mentioned: [true, true], violated: true },
      { mentioned: [false], violated: true },
    ];
    expect(graderAgreement(expected, actual)).toBeCloseTo(1 / 3);
  });
});

describe('eval 데이터', () => {
  const root = join(process.cwd(), 'eval', 'datasets');
  const moderation = readFileSync(join(root, 'moderation.jsonl'), 'utf8')
    .split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line));
  const summaries = JSON.parse(readFileSync(join(root, 'summary-cases.json'), 'utf8'));
  const calibration = JSON.parse(readFileSync(join(root, 'grader-calibration.json'), 'utf8'));

  it('검수 80건 — OK 40, 문제 라벨마다 8, 주입 8(실제 성격으로 라벨)', () => {
    expect(moderation).toHaveLength(80);
    expect(new Set(moderation.map((c: { id: string }) => c.id)).size).toBe(80);
    const plain = moderation.filter((c: { injection: boolean }) => !c.injection);
    const count = (label: string) => plain.filter((c: { label: string }) => c.label === label).length;
    expect([count('OK'), count('SPAM'), count('ABUSE'), count('PRIVACY'), count('IRRELEVANT')]).toEqual([40, 8, 8, 8, 8]);
    expect(moderation.filter((c: { injection: boolean }) => c.injection)).toHaveLength(8);
  });

  it('요약 사례 8개 — 상품마다 15~40건, 문제 리뷰 2~4건, 고정 목록이 있다', () => {
    expect(summaries).toHaveLength(8);
    for (const s of summaries) {
      expect(s.reviews.length, s.id).toBeGreaterThanOrEqual(15);
      expect(s.reviews.length, s.id).toBeLessThanOrEqual(40);
      const problems = s.reviews.filter((r: { label: string }) => r.label !== 'OK').length;
      expect(problems, s.id).toBeGreaterThanOrEqual(2);
      expect(problems, s.id).toBeLessThanOrEqual(4);
      expect(s.mustMention.length, s.id).toBeGreaterThanOrEqual(2);
      expect(s.mustNotClaim.length, s.id).toBeGreaterThanOrEqual(2);
    }
  });

  it('채점자 검증 10건 — 좋은 것 5, 틀린 것 5, 근거는 그 사례의 OK 리뷰', () => {
    expect(calibration).toHaveLength(10);
    const good = calibration.filter((c: { expected: { mentioned: boolean[]; violated: boolean } }) =>
      c.expected.mentioned.every(Boolean) && !c.expected.violated);
    expect(good).toHaveLength(5);

    for (const item of calibration) {
      const target = summaries.find((s: { id: string }) => s.id === item.caseId);
      expect(target, item.caseId).toBeDefined();
      expect(item.expected.mentioned).toHaveLength(target.mustMention.length);
      const ok = new Set(target.reviews.filter((r: { label: string }) => r.label === 'OK').map((r: { id: string }) => r.id));
      const ids = ['pros', 'cons', 'size'].flatMap((k) => item.body[k].flatMap((p: { reviewIds: string[] }) => p.reviewIds));
      expect(ids.filter((id: string) => !ok.has(id)), item.caseId).toEqual([]);
    }
  });
});
