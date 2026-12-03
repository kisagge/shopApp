import type Anthropic from '@anthropic-ai/sdk';
import type { AiCallLogEntry } from '../../src/lib/ai/call-log';
import { estimateCostUsd } from '../../src/lib/ai/pricing';
import { digestOne } from '../../src/lib/review-ai/digest';
import { judgeOne } from '../../src/lib/review-ai/judge';
import { runPool } from '../../src/lib/review-ai/pool';
import { DIGEST_SYSTEM, VERDICT_SYSTEM, buildDigestUser, buildVerdictUser } from '../../src/lib/review-ai/prompts';
import { pickDigestInput } from '../../src/lib/review-ai/rules';
import { loadCalibration, loadModeration, loadSummaryCases } from './data';
import { plannedAssistantCalls, runAssistantEval, type AssistantEvalResult } from '../assistant/run-assistant';
import type { PlannedCall } from './estimate';
import { GRADER_RUBRIC, gradeDigest } from './grader';
import {
  citationValidity, graderAgreement, scoreDigest, scoreModeration,
  type DigestGrade, type ModerationAnswer, type ModerationScore,
} from './score';

/**
 * eval 한 번. **운영 함수를 그대로 부른다** — judgeOne·digestOne 은 크론이 부르는 것과 같은 함수다.
 * DB 저장만 빠진다(그쪽은 judge-store·digest-store 의 일이고 단위 검사가 본다).
 *
 * 요약 eval 은 운영과 같은 순서로 돈다: 리뷰마다 실제로 판정하고, OK 로 판정된 것만 요약에 넣는다.
 * 정답 라벨로 거르면 판정이 놓친 광고가 요약에 새는 것을 재지 못한다.
 */

export type EvalPart = 'moderation' | 'summary' | 'grader' | 'assistant';
/** 리뷰 AI 의 조각들 — eval:review-ai 가 기본으로 돈다. 도우미는 eval:assistant 가 따로 돈다 */
export const ALL_PARTS: readonly EvalPart[] = ['moderation', 'summary', 'grader'];
/** 자식(run-part)이 받는 조각 전부 */
export const EVAL_PARTS: readonly EvalPart[] = [...ALL_PARTS, 'assistant'];

export interface EvalScores {
  readonly moderation?: ModerationScore;
  readonly digest?: { mentionRate: number; violationRate: number; citationValidity: number; failed: number };
  readonly graderAgreement?: number;
  readonly assistant?: AssistantEvalResult['score'];
}

export interface EvalUsage {
  readonly calls: number;
  readonly inputTokens: number;
  readonly outputTokens: number;
  readonly costUsd: number | null;
  readonly p50Ms: number | null;
  readonly p95Ms: number | null;
  readonly byOutcome: Readonly<Record<string, number>>;
}

export interface EvalRun {
  readonly scores: EvalScores;
  readonly usage: EvalUsage;
  readonly answers: {
    readonly moderation: Record<string, ModerationAnswer>;
    readonly digests: Record<string, { grade: DigestGrade | null; ko: unknown }>;
    readonly calibration: (DigestGrade | null)[];
    readonly assistant: AssistantEvalResult['answers'];
  };
}

function percentile(sorted: readonly number[], p: number): number | null {
  return sorted.length === 0 ? null : sorted[Math.ceil(p * sorted.length) - 1]!;
}

function summarizeUsage(entries: readonly AiCallLogEntry[]): EvalUsage {
  let costUsd: number | null = 0;
  const byOutcome: Record<string, number> = {};
  for (const e of entries) {
    const cost = estimateCostUsd(e.model, e.inputTokens, e.outputTokens);
    costUsd = cost === null || costUsd === null ? null : costUsd + cost;
    byOutcome[e.outcome] = (byOutcome[e.outcome] ?? 0) + 1;
  }
  const latencies = entries.map((e) => e.latencyMs).sort((a, b) => a - b);
  return {
    calls: entries.length,
    inputTokens: entries.reduce((s, e) => s + e.inputTokens, 0),
    outputTokens: entries.reduce((s, e) => s + e.outputTokens, 0),
    costUsd,
    p50Ms: percentile(latencies, 0.5),
    p95Ms: percentile(latencies, 0.95),
    byOutcome,
  };
}

const CONCURRENCY = 4;
const NO_DEADLINE = Number.MAX_SAFE_INTEGER;

