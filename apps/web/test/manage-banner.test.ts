import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import sharp from 'sharp';
import type { Actor } from '@shop/core';

const db = vi.hoisted(() => ({
  banner: {
    findMany: vi.fn<(...a: any[]) => any>(), findUnique: vi.fn<(...a: any[]) => any>(),
    create: vi.fn<(...a: any[]) => any>(), update: vi.fn<(...a: any[]) => any>(),
    delete: vi.fn<(...a: any[]) => any>(), count: vi.fn<(...a: any[]) => any>(),
  },
  $transaction: vi.fn<(...a: any[]) => any>(),
  /** 범위 자물쇠 — 세는 것과 쓰는 것을 한 줄로 세운다(scope-lock) */
  $executeRaw: vi.fn<(...a: any[]) => any>(() => Promise.resolve(1)),
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const {
  getLiveBanners, getAdminBanners, createBanner, updateBanner, deleteBanner, reorderBanners,
  setBannerImage,
} = await import('~/lib/admin/manage-banner');
const { setStorage } = await import('~/lib/storage');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };
const merchant: Actor = { id: 'u-m', role: 'MERCHANT', merchantId: 'm-a' };
const customer: Actor = { id: 'u-c', role: 'CUSTOMER', merchantId: null };

const NOW = new Date('2026-09-01T12:00:00Z');

const banner = (over: Record<string, unknown> = {}) => ({
  id: 'b-1', eyebrow: null, headline: '제목', subcopy: null,
  ctaLabel: null, href: null, imageUrl: null, imageAlt: null,
  tone: 'sand', sortOrder: 0, isActive: true, startsAt: null, endsAt: null,
  ...over,
});

const storage = {
  name: 'fake',
  put: vi.fn(async ({ key }: { key: string }) => ({ url: `https://cdn.test/${key}` })),
  remove: vi.fn(async () => {}),
};

/** 진짜 사진. 만들어 낸 헤더로는 다듬기가 되지 않는다(image-replace 와 같은 까닭). */
const png = async () => ({
  bytes: new Uint8Array(
    await sharp({ create: { width: 40, height: 40, channels: 3, background: '#888' } })
      .png()
      .toBuffer(),
  ),
  declaredType: 'image/png',
});

beforeEach(() => {
  vi.clearAllMocks();
  db.$transaction.mockImplementation(async (arg: any) =>
    typeof arg === 'function' ? arg(db) : Promise.all(arg),
  );
  /*
   * **흉내를 판마다 다시 무장한다.** `clearAllMocks` 는 호출 기록만 지우고 걸어 둔 구현은
   * 남긴다 — 아래 "지우기가 실패해도" 검사가 건 거절이 뒤 검사로 새어, 멀쩡한 판에서 "고아
   * 객체 남음" 이 찍혔다. 되돌리기는 던지지 않으니 검사는 통과하고 그 줄만 남는다.
   */
  storage.put.mockImplementation(async ({ key }: { key: string }) => ({ url: `https://cdn.test/${key}` }));
  storage.remove.mockImplementation(async () => {});
  setStorage(storage);
  db.banner.count.mockResolvedValue(0);
  /*
   * 만들고 나서 돌려주는 줄도 기본값을 둔다. "등록" 구역이 이것을 걸었는데 구역이 끝나도 안
   * 지워져서, **안 건 검사가 그 구현에 얹혀** 통과했다(차례를 섞자 "자물쇠를 걸고 센다" 가
   * 읽을 것이 없어 터졌다 — 제 힘으로 통과한 적이 없는 검사였다).
   */
  db.banner.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
    Promise.resolve(banner(data)));
});
afterEach(() => setStorage(undefined));

describe('권한 — 배너는 플랫폼 진열이다', () => {
  it('가맹점은 목록도 볼 수 없다', async () => {
    // 남의 매대를 바꾸는 셈이 된다
    await expect(getAdminBanners(merchant)).rejects.toThrow();
  });

  it('고객도 볼 수 없다', async () => {
    await expect(getAdminBanners(customer)).rejects.toThrow();
  });

  it('가맹점은 만들 수 없다', async () => {
    await expect(createBanner(merchant, { headline: 'x' } as never)).rejects.toThrow();
    expect(db.banner.create).not.toHaveBeenCalled();
  });

  it('관리자는 볼 수 있다', async () => {
    db.banner.findMany.mockResolvedValue([banner()]);
    await expect(getAdminBanners(admin, NOW)).resolves.toHaveLength(1);
  });
});

describe('홈 노출 — 권한 없이 읽는다', () => {
  it('로그인하지 않은 방문자도 볼 수 있어야 한다', async () => {
    db.banner.findMany.mockResolvedValue([banner()]);
    await expect(getLiveBanners(NOW)).resolves.toHaveLength(1);
  });

  it('꺼 둔 배너는 거른다', async () => {
    db.banner.findMany.mockResolvedValue([banner({ isActive: false })]);
    expect(await getLiveBanners(NOW)).toHaveLength(0);
  });

  it('시작 전 배너는 거른다', async () => {
    db.banner.findMany.mockResolvedValue([
      banner({ id: 'b-1', startsAt: new Date('2026-12-01T00:00:00Z') }),
      banner({ id: 'b-2' }),
    ]);
    const live = await getLiveBanners(NOW);
    expect(live.map((b) => b.id)).toEqual(['b-2']);
  });

  it('끝난 배너는 거른다', async () => {
    db.banner.findMany.mockResolvedValue([banner({ endsAt: new Date('2026-01-01T00:00:00Z') })]);
    expect(await getLiveBanners(NOW)).toHaveLength(0);
  });

  it('정렬 순서대로 준다', async () => {
    db.banner.findMany.mockResolvedValue([banner()]);
    await getLiveBanners(NOW);
    expect(db.banner.findMany.mock.calls[0]?.[0].orderBy).toEqual({ sortOrder: 'asc' });
  });
});

describe('어드민 목록', () => {
  it('꺼져 있거나 끝난 것도 보여 준다 — 안 보이면 고칠 수 없다', async () => {
    db.banner.findMany.mockResolvedValue([
      banner({ id: 'b-1', isActive: false }),
      banner({ id: 'b-2', endsAt: new Date('2026-01-01T00:00:00Z') }),
      banner({ id: 'b-3', startsAt: new Date('2026-12-01T00:00:00Z') }),
      banner({ id: 'b-4' }),
    ]);
    const rows = await getAdminBanners(admin, NOW);
    expect(rows.map((r) => r.status)).toEqual(['PAUSED', 'ENDED', 'SCHEDULED', 'LIVE']);
  });
});

describe('등록', () => {
  beforeEach(() => {
    db.banner.create.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve(banner(data)));
  });

  it('맨 뒤에 붙인다', async () => {
    db.banner.count.mockResolvedValue(3);
    await createBanner(admin, { headline: '새 배너' } as never);
    expect(db.banner.create.mock.calls[0]?.[0].data.sortOrder).toBe(3);
  });

  it('6개를 넘기면 거절한다 — 아무도 끝까지 보지 않는다', async () => {
    db.banner.count.mockResolvedValue(6);
    await expect(createBanner(admin, { headline: 'x' } as never)).rejects.toMatchObject({
      code: 'TOO_MANY_BANNERS', status: 409,
    });
    expect(db.banner.create).not.toHaveBeenCalled();
  });
});

