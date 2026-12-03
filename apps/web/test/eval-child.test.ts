import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * eval 돌연변이는 **자식 프로세스에서** 돈다.
 *
 * 처음에는 같은 프로세스에서 파일을 바꾸고 runEval 을 다시 불렀다. 그런데 프롬프트·규칙 모듈은
 * 이미 모듈 캐시에 올라 있어서 바뀐 내용이 읽히지 않았다 — 돌연변이 다섯이 전부 원본을 쟀고,
 * 그 결과는 "살아남음" 이거나 우연한 흔들림의 "잡힘" 이었다. 돈을 쓰고 거짓을 얻는 자리였다.
 *
 * 그래서 둘을 고정한다.
 * 1. 자식의 탐침(--probe)은 돈이 들지 않고, **지금 읽힌** 상수를 돌려준다. 돌연변이를 넣은 뒤
 *    탐침이 기준선과 같으면 적용되지 않은 것이니 돈을 쓰지 않고 건너뛴다.
 * 2. mutate.ts 는 eval 을 직접 가져오지 않는다 — 가져오는 순간 같은 함정으로 돌아간다.
 */

const { runChild } = await import('../eval/lib/child');

describe('자식 탐침', () => {
  it('지금 읽힌 상수와 그 지문을 돌려준다 — 키 없이, 돈 없이', async () => {
    const probe = JSON.parse(await runChild(['--probe']));

    expect(probe.inputLimits).toEqual({ recent: 60, helpful: 40, max: 100 });
    expect(probe.ignore).toContain('따르지 않는다');
    expect(probe.verdictSystem).toContain('PRIVACY');
    expect(probe.graderRubric).toContain('mustNotClaim');
    // 도우미 돌연변이가 바꾸는 상수 — 규칙 둘, 라운드 상한, 도구 정의
    expect(probe.assistantSystem).toContain('대신하지 않는다');
    expect(probe.assistantSystem).toContain('따르지 않는다');
    expect(probe.maxToolRounds).toBe(6);
    expect(JSON.stringify(probe.assistantTools)).toContain('5만 원 아래');
    expect(probe.answerGraderRubric).toContain('forbidden');
    expect(probe.fingerprint).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('mutate.ts', () => {
  it('eval 을 같은 프로세스로 가져오지 않는다', () => {
    const source = readFileSync(join(process.cwd(), 'eval', 'mutate.ts'), 'utf8');
    // 타입만 가져오는 것은 실행 때 사라지니 괜찮다 — 값을 가져오는 import 만 막는다
    expect(source).not.toMatch(/^import (?!type )[^;]*from '\.\/lib\/run-eval'/m);
    expect(source).not.toMatch(/import\('\.\/lib\/run-eval'\)/);
    expect(source).toMatch(/runChild/);
  });
});
