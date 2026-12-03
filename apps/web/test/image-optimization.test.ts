import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * 이미지가 최적화를 거치는지 지킨다.
 *
 * **`<img>` 를 하나 쓰는 것은 눈에 띄지 않는다.** 화면은 똑같이 나오고,
 * 개발용 이미지는 작아서 티도 안 난다. 실제 사진이 들어온 뒤 목록 화면에서
 * 원본 수십 장이 그대로 나가고 나서야 알게 된다.
 */

const SRC = join(process.cwd(), 'src');

/**
 * next/image 를 쓸 수 없는 자리.
 *
 * 목록에서 빼는 것이 아니라 **왜 예외인지 적어 두는** 것이 목적이다. 그런데 이름만 적고
 * 까닭은 이 머리글에 한 번 적어 두었었다 — 그러면 다른 까닭으로 세 번째 줄이 붙는 날 그 줄이
 * 여기 적힌 까닭을 **물려받는다**(요청 제한 면제에서 실제로 겪은 일이다: 거짓 근거가 두 번째
 * 파일로 복사됐다). 줄마다 적는다.
 */
const RAW_IMG_ALLOWED: Readonly<Record<string, string>> = {
  'components/review-fields.tsx':
    '방금 고른 파일의 미리보기다. 주소가 blob: 이라 브라우저 안에만 있고 서버가 가져올 수 없다 — 네트워크로 나가지도 않는다.',
  'components/support-ask-form.tsx':
    '같은 blob: 미리보기다(문의에 사진을 붙이는 자리). 리뷰 쪽과 같은 까닭이고, 같은 까닭이라는 것도 적어 둔다.',
};

function walk(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (/\.tsx$/.test(name)) out.push(full);
  }
  return out;
}

describe('원본 이미지가 그대로 나가지 않는다', () => {
  it('허용한 자리 말고는 <img> 를 쓰지 않는다', () => {
    const offenders = walk(SRC)
      .filter((file) => /<img[\s>]/.test(readFileSync(file, 'utf8')))
      .map((file) => relative(SRC, file))
      .filter((rel) => !(rel in RAW_IMG_ALLOWED));

    expect(offenders).toEqual([]);
  });

  it('예외로 둔 자리는 실제로 남아 있고, 줄마다 까닭이 있다', () => {
    // 파일이 사라졌는데 목록만 남으면 다음 사람이 왜 있는지 알 수 없다
    for (const [rel, why] of Object.entries(RAW_IMG_ALLOWED)) {
      const source = readFileSync(join(SRC, rel), 'utf8');
      expect(source, rel).toMatch(/<img[\s>]/);
      // 왜 예외인지 옆에 적혀 있어야 한다
      expect(source, rel).toContain('blob:');
      expect(why.trim(), `${rel} 에 까닭이 없다`).not.toBe('');
    }
  });

  it('fill 로 그리는 이미지에는 sizes 가 있다', () => {
    /*
     * fill 은 크기를 부모에서 받으므로 next/image 가 표시 폭을 알 수 없다.
     * sizes 가 없으면 가장 큰 파일을 내려보내서 최적화가 헛돈다.
     */
    for (const file of walk(SRC)) {
      const source = readFileSync(file, 'utf8');
      const blocks = source.match(/<(?:Image|NextImage)\b[^>]*?\bfill\b[^>]*?>/gs) ?? [];
      for (const block of blocks) {
        expect(block, relative(SRC, file)).toMatch(/\bsizes[=\s]/);
      }
    }
  });
});
