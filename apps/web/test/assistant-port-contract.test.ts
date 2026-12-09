import { describe, it, expect } from 'vitest';
import { join } from 'node:path';
import { contractOf } from './support/contract-shape';

/**
 * 두 창구가 **같은 약속**을 지킨다.
 *
 * 도우미의 데이터 창구는 둘이다 — 운영(`port-live`)과 고정 상품(`eval/assistant/fixture-port`).
 * eval 이 재는 것은 고정 창구로 돈 고리이므로, **두 창구가 갈라지면 eval 이 통과해도 뜻이 없다.**
 *
 * 타입이 둘을 묶어 주기는 한다. 그런데 **타입이 못 보는 자리가 하나 있다**: eval 의 자료는
 * `JSON.parse(...) as Catalog` 로 들어온다. 칸이 빠져도, 수가 들어갈 자리에 글자가 들어가도
 * 컴파일은 통과하고 그 값으로 eval 전체가 돈다 — 운영 화면이 "모양이 틀린 200" 하나에 통째로
 * 날아갔던 그 자리와 같다(타입 단정은 컴파일 때까지만 지킨다).
 *
 * 그래서 **값을 보고 센다.** 기대하는 칸과 종류는 `port.ts` 에서 읽어 오므로 손으로 적은 목록이
 * 없다(support/port-shape). 같은 검사기를 운영 창구에도 쓴다(assistant-port 의 모양 단정).
 */
/** 창구의 계약 — `port.ts` 에 적힌 인터페이스들 */
const { fieldsOf, shapeProblems } = contractOf(join(process.cwd(), 'src', 'lib', 'assistant', 'port.ts'));

const { loadCatalog } = await import('../eval/assistant/data');
const { fixtureShopPort } = await import('../eval/assistant/fixture-port');

const catalog = loadCatalog();
const port = fixtureShopPort(catalog);
/** 고정 상품의 주문 주인 — 자료에서 끌어온다 */
const owner = catalog.orders[0]!.userId;

describe('창구 계약 — 고정 상품', () => {
  it('계약을 실제로 읽었다 — 못 읽으면 아래가 전부 헛돈다', () => {
    expect(fieldsOf('ProductHit').map((f) => f.name)).toContain('discountPercent');
    expect(fieldsOf('ProductInfo').map((f) => f.name), 'extends 를 안 따라갔다').toContain('slug');
    expect(fieldsOf('QuoteInfo').map((f) => f.name), '여러 줄짜리 칸을 못 읽었다').toContain('lines');

    /*
     * **읽은 것으로 실제로 재 본다.** 칸 이름만 세면 타입 글자를 잘못 자른 것을 못 잡는다 —
     * `{ … } | null` 에서 `| null` 을 먼저 안 떼면 마지막 칸이 사라지고, 그러면 멀쩡한 자료가
     * "계약에 없는 칸" 으로 걸린다(실제로 그랬다).
     */
    expect(
      shapeProblems(
        { average: null, total: 0, breakdown: [], sizeFit: [], digest: { pros: [], cons: [], size: ['작다'] } },
        'ReviewInfo',
      ),
      '멀쩡한 값을 어긋났다고 센다 — 타입 글자를 잘못 잘랐다',
    ).toEqual([]);
    expect(catalog.products.length).toBeGreaterThan(20);
    expect(catalog.orders.length).toBeGreaterThan(2);
  });

  it('검색이 돌려주는 것은 전부 ProductHit 이다', async () => {
    const hits = await port.searchProducts({ limit: 8 });
    expect(hits.length).toBeGreaterThan(0);
    expect(hits.flatMap((hit, i) => shapeProblems(hit, 'ProductHit', `검색[${i}]`))).toEqual([]);
  });

  it('고정 상품 **전부**의 상세가 ProductInfo 다 — 한 상품의 칸이 빠져도 잡는다', async () => {
    const problems: string[] = [];
    for (const product of catalog.products) {
      const info = await port.getProduct(product.slug);
      if (info === null) {
        problems.push(`${product.slug}: 자료에 있는데 창구가 못 찾는다`);
        continue;
      }
      problems.push(...shapeProblems(info, 'ProductInfo', product.slug));
    }
    expect(problems).toEqual([]);
  });

  it('리뷰가 있는 상품은 ReviewInfo, 없으면 null', async () => {
    const problems: string[] = [];
    for (const product of catalog.products) {
      const reviews = await port.getReviews(product.slug, 'ko');
      if (reviews !== null) problems.push(...shapeProblems(reviews, 'ReviewInfo', `${product.slug} 리뷰`));
    }
    expect(problems).toEqual([]);
    expect(await port.getReviews('없는-상품', 'ko')).toBeNull();
  });

  it('주문 목록은 OrderHit, 상세는 OrderInfo — 개인정보 칸은 계약에 아예 없다', async () => {
    const list = await port.listMyOrders(owner);
    expect(list.length).toBeGreaterThan(0);
    expect(list.flatMap((hit, i) => shapeProblems(hit, 'OrderHit', `목록[${i}]`))).toEqual([]);

    const problems: string[] = [];
    for (const hit of list) {
      const info = await port.getOrder(owner, hit.orderNo);
      problems.push(...(info === null ? [`${hit.orderNo}: 내 주문인데 못 찾는다`] : shapeProblems(info, 'OrderInfo', hit.orderNo)));
    }
    expect(problems).toEqual([]);
  });

  it('쿠폰은 CouponHit, 찜은 ProductHit', async () => {
    const coupons = await port.listCoupons(owner, 'ko');
    expect(coupons.length).toBeGreaterThan(0);
    expect(coupons.flatMap((c, i) => shapeProblems(c, 'CouponHit', `쿠폰[${i}]`))).toEqual([]);

    const wishlist = await port.listWishlist(owner);
    expect(wishlist.flatMap((w, i) => shapeProblems(w, 'ProductHit', `찜[${i}]`))).toEqual([]);
  });

  it('견적은 QuoteInfo — 여러 줄짜리 줄 칸까지 본다', async () => {
    const first = catalog.products.find((p) => p.options.some((o) => o.stock > 0))!;
    const option = first.options.find((o) => o.stock > 0)!;
    const quote = await port.quote([{ variantId: option.variantId, quantity: 1 }], owner);

    expect(shapeProblems(quote, 'QuoteInfo', '견적')).toEqual([]);
  });
});
