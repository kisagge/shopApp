import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { contractOf } from './support/contract-shape';

/**
 * eval 의 자료가 **선언한 모양대로** 들어오는지.
 *
 * **`as` 로 들어오는 경계는 전부 eval 안에 있다.** 세어 보니 열 자리인데 운영·도구 코드에는 없고
 * (`src`·`packages`·`tooling` 에 하나도 없다) eval 의 자료 읽기뿐이다 — 고정 상품, 시나리오,
 * 채점자 검증 세트 둘, 리뷰 AI 의 데이터셋 둘, eval 돌연변이. 칸이 빠져도, 수가 들어갈 자리에
 * 글자가 들어가도 컴파일은 통과하고 **그 값으로 eval 전체가 돈다.**
 *
 * 고정 상품은 창구 계약으로 이미 본다(assistant-port-contract). 여기서는 **나머지**를 본다.
 *
 * **기대하는 모양은 선언에서 읽어 온다**(support/contract-shape) — 손으로 적은 목록이 없다.
 * 다만 다른 파일의 타입 별칭(열거형 글자)과 교차 타입은 "있는지" 까지만 보므로, 자료마다
 * **일부러 깨뜨린 값이 실제로 걸리는지**를 함께 단정한다. 안 그러면 아무것도 안 보는 초록이 된다.
 */
const EVAL = join(process.cwd(), 'eval');

const assistant = contractOf(join(EVAL, 'assistant', 'score.ts'));
const assistantData = contractOf(join(EVAL, 'assistant', 'data.ts'));
const reviewAi = contractOf(join(EVAL, 'lib', 'data.ts'));
const mutation = contractOf(join(EVAL, 'lib', 'mutation.ts'));

const { loadScenarios, loadAnswerCalibration } = await import('../eval/assistant/data');
const { loadModeration, loadSummaryCases, loadCalibration } = await import('../eval/lib/data');

/** 그 자료 전부를 재고, 어긋난 자리를 한 줄씩 */
const problemsIn = <T,>(rows: readonly T[], check: (row: T, path: string) => string[], label: string) =>
  rows.flatMap((row, i) => check(row, `${label}[${i}]`));

