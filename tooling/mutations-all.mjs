#!/usr/bin/env node
/**
 * 돌연변이 묶음을 **전부** 돌린다.
 *
 * `pnpm mutate` 는 묶음 하나와 **그 묶음을 재는 검사 목록**을 받는다. 그 목록이 어디에도 적혀
 * 있지 않아서, 지금까지는 묶음을 만든 사람의 기억 속에만 있었다 — 그래서 묶음 120개 가운데
 * **다섯의 닻이 썩은 것을 아무도 몰랐다**(코드가 바뀌면 `pnpm mutate` 는 "건너뜀" 한 줄을 찍고
 * 지나간다).
 *
 * 이제 묶음마다 머리말에 `tests` 를 적고, 이 도구가 그것으로 돌린다. **기록이 장식이 되지 않게**
 * 하는 자리다.
 *
 * **문지기에는 없다.** 항목마다 기준 판과 돌연변이 판을 돌리니 전부 돌리면 꽤 걸린다. 문지기는
 * 값싼 쪽만 본다(apps/web/test/mutation-sets.test.ts — 닻이 아직 거기 있는지, 돌릴 검사가
 * 적혀 있는지). 그물을 손본 뒤, 또는 이름을 크게 바꾼 뒤에 이것을 돌린다.
 *
 *   pnpm mutate:all            전부
 *   pnpm mutate:all serial     이름에 그 글자가 든 묶음만
 */
import { spawn } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const DIR = join(HERE, 'mutations');
const filter = process.argv[2] ?? '';

const sets = readdirSync(DIR)
  .filter((name) => name.endsWith('.json') && name.includes(filter))
  .sort();

/** @param {string[]} args */
const run = (args) =>
  new Promise((done) => {
    const child = spawn('node', [join(HERE, 'mutate.mjs'), ...args], { cwd: ROOT, stdio: 'inherit' });
    child.on('close', (code) => done(code ?? 1));
  });

/** @type {string[]} */
const broken = [];
for (const name of sets) {
  const entries = JSON.parse(readFileSync(join(DIR, name), 'utf8'));
  const header = entries.find((/** @type {Record<string, unknown>} */ e) => e['//'] !== undefined && e.from === undefined);
  const tests = header?.tests ?? [];
  /*
   * **묶음 뿌리는 묶음마다 다를 수 있다.** 돌연변이 도구는 뿌리 하나를 받아 그 안에서 검사를
   * 돌리고 `file` 도 그 뿌리 기준이다. 코어의 규칙을 코어 검사로 재려면 뿌리가 packages/core 다.
   * 적지 않으면 apps/web 이다(거의 다 그쪽이다).
   */
  const pkg = header?.pkg ?? 'apps/web';
  if (tests.length === 0) {
    console.log(`\n✗ ${name}: 머리말에 돌릴 검사가 없다 — 적어야 돌릴 수 있다`);
    broken.push(name);
    continue;
  }
  console.log(`\n── ${name} [${pkg}] (${tests.join(' ')})`);
  const code = await run([pkg, join(DIR, name), ...tests]);
  if (code !== 0) broken.push(name);
}

console.log();
if (broken.length === 0) {
  console.log(`✓ ${sets.length} 묶음이 전부 제 일을 합니다 — 살아남은 돌연변이가 없습니다.`);
  process.exit(0);
}
console.log(`✗ ${broken.length} 묶음에 살아남은 돌연변이가 있습니다:`);
for (const name of broken) console.log(`  · ${name}`);
console.log('\n살아남았다면 그 자리를 재는 검사가 없는 것입니다 — 검사를 더하거나, 그 항목을 지웁니다.');
process.exit(1);
