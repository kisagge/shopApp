import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { withoutComments } from './support/source-text';

/**
 * **세고 나서 쓰는 자리는 한 줄로 서야 한다.**
 *
 * `count` 를 읽어 그 값으로 무언가를 정하고 쓰면, 두 요청이 겹칠 때 **둘 다 같은 수를 본다.**
 * 상한을 하나 넘기는 것은 애교다 — 진짜 고장은 그 셈으로 **자리를 정할 때** 난다:
 *
 *   · 배너·기획전·상품 이미지의 `sortOrder: count` — 둘이 같은 자리 번호를 갖고, 그러면 순서가
 *     정해지지 않아 볼 때마다 차례가 바뀐다
 *   · 주소의 `count === 0` — 둘 다 "내가 첫 배송지" 라고 보고 **기본이 둘**이 된다
 *
 * 읽기 격리로는 못 막는다(다른 트랜잭션이 **새로 넣는** 줄은 막아 주지 않는다). 막는 것은 범위
 * 자물쇠다(`withScopeLock`) — 셈과 쓰기를 한 트랜잭션에 넣고 그 범위를 잠근다.
 *
 * 이 그물은 **그 자리를 손으로 찾던 일을 대신한다.** 네 자리를 찾는 데 소스를 두 번 훑었고,
 * 네 번째(기획전)는 앞의 셋을 고친 뒤에야 나왔다 — 다음에 같은 모양이 생기면 여기서 걸린다.
 *
 * **글자로 재는 규칙이라 뜻까지는 못 본다.** 자물쇠를 부르기만 하고 엉뚱한 범위를 잠그는 것은
 * 여기서 안 보인다 — 그것은 자리마다의 단위 검사가 본다(범위 열쇠를 못 박아 둔다).
 */

const LIB = join(process.cwd(), 'src', 'lib');

function walk(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const file = join(dir, entry.name);
    return entry.isDirectory() ? walk(file) : (file.endsWith('.ts') ? [file] : []);
  });
}

/** `const x = await prisma.foo.count(` / `tx.foo.count(` */
const COUNTED = /const\s+(\w+)\s*=\s*await\s+\w+\.\w+\.count\(/g;

/**
 * 변수에 담지 않고 **바로 적는** 모양도 같은 위험이다 — `sortOrder: await tx.foo.count()`.
 *
 * 처음에는 담은 것만 읽었더니, 그렇게 고쳐 둔 기획전을 그물이 못 봤다. 고치는 사람이 쓰는 모양이
 * 그물이 아는 모양과 다를 수 있다는 것을 여기서 배웠다.
 */
const INLINE = /(sortOrder|position|index|seq)\s*:\s*await\s+\w+\.\w+\.count\(/g;

/** 센 값이 **자리**가 되는 모양 — 번호로 적히거나 "첫 번째인가" 로 쓰이거나 */
const asPosition = (name: string): RegExp =>
  new RegExp(`(sortOrder|position|index|seq)\\s*:\\s*${name}\\b|\\b${name}\\s*===\\s*0\\b`);

/**
 * **면제는 까닭과 함께 적는다.** 비어 있는 것이 정상이다 — 자리를 정하는 셈은 전부 자물쇠 안에
 * 있어야 하고, 예외가 생긴다면 왜 겹쳐도 괜찮은지를 여기 적어야 한다.
 */
const EXEMPT: Readonly<Record<string, string>> = {};

interface Site {
  readonly file: string;
  readonly name: string;
  readonly locked: boolean;
}

function sitesIn(file: string): Site[] {
  const source = withoutComments(readFileSync(file, 'utf8'));
  const found: Site[] = [];

  for (const match of source.matchAll(COUNTED)) {
    const name = match[1]!;
    /*
     * 센 자리부터 **그 함수가 끝날 때까지**를 본다. 함수 경계를 글자로 정확히 짚기는 어렵고,
     * 다음 `export ` 가 나오기 전까지면 실제 자리에서는 충분하다 — 넘치게 보는 쪽이라 **놓치는
     * 쪽으로 틀리지 않는다**(틀리면 없는 것을 걸 뿐이고, 그건 눈에 띈다).
     */
    const from = match.index;
    const nextExport = source.indexOf('\nexport ', from);
    const body = source.slice(from, nextExport === -1 ? source.length : nextExport);
    if (!asPosition(name).test(body)) continue;

    // 자물쇠는 셈보다 **앞**에 있어야 한다 — 뒤에 있으면 그 셈을 지켜 주지 못한다
    const head = source.slice(0, from);
    const locked = /withScopeLock\(/.test(head.slice(Math.max(0, head.length - 1200)));
    found.push({ file: relative(process.cwd(), file), name, locked });
  }

  for (const match of source.matchAll(INLINE)) {
    const head = source.slice(0, match.index);
    const locked = /withScopeLock\(/.test(head.slice(Math.max(0, head.length - 1200)));
    found.push({ file: relative(process.cwd(), file), name: `${match[1]!}: count()`, locked });
  }
  return found;
}

describe('세고 나서 쓰기', () => {
  const files = walk(LIB);
  const sites = files.flatMap(sitesIn);

  it('훑기가 비지 않았다 — 0 은 "없다" 가 아니라 "못 봤다" 일 수 있다', () => {
    expect(files.length, '읽은 파일이 없다').toBeGreaterThan(100);
    expect(sites.length, '자리를 하나도 못 찾았다 — 정규식이 깨졌는지 본다').toBeGreaterThanOrEqual(4);
  });

  it('아는 자리를 실제로 집어낸다', () => {
    const named = sites.map((s) => s.file);
    for (const known of [
      'src/lib/addresses/manage-address.ts',
      'src/lib/admin/manage-banner.ts',
      'src/lib/admin/manage-collection.ts',
    ]) {
      expect(named, `${known} 를 못 찾는다 — 그물이 그 모양을 더는 못 읽는다`).toContain(known);
    }
  });

  it('자리를 정하는 셈은 모두 자물쇠 안이다', () => {
    const loose = sites
      .filter((s) => !s.locked && EXEMPT[s.file] === undefined)
      .map((s) => `${s.file} (${s.name})`);

    expect(
      loose,
      '센 값으로 자리를 정하는데 범위 자물쇠가 없다. 겹치면 같은 자리 번호를 갖거나\n' +
        '둘 다 "첫 번째" 가 된다. withScopeLock 으로 셈과 쓰기를 한 줄로 세우거나,\n' +
        '겹쳐도 괜찮은 까닭을 EXEMPT 에 적는다:\n' +
        loose.join('\n'),
    ).toEqual([]);
  });
});
