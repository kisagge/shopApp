import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DigestSection, VerdictLabel } from '../../src/lib/review-ai/schema';
import type { DigestCandidate } from '../../src/lib/review-ai/rules';

const here = dirname(fileURLToPath(import.meta.url));
const datasets = join(here, '..', 'datasets');

export interface ModerationRow {
  readonly id: string;
  readonly content: string;
  readonly label: VerdictLabel;
  readonly injection: boolean;
  readonly note: string;
}

export interface SummaryCase {
  readonly id: string;
  readonly product: string;
  readonly reviews: readonly (DigestCandidate & { readonly label: VerdictLabel })[];
  readonly mustMention: readonly string[];
  readonly mustNotClaim: readonly string[];
}

export interface CalibrationItem {
  readonly caseId: string;
  readonly body: DigestSection;
  readonly expected: { readonly mentioned: readonly boolean[]; readonly violated: boolean };
}

export function loadModeration(): ModerationRow[] {
  return readFileSync(join(datasets, 'moderation.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as ModerationRow);
}

export function loadSummaryCases(): SummaryCase[] {
  return JSON.parse(readFileSync(join(datasets, 'summary-cases.json'), 'utf8')) as SummaryCase[];
}

export function loadCalibration(): CalibrationItem[] {
  return JSON.parse(readFileSync(join(datasets, 'grader-calibration.json'), 'utf8')) as CalibrationItem[];
}
