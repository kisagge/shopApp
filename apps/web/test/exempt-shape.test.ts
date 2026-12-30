import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * 면제 목록의 생김새.
 *
 * **이 저장소의 그물은 거의 다 면제 목록을 하나씩 들고 있다.** 세어 보니 서른이 넘는다 —
 * 요청 제한, 접근성 훑기, 오류 경계, 사전 사용, 캐시, 글로브 쓰기, 중앙 밖 오류, 못 재는
 * 자리, 살아남는 돌연변이… "빼는 것은 되지만 **왜 빼는지를 적어야** 한다" 가 그 규칙이고,
 * 규칙은 목록마다 머리글에 적혀 있다.
 *
 * **그런데 규칙이 서른 군데에 적혀 있으면 한 군데는 다르게 적힌다.** 실제로 그랬다:
 * `RAW_IMG_ALLOWED` 는 이름만 둘 적어 두고 까닭은 머리글에 한 번 적었다. 다른 까닭으로 세
 * 번째 줄이 붙는 날 그 줄은 **머리글의 까닭을 물려받는다** — 요청 제한 면제에서 이미 겪은
 * 일이고(거짓 근거가 두 번째 파일로 복사됐다, exempt-proof 의 설명), 그래서 저장소는 그쪽에
 * 근거를 **증명**하는 장치까지 두었다.
 *
 * 여기서는 그 규칙을 **한 번만** 적고 기계로 지킨다. 다음 목록은 이 규칙을 공짜로 물려받는다.
 *
 *   1. **파일을 빼는 목록은 줄마다 까닭을 든다** — 이름만 적은 배열·Set 이면 진다
 *   2. **빈 까닭이 없다** — 칸만 만들고 비워 두면 이름만 적은 것과 같다
 *   3. **tooling 의 목록 파일도 항목마다 까닭 칸을 든다**, 그리고 그 목록들이 전부
 *      여기 적혀 있다 — 네 번째 목록 파일이 생기면 그 줄을 더해야 지나간다
 *
 * **낱말 목록은 면제가 아니다.** `aria-markup` 의 `ALLOWED` 는 role 이름 넷이고
 * (`listbox`·`list`·…), 거기에 줄마다 까닭을 요구하는 것은 뜻이 없다. 그래서 **파일처럼
 * 생긴 것**만 본다.
 *
 * **이 그물이 못 잡는 것도 적어 둔다.** 적을 자리가 있는지만 보고 **적힌 말이 참인지는**
 * 안 본다 — 그것을 하는 장치는 따로 있다(`support/exempt-proof.ts` 가 요청 제한 면제의
 * 근거를 소스·스키마에서 증명한다). 그리고 객체를 원소로 쓰면서 까닭 칸을 아예 안 만든
 * 목록은 "적을 자리가 있다" 로 지나간다 — 지금 그런 모양은 없고, 생기면 그때 이 그물을
 * 그쪽으로 넓힌다.
 */
const TEST_DIR = join(process.cwd(), 'test');
const TOOLING = join(process.cwd(), '..', '..', 'tooling');

/** 면제 목록처럼 보이는 이름 */
const EXEMPT_NAME = /EXEMPT|ALLOW|OUTSIDE|SKIP|IGNORE/;

