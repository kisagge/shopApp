#!/usr/bin/env node
/**
 * 살아남아야 하는 돌연변이를 전부 확인한다.
 *
 * **닿지 않는 줄은 지우면 안 되는 줄일 수 있다.** 커버리지는 "안 돈 줄" 로, 돌연변이는
 * "살아남았다" 로 가리키고, 둘 다 "지워도 되는 줄" 처럼 읽힌다. 그래서 그런 자리를
 * 까닭과 **무엇이 먼저 막는지**와 함께 `tooling/mutation-survivors.json` 에 모았다.
 *
 * 이 스크립트는 그 목록을 뒤집은 판정으로 돌린다 — **하나라도 지면 진다.** 지는 것은
 * 먼저 막던 잠금이 사라져 그 줄이 이제 닿는다는 뜻이고, 그러면 적어 둔 까닭이 낡았다.
 * 그때 할 일은 두 가지다: 검사로 그 자리를 밟고, 목록에서 그 줄을 지운다.
 *
 * **빈 검사로 살아남는 것을 먼저 막는다.** 고른 검사가 그 파일을 아예 지나지 않으면 돌연변이는
 * 당연히 살아남고, 그러면 이 도구는 영원히 초록이면서 아무것도 확인하지 않는다 — 돌연변이의
 * 가드 넷과 같은 함정이다. 그래서 항목마다 **덮는지 먼저 재고**, 0%면 거기서 진다(실제로 한
 * 항목이 그랬다: 창구를 들여오지 않는 검사를 골라 두었다).
 *
 * **문지기에는 없다.** 항목마다 기준 판과 돌연변이 판을 돌려 1분이 넘는다. 문지기에서는
 * 값싼 쪽만 본다(apps/web/test/mutation-survivors.test.ts — 그 줄과 첫째 잠금이 아직
 * 거기 있는지). 의존성·리액트 판을 올린 뒤, 또는 권한 구조를 손본 뒤에 이것을 돌린다.
 *
 *   pnpm survivors
 */
import { spawn } from 'node:child_process';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, '..');
const LIST = join(HERE, 'mutation-survivors.json');

/** @type {{ name: string, file: string, from: string, to: string, tests: string[] }[]} */
const entries = JSON.parse(readFileSync(LIST, 'utf8')).filter(
  (/** @type {Record<string, unknown>} */ e) => e['//'] === undefined,
);

const scratch = mkdtempSync(join(tmpdir(), 'survivors-'));

/** @param {string[]} args */
function run(args) {
  return new Promise((done) => {
    const child = spawn('node', [join(HERE, 'mutate.mjs'), ...args], { cwd: ROOT, stdio: 'inherit' });
    child.on('close', (code) => done(code ?? 1));
  });
}

const WEB = join(ROOT, 'apps', 'web');

/**
 * **목록의 생김새를 먼저 본다.**
 *
 * 목록에 항목을 더하면서 `why` 를 `because` 로 적고 첫째 잠금을 글자로 적었다. 이 도구는
 * 그런 것을 모른다 — name·file·from·to 만 읽으니 **초록이었다.** 생김새를 보는 검사는 따로
 * 있는데(`mutation-survivors.test.ts`·`exempt-shape.test.ts`) 목록을 고친 사람이 그 둘을
 * 떠올려야 했다. 그래서 여기서 먼저 돌린다 — 목록을 고친 뒤 부르는 명령은 이것 하나다.
 */
function shapeCheck() {
  return new Promise((done) => {
    const child = spawn(
      join(WEB, 'node_modules', '.bin', 'vitest'),
      ['run', 'test/mutation-survivors.test.ts', 'test/exempt-shape.test.ts'],
      {
        cwd: WEB,
        stdio: 'inherit',
        env: { ...process.env, DATABASE_URL: 'postgresql://dummy:dummy@localhost:5432/unit_only' },
      },
    );
    child.on('close', (code) => done(code ?? 1));
  });
}

console.log('목록의 생김새부터 봅니다 — 까닭과 첫째 잠금이 규칙대로 적혔는지.');
if ((await shapeCheck()) !== 0) {
  console.log('\n✗ 목록의 생김새가 규칙과 다릅니다 — 위의 검사가 어디가 다른지 말합니다.');
  process.exit(1);
}

/**
 * 고른 검사가 그 파일을 지나는가. 줄 덮임을 백분율로 돌려준다(못 재면 0).
 */
function coverageOf(/** @type {{ file: string, tests: string[] }} */ entry, /** @type {string} */ out) {
  return new Promise((done) => {
    const child = spawn(
      './node_modules/.bin/vitest',
      ['run', ...entry.tests, '--coverage.enabled', '--coverage.include', entry.file,
       '--coverage.reporter=json-summary', '--coverage.reporter=json', '--coverage.reportsDirectory', out],
      {
        cwd: WEB,
        stdio: 'ignore',
        env: {
          ...process.env,
          DATABASE_URL: process.env['DATABASE_URL'] ?? 'postgresql://dummy:dummy@localhost:5432/unit_only',
        },
      },
    );
    child.on('close', () => {
      try {
        const summary = JSON.parse(readFileSync(join(out, 'coverage-summary.json'), 'utf8'));
        const file = Object.keys(summary).find((key) => key !== 'total');
        done({ pct: file ? summary[file].lines.pct : 0, ran: ranThatLine(entry, out) });
      } catch {
        done({ pct: 0, ran: null });
      }
    });
  });
}

