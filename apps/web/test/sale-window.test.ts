import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { withoutComments } from './support/source-text';

/**
 * **파는 가격을 고르는 자리는 한 곳이다.**
 *
 * 예약 할인(타임세일)이 생기면서 "파는 가격" 은 **쓰기 없이도 시간이 지나면 바뀐다.** 그래서
 * `salePrice ?? listPrice` 처럼 직접 고르는 자리는 전부 일정을 무시한다 — 손님이 보는 값과
 * 받는 값이 갈리고, 둘이 갈리는 순간 그 주문은 "왜 이 금액인가" 에 답할 수 없다.
 *
 * 세어 보니 그런 자리가 **열한 군데**였다(매대·상세·비교·장바구니·옵션·재주문·찜·서버 장바구니·
 * 어드민 목록·시드 둘). 전부 `sellingPriceOf(product, now)` 를 지나게 모았다.
 *
 * **이 그물이 못 잡는 것도 적어 둔다.** 변수에 담아 두고 고르는 모양(`const p = row.salePrice;`
 * 뒤에 `p ?? …`)은 못 본다. 그 자리는 코어의 그 함수를 쓰는지 사람이 본다.
 */

const ROOTS = [join(process.cwd(), 'src'), join(process.cwd(), '..', '..', 'packages')];

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    if (entry.isDirectory()) {
      return ['generated', 'node_modules', 'dist'].includes(entry.name) ? [] : walk(file);
    }
    return /\.tsx?$/.test(entry.name) ? [file] : [];
  });
}

/**
 * 가격을 **고르는** 모양 — 할인가가 없을 때 **정가로 되돌아가는** 자리다.
 *
 * 처음에는 `salePrice ??` 와 `salePrice === null ?` 를 다 셌더니 멀쩡한 셋이 걸렸다: 폼 칸에
 * 원값을 담는 자리(`=== null ? '' : String(...)`), 어드민 목록이 정가와 할인가를 **따로** 싣는
 * 자리, 그리고 **주석**(`sellingPrice 는 salePrice ?? listPrice 인 파생값`). 가르는 선은
 * "할인가가 없으면 **정가**를 쓴다" 다 — 그것이 파는 가격을 고르는 일이다.
 */
const PICKS_PRICE = [
  /salePrice\s*\?\?\s*[\w.]*listPrice/,
  /salePrice === null\s*\?[^:]*listPrice/,
  /salePrice !== null\s*\?[^:]*:\s*[\w.]*listPrice/,
];

/** 규칙이 사는 곳과, 규칙을 재는 곳 */
const HOME = [join('core', 'src', 'catalog.ts'), join('core', 'test', 'catalog.test.ts')];

const FILES = ROOTS.flatMap(walk).map((file) => ({
  path: relative(process.cwd(), file).split('\\').join('/'),
  code: withoutComments(readFileSync(file, 'utf8')),
}));

describe('파는 가격을 고르는 자리', () => {
  it('소스를 실제로 읽었다', () => {
    expect(FILES.length, '파일을 하나도 못 읽었다').toBeGreaterThan(400);
    // 모아 둔 자리가 실제로 그 함수를 쓴다 — 0 이면 아래 규칙은 "아무도 가격을 안 고른다" 는 뜻이다
    const callers = FILES.filter(({ code }) => code.includes('sellingPriceOf(')).length;
    expect(callers, 'sellingPriceOf 를 쓰는 자리를 하나도 못 찾았다').toBeGreaterThan(8);
  });

  /**
   * **창을 안 읽으면 `saleIsOn` 이 "창 없음" 으로 본다.**
   *
   * 칸을 select 에 안 적으면 그 값은 `undefined` 로 오고, 코어는 창이 없는 상품으로 판정한다 —
   * 즉 **예약 세일을 늘 적용한다**(시작 전에도, 끝난 뒤에도). 상세만 창을 읽고 있었더니 상세와
   * 목록·장바구니가 서로 다른 값을 말했다. 아홉 자리가 그 모양이었다.
   *
   * 조용한 어긋남이라 그물로 못 박는다: **`salePrice` 를 읽는 자리는 창도 읽는다.**
   */
  it('파는 가격을 고르는 자리는 창도 읽는다', () => {
    const readers = FILES.filter(
      ({ code }) => code.includes('sellingPriceOf(') && code.includes('salePrice: true'),
    );
    expect(readers.length, 'select 를 든 자리를 하나도 못 찾았다').toBeGreaterThan(8);

    const blind = readers.filter(({ code }) => !code.includes('saleStartsAt: true')).map((f) => f.path);

    expect(
      blind,
      `할인가는 읽고 창은 안 읽는다:\n${blind.join('\n')}\n` +
        '창을 안 읽으면 예약 세일이 시작 전에도 끝난 뒤에도 걸린다 — 보이는 값과 받는 값이 갈린다.',
    ).toEqual([]);
  });

  it('창을 무시하고 가격을 고르는 자리가 없다', () => {
    const offenders = FILES.filter(
      ({ path, code }) => !HOME.some((home) => path.endsWith(home)) && PICKS_PRICE.some((shape) => shape.test(code)),
    ).map(({ path }) => path);

    expect(
      offenders,
      `창을 무시하고 파는 가격을 고른다:\n${offenders.join('\n')}\n` +
        'packages/core 의 sellingPriceOf(product, now) 를 지난다 — 예약 할인은 시각에 달렸다.',
    ).toEqual([]);
  });
});
