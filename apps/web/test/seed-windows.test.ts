import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

/**
 * **시드의 "창" 은 못 박지 않는다 — 시드 도는 날에서 센다.**
 *
 * 쿠폰 창을 `2026-12-31` 로 적어 두었더니 해가 바뀌며 조용히 만료됐다. 코드는 멀쩡한데 쿠폰
 * e2e 둘이 "사용할 수 없는 쿠폰" 으로 졌고, **받기 화면에 보이라고 공개해 둔 쿠폰은 그보다 한 달
 * 먼저 창이 지나 이미 안 보이고 있었다** — 그 화면의 e2e 는 자기 쿠폰을 만들어 쓰기 때문에 아무도
 * 말해 주지 않았다. 상품 세일 창은 진작 `seededAt` 에서 세고 있었는데 쿠폰만 빠져 있었다.
 *
 * **지난 날짜까지 막지는 않는다.** 가맹점 승인일·상품 공개일은 과거인 것이 맞고, 약관 시행일도
 * 문서의 사실이다. 여기서 보는 것은 **지금을 감싸야 하는 칸**뿐이다(`startsAt`·`endsAt`·
 * `expiresAt`·`saleStartsAt`·`saleEndsAt`).
 *
 * 읽는 법: 그 칸에 `new Date('…')` 처럼 **글자로 박은 날짜**가 오면 진다. `seededAt`·`Date.now()`
 * 에서 센 것, 그리고 `null`·변수·함수 호출은 통과한다 — 그쪽은 도는 날을 따라간다.
 */

const SEED_DIR = join(process.cwd(), '..', '..', 'packages', 'db', 'src');

/** 지금을 감싸야 하는 칸들 */
const WINDOW_FIELD = /(startsAt|endsAt|expiresAt|saleStartsAt|saleEndsAt)\s*:\s*([^,\n]+)/g;
/** 글자로 박은 날짜 — `new Date('2026-…')` */
const PINNED = /new Date\(\s*['"`]\d{4}-/;

function windowsIn(file: string): { file: string; line: number; text: string }[] {
  const source = readFileSync(join(SEED_DIR, file), 'utf8');
  const found: { file: string; line: number; text: string }[] = [];
  for (const match of source.matchAll(WINDOW_FIELD)) {
    found.push({
      file,
      line: source.slice(0, match.index).split('\n').length,
      text: match[0],
    });
  }
  return found;
}

const files = readdirSync(SEED_DIR).filter((n) => n.startsWith('seed') && n.endsWith('.ts'));
const windows = files.flatMap(windowsIn);

/**
 * **예시도 같은 부류다.**
 *
 * 메일 미리보기는 운영자가 문구를 고치러 들어오는 화면인데, 예시 날짜를 못 박아 두었더니 해가
 * 지나며 전부 과거가 됐다 — "입금 기한 2026-09-18", "쿠폰이 2026-09-22 에 사라집니다". 문구가
 * 틀린 것으로 보이고, 정작 보려던 것(진짜 메일이 어떻게 나가는가)은 그대로 가려진다.
 *
 * 여기서는 **글자로 박은 날짜가 아예 없어야** 한다 — 미리보기에는 과거여도 되는 날짜가 없다
 * (승인일·시행일 같은 "지난 사실" 은 시드 쪽 이야기다).
 */
const PREVIEW = join(process.cwd(), 'src', 'lib', 'mail', 'preview.ts');

describe('시드의 창', () => {
  it('창을 적는 자리를 실제로 찾아냈다 — 0 이면 아래가 헛돈다', () => {
    expect(files.length, '시드 파일을 못 읽었다').toBeGreaterThan(3);
    expect(windows.length, '창을 적는 자리를 하나도 못 찾았다 — 찾는 모양이 깨졌는지 본다')
      .toBeGreaterThan(5);
  });

  it('못 박은 날짜가 없다 — 해가 바뀌면 조용히 만료된다', () => {
    expect(
      windows.filter((w) => PINNED.test(w.text)).map((w) => `${w.file}:${w.line} ${w.text.trim()}`),
      '창을 글자로 박았다. 시드 도는 날에서 세세요(`seededAt` 에서 더하고 뺀다):',
    ).toEqual([]);
  });
});

describe('메일 미리보기의 예시 날짜', () => {
  const source = readFileSync(PREVIEW, 'utf8');

  it('미리보기를 실제로 읽었다', () => {
    expect(source, '미리보기 파일을 못 읽었다').toContain('previewMail');
    expect(source.length).toBeGreaterThan(1_000);
  });

  it('글자로 박은 날짜가 없다 — 해가 지나면 지난 날짜를 보여 준다', () => {
    const pinned = [...source.matchAll(/(new Date\(\s*['"`]\d{4}-[^)]*\)|['"`]\d{4}-\d{2}-\d{2}['"`])/g)]
      .map((m) => `${source.slice(0, m.index).split('\n').length}행 ${m[0]}`);

    expect(
      pinned,
      '예시 날짜를 못 박았다. 오늘에서 세세요(`inDays`·`dayAfter`):',
    ).toEqual([]);
  });
});
