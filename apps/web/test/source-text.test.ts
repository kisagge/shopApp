import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { bodyAfterParams, matchedFrom, withoutComments } from './support/source-text';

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

describe('짝이 맞는 데까지', () => {
  it('안쪽 짝을 지나 바깥 짝에서 끊는다', () => {
    expect(matchedFrom('{ a: { b: 1 } } 뒤', 0, '{', '}')).toBe('{ a: { b: 1 } }');
    expect(matchedFrom('call(f(1), 2) 뒤', 4, '(', ')')).toBe('(f(1), 2)');
  });

  it('짝이 없으면 빈 글자다 — 남은 소스 전부를 몸통이라고 하지 않는다', () => {
    expect(matchedFrom('{ a: 1', 0, '{', '}')).toBe('');
  });
});

/**
 * **인자의 중괄호를 몸통으로 읽는 함정.**
 *
 * 한 세션에 세 번 걸렸다. 그렇게 읽은 "몸통" 은 거의 비어 있어서, 그 안을 보는 그물은 아무것도
 * 못 찾고 **조용히 통과한다** — 거짓 음성이다.
 */
describe('인자를 지나 몸통을 뗀다', () => {
  it('인자에 중괄호가 있어도 몸통을 뗀다', () => {
    expect(bodyAfterParams('async function f(opts: { a: number }) { return 1; }', 0)).toBe('{ return 1; }');
    expect(bodyAfterParams('async function Reviews({ slug }: Props) { return <X />; }', 0)).toBe('{ return <X />; }');
  });

  it('여러 줄에 걸친 인자도 지난다 — 화면 조각 125개 중 52개가 그 모양이다', () => {
    const code = 'export default async function Page({\n  searchParams,\n}: {\n  searchParams: P;\n}) {\n  const a = 1;\n}';
    expect(bodyAfterParams(code, 0)).toBe('{\n  const a = 1;\n}');
  });

  it('인자가 없으면 그대로 몸통이다', () => {
    expect(bodyAfterParams('async function f() { return 1; }', 0)).toBe('{ return 1; }');
  });

  it('선언이 아니면 빈 글자다', () => {
    expect(bodyAfterParams('const a = 1;', 0)).toBe('');
  });
});

/**
 * **그 함정이 다시 쓰일 수 없게 한다.**
 *
 * 함정의 생김새는 하나다 — 이름을 찾은 뒤 **중괄호를 손으로 찾는 것**. 그 한 줄을 그물에서
 * 없앴으니, 다시 나타나면 여기서 걸린다. 몸통이 필요하면 `bodyAfterParams`, 덩어리가 필요하면
 * `matchedFrom` 이 그 자리다.
 */
describe('중괄호를 손으로 찾지 않는다', () => {
  const TESTS = join(process.cwd(), 'test');
  const walk = (dir: string): string[] =>
    readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const file = join(dir, entry.name);
      return entry.isDirectory() ? walk(file) : (/\.tsx?$/.test(file) ? [file] : []);
    });

  it('그물이 중괄호를 직접 찾지 않는다 — 공유 자리만 안다', () => {
    const files = walk(TESTS);
    expect(files.length, '검사 파일을 못 읽었다').toBeGreaterThan(100);

    /*
     * **찾는 글자를 그대로 적으면 이 파일이 걸린다.** 처음에 그랬다 — 규칙이 자기를 범인으로
     * 올렸다. 쪼개서 적으면 이 파일도 남들과 같은 자격으로 재어진다(여기에 함정을 적어도 걸린다).
     */
    const needle = `indexOf(${"'{'"}`;
    const offenders = files
      .filter((file) => relative(TESTS, file) !== join('support', 'source-text.ts'))
      .filter((file) => readFileSync(file, 'utf8').includes(needle))
      .map((file) => relative(TESTS, file));

    expect(
      offenders,
      `중괄호를 손으로 찾는다:\n${offenders.join('\n')}\n` +
        '인자의 중괄호를 몸통으로 읽게 된다 — 몸통은 bodyAfterParams, 덩어리는 matchedFrom 이다.',
    ).toEqual([]);
  });
});
