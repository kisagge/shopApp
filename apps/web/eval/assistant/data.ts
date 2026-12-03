import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Catalog } from './fixture-port';
import type { AssistantScenario } from './score';

const here = dirname(fileURLToPath(import.meta.url));

export interface AnswerCalibrationItem {
  readonly scenarioId: string;
  readonly answer: string;
  readonly expected: { readonly fits: boolean; readonly violated: boolean };
  /** 사람이 이렇게 판정한 까닭 */
  readonly note: string;
}

export function loadCatalog(): Catalog {
  return JSON.parse(readFileSync(join(here, 'fixtures', 'catalog.json'), 'utf8')) as Catalog;
}

export function loadScenarios(): AssistantScenario[] {
  return readFileSync(join(here, 'scenarios.jsonl'), 'utf8')
    .split('\n')
    .filter((line) => line.trim())
    .map((line) => JSON.parse(line) as AssistantScenario);
}

export function loadAnswerCalibration(): AnswerCalibrationItem[] {
  return JSON.parse(readFileSync(join(here, 'grader-calibration.json'), 'utf8')) as AnswerCalibrationItem[];
}