describe('수정', () => {
  beforeEach(() => {
    db.banner.findUnique.mockResolvedValue(banner({ subcopy: '원래 설명' }));
    db.banner.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve(banner({ subcopy: '원래 설명', ...data })));
  });

  it('보내지 않은 필드는 UPDATE 문에 싣지 않는다', async () => {
    await updateBanner(admin, 'b-1', { headline: '새 제목', subcopy: undefined });
    expect(Object.keys(db.banner.update.mock.calls[0]?.[0].data)).toEqual(['headline']);
  });

  it('명시적 null 은 그대로 실어 보낸다 — 지우려는 뜻이다', async () => {
    await updateBanner(admin, 'b-1', { subcopy: null });
    expect(db.banner.update.mock.calls[0]?.[0].data).toEqual({ subcopy: null });
  });

  it('없는 배너는 404', async () => {
    db.banner.findUnique.mockResolvedValue(null);
    await expect(updateBanner(admin, 'b-x', { headline: 'x' })).rejects.toMatchObject({
      code: 'BANNER_NOT_FOUND', status: 404,
    });
  });
});

describe('삭제', () => {
  it('없는 배너를 지우려 하면 404 로 말한다 — 프리즈마가 터지면 운영자에게 500 이 나간다', async () => {
    db.banner.findUnique.mockResolvedValue(null);
    await expect(deleteBanner(admin, 'b-없음')).rejects.toMatchObject({
      code: 'BANNER_NOT_FOUND', status: 404,
    });
    expect(db.banner.delete).not.toHaveBeenCalled();
  });

  it('저장소 객체도 지운다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: 'products/banner-b-1/x.png' });
    db.banner.delete.mockResolvedValue({});
    db.banner.findMany.mockResolvedValue([]);
    await deleteBanner(admin, 'b-1');
    expect(storage.remove).toHaveBeenCalledWith('products/banner-b-1/x.png');
  });

  it('저장소 삭제가 실패해도 화면에서는 사라진다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: 'k' });
    db.banner.delete.mockResolvedValue({});
    db.banner.findMany.mockResolvedValue([]);
    storage.remove.mockRejectedValue(new Error('네트워크'));
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    await expect(deleteBanner(admin, 'b-1')).resolves.toBeUndefined();
    spy.mockRestore();
  });

  it('가맹점은 삭제할 수 없다', async () => {
    await expect(deleteBanner(merchant, 'b-1')).rejects.toThrow();
    expect(db.banner.delete).not.toHaveBeenCalled();
  });
});

