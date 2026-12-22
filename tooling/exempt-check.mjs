#!/usr/bin/env node
/**
 * **면제가 아직 제 일을 하는지 잰다.**
 *
 * 그물마다 면제 목록이 있고, 저장소의 규칙은 "빼는 것은 되지만 **왜 빼는지를 적는다**" 이다.
 * 그런데 까닭이 맞는지와 **아직 가릴 것이 있는지**는 다른 질문이다 — 코드가 바뀌어 그 파일이
 * 더는 규칙에 걸리지 않으면, 면제는 아무것도 가리지 않으면서 목록만 불린다. 다음 사람은 그
 * 줄을 보고 "여기는 원래 그런 자리" 라고 읽는다.
 *
 * 재는 법은 하나뿐이다: **빼고 돌려 본다.** 빼도 통과하면 그 면제는 낡은 것이다.
 *
 * 한 항목마다 그 검사 파일을 한 번 돌리므로 몇 분이 걸린다 — 문지기에 넣지 않고 손으로 부른다.
 * 되풀이할 수 있게 적어 두는 것이 요점이다(한 번은 손으로 훑어 셋을 찾았다).
 *
 *     pnpm exempt:check            # 전부
 *     pnpm exempt:check rate-limit # 이름에 그 글자가 든 검사만
 */
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const WEB = join(process.cwd(), 'apps', 'web');
const TESTS = join(WEB, 'test');
const filter = process.argv[2] ?? '';

/** `const EXEMPT = { '열쇠': '까닭', … }` 의 열쇠들 */
const DECLARES = /const\s+(\w*EXEMPT\w*|\w*ALLOW\w*)\s*[:=]/g;

function entriesOf(source) {
  const found = [];
  for (const match of source.matchAll(DECLARES)) {
    const from = source.indexOf('=', match.index + match[0].length - 1);
    const segment = source.slice(from, from + 4000);
    const ends = [segment.indexOf('\n};'), segment.indexOf('\n];')].filter((x) => x !== -1);
    const block = segment.slice(0, ends.length > 0 ? Math.min(...ends) : segment.length);
    for (const key of block.matchAll(/^ {2}'([^']+)'/gm)) found.push({ list: match[1], key: key[1] });
  }
  return found;
}

/** 항목 하나를 통째로 뺀다 — 까닭이 여러 줄이면 그 줄들까지 */
function without(source, key) {
  const lines = source.split('\n');
  const out = [];
  let i = 0;
  let dropped = false;
  while (i < lines.length) {
    if (!dropped && lines[i].startsWith(`  '${key}'`)) {
      i += 1;
      while (i < lines.length && !/^ {2}'/.test(lines[i]) && !/^\s*[}\]];?/.test(lines[i])) i += 1;
      dropped = true;
      continue;
    }
    out.push(lines[i]);
    i += 1;
  }
  return dropped ? out.join('\n') : null;
}

const files = readdirSync(TESTS)
  .filter((name) => name.endsWith('.test.ts') && name.includes(filter))
  .map((name) => join(TESTS, name));

let measured = 0;
/** 면제 목록 자체를 몇 개나 봤는가 — "잴 것이 없다" 와 "못 쟀다" 를 가르는 수다 */
let lists = 0;
const stale = [];

for (const file of files) {
  const original = readFileSync(file, 'utf8');
  const entries = entriesOf(original);
  lists += new Set(entries.map((e) => e.list)).size;
  for (const { list, key } of entries) {
    const changed = without(original, key);
    if (changed === null) continue;
    measured += 1;
    writeFileSync(file, changed);
    const run = spawnSync('./node_modules/.bin/vitest', ['run', file], {
      cwd: WEB,
      encoding: 'utf8',
      env: { ...process.env, DATABASE_URL: 'postgresql://dummy:dummy@localhost:5432/unit_only' },
    });
    writeFileSync(file, original);
    const passed = !`${run.stdout}${run.stderr}`.includes(' failed');
    if (passed) stale.push(`${file.split('/').pop()} :: ${list} :: ${key}`);
  }
}

console.log(`\n검사 ${files.length}개 · 면제 목록 ${lists}개 · 잰 면제 ${measured}개 · 빼도 통과한 것 ${stale.length}개`);
if (files.length === 0) {
  console.log('✗ 그 이름의 검사가 없다 — 거른 글자를 본다');
  process.exit(1);
}
/*
 * **0 은 두 가지 뜻이다.** 면제 목록이 하나도 없으면 잴 것이 없는 것이고(그래도 괜찮다),
 * 목록은 있는데 항목을 하나도 못 읽었으면 **찾는 모양이 깨진 것**이다 — 그때만 진다.
 */
if (measured === 0) {
  if (lists > 0) {
    console.log('✗ 목록은 있는데 항목을 하나도 못 읽었다 — 면제를 찾는 모양이 바뀌었는지 본다');
    process.exit(1);
  }
  console.log('잴 면제가 없습니다.');
  process.exit(0);
}
for (const line of stale) console.log(`  ✗ ${line}`);
if (stale.length > 0) {
  console.log('\n이 면제들은 더는 가릴 것이 없다. 지우거나, 아직 필요한 까닭을 다시 적는다.');
  process.exit(1);
}
console.log('✓ 모든 면제가 아직 제 일을 합니다.');
