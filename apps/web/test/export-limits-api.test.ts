import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Actor } from '@shop/core';

/**
 * 내려받기가 한도를 넘었을 때 — **재고와 정산.**
 *
 * 감사 로그 내려받기는 그 자리를 라우트에서 재고(audit-export) 화면에서도 잰다. 그런데 **같은 모양인 재고·정산은
 * 중간 고리가 비어 있었다.**
 *
 * 사슬은 셋이다: 라이브러리가 한도를 넘으면 던지고(bulk-stock·settlement-export 가 잰다), **라우트가 그것을 413 과
 * 까닭으로 옮기고**, 화면이 서버가 준 말을 그대로 읽는다(`failureMessage`). 가운데만 아무도 안 봤다.
 *
 * 끊기면 `throw error` 가 500 을 내고, 그 몸은 우리 JSON 이 아니다 — 화면은 "내려받지 못했습니다" 로 떨어진다.
 * **무엇을 하라는 말이 사라지는 것이 요점이다**: 재고는 "한도를 넘는다", 정산은 "가맹점을 골라 받아 주세요" 까지
 * 적어 두었는데, 그 말을 못 받으면 운영자는 같은 단추를 다시 누른다.
 */

const db = vi.hoisted(() => ({
  productVariant: { count: vi.fn<(...a: any[]) => any>(), findMany: vi.fn<(...a: any[]) => any>() },
  settlement: { findFirst: vi.fn<(...a: any[]) => any>() },
  settlementLine: { count: vi.fn<(...a: any[]) => any>(), findMany: vi.fn<(...a: any[]) => any>() },
}));
vi.mock('@shop/db', () => ({ prisma: db }));

const session = await vi.hoisted(async () => (await import('./support/session-mock')).sessionMock());
vi.mock('@shop/auth/session', () => session);
const getActor = session.getActor;

const enforceRateLimit = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/rate-limit', () => ({ enforceRateLimit }));

const exportStock = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/admin/bulk-stock', async () => {
  const actual = await import('~/lib/admin/bulk-stock');
  return { ...actual, exportStock };
});

const exportSettlementLines = vi.hoisted(() => vi.fn<(...a: any[]) => any>());
vi.mock('~/lib/admin/settlement-export', async () => {
  const actual = await import('~/lib/admin/settlement-export');
  return { ...actual, exportSettlementLines };
});

const { GET: stockExport } = await import('~/app/api/admin/products/stock/export/route');
const { GET: settlementExport } = await import('~/app/api/admin/settlements/export/route');

const admin: Actor = { id: 'u-a', role: 'ADMIN', merchantId: null };

beforeEach(() => {
  vi.clearAllMocks();
  getActor.mockResolvedValue(admin);
  enforceRateLimit.mockResolvedValue(null);
  exportStock.mockResolvedValue([]);
  exportSettlementLines.mockResolvedValue([]);
});

const callStock = () => stockExport(new Request('http://localhost/api/admin/products/stock/export'));
const callSettlement = (query = '?period=2026-08') =>
  settlementExport(new Request(`http://localhost/api/admin/settlements/export${query}`));

describe('재고 내려받기', () => {
  it('한도 안이면 CSV 를 준다', async () => {
    const response = await callStock();

    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/csv');
  });

  it('한도를 넘으면 413 과 함께 몇 개인지·한도가 얼마인지 말한다', async () => {
    const { StockExportTooLargeError, STOCK_EXPORT_MAX_ROWS } = await import('~/lib/admin/bulk-stock');
    exportStock.mockRejectedValue(new StockExportTooLargeError(STOCK_EXPORT_MAX_ROWS + 1));

    const response = await callStock();

    expect(response.status).toBe(413);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('EXPORT_TOO_LARGE');
    expect(body.message).toContain('5,001');
    expect(body.message).toContain('5,000');
  });

  it('권한이 없으면 403 — 한도 초과와 섞지 않는다', async () => {
    const { ForbiddenError } = await import('@shop/core');
    // 그 오류는 누구에게 어느 권한이 없는지까지 들고 다닌다
    exportStock.mockRejectedValue(new ForbiddenError(admin, 'product:write'));

    expect((await callStock()).status).toBe(403);
  });
});

describe('정산 내려받기', () => {
  it('한도를 넘으면 413 과 함께 무엇을 하라고까지 말한다', async () => {
    const { SettlementExportTooLargeError, SETTLEMENT_EXPORT_MAX_ROWS } =
      await import('~/lib/admin/settlement-export');
    exportSettlementLines.mockRejectedValue(
      new SettlementExportTooLargeError(SETTLEMENT_EXPORT_MAX_ROWS + 1),
    );

    const response = await callSettlement();

    expect(response.status).toBe(413);
    const body = (await response.json()) as { code: string; message: string };
    expect(body.code).toBe('EXPORT_TOO_LARGE');
    // 수만 말하면 운영자는 같은 단추를 다시 누른다
    expect(body.message).toContain('가맹점을 골라');
  });

  it('권한이 없으면 403', async () => {
    const { ForbiddenError } = await import('@shop/core');
    exportSettlementLines.mockRejectedValue(new ForbiddenError(admin, 'settlement:read'));

    expect((await callSettlement()).status).toBe(403);
  });

  it('기간이 말이 안 되면 그 까닭을 말한다 — 한도와 다른 거절이다', async () => {
    const { SettlementError } = await import('@shop/core');
    // 이 오류는 코드를 들고 다니지 않는다 — 라우트가 INVALID_PERIOD 를 얹어 준다
    exportSettlementLines.mockRejectedValue(new SettlementError('정산 기간이 올바르지 않습니다.'));

    const response = await callSettlement('?period=2026-99');

    expect(response.status).not.toBe(413);
    expect((await response.json()) as { code: string }).toMatchObject({ code: 'INVALID_PERIOD' });
  });
});