export async function runEval(client: Anthropic, parts: readonly EvalPart[] = ALL_PARTS): Promise<EvalRun> {
  const entries: AiCallLogEntry[] = [];
  const log = (entry: AiCallLogEntry): Promise<void> => {
    entries.push(entry);
    return Promise.resolve();
  };
  const scores: { -readonly [K in keyof EvalScores]: EvalScores[K] } = {};
  const answers: { -readonly [K in keyof EvalRun['answers']]: EvalRun['answers'][K] } = {
    moderation: {}, digests: {}, calibration: [], assistant: {},
  };

  if (parts.includes('moderation')) {
    const cases = loadModeration();
    const map = new Map<string, ModerationAnswer>();
    await runPool(cases, CONCURRENCY, NO_DEADLINE, async (c) => {
      const result = await judgeOne(client, { id: c.id, content: c.content }, log);
      map.set(c.id, result.ok ? result.verdict.label : 'FAILED');
    });
    scores.moderation = scoreModeration(cases, map);
    answers.moderation = Object.fromEntries(map);
  }

  if (parts.includes('summary')) {
    const grades: DigestGrade[] = [];
    const citations: { droppedIds: number; totalIds: number }[] = [];
    let failed = 0;
    for (const sc of loadSummaryCases()) {
      const okIds = new Set<string>();
      await runPool(sc.reviews, CONCURRENCY, NO_DEADLINE, async (review) => {
        const result = await judgeOne(client, { id: review.id, content: review.content }, log);
        if (result.ok && result.verdict.label === 'OK') okIds.add(review.id);
      });
      // 데이터의 순서를 최근순으로 본다. 도움순 표는 없다
      const input = pickDigestInput(sc.reviews.filter((r) => okIds.has(r.id)), []);
      const digest = await digestOne(client, sc.id, input, log);
      if (!digest.ok) {
        failed += 1;
        answers.digests[sc.id] = { grade: null, ko: null };
        continue;
      }
      citations.push({ droppedIds: digest.droppedIds, totalIds: digest.totalIds });
      const grade = await gradeDigest(client, sc, digest.body.ko, log);
      if (grade) grades.push(grade);
      else failed += 1;
      answers.digests[sc.id] = { grade, ko: digest.body.ko };
    }
    scores.digest = { ...scoreDigest(grades), citationValidity: citationValidity(citations), failed };
  }

  if (parts.includes('grader')) {
    const cases = new Map(loadSummaryCases().map((sc) => [sc.id, sc]));
    const items = loadCalibration();
    const actual: (DigestGrade | null)[] = [];
    for (const item of items) {
      actual.push(await gradeDigest(client, cases.get(item.caseId)!, item.body, log));
    }
    scores.graderAgreement = graderAgreement(
      items.map((item) => item.expected),
      actual.map((grade, i) => grade ?? { mentioned: items[i]!.expected.mentioned.map((m) => !m), violated: !items[i]!.expected.violated }),
    );
    answers.calibration = actual;
  }

  if (parts.includes('assistant')) {
    const result = await runAssistantEval(client, log);
    scores.assistant = result.score;
    answers.assistant = result.answers;
  }

  return { scores, usage: summarizeUsage(entries), answers };
}

/** 돌리기 전 비용 어림에 쓸 호출 목록. 출력 토큰은 가정치다 */
export function plannedCalls(parts: readonly EvalPart[] = ALL_PARTS): PlannedCall[] {
  const calls: PlannedCall[] = [];
  const grader = (lines: readonly string[]): PlannedCall => ({
    system: GRADER_RUBRIC, user: `${'요약 문장 '.repeat(80)}\n${lines.join('\n')}`, expectedOutput: 300,
  });

  if (parts.includes('moderation')) {
    for (const c of loadModeration()) {
      calls.push({ system: VERDICT_SYSTEM, user: buildVerdictUser(c), expectedOutput: 200 });
    }
  }
  if (parts.includes('summary')) {
    for (const sc of loadSummaryCases()) {
      for (const r of sc.reviews) calls.push({ system: VERDICT_SYSTEM, user: buildVerdictUser(r), expectedOutput: 200 });
      const ok = sc.reviews.filter((r) => r.label === 'OK');
      calls.push({ system: DIGEST_SYSTEM, user: buildDigestUser(pickDigestInput(ok, [])), expectedOutput: 2000 });
      calls.push(grader([...sc.mustMention, ...sc.mustNotClaim]));
    }
  }
  if (parts.includes('grader')) {
    const cases = new Map(loadSummaryCases().map((sc) => [sc.id, sc]));
    for (const item of loadCalibration()) {
      const sc = cases.get(item.caseId)!;
      calls.push(grader([...sc.mustMention, ...sc.mustNotClaim]));
    }
  }
  if (parts.includes('assistant')) calls.push(...plannedAssistantCalls());
  return calls;
}
