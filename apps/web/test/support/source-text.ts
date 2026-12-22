/**
 * 소스를 글로 읽는 그물들이 함께 쓰는 자리.
 *
 * **주석을 세면 거짓으로 걸린다.** 이 저장소는 주석이 많고, 그 주석이 코드를 그대로 인용한다 —
 * `cookies()` 를 세어 보니 세 번이었는데 둘은 "cookies() 는 요청 밖에서 부르면 던진다" 는
 * 설명이었다. 반대 방향도 있다: 면제 없이 "직접 읽는다" 를 잡는 그물은 **읽지 않는다고 적어 둔
 * 주석** 때문에 그 파일을 범인으로 올린다.
 */

/**
 * 주석을 뺀 소스.
 *
 * **인용 안의 `//` 는 주석이 아니다.** 전에는 "`//` 뒤를 줄 끝까지 지운다" 는 정규식 한 줄이었다
 * (그 정규식을 여기 그대로 적으면 이 주석이 거기서 닫힌다 — 그래서 글로 적는다). 그러면
 * `fetch('https://api.resend.com/emails')` 가 `fetch('https:` 로 잘려서, **바깥을 부르는
 * 파일을 찾는 그물이 그 파일을 못 찾았다** — 그물이 조용히 비는 쪽이다.
 *
 * 글자를 세는 쪽이므로 따옴표를 따라가며 주석만 걷어 낸다. 정규식 리터럴 안의 따옴표를 인용으로
 * 잘못 읽을 수는 있지만, 그때도 **코드가 지워지지는 않는다** — 주석 하나를 덜 걷어 낼 뿐이다.
 */
export const withoutComments = (source: string): string => {
  let out = '';
  let index = 0;
  let quote: string | null = null;

  while (index < source.length) {
    const char = source[index]!;

    if (quote !== null) {
      out += char;
      if (char === '\\') {
        out += source[index + 1] ?? '';
        index += 2;
        continue;
      }
      if (char === quote) quote = null;
      index += 1;
      continue;
    }

    if (char === "'" || char === '"' || char === '`') {
      quote = char;
      out += char;
      index += 1;
      continue;
    }

    if (char === '/' && source[index + 1] === '/') {
      while (index < source.length && source[index] !== '\n') index += 1;
      continue;
    }

    if (char === '/' && source[index + 1] === '*') {
      const end = source.indexOf('*/', index + 2);
      index = end === -1 ? source.length : end + 2;
      continue;
    }

    out += char;
    index += 1;
  }

  return out.trim();
};

/**
 * `at` 의 여는 글자에서 **짝이 맞는 닫는 글자까지.**
 *
 * 괄호를 세는 고리를 그물마다 적어 두었더니 여덟 자리였고, 그중 몇은 서로 다르게 틀렸다.
 */
export function matchedFrom(text: string, at: number, open: string, close: string): string {
  let depth = 0;
  for (let i = at; i < text.length; i += 1) {
    if (text[i] === open) depth += 1;
    else if (text[i] === close) {
      depth -= 1;
      if (depth === 0) return text.slice(at, i + 1);
    }
  }
  return '';
}

/**
 * 선언 자리에서 **인자 목록을 지나** 몸통을 떼어 온다.
 *
 * **인자의 중괄호를 몸통으로 읽으면 안 된다.** 이 함정에 한 세션에 세 번 걸렸다. 이름 뒤의 첫
 * `{` 를 몸통이라고 잡으면 `function f(opts: { … })` 는 인자가 몸통이 되고,
 * `async function Reviews({ slug }: Props)` 는 `{ slug }` 가 몸통이 된다 — 화면 조각 125개 중
 * **52개가 그 모양**이었다. 그렇게 읽은 "몸통" 에는 아무것도 없으니 **그물은 조용히 통과시킨다.**
 *
 * 여는 괄호를 짝 맞춰 지난 뒤의 `{` 가 몸통이다.
 */
export function bodyAfterParams(code: string, from: number): string {
  const open = code.indexOf('(', from);
  if (open === -1) return '';
  const params = matchedFrom(code, open, '(', ')');
  if (params === '') return '';
  const brace = code.indexOf('{', open + params.length);
  return brace === -1 ? '' : matchedFrom(code, brace, '{', '}');
}

/**
 * `beforeEach(() => { … })` 처럼 **콜백을 인자로 받는 호출**의 몸통을 떼어 온다.
 *
 * `bodyAfterParams` 는 여기 맞지 않는다 — 그 자는 `function f(인자) { 몸통 }` 꼴을 위해 인자
 * 목록을 **지나서** 몸통을 찾는데, 콜백을 받는 호출은 **인자 목록 안에 몸통이 들어 있다.**
 * 그걸 모르고 쓰면 다음 블록을 몸통으로 읽어, 그물이 멀쩡한 파일을 범인으로 올린다(마흔둘을
 * 그렇게 올렸다).
 *
 * 여는 이름 뒤 **첫 `{` 부터 짝을 맞춘다.** 중괄호를 손으로 세는 자리는 이 파일 하나다.
 */
export function callbackBody(code: string, from: number): string {
  const brace = code.indexOf('{', from);
  return brace === -1 ? '' : matchedFrom(code, brace, '{', '}');
}
