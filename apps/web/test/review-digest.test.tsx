// @vitest-environment jsdom
import { render, screen, within } from './render';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createTranslator } from '@shop/i18n/all';

/**
 * 상품 상세의 리뷰 요약.
 *
 * 그리는 순간에 한 번 더 거른다 — 다음 배치까지 기다리지 않는다. 지워졌거나 지금 OK 가 아닌
 * 리뷰는 근거에서 빠지고, 근거가 다 빠진 문장은 그리지 않는다. 그 언어 칸이 비면 다른 언어로
 * 대신 보이지 않고 요약 자리를 통째로 그리지 않는다.
 */

const db = vi.hoisted(() => ({
  reviewDigest: { findUnique: vi.fn<(...a: any[]) => any>() },
  review: { findMany: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const { getVisibleDigest } = await import('~/lib/queries/review-digest');
const { ReviewDigestView } = await import('~/components/review-digest-view');

const ko = createTranslator('ko');
const generatedAt = new Date('2026-11-30T03:00:00Z');

const kosection = {
  pros: [{ text: '가볍고 따뜻하다', reviewIds: ['a', 'b'] }],
  cons: [{ text: '작게 나온다', reviewIds: ['c'] }],
  size: [],
};
const emptySection = { pros: [], cons: [], size: [] };
const stored = { body: { ko: kosection, en: emptySection, ja: kosection }, generatedAt };

/** 근거 조회가 돌려주는 줄 — 판정 때의 editedAt 이 지금과 같다 */
const reviewRow = (id: string) => ({ id, rating: 4, content: `본문 ${id}`, editedAt: null, verdict: { reviewEditedAt: null } });
const excerpt = (id: string) => ({ id, rating: 4, content: `본문 ${id}` });

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-test');
  db.reviewDigest.findUnique.mockResolvedValue(stored);
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe('getVisibleDigest', () => {
  it('보이는 근거만 남기고 발췌를 붙인다', async () => {
    db.review.findMany.mockResolvedValue([reviewRow('a'), reviewRow('c')]);
    const digest = await getVisibleDigest('p1', 'ko');

    expect(digest!.section).toEqual({
      pros: [{ text: '가볍고 따뜻하다', reviewIds: ['a'] }],
      cons: [{ text: '작게 나온다', reviewIds: ['c'] }],
      size: [],
    });
    expect(digest!.excerpts['a']).toEqual({ id: 'a', rating: 4, content: '본문 a' });
    expect(digest!.generatedAt).toEqual(generatedAt);
  });

  it('근거 조회는 이 상품의, 지워지지 않은, 판정이 끝난 OK 리뷰만', async () => {
    db.review.findMany.mockResolvedValue([reviewRow('a')]);
    await getVisibleDigest('p1', 'ko');

    const arg = db.review.findMany.mock.calls[0]![0];
    expect(arg.where).toEqual({
      id: { in: ['a', 'b', 'c'] }, productId: 'p1', deletedAt: null, verdict: { is: { status: 'judged', label: 'OK' } },
    });
  });

  it('OK 를 받은 뒤 고쳐서 아직 다시 판정되지 않은 근거는 빠진다', async () => {
    db.review.findMany.mockResolvedValue([
      reviewRow('a'),
      { ...reviewRow('c'), editedAt: new Date('2026-11-29T00:00:00Z'), content: '광고로 고친 글' },
    ]);
    const digest = await getVisibleDigest('p1', 'ko');

    expect(digest!.section.cons).toEqual([]);
    expect(digest!.excerpts['c']).toBeUndefined();
  });

  it('근거 리뷰가 전부 지워졌거나 의심 판정이면 null', async () => {
    db.review.findMany.mockResolvedValue([]);
    expect(await getVisibleDigest('p1', 'ko')).toBeNull();
  });

  it('en 칸이 비면 en 은 null, ko 는 값 — 다른 언어로 대신 보이지 않는다', async () => {
    db.review.findMany.mockResolvedValue([reviewRow('a'), reviewRow('b'), reviewRow('c')]);
    expect(await getVisibleDigest('p1', 'en')).toBeNull();
    expect(await getVisibleDigest('p1', 'ko')).not.toBeNull();
  });

  it('요약이 없으면 null', async () => {
    db.reviewDigest.findUnique.mockResolvedValue(null);
    expect(await getVisibleDigest('p1', 'ko')).toBeNull();
  });

  it('저장된 본문이 모양에 안 맞으면 null', async () => {
    db.reviewDigest.findUnique.mockResolvedValue({ body: { ko: 'oops' }, generatedAt });
    expect(await getVisibleDigest('p1', 'ko')).toBeNull();
  });

  it('키가 없으면 DB 를 읽지 않고 null', async () => {
    vi.stubEnv('ANTHROPIC_API_KEY', '');
    expect(await getVisibleDigest('p1', 'ko')).toBeNull();
    expect(db.reviewDigest.findUnique).not.toHaveBeenCalled();
  });
});

describe('ReviewDigestView', () => {
  const digest = {
    section: kosection,
    excerpts: { a: excerpt('a'), b: excerpt('b'), c: excerpt('c') },
    generatedAt,
  };

  it('제목과 묶음 제목이 있고, 빈 묶음은 그리지 않는다', () => {
    render(<ReviewDigestView digest={digest} t={ko} />);
    const region = screen.getByRole('region', { name: '구매자들은 이렇게 말해요' });

    expect(within(region).getByRole('heading', { level: 3, name: '좋은 점' })).toBeInTheDocument();
    expect(within(region).getByRole('heading', { level: 3, name: '아쉬운 점' })).toBeInTheDocument();
    expect(within(region).queryByRole('heading', { name: '사이즈' })).toBeNull();
  });

  it('문장마다 근거 수를 적고, 펼치면 그 문장의 발췌만 있다', () => {
    render(<ReviewDigestView digest={digest} t={ko} />);
    const region = screen.getByRole('region', { name: '구매자들은 이렇게 말해요' });
    const pros = within(region).getByRole('heading', { name: '좋은 점' }).parentElement!;

    const details = pros.querySelector('details')!;
    expect(details.open).toBe(false);
    expect(within(details).getByText('근거 리뷰 2개')).toBeInTheDocument();
    expect(within(details).getByText('본문 a')).toBeInTheDocument();
    expect(within(details).getByText('본문 b')).toBeInTheDocument();
    expect(within(details).queryByText('본문 c')).toBeNull();
  });

  it('AI 요약이라는 고지와 생성 날짜', () => {
    render(<ReviewDigestView digest={digest} t={ko} />);
    const region = screen.getByRole('region', { name: '구매자들은 이렇게 말해요' });
    expect(within(region).getByText(/AI가 리뷰를 요약했습니다/)).toHaveTextContent('2026');
  });
});