/** 그 선언의 값 부분을 괄호 짝을 맞춰 떼어 온다 */
function literalAt(source: string, from: number): string {
  const pairs: Readonly<Record<string, string>> = { '[': ']', '{': '}', '(': ')' };
  const open = source.slice(from).search(/[[{(]/);
  if (open === -1) return '';
  const start = from + open;
  const closing = pairs[source[start]!]!;
  let depth = 0;
  for (let i = start; i < source.length; i += 1) {
    const ch = source[i]!;
    if (ch === source[start]) depth += 1;
    else if (ch === closing) {
      depth -= 1;
      if (depth === 0) return source.slice(start, i + 1);
    }
  }
  return source.slice(start);
}

type List = { file: string; name: string; kind: 'map' | 'flat'; body: string };

/**
 * 줄마다 까닭을 들 수 있는 모양인가.
 *
 * **여는 괄호로 가르면 안 된다.** 요청 제한의 `EXEMPT_ZONE` 은 배열인데 원소가
 * `{ prefix, reason, proof }` 라서 줄마다 근거를 들고 있다 — 처음에 `[` 를 보고 "이름만
 * 적은 목록" 으로 세었다가 틀렸다. 안에 객체가 있으면 적을 자리가 있는 것이다.
 */
function shapeOf(body: string): { kind: 'map' | 'flat'; body: string } {
  return { kind: body.includes('{') ? 'map' : 'flat', body };
}

/** test/ 아래에서 선언된 면제 목록들 */
const lists: List[] = readdirSync(TEST_DIR)
  .filter((name) => /\.tsx?$/.test(name))
  .flatMap((name) => {
    const source = readFileSync(join(TEST_DIR, name), 'utf8');
    /*
     * `=` 앞뒤의 공백을 함께 본다. 처음에는 공백을 빼먹어 **타입을 안 적은 선언을 통째로
     * 놓쳤는데**, 하필 이름만 적는 모양이 그쪽이다(`const ALLOWED = new Set([…])`) — 잡으려는
     * 것만 빠져나가는 그물이었다. 아래 "둘 다 찾았다" 가 그것을 잡는다.
     */
    return [...source.matchAll(/const ([A-Z][A-Z_0-9]{2,})\s*(?::[^=]+)?=\s*(\{|\[|new Set)/g)]
      .filter((m) => EXEMPT_NAME.test(m[1]!))
      .map((m) => ({
        file: name,
        name: m[1]!,
        ...shapeOf(literalAt(source, m.index + m[0].length - 1)),
      }));
  });

/** 그 안의 글자 하나하나 */
const literals = (body: string) => [...body.matchAll(/'([^'\\\n]*)'/g)].map((m) => m[1]!);
/** 파일처럼 생겼는가 — 낱말 목록과 가르는 자리 */
const fileish = (text: string) => /\.(?:ts|tsx|mjs|json)$/.test(text) || /^[\w.@-]+\/[\w./@-]+$/.test(text);

/** tooling 의 목록 파일과, 그 안에서 까닭을 적는 칸 이름 */
const REGISTRIES: Readonly<Record<string, string>> = {
  'audit-allow.json': 'note',
  'unmeasurable.json': 'why',
  'mutation-survivors.json': 'why',
};

describe('면제 목록의 생김새', () => {
  it('목록을 실제로 찾아냈다 — 못 찾으면 아래가 전부 헛돈다', () => {
    expect(lists.length).toBeGreaterThan(20);
    expect(lists.filter((l) => l.body === '').map((l) => `${l.file}:${l.name}`)).toEqual([]);
    // 맵과 평평한 목록이 둘 다 있다 — 한쪽만 찾았으면 정규식이 반쪽이다
    expect(lists.some((l) => l.kind === 'map')).toBe(true);
    expect(lists.some((l) => l.kind === 'flat')).toBe(true);
  });

  it('파일을 빼는 목록은 줄마다 까닭을 든다', () => {
    const naked = lists
      .filter((l) => l.kind === 'flat' && literals(l.body).some(fileish))
      .map((l) => `${l.file} 의 ${l.name}`);

    expect(
      naked,
      `파일을 이름만으로 빼고 있다:\n${naked.join('\n')}\n` +
        '맵으로 바꿔 줄마다 까닭을 적는다 — 머리글에 한 번 적어 두면 다음 줄이 그 까닭을 물려받는다.',
    ).toEqual([]);
  });

  it('빈 까닭이 없다 — 칸만 만들고 비우면 이름만 적은 것과 같다', () => {
    const empty = lists
      .filter((l) => /:\s*(''|""|``)\s*[,}]/.test(l.body))
      .map((l) => `${l.file} 의 ${l.name}`);

    expect(empty, `까닭 칸이 비어 있다:\n${empty.join('\n')}`).toEqual([]);
  });

  it('tooling 의 목록 파일도 항목마다 까닭을 든다', () => {
    const files = readdirSync(TOOLING).filter((name) => name.endsWith('.json'));
    /*
     * **네 번째 목록 파일이 생기면 여기서 진다.** 그때 할 일은 한 줄을 더하는 것이고, 그
     * 한 줄이 "이 목록은 어느 칸에 까닭을 적는가" 를 정한다.
     */
    expect([...files].sort(), 'tooling 에 모르는 목록 파일이 있다').toEqual(Object.keys(REGISTRIES).sort());

    for (const [file, field] of Object.entries(REGISTRIES)) {
      const raw = JSON.parse(readFileSync(join(TOOLING, file), 'utf8')) as unknown;
      /** 배열이면 머리말 항목을, 맵이면 `//` 열쇠를 걸러 낸다 */
      const entries = Array.isArray(raw)
        ? (raw as Record<string, unknown>[]).filter((e) => e['//'] === undefined)
        : Object.entries(raw as Record<string, unknown>)
            .filter(([key]) => key !== '//')
            .map(([, value]) => value as Record<string, unknown>);

      /*
       * **빈 목록은 정상이다.** "하나는 있다" 를 걸어 두었더니, minimatch 를 갈래로 나눠 올려
       * 면제를 지운 날 이 그물이 졌다 — `audit-allow.json` 은 스스로 "비어 있는 것이 정상이고,
       * 면제는 고칠 길이 없을 때만 늘어난다" 고 적어 둔 파일이다. **그물이 목록의 뜻과 반대로
       * 서 있었다**: 잘 지워 낸 날에 지는 그물은 지우지 말라고 미는 셈이다.
       *
       * 헛돎은 다른 것으로 막는다 — 머리말(`//`)이 있어야 한다. 그것이 없으면 파일을 잘못
       * 읽었거나 모양이 바뀐 것이다.
       */
      const head = Array.isArray(raw)
        ? (raw as Record<string, unknown>[]).some((e) => typeof e['//'] === 'string')
        : typeof (raw as Record<string, unknown>)['//'] === 'string';
      expect(head, `${file} 에 머리말이 없다 — 파일을 잘못 읽었는지 본다`).toBe(true);
      for (const entry of entries) {
        const why = entry[field];
        expect(typeof why === 'string' && why.trim() !== '', `${file} 의 어떤 항목에 ${field} 가 없다`).toBe(true);
      }
    }
  });
});
