import { describe, it, expect } from 'vitest';
import { isLive, hasValidWindow, publishStatus } from '../src/schedule';

const at = (iso: string) => new Date(iso);
const item = (over: Partial<{ isActive: boolean; startsAt: Date | null; endsAt: Date | null }> = {}) => ({
  isActive: true,
  startsAt: null,
  endsAt: null,
  ...over,
});

describe('게시 기간', () => {
  it('끈 것은 기간과 무관하게 안 나온다', () => {
    expect(isLive(item({ isActive: false }), at('2026-01-01T00:00:00Z'))).toBe(false);
  });

  it('기간이 없으면 늘 나온다', () => {
    expect(isLive(item(), at('2030-01-01T00:00:00Z'))).toBe(true);
  });

  it('시작 시각은 포함한다', () => {
    const startsAt = at('2026-03-01T00:00:00Z');
    expect(isLive(item({ startsAt }), startsAt)).toBe(true);
  });

  it('종료 시각은 제외한다 — 포함하면 하루를 더 노출한다', () => {
    const endsAt = at('2026-03-01T00:00:00Z');
    expect(isLive(item({ endsAt }), endsAt)).toBe(false);
    expect(isLive(item({ endsAt }), at('2026-02-28T23:59:59Z'))).toBe(true);
  });

  it('뒤집힌 기간은 저장 전에 걸러야 한다', () => {
    expect(hasValidWindow({ startsAt: at('2026-03-02'), endsAt: at('2026-03-01') })).toBe(false);
    expect(hasValidWindow({ startsAt: at('2026-03-01'), endsAt: at('2026-03-02') })).toBe(true);
    expect(hasValidWindow({ startsAt: null, endsAt: at('2026-03-01') })).toBe(true);

    /*
     * **계약과 쓰기 경로가 같은 것을 부른다.** 계약은 아직 안 바뀐 **글자**를 들고 있고(상품의
     * 세일 창), 쓰기 경로는 DB 에서 온 `Date` 를 들고 있다. 부분 수정은 안 보낸 칸을
     * `undefined` 로 준다 — 그것도 "없음" 과 같게 본다.
     */
    expect(hasValidWindow({ startsAt: '2026-03-02', endsAt: '2026-03-01' }), '글자도 재야 한다')
      .toBe(false);
    /*
     * **거꾸로도 재야 한다.** "뒤집힌 것을 거절한다" 만 보면, 글자를 아예 못 읽어 둘 다 0 이 되는
     * 고장이 숨는다 — 그때도 `0 < 0` 은 거짓이라 똑같이 거절한다. 바른 순서가 통과하는지까지 봐야
     * 그 고장이 드러난다(돌연변이가 그 자리를 짚어 줬다).
     */
    expect(hasValidWindow({ startsAt: '2026-03-01', endsAt: '2026-03-02' }), '글자를 못 읽고 있다')
      .toBe(true);
    expect(hasValidWindow({ startsAt: '2026-03-01', endsAt: at('2026-03-02') }), '섞여 와도 잰다')
      .toBe(true);
    expect(hasValidWindow({ endsAt: at('2026-03-01') }), '안 보낸 칸은 없음과 같다').toBe(true);
    expect(hasValidWindow({}), '둘 다 없으면 따질 것이 없다').toBe(true);
  });
});

describe('왜 안 보이는가', () => {
  it.each([
    ['사람이 껐다', { isActive: false }, 'PAUSED'],
    ['아직 시작 전', { startsAt: at('2026-05-01T00:00:00Z') }, 'SCHEDULED'],
    ['이미 끝났다', { endsAt: at('2026-01-01T00:00:00Z') }, 'ENDED'],
    ['지금 노출 중', {}, 'LIVE'],
  ])('%s → %s', (_label, over, expected) => {
    expect(publishStatus(item(over), at('2026-03-01T00:00:00Z'))).toBe(expected);
  });

  it('꺼져 있으면 기간보다 먼저 그것을 말한다 — 켜는 것이 먼저다', () => {
    const ended = item({ isActive: false, endsAt: at('2026-01-01T00:00:00Z') });
    expect(publishStatus(ended, at('2026-03-01T00:00:00Z'))).toBe('PAUSED');
  });
});
