import { readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 도우미 창구의 **모양을 계약에서 끌어온다.**
 *
 * 창구가 둘이다 — 운영(`port-live`)과 고정 상품(`eval/assistant/fixture-port`). 타입이 둘을
 * 같은 모양으로 묶지만, **타입이 못 보는 자리가 하나 있다**: eval 의 자료는 JSON 을 `as Catalog`
 * 로 단정해서 들어온다(`loadCatalog`). 칸이 빠져도, 수가 들어갈 자리에 글자가 들어가도 컴파일은
 * 통과하고, 그 값으로 eval 전체가 돈다 — 배너 편집기가 "모양이 틀린 200" 에 통째로 날아간 그
 * 자리와 같다(제네릭·타입 단정은 컴파일 때까지만 지킨다).
 *
 * 그래서 **값을 보고 센다.** 기대하는 칸과 타입은 `port.ts` 의 인터페이스에서 읽어 오므로
 * 손으로 적은 목록이 없다 — 계약이 바뀌면 이 검사가 따라간다.
 *
 * **못 보는 것도 적어 둔다.** 열거형의 값(상태 문자열이 실제로 그 열거형인지), 날짜 글자의 모양,
 * 숫자의 범위는 안 본다. 여기서 잡는 것은 **칸이 있는지와 종류가 맞는지**다.
 */
const PORT = join(process.cwd(), 'src', 'lib', 'assistant', 'port.ts');
const source = readFileSync(PORT, 'utf8');

/** 주석을 뺀다 — 설명 안의 중괄호가 짝을 흐트러뜨린다 */
const code = source.replace(/\/\*\*[\s\S]*?\*\//g, '').replace(/\/\/[^\n]*/g, '');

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
        const parent = /extends (\w+)/.exec(head[1]!)?.[1] ?? null;
        return { body: code.slice(open + 1, i), parent };
      }
    }
  }
  return null;
}

export interface Field {
  readonly name: string;
  readonly type: string;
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
      const m = /^readonly (\w+)\s*:\s*([\s\S]+)$/.exec(text);
      if (m !== null) out.push({ name: m[1]!, type: m[2]!.trim() });
    }
  }
  return out;
}

/** 그 인터페이스의 칸들 — `extends` 를 따라간다 */
export function fieldsOf(name: string): Field[] {
  const found = bodyOf(name);
  if (found === null) return [];
  const own = splitFields(found.body);
  return found.parent === null ? own : [...fieldsOf(found.parent), ...own];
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

/** 선언한 타입과 실제 값이 어긋난 자리들 */
export function shapeProblems(value: unknown, type: string, path = ''): string[] {
  const text = type.replace(/^readonly\s+/, '').trim();

  // 배열 — `X[]` 또는 `{…}[]`. 유니온이면 아래에서 알맹이를 가른 뒤 다시 들어온다.
  if (text.endsWith('[]') && splitUnion(text).length === 1) {
    if (!Array.isArray(value)) return [`${path}: 배열이어야 하는데 ${typeof value}`];
    const inner = text.slice(0, -2).trim();
    return value.flatMap((item, i) => shapeProblems(item, inner, `${path}[${i}]`));
  }

  /*
   * **`| null` 을 먼저 뗀다.** 처음에는 글자째로 중괄호를 잘랐는데, `{ … } | null` 에서는 끝의
   * `l` 까지 함께 잘려 마지막 칸이 사라졌다 — 그래서 멀쩡한 자료를 "계약에 없는 칸" 으로 걸렀다.
   * 중괄호·꺾쇠 안의 `|` 는 가르지 않는다(`'a' | 'b'` 가 든 인라인 객체가 있을 수 있다).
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

  /** null 을 뺀 알맹이 — 객체이거나 아는 인터페이스다 */
  const kind = parts.find((part) => part !== 'null') ?? text;
  const body = kind.startsWith('{') ? kind.slice(1, kind.lastIndexOf('}')) : bodyOf(kind)?.body;
  if (body === undefined) return []; // 모르는 타입은 보지 않는다(머리글의 "못 보는 것")

  const fields = kind.startsWith('{') ? splitFields(`${body};`) : fieldsOf(kind);
  if (typeof value !== 'object') return [`${path}: 객체여야 하는데 ${typeof value}`];

  const actual = Object.keys(value);
  const declared = fields.map((f) => f.name);
  const problems = [
    ...actual.filter((key) => !declared.includes(key)).map((key) => `${path}.${key}: 계약에 없는 칸`),
    ...fields.flatMap((field) =>
      shapeProblems((value as Record<string, unknown>)[field.name], field.type, `${path}.${field.name}`),
    ),
  ];
  return problems;
}