describe('eval 자료의 모양', () => {
  it('계약을 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(assistant.fieldsOf('AssistantScenario').map((f) => f.name)).toContain('mustCall');
    // 선택 칸을 못 읽으면 그 칸이 든 자료가 "계약에 없는 칸" 으로 걸린다
    expect(assistant.fieldsOf('AssistantScenario').find((f) => f.name === 'history')?.optional).toBe(true);
    expect(reviewAi.fieldsOf('ModerationRow').map((f) => f.name)).toContain('injection');
    expect(mutation.fieldsOf('EvalMutation').map((f) => f.name)).toContain('from');
  });

  it('도우미 시나리오가 AssistantScenario 다', () => {
    const rows = loadScenarios();
    expect(rows.length).toBeGreaterThan(30);
    expect(problemsIn(rows, (row, path) => assistant.shapeProblems(row, 'AssistantScenario', path), '시나리오')).toEqual([]);

    // 깨뜨린 값은 걸려야 한다 — 안 걸리면 위 초록이 아무 뜻이 없다
    const { mustCall: _dropped, ...missing } = rows[0]!;
    expect(assistant.shapeProblems(missing, 'AssistantScenario', '깨뜨림').length).toBeGreaterThan(0);
    expect(assistant.shapeProblems({ ...rows[0]!, question: 7 }, 'AssistantScenario', '깨뜨림').length).toBeGreaterThan(0);

    /*
     * **열거형에 없는 값도 걸린다.** 같은 파일의 `type ScenarioKind = 'search' | …` 를 읽는다 —
     * 이전에는 "글자이기만 하면" 통과해서, 종류를 잘못 적은 시나리오가 **채점에서 조용히 다른
     * 갈래로 세어졌다**(종류마다 몇 건인지 보는 검사가 있으니 그쪽이 먼저 걸릴 수도 있지만,
     * 그건 수를 보는 것이고 이것은 값을 보는 것이다).
     */
    expect(assistant.shapeProblems({ ...rows[0]!, kind: 'search' }, 'AssistantScenario', '멀쩡')).toEqual([]);
    expect(assistant.shapeProblems({ ...rows[0]!, kind: 'nope' }, 'AssistantScenario', '깨뜨림')).toEqual([
      '깨뜨림.kind: ScenarioKind 에 없는 값 "nope"',
    ]);
  });

  it('도우미 채점자 검증 세트가 AnswerCalibrationItem 이다', () => {
    const rows = loadAnswerCalibration();
    expect(rows.length).toBeGreaterThan(4);
    expect(problemsIn(rows, (row, path) => assistantData.shapeProblems(row, 'AnswerCalibrationItem', path), '검증')).toEqual([]);
    expect(
      assistantData.shapeProblems({ ...rows[0]!, expected: { fits: true } }, 'AnswerCalibrationItem', '깨뜨림').length,
      '안쪽 객체의 빠진 칸을 안 본다',
    ).toBeGreaterThan(0);
  });

  it('리뷰 AI 의 검수 데이터셋이 ModerationRow 다', () => {
    const rows = loadModeration();
    expect(rows.length).toBeGreaterThan(10);
    expect(problemsIn(rows, (row, path) => reviewAi.shapeProblems(row, 'ModerationRow', path), '검수')).toEqual([]);
    expect(reviewAi.shapeProblems({ ...rows[0]!, injection: 'yes' }, 'ModerationRow', '깨뜨림').length).toBeGreaterThan(0);

    /*
     * **다른 파일의 열거형까지 따라간다.** `label: VerdictLabel` 은 `src/lib/review-ai/schema`
     * 의 `(typeof VERDICT_LABELS)[number]` 다 — 수입을 따라가 그 배열의 글자를 읽는다. 라벨을
     * 잘못 적으면 판정 데이터셋의 정답이 틀린 것이고, eval 점수는 그대로 초록이 된다.
     */
    expect(reviewAi.shapeProblems({ ...rows[0]!, label: 'SPAM' }, 'ModerationRow', '멀쩡')).toEqual([]);
    expect(reviewAi.shapeProblems({ ...rows[0]!, label: 'NOPE' }, 'ModerationRow', '깨뜨림')).toEqual([
      '깨뜨림.label: VerdictLabel 에 없는 값 "NOPE"',
    ]);
  });

  it('리뷰 AI 의 요약 사례와 검증 세트가 선언한 모양이다', async () => {
    const cases = loadSummaryCases();
    expect(cases.length).toBeGreaterThan(2);
    expect(problemsIn(cases, (row, path) => reviewAi.shapeProblems(row, 'SummaryCase', path), '요약사례')).toEqual([]);

    const items = loadCalibration();
    expect(items.length).toBeGreaterThan(2);
    expect(problemsIn(items, (row, path) => reviewAi.shapeProblems(row, 'CalibrationItem', path), '검증')).toEqual([]);
    expect(reviewAi.shapeProblems({ ...cases[0]!, mustMention: '하나' }, 'SummaryCase', '깨뜨림').length).toBeGreaterThan(0);

    /*
     * **`z.infer` 로 만든 타입은 이 파서가 못 따라간다**(`body: DigestSection` 이 그렇다).
     * 그 자리에는 더 좋은 자가 있다 — **그 Zod 스키마로 직접 잰다.** 계약을 글로 다시 적지 않고
     * 저장소가 쓰는 그 스키마를 그대로 쓴다.
     */
    const { digestSectionSchema } = await import('~/lib/review-ai/schema');
    const bad = items.filter((item) => !digestSectionSchema.safeParse(item.body).success).map((item) => item.caseId);
    expect(bad, `검증 세트의 body 가 DigestSection 이 아니다: ${bad.join(', ')}`).toEqual([]);
    expect(digestSectionSchema.safeParse({ pros: [] }).success, '스키마가 아무것이나 받는다').toBe(false);
  });

  it('eval 돌연변이 파일들이 EvalMutation 이다', () => {
    const dir = join(EVAL, 'mutations');
    const rows = readdirSync(dir)
      .filter((name) => name.endsWith('.json'))
      .flatMap((name) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as unknown[]);

    expect(rows.length).toBeGreaterThan(5);
    expect(problemsIn(rows, (row, path) => mutation.shapeProblems(row, 'EvalMutation', path), '돌연변이')).toEqual([]);
    expect(mutation.shapeProblems({ ...(rows[0] as object), from: 1 }, 'EvalMutation', '깨뜨림').length).toBeGreaterThan(0);
  });
});
