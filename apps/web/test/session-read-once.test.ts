import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * 한 요청에 세션을 한 번만 읽는다.
 *
 * **읽기를 묶는 자리는 하나뿐이다**(`lib/viewer.ts`). 리액트의 `cache()` 가 요청 범위 안에서
 * 묶어 주므로, 머리말·장바구니 동기화·찜 표시가 저마다 물어도 질의는 한 번 나간다.
 *
 * **그 묶음은 건너뛸 수 있고, 건너뛴 것은 안 보인다.** 세션을 직접 읽어도 값은 맞다 — 느려질
 * 뿐이라 화면도 검사도 아무 말을 하지 않는다. 실제로 둘이 그랬다: 상품 상세와 쿠폰 받기가
 * `headers().then(getSessionUser)` 로 직접 읽어, **뿌리 레이아웃이 이미 읽은 세션을 한 번 더**
 * 읽었다. 어드민 쪽은 가드(`requireAdmin`)가 묶이지 않아 레이아웃과 페이지가 같은 질의를 두 번
 * 했다 — 그 가드는 "레이아웃에서 한 번, 동작마다 또 한 번" 부르도록 만든 것이라 구조적이었다.
 *
 * 그래서 규칙은 둘이다.
 *
 *   1. 읽는 자리는 `lib/viewer.ts` 하나이고, 그 읽기는 `cache()` 안에 있다
 *   2. 그 밖에서는 **창구만** 직접 읽는다 — 창구는 `request.headers` 를 손에 들고 있고
 *      한 요청에 한 번 도므로 묶을 것이 없다
 *
 * **묶였는지 자체는 여기서 못 잰다.** 단위 검사에는 요청 범위가 없어 `cache()` 를 벗겨도
 * 아무도 안 진다(`viewer.test.ts` 의 설명과 tooling/unmeasurable.json 의 request-scope-cache).
 * 이 검사가 지키는 것은 **그 묶음을 지나가는지**다.
 */
const SRC = join(process.cwd(), 'src');
const VIEWER = join('src', 'lib', 'viewer.ts');

/** 세션을 읽는 두 함수 — 이름을 적지 않고 viewer 가 무엇을 부르는지에서 끌어온다 */
const READS = ['getSessionUser', 'getCurrentUser'] as const;

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) return walk(full);
    return /\.tsx?$/.test(entry.name) ? [full] : [];
  });
}

const FILES = walk(SRC).map((file) => ({
  path: relative(process.cwd(), file),
  source: readFileSync(file, 'utf8'),
}));

const viewer = FILES.find((f) => f.path === VIEWER);

/** `cache(` 한 덩어리씩 — 괄호 짝을 맞춰 자른다 */
function cacheBodies(source: string): string[] {
  const bodies: string[] = [];
  for (const m of source.matchAll(/\bcache\(/g)) {
    let depth = 0;
    for (let i = m.index + m[0].length - 1; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          bodies.push(source.slice(m.index, i + 1));
          break;
        }
      }
    }
  }
  return bodies;
}

describe('세션을 묶어 읽는다', () => {
  it('묶는 자리를 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(viewer, `${VIEWER} 를 못 찾았다`).toBeDefined();
    expect(FILES.length).toBeGreaterThan(300);
  });

  it('읽는 자리가 하나다 — viewer 안에서도 한 번씩만 부른다', () => {
    for (const read of READS) {
      const times = viewer!.source.split(`${read}(`).length - 1;
      expect(times, `${VIEWER} 가 ${read} 를 ${times}번 부른다 — 묶는 자리가 갈라졌다`).toBe(1);
    }
  });

  it('그 읽기는 cache() 안에 있다', () => {
    const bodies = cacheBodies(viewer!.source);
    expect(bodies.length, 'viewer 가 cache() 를 쓰지 않는다').toBeGreaterThan(0);
    for (const read of READS) {
      expect(
        bodies.some((body) => body.includes(`${read}(`)),
        `${read} 가 cache() 밖에서 불린다 — 요청마다 묶이지 않는다`,
      ).toBe(true);
    }
  });

  it('창구 밖에서는 아무도 직접 읽지 않는다', () => {
    /*
     * 창구(`route.ts`)는 면제다. `request.headers` 를 손에 들고 있어 요청 범위를 거칠 이유가
     * 없고, 한 요청에 한 번 도므로 묶을 것도 없다. 화면·레이아웃·lib 은 다르다 — 한 요청에
     * 여러 번 그려지고, 저마다 물으면 그만큼 질의가 나간다.
     */
    const offenders = FILES.filter(
      (f) =>
        f.path !== VIEWER &&
        !f.path.endsWith(`${sep}route.ts`) &&
        READS.some((read) => f.source.includes(`${read}(`)),
    ).map((f) => f.path);

    expect(
      offenders,
      `세션을 직접 읽는다:\n${offenders.join('\n')}\n` +
        '`getViewer()`(이번 요청의 사람) 또는 `getLiveUser()`(지금 상태)를 쓴다 — 같은 요청 안에서 묶인다.',
    ).toEqual([]);
  });

  it('창구는 실제로 직접 읽는다 — 그래야 위 면제가 뜻을 가진다', () => {
    const routes = FILES.filter((f) => f.path.endsWith(`${sep}route.ts`));
    const reading = routes.filter((f) => READS.some((read) => f.source.includes(`${read}(`)));
    expect(reading.length, '창구가 하나도 직접 읽지 않는다 — 면제를 지울 때다').toBeGreaterThan(20);
  });
});
