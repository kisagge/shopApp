import { readFileSync } from 'node:fs';

/**
 * **모양을 계약에서 끌어와 값을 센다.**
 *
 * `as` 로 들어오는 자료는 타입이 못 본다. 이 저장소에서 그런 경계는 전부 eval 안에 있다 —
 * 고정 상품(`catalog.json`), 시나리오(`scenarios.jsonl`), 채점자 검증 세트, 리뷰 AI 의 데이터셋.
 * 칸이 빠져도, 수가 들어갈 자리에 글자가 들어가도 컴파일은 통과하고 **그 값으로 eval 전체가
 * 돈다** — 운영 화면이 "모양이 틀린 200" 하나에 통째로 날아갔던 그 자리와 같다.
 *
 * 그래서 기대하는 칸과 종류를 **선언한 인터페이스에서 읽어 온다.** 손으로 적은 열 목록이 없으니
 * 계약이 바뀌면 검사가 따라간다. `extends` 를 따라가고, 선택 칸(`name?: T`)과 여러 줄짜리 인라인
 * 객체도 읽는다.
 *
 * **못 보는 것도 적어 둔다.** 다른 파일의 타입 별칭(열거형 문자열), 교차 타입(`A & B`), 날짜
 * 글자의 모양, 숫자의 범위는 안 본다 — 그런 칸은 "있는지" 까지만 본다. 그래서 각 검사는 **일부러
 * 깨뜨린 값이 실제로 걸리는지**를 함께 단정한다(안 그러면 아무것도 안 보는 초록이 된다).
 */

/** 주석을 뺀다 — 설명 안의 중괄호가 짝을 흐트러뜨린다 */
const stripComments = (source: string) =>
  source.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

export interface Field {
  readonly name: string;
  readonly type: string;
  /** `name?: T` — 없어도 된다 */
  readonly optional: boolean;
}

const PRIMITIVE: Readonly<Record<string, string>> = { string: 'string', number: 'number', boolean: 'boolean' };

/** 괄호 바깥의 `|` 로만 가른다 */
function splitUnion(text: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i]!;
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') depth += 1;
    else if (ch === '}' || ch === ')' || ch === ']' || ch === '>') depth -= 1;
    else if (ch === '|' && depth === 0) {
      out.push(text.slice(start, i).trim());
      start = i + 1;
    }
  }
  out.push(text.slice(start).trim());
  return out.filter((part) => part !== '');
}

/** 중괄호 바깥의 `;` 로 칸을 가른다 — 여러 줄짜리 인라인 객체도 한 칸으로 온다 */
function splitFields(body: string): Field[] {
  const out: Field[] = [];
  let depth = 0;
  let start = 0;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i]!;
    if (ch === '{' || ch === '(' || ch === '[') depth += 1;
    else if (ch === '}' || ch === ')' || ch === ']') depth -= 1;
    else if (ch === ';' && depth === 0) {
      const text = body.slice(start, i).trim();
      start = i + 1;
      /*
       * **선택 칸의 `?` 를 함께 읽는다.** 처음에는 `(\w+)\s*:` 로만 받아 `history?: …` 를 통째로
       * 흘렸다 — 그러면 그 칸이 든 멀쩡한 자료가 "계약에 없는 칸" 으로 걸린다. 멀쩡한 것을
       * 범인으로 올리는 쪽이 못 잡는 쪽보다 나쁘다.
       */
      const m = /^readonly (\w+)(\?)?\s*:\s*([\s\S]+)$/.exec(text);
      if (m !== null) out.push({ name: m[1]!, type: m[3]!.trim(), optional: m[2] !== undefined });
    }
  }
  return out;
}

export interface Contract {
  /** 그 인터페이스가 선언한 칸들 — `extends` 를 따라간다 */
  fieldsOf(name: string): Field[];
  /** 선언한 모양과 어긋난 자리들. 빈 배열이면 맞다 */
  shapeProblems(value: unknown, type: string, path?: string): string[];
}

/** 그 파일에 적힌 인터페이스들로 재는 검사기 */
export function contractOf(sourcePath: string): Contract {
  const code = stripComments(readFileSync(sourcePath, 'utf8'));

  /** `interface X … { … }` 의 몸통 — 중괄호 짝을 맞춘다 */
  function bodyOf(name: string): { body: string; parent: string | null } | null {
    const head = new RegExp(`interface ${name}\\b([^{]*)\\{`).exec(code);
    if (head === null) return null;
    const open = head.index + head[0].length - 1;
    let depth = 0;
    for (let i = open; i < code.length; i += 1) {
      if (code[i] === '{') depth += 1;
      else if (code[i] === '}') {
        depth -= 1;
        if (depth === 0) {
          return { body: code.slice(open + 1, i), parent: /extends (\w+)/.exec(head[1]!)?.[1] ?? null };
        }
      }
    }
    return null;
  }

  function fieldsOf(name: string): Field[] {
    const found = bodyOf(name);
    if (found === null) return [];
    const own = splitFields(found.body);
    return found.parent === null ? own : [...fieldsOf(found.parent), ...own];
  }

  function shapeProblems(value: unknown, type: string, path = ''): string[] {
    const text = type.replace(/^readonly\s+/, '').trim();

    // 배열 — `X[]` 또는 `{…}[]`. 유니온이면 아래에서 알맹이를 가른 뒤 다시 들어온다.
    if (text.endsWith('[]') && splitUnion(text).length === 1) {
      if (!Array.isArray(value)) return [`${path}: 배열이어야 하는데 ${typeof value}`];
      const inner = text.slice(0, -2).trim();
      return value.flatMap((item, i) => shapeProblems(item, inner, `${path}[${i}]`));
    }

    /*
     * **`| null` 을 먼저 뗀다.** 글자째로 중괄호를 자르면 `{ … } | null` 에서 끝의 `l` 까지 함께
     * 잘려 마지막 칸이 사라진다 — 그래서 멀쩡한 자료를 "계약에 없는 칸" 으로 걸렀다.
     */
    const parts = splitUnion(text);
    if (value === null) {
      return parts.includes('null') ? [] : [`${path}: null 이 올 수 없는 칸인데 null`];
    }
    if (value === undefined) return [`${path}: 칸이 없다 (${text})`];

    const primitive = parts.map((part) => PRIMITIVE[part]).find((kind) => kind !== undefined);
    if (primitive !== undefined) {
      return typeof value === primitive ? [] : [`${path}: ${primitive} 이어야 하는데 ${typeof value}`];
    }

    /** null 을 뺀 알맹이 — 인라인 객체이거나 아는 인터페이스다 */
    const kind = parts.find((part) => part !== 'null') ?? text;
    const body = kind.startsWith('{') ? kind.slice(1, kind.lastIndexOf('}')) : bodyOf(kind)?.body;
    if (body === undefined) return []; // 모르는 타입은 보지 않는다(머리글의 "못 보는 것")

    const fields = kind.startsWith('{') ? splitFields(`${body};`) : fieldsOf(kind);
    if (typeof value !== 'object') return [`${path}: 객체여야 하는데 ${typeof value}`];

    const declared = fields.map((field) => field.name);
    return [
      ...Object.keys(value)
        .filter((key) => !declared.includes(key))
        .map((key) => `${path}.${key}: 계약에 없는 칸`),
      ...fields.flatMap((field) => {
        const at = (value as Record<string, unknown>)[field.name];
        if (at === undefined && field.optional) return [];
        return shapeProblems(at, field.type, `${path}.${field.name}`);
      }),
    ];
  }

  return { fieldsOf, shapeProblems };
}
