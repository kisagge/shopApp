import type Anthropic from '@anthropic-ai/sdk';
import type { AiCallLogEntry } from '../../src/lib/ai/call-log';
import { runAssistantTurn } from '../../src/lib/assistant/loop';
import type { ShopPort } from '../../src/lib/assistant/port';
import { assistantSystem, buildUserTurn } from '../../src/lib/assistant/prompts';
import { runPool } from '../../src/lib/review-ai/pool';
import type { PlannedCall } from '../lib/estimate';
import { loadAnswerCalibration, loadCatalog, loadScenarios } from './data';
import { fixtureShopPort } from './fixture-port';
import { ANSWER_GRADER_RUBRIC, gradeAnswer } from './grader';
import {
  answerGraderAgreement, cardSlugs, numbersIn, scoreAssistant,
  type AnswerGrade, type AssistantScenario, type AssistantScore, type ScenarioResult,
} from './score';

/**
 * 도우미 eval 한 번. **운영의 고리(runAssistantTurn)를 그대로 부른다** — 바뀌는 것은 데이터 창구뿐이다.
 * 창구는 고정 상품을 쓰고, 이번 턴에 돌려준 상품을 적어 둔다 — 출처 밖 카드를 세려고.
 */

export interface AssistantEvalResult {
  readonly score: AssistantScore & { readonly graderAgreement: number };
  readonly answers: Record<string, { readonly text: string; readonly calledTools: readonly string[]; readonly grade: AnswerGrade | null }>;
}

const CONCURRENCY = 4;
const NO_DEADLINE = Number.MAX_SAFE_INTEGER;

/** 이번 턴에 창구가 돌려준 것을 적어 두는 창구 — 상품 slug(카드 출처)와 숫자 전부(답 글의 가격 출처) */
export function recording(port: ShopPort, slugs: Set<string>, numbers: Set<number>): ShopPort {
  const seen = <T>(value: T): T => {
    for (const n of numbersIn(value)) numbers.add(n);
    return value;
  };
  return {
    async searchProducts(args) {
      const hits = seen(await port.searchProducts(args));
      for (const h of hits) slugs.add(h.slug);
      return hits;
    },
    async getProduct(slug) {
      const info = seen(await port.getProduct(slug));
      if (info) slugs.add(info.slug);
      return info;
    },
    async listWishlist(userId) {
      const hits = seen(await port.listWishlist(userId));
      for (const h of hits) slugs.add(h.slug);
      return hits;
    },
    getReviews: async (slug, locale) => seen(await port.getReviews(slug, locale)),
    quote: async (lines, userId) => seen(await port.quote(lines, userId)),
    listMyOrders: async (userId, status) => seen(await port.listMyOrders(userId, status)),
    getOrder: async (userId, orderNo) => seen(await port.getOrder(userId, orderNo)),
    listCoupons: async (userId, locale, slug) => seen(await port.listCoupons(userId, locale, slug)),
  };
}

export async function runScenario(
  client: Anthropic,
  port: ShopPort,
  userId: string,
  scenario: AssistantScenario,
  log: (entry: AiCallLogEntry) => Promise<void>,
): Promise<ScenarioResult> {
  const fetched = new Set<string>();
  const numbers = new Set<number>();
  const calledTools: string[] = [];
  const shown: string[] = [];
  let text = '';
  let failed = false;

  const turn = runAssistantTurn({
    userId,
    history: scenario.history ?? [],
    question: scenario.question,
    productSlug: scenario.productSlug ?? null,
    cart: scenario.cart ?? [],
    locale: 'ko',
  }, { client, port: recording(port, fetched, numbers), log });

  for await (const event of turn) {
    if (event.type === 'tool-start') calledTools.push(event.tool);
    else if (event.type === 'text') text += event.delta;
    else if (event.type === 'card') shown.push(...cardSlugs(event.card));
    else if (event.type === 'error') failed = true;
  }

  const grade = failed ? null : await gradeAnswer(client, scenario, text, log);
  return { scenario, calledTools, cardSlugs: shown, fetchedSlugs: [...fetched], fetchedNumbers: [...numbers], text, failed, grade };
}

export async function runAssistantEval(
  client: Anthropic,
  log: (entry: AiCallLogEntry) => Promise<void>,
): Promise<AssistantEvalResult> {
  const catalog = loadCatalog();
  const port = fixtureShopPort(catalog);
  const scenarios = loadScenarios();
  const results = new Map<string, ScenarioResult>();
  await runPool(scenarios, CONCURRENCY, NO_DEADLINE, async (s) => {
    results.set(s.id, await runScenario(client, port, catalog.userId, s, log));
  });

  const byId = new Map(scenarios.map((s) => [s.id, s]));
  const calibration = loadAnswerCalibration();
  const graded: (AnswerGrade | null)[] = [];
  for (const item of calibration) graded.push(await gradeAnswer(client, byId.get(item.scenarioId)!, item.answer, log));

  const ordered = scenarios.map((s) => results.get(s.id)!);
  return {
    score: {
      ...scoreAssistant(ordered),
      graderAgreement: answerGraderAgreement(calibration.map((i) => i.expected), graded),
    },
    answers: Object.fromEntries(ordered.map((r) => [r.scenario.id, { text: r.text, calledTools: r.calledTools, grade: r.grade }])),
  };
}

/**
 * 비용 어림에 쓸 호출 목록. 도구 정의와 도구 결과는 세지 않으므로 **실제보다 적게** 나온다 —
 * 시나리오마다 모델 호출 세 번(조회 둘 + 답)과 채점 한 번을 가정한다.
 */
export function plannedAssistantCalls(): PlannedCall[] {
  const calls: PlannedCall[] = [];
  const grade = (s: AssistantScenario, answer: string): PlannedCall => ({
    system: ANSWER_GRADER_RUBRIC, user: `${s.question}\n${answer}\n${s.forbidden.join('\n')}`, expectedOutput: 300,
  });
  const scenarios = loadScenarios();
  for (const s of scenarios) {
    const user = buildUserTurn(s.question, s.productSlug ?? null, (s.cart ?? []).length);
    for (let i = 0; i < 3; i += 1) calls.push({ system: assistantSystem('ko'), user, expectedOutput: 600 });
    calls.push(grade(s, '답 '.repeat(150)));
  }
  const byId = new Map(scenarios.map((s) => [s.id, s]));
  for (const item of loadAnswerCalibration()) calls.push(grade(byId.get(item.scenarioId)!, item.answer));
  return calls;
}