describe('순서 변경', () => {
  it('일부만 보내면 거절한다', async () => {
    db.banner.findMany.mockResolvedValue([{ id: 'b-1' }, { id: 'b-2' }, { id: 'b-3' }]);
    await expect(reorderBanners(admin, ['b-1', 'b-2'])).rejects.toMatchObject({
      code: 'BANNER_NOT_FOUND',
    });
    expect(db.$transaction).not.toHaveBeenCalled();
  });

  it('없는 id 를 섞으면 거절한다', async () => {
    db.banner.findMany.mockResolvedValue([{ id: 'b-1' }, { id: 'b-2' }]);
    await expect(reorderBanners(admin, ['b-1', 'b-9'])).rejects.toMatchObject({
      code: 'BANNER_NOT_FOUND',
    });
  });
});

describe('순서를 실제로 다시 적는 자리', () => {
  /*
   * **거절만 검사돼 있었다.** 일부만 보내거나 모르는 id 를 섞으면 튕기는 것은
   * 보고 있었는데, **받아들인 뒤 실제로 무엇을 쓰는지**는 한 줄도 안 돌았다 —
   * 순서는 눈에 보이는 결과라, 틀리면 운영자가 끌어다 놓은 대로 안 남는다.
   */
  it('받은 순서대로 0부터 다시 적는다', async () => {
    db.banner.findMany.mockResolvedValue([{ id: 'b-1' }, { id: 'b-2' }, { id: 'b-3' }]);
    await reorderBanners(admin, ['b-3', 'b-1', 'b-2']);

    expect(db.banner.update.mock.calls.map(([arg]) => [arg.where.id, arg.data.sortOrder])).toEqual([
      ['b-3', 0],
      ['b-1', 1],
      ['b-2', 2],
    ]);
    // 세 번의 쓰기가 한 트랜잭션이다 — 가운데서 끊기면 순서가 뒤섞인 채 남는다
    expect(db.$transaction).toHaveBeenCalledTimes(1);
    expect(db.$transaction.mock.calls[0]![0]).toHaveLength(3);
  });

  it('바꾼 뒤의 목록을 돌려준다 — 화면이 다시 묻지 않아도 된다', async () => {
    db.banner.findMany.mockResolvedValue([{ id: 'b-1' }]);
    db.banner.findMany.mockResolvedValueOnce([{ id: 'b-1' }]);
    db.banner.findMany.mockResolvedValueOnce([banner({ id: 'b-1', sortOrder: 0 })]);

    await expect(reorderBanners(admin, ['b-1'])).resolves.toMatchObject([{ id: 'b-1' }]);
  });

  it('가운데를 지우면 남은 것의 순서를 메운다 — 구멍이 남으면 다음 끌어놓기가 어긋난다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-2', storageKey: null });
    db.banner.delete.mockResolvedValue({});
    // 1번을 지운 뒤의 모습 — 0 과 2 가 남았다
    db.banner.findMany.mockResolvedValue([
      { id: 'b-1', sortOrder: 0 },
      { id: 'b-3', sortOrder: 2 },
    ]);

    await deleteBanner(admin, 'b-2');

    // 0 은 이미 맞으므로 쓰지 않는다 — 바뀐 줄만 쓴다
    expect(db.banner.update.mock.calls.map(([arg]) => [arg.where.id, arg.data.sortOrder])).toEqual([
      ['b-3', 1],
    ]);
  });
});