/**
 * **그 줄 자체가 돌기는 하는가.**
 *
 * 파일 덮임이 33% 라고 해서 그 줄을 지나지 않는다는 뜻은 아니다 — 한 파일에 내보내는 것이 다섯이면
 * 다른 넷은 다른 검사가 잰다. 반대로 덮임이 100% 여도 **그 줄만** 비껴갈 수 있다. 그래서 줄
 * 단위로 묻는다: 고른 검사가 **그 줄을 실행하는가.**
 *
 * 실행되는데 살아남는다면 그것이 바로 `first`(둘째 잠금)가 말하는 자리다 — 코드는 돌지만 실패하는
 * 길이 앞에서 막혀 있다. 실행조차 안 된다면 `because`(구조로 닿지 않는다)의 자리다. 둘 다 적어 둘
 * 값어치가 있고, **섞여 있으면 무엇을 믿는지 모른다.**
 */
function ranThatLine(/** @type {{ file: string, from: string }} */ entry, /** @type {string} */ out) {
  try {
    const source = readFileSync(join(WEB, entry.file), 'utf8');
    const at = source.indexOf(entry.from);
    if (at === -1) return null;
    const line = source.slice(0, at).split('\n').length;
    const final = JSON.parse(readFileSync(join(out, 'coverage-final.json'), 'utf8'));
    const key = Object.keys(final)[0];
    if (key === undefined) return null;
    const { statementMap, s: hits } = final[key];
    const ids = Object.keys(statementMap).filter((id) => {
      const { start, end } = statementMap[id];
      return start.line <= line && line <= end.line;
    });
    if (ids.length === 0) return null;
    return ids.some((id) => (hits[id] ?? 0) > 0);
  } catch {
    return null;
  }
}

console.log(`살아남아야 하는 자리 ${entries.length} 개를 하나씩 확인합니다.\n`);

/** @type {string[]} */
const broken = [];
/** @type {string[]} */
const empty = [];
for (const entry of entries) {
  const index = entries.indexOf(entry);
  /*
   * **검사 파일 자신을 바꾸는 항목은 덮임을 재지 않는다.** 커버리지는 소스를 계량하고
   * 검사 파일은 계량 대상이 아니라 늘 0% 로 나온다 — 그런데 그 검사를 돌리면 그 파일은
   * 반드시 지나간다(돌리는 것이 그것이다). 재 보려다 한 항목을 거짓으로 걸렀다.
   */
  const measured = entry.file.startsWith('test/')
    ? { pct: 100, ran: null }
    : await coverageOf(entry, join(scratch, `cov-${index}`));
  const covered = measured.pct;
  if (covered === 0) {
    console.log(`  ✗  ${entry.name}: 고른 검사가 그 파일을 지나지 않는다 — 살아남아도 뜻이 없다`);
    empty.push(entry.name);
    continue;
  }
  const ranNote = measured.ran === null ? '' : measured.ran ? ' · 그 줄이 돈다' : ' · 그 줄은 안 돈다';
  console.log(`  (덮임 ${covered}%${ranNote})`);

  /*
   * **둘째 잠금이라 적었으면 그 줄은 돌아야 한다.**
   *
   * `first`(먼저 막는 것)가 적힌 자리는 "코드는 도는데 실패하는 길이 앞에서 막혀 있다" 는 뜻이다.
   * 그 줄이 **아예 안 돌면** 살아남은 까닭은 잠금이 둘이어서가 아니라 **아무도 그 자리를 안
   * 보기** 때문이다 — 그 둘은 전혀 다른 이야기인데 결과가 똑같이 "살아남았다" 로 나온다.
   * 실제로 한 항목이 그랬다(어드민 조회의 범위 가드). 구조로 닿지 않는 자리는 `first` 없이
   * `because` 로 적는다.
   */
  if (measured.ran === false && (entry.first?.length ?? 0) > 0) {
    console.log(`  ✗  ${entry.name}: 둘째 잠금이라 적었는데 그 줄이 돌지 않는다 — 아무도 그 자리를 안 본다`);
    empty.push(entry.name);
    continue;
  }

  const one = join(scratch, `${index}.json`);
  writeFileSync(one, JSON.stringify([entry]));
  const code = await run(['apps/web', one, ...entry.tests, '--expect-survive']);
  if (code !== 0) broken.push(entry.name);
}

console.log();
if (empty.length > 0) {
  console.log(`✗ ${empty.length} 개는 고른 검사가 그 파일을 지나지 않습니다:`);
  for (const name of empty) console.log(`  · ${name}`);
  console.log('\n그 자리를 실제로 들여오는 검사로 바꿉니다 — 지나지 않는 검사의 초록은 아무 뜻이 없습니다.');
  process.exit(1);
}
if (broken.length === 0) {
  console.log(`✓ ${entries.length} 개 전부 살아남았습니다 — 적어 둔 까닭이 아직 맞습니다.`);
  process.exit(0);
}
console.log(`✗ ${broken.length} 개가 이제 닿습니다:`);
for (const name of broken) console.log(`  · ${name}`);
console.log('\n그 자리를 검사로 밟고, tooling/mutation-survivors.json 에서 그 줄을 지웁니다.');
process.exit(1);
