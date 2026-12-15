import type { Metadata } from 'next';
import Link from 'next/link';
import { Badge } from '@shop/ui';
import {
  format, discountRateOf, hasPermission, sellingPriceOf, won, type SaleState,
  PRODUCT_STATUS_LABEL, isAwaitingReview, checkArchive, LOW_STOCK_THRESHOLD, type ProductStatus,
} from '@shop/core';
import { ProductReview } from '~/components/admin/product-review';
import { requireAdmin } from '~/lib/admin/guard';
import { getAdminProducts, type StockAttention } from '~/lib/queries/admin/products';
import { PageNav } from '~/components/page-nav';
import { PAGE_SIZE } from '~/lib/queries/admin/scope';
import { StockBulkActions } from './stock-bulk-actions';
import { RestoreProductButton } from './restore-button';
import { adminTimestamp } from '~/lib/admin/date-format';

export const metadata: Metadata = { title: '상품 관리' };
export const dynamic = 'force-dynamic';

/*
 * **재고 탭은 대시보드의 "처리가 필요한 일" 이 도착하는 자리다.** 숫자와 이 목록이 같은
 * 조건(stockAttentionWhere)을 쓴다 — 전에는 필터 없는 전체 목록으로 보내서, 눌러 들어온
 * 사람이 그 숫자에 해당하는 상품을 찾을 길이 없었다.
 */
/** 예약 할인의 지금 자리를 운영진 말로 */
const SALE_STATE_LABEL: Record<Exclude<SaleState, 'none'>, string> = {
  scheduled: '할인 예약됨',
  live: '할인 중',
  ended: '할인 기간 지남',
};

/**
 * 탭과 **그 탭의 주소**를 한 표에 적는다.
 *
 * 세 자리에 따로 적혀 있었다 — 탭 링크, 지금 어느 탭인지 판정, 쪽 넘기기의 질의. 탭을 하나
 * 더할 때 그중 하나를 빠뜨리면 **쪽을 넘기는 순간 필터가 풀린다.** 한 군데만 고치면 되게 모은다.
 *
 * 주소에는 소문자로 싣는다 — 대시보드 링크가 이 값을 쓴다.
 */
const TABS = ['all', 'PENDING_REVIEW', 'OUT', 'LOW', 'sale', 'limit', 'archived'] as const;
type Tab = (typeof TABS)[number];

const TAB_LABEL: Record<Tab, string> = {
  all: '전체',
  PENDING_REVIEW: '검수 대기',
  OUT: '품절',
  LOW: '재고 임박',
  // 예약한 할인을 한 자리에 모은다 — **끝난 것까지** 함께 나오는 것이 요점이다
  sale: '할인 예약',
  // 한도는 스스로 끝나지 않는다 — 한정 판매가 끝난 뒤에도 걸린 채로 남는다
  limit: '수량 한도',
  archived: '보관함',
};

/** 대시보드 링크가 이 값을 쓴다 — 한 군데에만 적는다 */
const STOCK_PARAM: Record<StockAttention, string> = { OUT: 'out', LOW: 'low' };

const TAB_QUERY: Record<Tab, Record<string, string>> = {
  all: {},
  PENDING_REVIEW: { status: 'PENDING_REVIEW' },
  OUT: { stock: STOCK_PARAM.OUT },
  LOW: { stock: STOCK_PARAM.LOW },
  sale: { sale: 'on' },
  limit: { limit: 'on' },
  archived: { view: 'archived' },
};



// 라벨은 core 하나만 본다. 여기 따로 적어 두었더니 상태를 더할 때 이쪽이 남았다.
const STATUS_TONE: Record<string, 'success' | 'danger' | 'info' | 'neutral'> = {
  ACTIVE: 'success', SOLD_OUT: 'danger', PENDING_REVIEW: 'info',
  HIDDEN: 'neutral', DRAFT: 'neutral',
};