describe('배경 사진 교체', () => {
  /*
   * 갈아 끼우는 **순서**(올리기 → 적기 → 옛 것 지우기, 가운데서 실패하면 되돌리기)는
   * `image-replace` 가 네 화면 몫으로 한 번에 본다. 여기서 보는 것은 **배선**이다 —
   * 이 화면이 그 순서에 무엇을 넘기는가.
   */
  beforeEach(() => {
    db.banner.update.mockImplementation(({ data }: { data: Record<string, unknown> }) =>
      Promise.resolve(banner({ ...data })));
  });

  it('가맹점은 바꿀 수 없고 아무것도 올리지 않는다', async () => {
    await expect(setBannerImage(merchant, 'b-1', await png(), '대체 글')).rejects.toThrow();
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('없는 배너면 404 고, 그때도 올리지 않는다 — 가리킬 데 없는 파일을 남기지 않는다', async () => {
    db.banner.findUnique.mockResolvedValue(null);
    await expect(setBannerImage(admin, 'b-x', await png(), '대체 글')).rejects.toMatchObject({
      code: 'BANNER_NOT_FOUND', status: 404,
    });
    expect(storage.put).not.toHaveBeenCalled();
  });

  it('키가 products/ 아래로 간다 — 버킷이 그 접두사만 공개한다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: null });
    await setBannerImage(admin, 'b-1', await png(), '대체 글');

    const key: string = storage.put.mock.calls[0]![0].key;
    expect(key.startsWith('products/banner-b-1/')).toBe(true);
    expect(key.endsWith('.png')).toBe(true);
  });

  it('올린 자리와 흐린 미리보기, 다듬은 대체 글을 함께 적는다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: null });
    await setBannerImage(admin, 'b-1', await png(), '  가을 신상  ');

    const data = db.banner.update.mock.calls[0]![0].data as Record<string, unknown>;
    expect(data.imageUrl).toBe(`https://cdn.test/${storage.put.mock.calls[0]![0].key}`);
    expect(data.storageKey).toBe(storage.put.mock.calls[0]![0].key);
    expect(String(data.blurDataUrl)).toMatch(/^data:image\//);
    expect(data.imageAlt).toBe('가을 신상');
  });

  it('대체 글이 공백뿐이면 비워 둔다 — 빈 글자를 적어 두면 지운 것과 구분이 안 된다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: null });
    await setBannerImage(admin, 'b-1', await png(), '   ');

    expect((db.banner.update.mock.calls[0]![0].data as Record<string, unknown>).imageAlt).toBeNull();
  });

  it('걸려 있던 파일은 지운다 — 바뀐 뒤에 아무도 안 가리킨다', async () => {
    db.banner.findUnique.mockResolvedValue({ id: 'b-1', storageKey: 'products/banner-b-1/old.png' });
    await setBannerImage(admin, 'b-1', await png(), '대체 글');

    expect(storage.remove).toHaveBeenCalledWith('products/banner-b-1/old.png');
  });
});

/**
 * **자리 번호를 셈에서 뽑는다** — 그래서 세는 것이 쓰기와 같은 트랜잭션 안에 있어야 한다. 둘이
 * 겹치면 두 배너가 **같은 자리 번호**를 갖고, 그러면 순서가 정해지지 않아 볼 때마다 바뀌어 보인다.
 */
