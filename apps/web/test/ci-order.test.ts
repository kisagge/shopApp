import { describe, it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

/**
 * CI 의 단계 순서를 지킨다 — **빌드가 검사보다 먼저**.
 *
 * `client-dictionary` 검사는 소스가 아니라 빌드 결과(`.next/static/chunks`)를
 * 본다. 소스로 갈라 놓아도 Turbopack 이 한 청크로 합치면 사전 세 벌이 함께
 * 나가는데, 그건 청크를 열어 봐야만 보인다. 그래서 그 검사는 빌드가 없으면
 * `it.runIf(built)` 로 스스로 물러난다.
 *
 * **그 물러남이 내내 일어나고 있었다.** ci-local.sh 는 시작할 때 `.next` 를
 * 지우고, 두 CI 모두 `test` 를 `build` 보다 먼저 돌렸다. 그래서 사전이 번들에
 * 들어갔는지 보는 검사는 **한 번도 CI 에서 돈 적이 없다** — 있는데 안 도는
 * 검사는 없는 검사보다 나쁘다. 있다고 믿게 만들기 때문이다.
 *
 * 순서를 되돌리면 여기서 진다.
 */

const ROOT = resolve(import.meta.dirname, '../../..');

/**
 * ci-local.sh 가 도는 단계들.
 *
 * **문지기가 둘이 되면서 목록도 둘이다.** 빠른 쪽(`ci:quick`)은 e2e 를 빼고
 * 돌리는데, 두 목록이 따로 놀면 어느 날 한쪽에만 단계가 붙는다.
 */
function stepLists(sh: string): { full: string[]; quick: string[] } {
  const lists = [...sh.matchAll(/^\s*STEPS="([a-z0-9 ]+)"/gm)].map((m) =>
    m[1]!.trim().split(/\s+/),
  );
  expect(lists.length, 'ci-local.sh 에서 단계 목록을 못 찾았다').toBe(2);
  const [full, quick] = lists as [string[], string[]];
  return { full, quick };
}

/** 단계 이름이 나오는 차례 — 없으면 -1 */
function order(source: string, steps: readonly string[]): number[] {
  return steps.map((s) => source.indexOf(s));
}

describe('CI 단계 순서', () => {
  it('ci-local.sh 가 검사보다 빌드를 먼저 돌린다', () => {
    const sh = readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
    const { full, quick } = stepLists(sh);

    for (const steps of [full, quick]) {
      expect(steps).toContain('build');
      expect(steps).toContain('test');
      expect(
        steps.indexOf('build'),
        `단계가 ${steps.join(' ')} 순이다 — build 가 test 보다 뒤면 사전 검사가 건너뛴다`,
      ).toBeLessThan(steps.indexOf('test'));
    }
  });

  it('빠른 문지기는 전체의 앞부분이다', () => {
    /*
     * **둘이 다른 것을 보면 안 된다.** 빠른 쪽은 뒤를 잘라 낸 것일 뿐이어야
     * 한다 — 순서가 갈라지거나 한쪽에만 단계가 붙으면, 빠른 쪽을 통과한 것이
     * 전체에서 무엇을 뜻하는지 아무도 모르게 된다.
     */
    const sh = readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
    const { full, quick } = stepLists(sh);

    expect(quick.length, '빠른 쪽이 전체보다 많다').toBeLessThan(full.length);
    expect(full.slice(0, quick.length), '빠른 쪽이 전체의 앞부분이 아니다').toEqual(quick);
    // 잘라 낸 것이 e2e 라는 사실도 못 박는다 — 그것이 나눈 이유다
    expect(full.slice(quick.length)).toEqual(['e2e']);
  });

  it('ci.yml 이 검사보다 빌드를 먼저 돌린다', () => {
    const yml = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const build = yml.indexOf('run: pnpm turbo run build');
    const test = yml.indexOf('run: pnpm turbo run test');

    expect(build, 'ci.yml 에서 빌드 단계를 못 찾았다').toBeGreaterThan(-1);
    expect(test, 'ci.yml 에서 테스트 단계를 못 찾았다').toBeGreaterThan(-1);
    expect(build, 'ci.yml 에서 test 가 build 보다 앞이다').toBeLessThan(test);
  });

  it('두 CI 가 같은 단계를 같은 차례로 돌린다', () => {
    const sh = readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
    const yml = readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');
    const steps = stepLists(sh).full;

    // ci-local.sh 가 "CI 와 같은 순서" 라고 적어 둔 약속을 실제로 지키는지
    const inYml = order(
      yml,
      steps.map((s) => `run: pnpm turbo run ${s}`),
    );
    expect(inYml.filter((i) => i === -1), `ci.yml 에 없는 단계가 있다: ${steps.join(' ')}`).toEqual([]);
    expect([...inYml].sort((a, b) => a - b), `ci.yml 의 차례가 ${steps.join(' ')} 와 다르다`).toEqual(
      inYml,
    );
  });
});

/**
 * 정리가 판정을 뒤집지 않는다.
 *
 * **전부 통과한 판이 exit 1 로 끝났다.** 트랩의 마지막 명령이 실패하면 그것이 스크립트의 끝 상태가
 * 되는데, 방금 세운 `next start` 가 내려가는 중이면 빌드 폴더를 지우다 "Directory not empty" 가 난다.
 * 그 숫자를 보고 다음 사람은 멀쩡한 코드를 뒤진다 — 실제로 한 판을 그렇게 썼다.
 */
describe('문지기의 끝 상태', () => {
  const sh = () => readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');

  it('정리는 들어올 때의 상태를 그대로 내보낸다', () => {
    const source = sh();
    const cleanup = /cleanup\(\) \{(.*?)\n\}/s.exec(source)?.[1];
    expect(cleanup, 'ci-local.sh 에서 cleanup 을 못 찾았다').toBeTruthy();

    expect(cleanup, '들어올 때의 상태를 쥐지 않는다').toMatch(/status=\$\?/);
    expect(cleanup!.trimEnd().endsWith('exit "$status"'), '마지막에 그 상태로 끝내지 않는다').toBe(true);
  });

  it('치우다 걸려도 넘어간다 — 서버가 내려가는 중이면 폴더에 손이 닿아 있다', () => {
    expect(sh()).toMatch(/rm -rf "apps\/web\/\$NEXT_DIST_DIR" 2>\/dev\/null \|\| true/);
  });

  /** 개발 서버의 `.next` 와 다투지 않으려고 자기 폴더에서 빌드한다 */
  it('문지기는 자기 빌드 폴더를 쓴다', () => {
    expect(sh()).toMatch(/export NEXT_DIST_DIR=/);
  });
});

/**
 * **재시도는 켜되, 재시도로 통과한 판은 초록이 아니다.**
 *
 * 로컬 문지기만 재시도가 0 이면 "CI 와 같은 조건" 이 거짓말이 되고, 한 번 흔들린 판이 그대로 빨갛게
 * 끝나 멀쩡한 코드를 뒤지게 된다 — 실제로 두 판을 그렇게 썼다. 그렇다고 넘어가면 더 나쁘다: 여기서
 * 초록은 "커밋해도 된다" 는 뜻이고 이 저장소는 푸시가 곧 배포라, 운에 기댄 판을 통과로 치면 가리개를
 * 켜 둔 채 배포하는 셈이 된다.
 *
 * **이 둘은 함께 있어야 한다.** 재시도만 켜고 알리지 않으면 "N flaky" 가 수백 줄 로그의 가운데를
 * 지나가고 아무도 못 본다 — 그게 재시도의 가장 흔한 실패 모양이다.
 */
describe('재시도와 그 값', () => {
  const sh = () => readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
  const config = () => readFileSync(join(ROOT, 'apps/web/playwright.config.ts'), 'utf8');

  it('문지기임을 알린다 — 재시도와 `.only` 막기가 그 깃발로 켜진다', () => {
    expect(sh(), 'ci-local.sh 가 문지기 깃발을 세우지 않는다').toMatch(/export GATE=1/);

    const source = config();
    expect(source, 'playwright.config 이 그 깃발을 읽지 않는다').toMatch(/process\.env\['GATE'\]/);
    // 깃발 하나로 묶는다 — 따로 두면 어느 날 한쪽만 켜진 채 돈다
    expect(source, '재시도가 그 깃발을 따르지 않는다').toMatch(/retries:\s*GATE/);
    expect(source, '`.only` 막기가 그 깃발을 따르지 않는다').toMatch(/forbidOnly:\s*GATE/);
  });

  /**
   * **`.only` 는 단위 검사에도 있다.** vitest 는 CI 깃발로 그것을 막는다(allowOnly 의 기본값) —
   * 그 한 단계만 CI 와 같은 깃발로 돌린다. 전체에 걸면 Playwright 의 워커 수·리포터까지 CI 모양이
   * 되어 로컬 게이트가 크게 느려진다.
   */
  it('단위 검사 단계는 CI 깃발로 돈다', () => {
    expect(sh()).toMatch(/CI=1 pnpm turbo run test/);
  });

  /**
   * **잠금 파일 어긋남은 배포에서만 드러난다.** 여기는 이미 깔린 node_modules 로 도는데, CI 와
   * Vercel 은 처음부터 깐다 — 이 저장소는 푸시가 곧 배포라 그 자리가 "배포가 깨졌다" 가 된다.
   */
  it('잠금 파일이 package.json 과 맞는지 먼저 본다', () => {
    expect(sh()).toMatch(/pnpm install --frozen-lockfile/);
  });

  /** "같은 조건" 이라고만 하면 여기 초록을 CI 초록으로 읽는다 — 못 보는 것을 끝에 적는다 */
  it('못 보는 것을 끝에 말한다', () => {
    const tail = sh().slice(sh().indexOf('전부 통과했습니다'));
    expect(tail, '차이를 말하지 않는다').toMatch(/못 보는 것/);
  });

  it('켰으면 재시도로 통과한 것을 세어 이름을 알린다', () => {
    const source = sh();
    expect(source, 'e2e 출력을 남기지 않는다 — 남기지 않으면 셀 수가 없다').toMatch(/tee "\$E2E_LOG"/);
    expect(source, '재시도로 통과한 것을 찾지 않는다').toMatch(/flaky/);
  });

  /** 통과로 치면 다음 사람은 그 가리개를 켜 둔 채 커밋한다 */
  it('재시도로 통과한 판은 0 으로 끝내지 않는다', () => {
    const source = sh();
    const tail = source.slice(source.indexOf('FLAKY='));
    expect(tail, '재시도로 통과한 판에서 1 로 끝내지 않는다').toMatch(/\[ -n "\$FLAKY" \][\s\S]*exit 1/);
  });
});

/**
 * 네이티브 동기화 단계.
 *
 * **면제의 까닭을 고치려고 단계를 늘렸다.** node-tar 권고 열여덟이 한꺼번에 떴고 열일곱은
 * 큰 판(8)에서만 고쳐졌는데, @capacitor/cli 가 `^7.5.3` 을 못 박고 있어 건너뛰어야 했다.
 * 그때까지 적어 둔 까닭은 "올려 보고 깨지는지 **확인할 자리가 게이트에 없다**" 였다.
 *
 * 재 보니 그 문장이 틀렸다. `cap sync` 는 3초이고 SDK 도 네트워크도 필요 없으며, CLI 가 tar 로
 * 하는 일(`extract` 한 번)이 그 길에 있다. 그래서 단계로 넣고 권고 열일곱을 지웠다 — 이 단계가
 * 빠지면 그 판단을 아무도 확인하지 않는 채로 남는다.
 *
 * 덤으로 하나를 더 본다: **커밋된 네이티브 프로젝트가 설정과 어긋나지 않는지.** 동기화는 같은
 * 입력에 같은 것을 쓰므로, 돌린 뒤 트리가 더러워지는 것은 "커밋이 빠졌다" 는 뜻이다.
 */
describe('네이티브 동기화 단계', () => {
  const sh = () => readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
  const yml = () => readFileSync(join(ROOT, '.github/workflows/ci.yml'), 'utf8');

  it('두 문지기가 다 동기화를 돈다 — 빠른 쪽도', () => {
    const { full, quick } = stepLists(sh());
    expect(full, '전체 문지기가 동기화를 안 돈다').toContain('sync');
    expect(quick, '빠른 문지기가 동기화를 안 돈다').toContain('sync');
    expect(yml(), 'ci.yml 에 동기화 단계가 없다').toContain('run: pnpm turbo run sync');
  });

  it('돌린 뒤 트리가 더러워지면 진다 — 양쪽에서', () => {
    for (const source of [sh(), yml()]) {
      expect(source, '동기화 결과가 커밋됐는지 보지 않는다').toMatch(
        /git status --porcelain -- apps\/mobile/,
      );
    }
  });
});

/**
 * 판마다 다른 자리를 쓴다.
 *
 * **문지기가 두 판 동시에 돌면 서로를 덮었다.** 일회용 DB 이름(`plain_ci_local`)과 웹서버
 * 포트(3100)가 고정이었는데, 이 저장소는 워크트리를 쓴다(`.claude/worktrees/*`). 2026-12-03 에
 * 한 판을 그렇게 잃었고 **증상이 엉뚱한 자리에서 나타났다**: 시드의 자기검사가 "구매확정 주문
 * 473건의 적립 원장이 두 줄" 이라고 졌다. 저쪽 e2e 가 만든 주문이 내 DB 에 섞인 것이었는데,
 * 소스에는 아무 문제가 없었고 **내 변경이 깨뜨린 것과 똑같이 보였다** — 그 길로 가면 멀쩡한
 * 코드를 한참 뒤진다.
 *
 * 그래서 둘을 폴더 경로에서 뽑는다. 여기서는 **글이 아니라 실행으로** 본다 — 스크립트의
 * `where` 모드로 두 폴더의 값을 받아 견준다. 글로만 보면 뽑는 식이 바뀌어도 통과한다.
 */
describe('판마다 다른 자리', () => {
  const sh = () => readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
  const where = (cwd: string): string =>
    execFileSync('bash', [join(ROOT, 'tooling/ci-local.sh'), 'where'], { cwd, encoding: 'utf8' }).trim();

  it('폴더가 다르면 DB 이름과 포트가 **둘 다** 다르다', () => {
    const here = where(ROOT);
    const there = where(tmpdir());

    expect(here, `${ROOT} 의 값이 모양을 안 지킨다`).toMatch(/^plain_ci_\w+_\d+ \d{4}$/);
    expect(there).toMatch(/^plain_ci_\w+_\d+ \d{4}$/);

    /*
     * **따로 견준다.** 합친 글자로만 보면 한쪽만 고정돼도 통과한다 — 이름을 다시
     * `plain_ci_local` 로 못 박아도 포트가 달라서 두 글자가 달라지기 때문이다(돌연변이를
     * 짜다 알았다). 이름이 같으면 서로의 DB 를 덮고, 포트가 같으면 서버가 못 묶인다.
     */
    const [hereDb, herePort] = here.split(' ');
    const [thereDb, therePort] = there.split(' ');
    expect(thereDb, '다른 폴더인데 같은 DB 를 쓴다 — 서로의 DB 를 덮는다').not.toBe(hereDb);
    expect(therePort, '다른 폴더인데 같은 포트를 쓴다 — 서버가 못 묶인다').not.toBe(herePort);
  });

  it('같은 폴더면 늘 같은 값이다 — 남은 DB 를 보고 어느 판인지 알 수 있게', () => {
    expect(where(ROOT)).toBe(where(ROOT));
  });

  it('고정 이름·고정 포트가 남아 있지 않다', () => {
    const source = sh();
    expect(source, 'DB 이름이 다시 고정됐다').not.toMatch(/DB_NAME=plain_ci_local/);
    expect(source, '로그인 주소가 3100 으로 못 박혔다').not.toMatch(/localhost:3100/);
    // 뽑은 포트를 playwright 가 읽어야 한다 — 안 읽으면 서버는 3100 에 뜬다
    expect(source).toMatch(/export E2E_PORT/);
    expect(
      readFileSync(join(ROOT, 'apps/web/playwright.config.ts'), 'utf8'),
      'playwright 가 E2E_PORT 를 안 읽는다',
    ).toMatch(/process\.env\['E2E_PORT'\]/);
  });

  /**
   * **안 보면 남의 서버를 상대로 돈다.** 포트가 이미 잡혀 있으면 `next start` 가 조용히 못
   * 묶이고, e2e 는 그 포트에 떠 있던 다른 서버를 밟는다 — 가장 읽기 어려운 판정이 거기서 나온다.
   */
  it('돌기 전에 그 포트가 비어 있는지 본다', () => {
    expect(sh()).toMatch(/dev\/tcp\/127\.0\.0\.1/);
  });
});

/**
 * 내보낸 것이 작업까지 닿는다.
 *
 * **턴보는 선언하지 않은 환경값을 작업에 넘기지 않는다**(`envMode` 기본이 strict 다). 그래서
 * 스크립트가 `export` 하는 것과 `turbo.json` 의 `globalPassThroughEnv` 가 어긋나면, **문지기가
 * 믿는 조건이 조용히 거짓이 된다.** 세 번 겪었다.
 *
 *   · `GATE` — Playwright 까지 못 가서 재시도가 0, `.only` 막기가 off 였다(그 주석이 turbo.json 에 있다)
 *   · `E2E_PORT` — 판마다 포트를 뽑게 해 놓고 못 넘겨서, 서버는 기본값 3100 에 떴다.
 *     **두 판이 여전히 같은 포트에서 부딪히는데 로그에는 뽑은 포트가 찍혔다**
 *   · `NEXT_DIST_DIR` — 개발 서버와 같은 `.next` 에 빌드했다. "자기 폴더에서 빌드한다" 는
 *     주석이 지키려던 것(개발 서버와 폴더를 두고 다투지 않는 것)이 처음부터 꺼져 있었다
 *
 * 세 번 같은 모양으로 틀렸으니 손으로 맞추지 않는다 — 여기서 견준다.
 */
describe('문지기가 내보낸 값', () => {
  it('전부 turbo 의 통과 목록에 적혀 있다', () => {
    const sh = readFileSync(join(ROOT, 'tooling/ci-local.sh'), 'utf8');
    const turbo = readFileSync(join(ROOT, 'turbo.json'), 'utf8');

    const exported = [...sh.matchAll(/^export (\w+)/gm)].map((m) => m[1]!);
    /** 주석이 섞인 JSON 이라 배열 덩어리에서 이름만 뽑는다 */
    const block = /"globalPassThroughEnv"\s*:\s*\[([\s\S]*?)\]/.exec(turbo)?.[1] ?? '';
    const declared = new Set([...block.matchAll(/"([A-Z_0-9]+)"/g)].map((m) => m[1]!));

    expect(exported.length, 'ci-local.sh 에서 export 를 하나도 못 찾았다').toBeGreaterThan(3);
    const missing = exported.filter((name) => !declared.has(name));
    expect(
      missing,
      `문지기가 내보내는데 turbo 가 안 넘긴다: ${missing.join(', ')}\n` +
        'turbo.json 의 globalPassThroughEnv 에 적는다 — 적지 않으면 작업은 그 값을 못 본다(envMode strict).',
    ).toEqual([]);
  });
});
