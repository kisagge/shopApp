import { describe, it, expect } from 'vitest';
import { withoutComments } from './support/source-text';

/**
 * **그물들이 함께 쓰는 자가 틀리면 그물 네 개가 함께 틀린다.**
 *
 * 전에는 정규식 한 줄이었는데 인용 안의 `//` 까지 주석으로 먹었다. 그래서 주소가 든 줄이 잘려
 * 나가고, 바깥을 부르는 파일을 찾는 그물이 그 파일을 **못 찾은 채 초록**이 됐다.
 */
describe('주석만 걷어 낸다', () => {
  it('줄 주석과 덩어리 주석을 걷어 낸다', () => {
    expect(withoutComments('const a = 1; // 설명')).toBe('const a = 1;');
    expect(withoutComments('const /* 중간 */ a = 1;')).toBe('const  a = 1;');
    expect(withoutComments('/*\n 여러 줄\n*/\nconst a = 1;')).toBe('const a = 1;');
  });

  it('인용 안의 주소는 자르지 않는다', () => {
    const code = "const res = await fetch('https://api.resend.com/emails', { method: 'POST' });";
    expect(withoutComments(code)).toBe(code);
  });

  it('인용 안의 주석 모양도 글자다', () => {
    expect(withoutComments('const s = "// 주석이 아니다";')).toBe('const s = "// 주석이 아니다";');
    expect(withoutComments('const s = `/* 이것도 */`;')).toBe('const s = `/* 이것도 */`;');
  });

  it('따옴표를 벗어난 주석은 그대로 걷는다 — 인용이 끝난 뒤를 놓치지 않는다', () => {
    expect(withoutComments(`const s = 'a'; // 뒤의 설명`)).toBe("const s = 'a';");
    expect(withoutComments(`const s = 'it\\'s'; // 이스케이프 뒤에도`)).toBe("const s = 'it\\'s';");
  });

  it('코드를 지우지는 않는다 — 걷어 낸 뒤에도 괄호 수가 같다', () => {
    const code = "const re = /['\"]/g; const x = call('a'); // 끝";
    const stripped = withoutComments(code);
    const parens = (text: string) => [...text].filter((c) => c === '(' || c === ')').length;
    expect(parens(stripped), '정규식 안의 따옴표 때문에 코드가 지워졌다').toBe(parens(code));
  });
});