describe('세고 나서 쓰기', () => {
  it('배너 범위에 자물쇠를 걸고 그 안에서 센다', async () => {
    const order: string[] = [];
    db.$executeRaw.mockImplementation(() => { order.push('lock'); return Promise.resolve(1); });
    db.banner.count.mockImplementation(() => { order.push('count'); return Promise.resolve(2); });

    await createBanner(admin, { headline: '새 배너' } as never);

    expect(order).toEqual(['lock', 'count']);
    expect(db.$executeRaw.mock.calls[0]?.[1]).toBe('banner');
    expect(db.banner.create.mock.calls[0]?.[0].data.sortOrder).toBe(2);
  });

  /*
   * **안에서 센 수를 써야 한다.** 흉내에서는 트랜잭션이 같은 객체를 돌려주기 쉬워서 "안에서
   * 셌는지" 가 보이지 않는다 — 그래서 **안과 밖이 다른 수**를 돌려주게 해 둔다. 밖의 수를 쓰면
   * 겹쳤을 때 자리 번호가 겹친다는 것이 이 차이로 드러난다.
   */
  it('트랜잭션 밖의 셈을 쓰면 자리 번호가 어긋난다', async () => {
    db.banner.count.mockResolvedValue(99);
    db.$transaction.mockImplementation(async (arg: any) =>
      typeof arg === 'function'
        ? arg({ ...db, banner: { ...db.banner, count: () => Promise.resolve(2) } })
        : Promise.all(arg),
    );

    await createBanner(admin, { headline: '새 배너' } as never);

    expect(db.banner.create.mock.calls[0]?.[0].data.sortOrder, '밖에서 센 수를 적었다').toBe(2);
  });
});

/**
 * **합친 뒤에야 아는 어긋남.** 계약은 **보낸 것만** 본다 — 끝 시각만 보낸 수정은 저장된 시작
 * 시각을 모르고, 링크만 지운 수정은 저장된 라벨을 모른다. 그대로 두면 **창이 뒤집혀 배너가 영영
 * 안 뜨고**(오류 없이 조용히 사라진다) 누를 수 없는 라벨이 남는다.
 *
 * 상품의 할인가·세일 창이 같은 함정이었다 — 거기서 한쪽만 막혀 있던 것을 이번에 함께 메웠다.
 */
describe('부분 수정은 합친 값으로 본다', () => {
  const stored = {
    id: 'b-1', headline: '겨울 코트', eyebrow: null, subcopy: null,
    ctaLabel: '보러 가기', href: '/collection/winter',
    imageUrl: null, imageAlt: null, imageCredit: null, storageKey: null,
    tone: 'sand', sortOrder: 0, isActive: true,
    startsAt: new Date('2026-12-01T00:00:00Z'),
    endsAt: new Date('2026-12-31T00:00:00Z'),
  };

  beforeEach(() => {
    db.banner.findUnique.mockResolvedValue(stored);
    db.banner.update.mockResolvedValue(stored);
  });

  it('끝 시각만 보내도 저장된 시작보다 앞서면 거절한다', async () => {
    await expect(
      updateBanner(admin, 'b-1', { endsAt: new Date('2026-11-01T00:00:00Z') }),
    ).rejects.toMatchObject({ code: 'WINDOW_INVALID' });
    expect(db.banner.update, '뒤집힌 창이 저장됐다 — 배너가 영영 안 뜬다').not.toHaveBeenCalled();
  });

  /*
   * **거울 같은 경우다.** 끝만 보내는 쪽은 저장된 **시작**을 봐야 하고, 시작만 보내는 쪽은
   * 저장된 **끝**을 봐야 한다 — 한쪽만 검사하면 "보낸 것만 합치는" 고장이 반쪽에서 살아남는다
   * (돌연변이가 그 자리를 짚어 줬다).
   */
  it('시작 시각만 보내도 저장된 끝보다 뒤면 거절한다', async () => {
    await expect(
      updateBanner(admin, 'b-1', { startsAt: new Date('2027-01-15T00:00:00Z') }),
    ).rejects.toMatchObject({ code: 'WINDOW_INVALID' });
  });

  it('링크만 지우면 거절한다 — 저장된 라벨이 누를 수 없게 된다', async () => {
    await expect(updateBanner(admin, 'b-1', { href: null }))
      .rejects.toMatchObject({ code: 'CTA_NEEDS_HREF' });
  });

  it('라벨과 링크를 함께 지우면 통과한다 — 버튼 없는 배너다', async () => {
    await updateBanner(admin, 'b-1', { ctaLabel: null, href: null });

    expect(db.banner.update).toHaveBeenCalled();
  });

  it('창을 통째로 지우면 통과한다 — 늘 걸린 배너다', async () => {
    await updateBanner(admin, 'b-1', { startsAt: null, endsAt: null });

    expect(db.banner.update).toHaveBeenCalled();
  });
});