export default async function AdminProductsPage({
  searchParams,
}: {
  searchParams: Promise<{
    page?: string; status?: string; view?: string; stock?: string; sale?: string;
    limit?: string; archived?: string; restored?: string;
  }>;
}) {
  const actor = await requireAdmin('product:read');
  const {
    page: pageParam, status, view, stock, sale, limit,
    archived: justArchived, restored: justRestored,
  } = await searchParams;
  const asked = Math.max(Number.parseInt(pageParam ?? '1', 10) || 1, 1);

  // 주소에 아무 값이나 들어올 수 있다. 아는 값만 필터로 쓴다. 필터는 한 번에 하나다.
  const archivedView = view === 'archived';
  const stockFilter: StockAttention | undefined = archivedView
    ? undefined
    : stock === 'out' ? 'OUT' : stock === 'low' ? 'LOW' : undefined;
  const saleFilter = !archivedView && !stockFilter && sale === 'on';
  const limitFilter = !archivedView && !stockFilter && !saleFilter && limit === 'on';
  const filter: ProductStatus | undefined =
    !archivedView && !stockFilter && !saleFilter && !limitFilter && status === 'PENDING_REVIEW'
      ? status
      : undefined;

  /** 지금 어느 탭인가 — 한 번만 정하고 링크와 쪽 넘기기가 같은 답을 쓴다 */
  const currentTab: Tab = archivedView
    ? 'archived'
    : stockFilter ?? (saleFilter ? 'sale' : limitFilter ? 'limit' : (filter ?? 'all'));

  const result = await getAdminProducts(actor, {
    page: asked, status: filter, archived: archivedView, stock: stockFilter,
    sale: saleFilter, limit: limitFilter,
  });
  const products = result.rows;
  const now = new Date();
  const canWrite = hasPermission(actor, 'product:write');
  const canPublish = hasPermission(actor, 'product:publish');

  // 필터를 유지한 채 쪽을 넘긴다. 하나라도 빠뜨리면 넘기는 순간 조건이 풀린다
  const hrefOf = (n: number) => ({
    pathname: '/admin/products' as const,
    query: { ...TAB_QUERY[currentTab], ...(n > 1 ? { page: String(n) } : {}) },
  });

  return (
    <>
      <header className="flex min-h-17 flex-wrap items-center justify-between gap-x-6 gap-y-2 py-3 sm:py-0 border-b border-[var(--border)] bg-[var(--bg)] px-4 sm:px-8">
        <div className="flex items-baseline gap-3">
          <h1 className="text-[19px] font-semibold tracking-tight">상품 관리</h1>
          <p className="text-[13px] text-[var(--fg-muted)]">
            <span className="tnum font-semibold text-[var(--fg-secondary)]">{result.total}</span>개
            {actor.merchantId && ' · 내 브랜드만'}
          </p>
        </div>

        {canWrite && (
          <Link
            href="/admin/products/new"
            className="inline-flex h-10 items-center rounded-sm bg-[var(--brand)] px-4 text-sm font-medium text-[var(--bg)] no-underline hover:bg-[var(--brand-hover)]"
          >
            상품 등록
          </Link>
        )}
      </header>

      <div className="flex flex-col gap-5 p-8">
        <StockBulkActions canWrite={canWrite} />

        {/* 탭이 다섯이라 좁은 화면에서는 줄 안에서 옆으로 민다 — 화면 전체가 밀리면 안 된다 */}
        <nav aria-label="상품 상태" className="flex gap-1 overflow-x-auto border-b border-[var(--border)]">
          {TABS.map((tab) => {
            const current = tab === currentTab;
            return (
              <Link
                key={tab}
                href={{ pathname: '/admin/products', query: TAB_QUERY[tab] }}
                aria-current={current ? 'page' : undefined}
                className={`-mb-px shrink-0 whitespace-nowrap border-b-2 px-4 py-2.5 text-[13px] no-underline ${
                  current
                    ? 'border-[var(--brand)] font-medium text-[var(--fg)]'
                    : 'border-transparent text-[var(--fg-secondary)] hover:text-[var(--fg)]'
                }`}
              >
                {TAB_LABEL[tab]}
                {tab === 'PENDING_REVIEW' && result.awaitingReview > 0 && (
                  <span className="ml-1.5 text-accent">{result.awaitingReview}</span>
                )}
                {tab === 'OUT' && result.outOfStockCount > 0 && (
                  <span className="tnum ml-1.5 text-accent">{result.outOfStockCount}</span>
                )}
                {tab === 'LOW' && result.lowStockCount > 0 && (
                  <span className="tnum ml-1.5 text-warning">{result.lowStockCount}</span>
                )}
                {tab === 'archived' && result.archivedCount > 0 && (
                  <span className="tnum ml-1.5 text-[var(--fg-muted)]">{result.archivedCount}</span>
                )}
              </Link>
            );
          })}
        </nav>

        {/* 보관·되돌리기가 끝나면 누른 단추가 사라진다 — 결과는 주소에 실려 와 여기서 말한다 */}
        {archivedView && justArchived === '1' && (
          <p role="status" className="rounded-sm bg-success-soft px-4 py-3 text-[13px] text-success">
            상품을 보관했습니다. 매대·검색에서 빠졌고, 여기서 되돌릴 수 있습니다.
          </p>
        )}
        {archivedView && justRestored === '1' && (
          <p role="status" className="rounded-sm bg-success-soft px-4 py-3 text-[13px] text-success">
            상품을 되돌렸습니다. 보관하기 전 상태로 돌아갔습니다.
          </p>
        )}

        <div className="rounded-md border border-[var(--border)] bg-[var(--bg)]">
          {archivedView ? (
            products.length === 0 ? (
              <p className="py-20 text-center text-[13px] text-[var(--fg-muted)]">보관한 상품이 없습니다.</p>
            ) : (
              <div className="table-scroll" tabIndex={0} role="region" aria-label="보관한 상품 목록">
                <table>
                  <caption className="sr-only">보관한 상품 목록</caption>
                  <thead>
                    <tr className="border-b border-[var(--border)]">
                      <th scope="col" className="px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">상품</th>
                      <th scope="col" className="w-28 px-4 py-3 text-center text-xs text-[var(--fg-secondary)]">보관 전 상태</th>
                      <th scope="col" className="w-40 px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">보관한 때</th>
                      <th scope="col" className="w-24 px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">보관한 쪽</th>
                      {canWrite && (
                        <th scope="col" className="w-36 px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">되돌리기</th>
                      )}
                    </tr>
                  </thead>
                  <tbody>
                    {products.map((p) => {
                      const restorable = checkArchive(actor, 'RESTORE', { deletedAt: p.archivedAt, archivedBy: p.archivedBy }) === null;
                      return (
                        <tr key={p.id} className="border-b border-[var(--surface-2)] last:border-0">
                          {/* 보관한 상품은 수정 화면이 없다 — 링크를 걸지 않는다 */}
                          <th scope="row" className="px-4 py-3 text-left font-normal">
                            <span className="block text-[13px]">{p.name}</span>
                            <span className="block text-[11px] text-[var(--fg-muted)]">{p.brandName}</span>
                          </th>
                          <td className="px-4 py-3 text-center">
                            <Badge tone="neutral">{PRODUCT_STATUS_LABEL[p.status as ProductStatus] ?? p.status}</Badge>
                          </td>
                          <td className="tnum px-4 py-3 text-[12px] text-[var(--fg-secondary)]">
                            {p.archivedAt && <time dateTime={p.archivedAt.toISOString()}>{adminTimestamp.format(p.archivedAt)}</time>}
                          </td>
                          <td className="px-4 py-3 text-[12px] text-[var(--fg-secondary)]">
                            {p.archivedBy === 'MERCHANT' ? '가맹점' : '운영진'}
                          </td>
                          {canWrite && (
                            <td className="px-4 py-3">
                              {restorable ? (
                                <RestoreProductButton productId={p.id} productName={p.name} />
                              ) : (
                                <span className="text-[11px] text-[var(--fg-muted)]">운영진에게 요청</span>
                              )}
                            </td>
                          )}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )
          ) : products.length === 0 ? (
            <p className="py-20 text-center text-[13px] text-[var(--fg-muted)]">
              {stockFilter === 'OUT'
                ? '품절된 옵션이 있는 판매 중 상품이 없습니다.'
                : stockFilter === 'LOW'
                  ? `재고가 ${LOW_STOCK_THRESHOLD}개 이하로 남은 판매 중 상품이 없습니다.`
                  : filter ? '검수를 기다리는 상품이 없습니다.' : '등록된 상품이 없습니다.'}
            </p>
          ) : (
            <div className="table-scroll" tabIndex={0} role="region" aria-label="등록된 상품 목록">
              <table>
                <caption className="sr-only">등록된 상품 목록</caption>
                <thead>
                  <tr className="border-b border-[var(--border)]">
                    <th scope="col" className="px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">상품</th>
                    <th scope="col" className="w-36 px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">카테고리</th>
                    <th scope="col" className="w-32 px-4 py-3 text-right text-xs text-[var(--fg-secondary)]">판매가</th>
                    <th scope="col" className="w-20 px-4 py-3 text-right text-xs text-[var(--fg-secondary)]">재고</th>
                    <th scope="col" className="w-24 px-4 py-3 text-center text-xs text-[var(--fg-secondary)]">상태</th>
                    {canPublish && (
                      <th scope="col" className="w-56 px-4 py-3 text-left text-xs text-[var(--fg-secondary)]">검수</th>
                    )}
                  </tr>
                </thead>
                <tbody>
                  {products.map((p) => {
                    const price = won(sellingPriceOf(p, now));
                    const rate = discountRateOf(p.listPrice, price);
                    return (
                      <tr key={p.id} className="border-b border-[var(--surface-2)] last:border-0">
                        <td className="px-4 py-3">
                          {/* 행 전체를 클릭 영역으로 만들지 않는다. 링크는 링크로
                              보여야 키보드 사용자가 순서대로 짚어 갈 수 있다. */}
                          <Link
                            href={`/admin/products/${p.id}`}
                            className="block text-[13px] text-[var(--fg)] no-underline hover:underline"
                          >
                            {p.name}
                          </Link>
                          <span className="block text-[11px] text-[var(--fg-muted)]">{p.brandName}</span>
                        </td>
                        <td className="px-4 py-3 text-xs text-[var(--fg-secondary)]">{p.categoryName}</td>
                        <td className="px-4 py-3 text-right">
                          {rate > 0 && (
                            <span className="tnum block text-[11px] text-[var(--fg-muted)] line-through">
                              {format(p.listPrice)}
                            </span>
                          )}
                          <span className="tnum text-[13px] font-semibold">{format(price)}</span>
                          {rate > 0 && <span className="tnum ml-1 text-[11px] text-accent">{rate}%</span>}
                          {/*
                            **예약 할인의 지금 자리.** 끝난 창이 남아 있는 것이 이 기능의 실제
                            위험이다 — 아무도 안 지우면, 다음에 할인가를 고칠 때 왜 할인이 안
                            걸리는지 모른다. 색으로만 말하지 않고 글자로 적는다.
                          */}
                          {p.saleState !== 'none' && (
                            <span
                              className={`mt-0.5 block text-[11px] ${
                                p.saleState === 'ended' ? 'text-warning' : 'text-[var(--fg-muted)]'
                              }`}
                            >
                              {SALE_STATE_LABEL[p.saleState]}
                            </span>
                          )}
                          {/*
                            **한도는 스스로 끝나지 않는다.** 세일은 창이 닫히면 값이 제자리로
                            돌아오지만, 한정 판매가 끝난 뒤에도 "1인 1개" 는 걸린 채로 남는다 —
                            줄에 안 적히면 팔리지 않는 이유를 아무도 못 찾는다.
                          */}
                          {(p.maxPerUser !== null || p.maxPerOrder !== null) && (
                            <span className="mt-0.5 block text-[11px] text-[var(--fg-muted)]">
                              {[
                                p.maxPerUser !== null ? `1인 ${p.maxPerUser}개 한정` : null,
                                p.maxPerOrder !== null ? `1회 ${p.maxPerOrder}개` : null,
                              ]
                                .filter((part) => part !== null)
                                .join(' · ')}
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          {/*
                            **합계만 적혀 있었다.** 옵션이 여덟인 상품에서 하나가 품절이면 합계는
                            멀쩡해서 이 칸에 아무 표시도 없었다 — 품절 숫자를 눌러 들어온 목록에서
                            그 줄이 왜 거기 있는지 알 수 없다. 어느 옵션인지를 적는다(조회가 급한
                            것부터 세워 준다). 색으로만 말하지 않는다 — "품절"·"임박" 을 글자로 적는다.
                          */}
                          <span
                            className={`tnum text-[13px] font-semibold ${
                              p.totalStock === 0 ? 'text-accent' : p.stockAttention.length > 0 ? 'text-warning' : ''
                            }`}
                          >
                            {p.totalStock}
                          </span>
                          {p.stockAttention.slice(0, 2).map((v) => (
                            <span
                              key={v.label}
                              className={`block text-[10px] ${v.level === 'OUT' ? 'text-accent' : 'text-warning'}`}
                            >
                              {v.level === 'OUT' ? '품절' : '임박'} {v.label}
                              {v.level === 'LOW' && <span className="tnum"> {v.stock}개</span>}
                              {/*
                                **기다리는 사람은 그 옵션 옆에 붙는다.** 무엇을 먼저 채울지는 남은
                                수만 보고 정할 일이 아니다 — 0 개인 옵션 둘 중 하나는 열두 명이
                                기다리고 하나는 아무도 안 기다린다.
                              */}
                              {v.waiting > 0 && (
                                <span className="tnum"> · {v.waiting.toLocaleString('ko-KR')}명 대기</span>
                              )}
                            </span>
                          ))}
                          {p.stockAttention.length > 2 && (
                            <span className="tnum block text-[10px] text-[var(--fg-muted)]">
                              외 {p.stockAttention.length - 2}개 옵션
                            </span>
                          )}
                          {/* 손댈 옵션이 없는데도 기다리는 사람이 있으면(알림만 남은 경우) 그것도 말한다 */}
                          {p.stockAttention.length === 0 && p.waitingRestock > 0 && (
                            <span className="tnum block text-[10px] text-warning">
                              {p.waitingRestock.toLocaleString('ko-KR')}명 대기
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-center">
                          <Badge tone={STATUS_TONE[p.status] ?? 'neutral'}>
                            {PRODUCT_STATUS_LABEL[p.status as ProductStatus] ?? p.status}
                          </Badge>
                        </td>
                        {canPublish && (
                          <td className="px-4 py-3">
                            {isAwaitingReview(p.status as ProductStatus) ? (
                              <ProductReview productId={p.id} productName={p.name} />
                            ) : (
                              <span className="text-[11px] text-[var(--fg-muted)]">
                                {p.publishRejection ? '반려함' : '—'}
                              </span>
                            )}
                          </td>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
        <div className="mt-5">
          <PageNav page={asked} total={result.total} pageSize={PAGE_SIZE} hrefOf={hrefOf} />
        </div>
      </div>
    </>
  );
}
