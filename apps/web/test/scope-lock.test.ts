// @vitest-environment node
import { describe, it, expect, vi, beforeEach } from 'vitest';

const tx = vi.hoisted(() => ({ $executeRaw: vi.fn<(...a: any[]) => any>(() => Promise.resolve(1)) }));
const db = vi.hoisted(() => ({
  $transaction: vi.fn<(...a: any[]) => any>(),
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { withScopeLock } = await import('~/lib/db/scope-lock');

beforeEach(() => {
  vi.clearAllMocks();
  tx.$executeRaw.mockImplementation(() => Promise.resolve(1));
  db.$transaction.mockImplementation(async (run: (t: unknown) => Promise<unknown>) => run(tx));
});

/**
 * **세고 나서 쓰는 일을 한 줄로 세우는 자.**
 *
 * 쓰는 쪽(주소·배너·기획전·상품 이미지)은 저마다 "그 범위에 자물쇠를 걸었나" 를 본다. 여기서
 * 보는 것은 그 자물쇠가 **어떤 자물쇠인가** 다 — 흉내는 어떤 SQL 을 보내든 똑같이 답하므로
 * 글자를 직접 봐야 한다.
 */
describe('범위 자물쇠', () => {
  it('트랜잭션 자물쇠를 건다 — 세션 자물쇠는 트랜잭션이 끝나도 안 풀린다', async () => {
    await withScopeLock('address:u-1', async () => 'done');

    const sql = (tx.$executeRaw.mock.calls[0]?.[0] as readonly string[]).join('?');
    expect(sql, '세션 자물쇠(pg_advisory_lock)를 걸면 풀어 줄 사람이 없다 — 연결 풀이 막힌다')
      .toContain('pg_advisory_xact_lock');
  });

  it('범위를 글자 그대로 넘긴다 — 수로 접는 것은 DB 가 한다', async () => {
    await withScopeLock('product-image:p-1', async () => 'done');

    expect(tx.$executeRaw.mock.calls[0]?.[1]).toBe('product-image:p-1');
    expect(
      (tx.$executeRaw.mock.calls[0]?.[0] as readonly string[]).join('?'),
      '글자를 그대로 넣으면 주입 통로가 된다 — 매개변수로 넘긴다',
    ).toContain('hashtextextended');
  });

  it('자물쇠를 건 **뒤에** 일을 한다', async () => {
    const order: string[] = [];
    tx.$executeRaw.mockImplementation(() => { order.push('lock'); return Promise.resolve(1); });

    await withScopeLock('banner', async () => { order.push('work'); return 1; });

    expect(order).toEqual(['lock', 'work']);
  });

  it('한 트랜잭션 안에서 한다 — 자물쇠와 일이 갈라지면 아무것도 못 지킨다', async () => {
    await withScopeLock('banner', async () => 1);

    expect(db.$transaction).toHaveBeenCalledOnce();
  });

  it('일이 돌려주는 값을 그대로 내보낸다', async () => {
    await expect(withScopeLock('banner', async () => 'ok')).resolves.toBe('ok');
  });
});
