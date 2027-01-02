import { resolve } from 'node:path';
import { config } from 'dotenv';

/** 시드가 쓰는 '지금' — 예약 할인이 생겨 파는 가격이 시각에 달렸다. 한 번 정해 전부 같은 값을 쓴다 */
const seededAt = new Date();

// 모노레포 루트의 .env 를 읽는다 (cwd 는 packages/db)
config({ path: resolve(import.meta.dirname, '../../../.env'), quiet: true });

import { DEFAULT_SHIPPING, searchTextFor, sellingPriceOf } from '@shop/core';
import { prisma } from './client';
import { assertSeedTarget } from './seed-target';
import { seedReviews } from './seed-reviews';
import { seedSupport } from './seed-support';
import { seedPolicies } from './seed-policies';
import { seedCollections } from './seed-collections';

/**
 * 개발용 시드. 여러 번 돌려도 같은 상태가 되도록 전부 upsert 로 쓴다.
 * 시안(design/)에 나오는 상품과 같은 데이터라 화면을 붙일 때 눈으로 대조하기 쉽다.
 */

const CATEGORIES = [
  { slug: 'outer', name: '아우터', children: [
    { slug: 'outer-coat', name: '코트' },
    { slug: 'outer-padding', name: '패딩' },
    { slug: 'outer-jacket', name: '자켓' },
    { slug: 'outer-blouson', name: '블루종' },
  ]},
  { slug: 'knit', name: '니트', children: [
    { slug: 'knit-crewneck', name: '크루넥' },
    { slug: 'knit-cardigan', name: '가디건' },
  ]},
  { slug: 'pants', name: '팬츠', children: [
    { slug: 'pants-wide', name: '와이드' },
    { slug: 'pants-straight', name: '스트레이트' },
  ]},
  { slug: 'shoes', name: '슈즈', children: [] },
  { slug: 'accessory', name: '액세서리', children: [] },
];

/// 가맹점. PLAIN LABEL 은 자사 브랜드라 가맹점에 속하지 않는다(merchantId = null).
///
/// 정산 계좌는 **지어낸 번호**다. 없으면 확정된 정산을 지급할 수 없어서(close-settlement 의 NO_ACCOUNT)
/// 시드만으로는 정산 한 바퀴를 밟을 수 없다.
/// 자사 상품은 가맹점이 건드릴 수 없고 운영진만 다룬다 — authz 의 ownsMerchant 참고.
const MERCHANTS = [
  {
    name: '스튜디오눈', businessName: '주식회사 스튜디오눈',
    businessNumber: '000-00-00001', representative: '[대표자명]',
    contactEmail: 'contact@studionoon.test', contactPhone: '02-0000-0001',
    commissionPercent: 15, brands: ['studio-noon'],
    settlementBank: 'KB', settlementAccount: '00100000000001', settlementHolder: '주식회사 스튜디오눈',
    returnAddress: { recipient: '스튜디오눈 반품담당', phone: '010-0000-0101', postalCode: '04799', address1: '서울 성동구 성수이로 00', address2: '스튜디오눈 물류창고 1층' },
  },
  {
    name: '아뜰리에케이', businessName: '아뜰리에케이',
    businessNumber: '000-00-00002', representative: '[대표자명]',
    contactEmail: 'contact@atelierk.test', contactPhone: '02-0000-0002',
    commissionPercent: 18, brands: ['atelier-k'],
    settlementBank: 'SHINHAN', settlementAccount: '00200000000002', settlementHolder: '아뜰리에케이',
    returnAddress: { recipient: '아뜰리에케이 반품담당', phone: '010-0000-0102', postalCode: '06035', address1: '서울 강남구 가로수길 00', address2: '지하 1층' },
  },
  {
    name: '무어', businessName: '무어컴퍼니',
    businessNumber: '000-00-00003', representative: '[대표자명]',
    contactEmail: 'contact@moor.test', contactPhone: '02-0000-0003',
    commissionPercent: 12, brands: ['moor'],
    settlementBank: 'NH', settlementAccount: '00300000000003', settlementHolder: '무어컴퍼니',
    returnAddress: { recipient: '무어 반품담당', phone: '010-0000-0103', postalCode: '10126', address1: '경기 김포시 고촌읍 아라육로 00', address2: null },
  },
];

/**
 * 정지된 가맹점. **브랜드도 상품도 없다** — 매대에 아무것도 내지 않으므로 다른 화면을 흔들지 않는다.
 *
 * 승인된 가맹점을 검사에서 정지시키면 그 가맹점을 쓰는 다른 명세가 함께 무너진다. 정지된 상태 자체를
 * 봐야 하는 자리(콘솔이 닫히고 까닭을 말하는 화면)를 위해 따로 하나 둔다.
 */
const SUSPENDED_MERCHANT = {
  name: '쉬는가게', businessName: '쉬는가게',
  businessNumber: '000-00-00004', representative: '[대표자명]',
  contactEmail: 'contact@resting.test', contactPhone: '02-0000-0004',
  commissionPercent: 15,
};

/**
 * **검사가 직접 멈춰 보는 가게.** 정지는 화면에서 눌러 봐야 알 수 있는 것이 있다 — 누르는 순간 그 가게 사람들에게
 * 알림이 가고 콘솔이 닫히는지. 쉬는가게는 이미 멈춰 있어서 그 순간을 볼 수 없고, 장사하는 가맹점을 멈추면 그
 * 가맹점을 쓰는 다른 명세가 함께 무너진다. 그래서 **승인된 채로 비워 둔 가게**를 하나 더 둔다.
 *
 * 브랜드도 상품도 없다. 시드를 다시 돌리면 승인 상태로 돌아온다 — 검사가 멈춰 둔 채 끝나도 다음 판이 같은 자리에서
 * 시작한다.
 */
const PAUSABLE_MERCHANT = {
  name: '잠깐가게', businessName: '잠깐가게',
  businessNumber: '000-00-00005', representative: '[대표자명]',
  contactEmail: 'contact@pausable.test', contactPhone: '02-0000-0005',
  commissionPercent: 15,
};

/**
 * **지급액이 음수인 정산**을 만들기 위한 가게.
 *
 * 앞 달에 확정된 매출과 **그 달에 확정 뒤 돌아간 환불**이 같은 금액이면 남는 것은 수수료뿐이고, 그만큼 순액이
 * 음수가 된다 — 가맹점이 우리에게 빚진 상태다. 그 정산은 지급하지 않고 다음 달로 넘긴다(CARRIED).
 *
 * 그 자리를 화면에서 보려면 **앞 달 데이터**가 있어야 하는데, 앞 달의 확정·환불 시각은 창구로 만들 수 없다.
 * 그래서 시드가 심는다. 다른 가맹점과 섞이지 않게 제 가게·제 상품을 쓴다.
 */
const CARRY_MERCHANT = {
  name: '빚진가게', businessName: '빚진가게',
  businessNumber: '000-00-00006', representative: '[대표자명]',
  contactEmail: 'contact@carry.test', contactPhone: '02-0000-0006',
  commissionPercent: 20,
};

const BRANDS = [
  { slug: 'studio-noon', name: 'STUDIO NOON' },
  { slug: 'atelier-k', name: 'ATELIER K' },
  { slug: 'moor', name: 'MOOR' },
  { slug: 'plain-label', name: 'PLAIN LABEL' },
];

interface SeedProduct {
  slug: string;
  name: string;
  description: string;
  brandSlug: string;
  categorySlug: string;
  listPrice: number;
  /** 실제 판매가. null 이면 정가 판매 */
  salePrice: number | null;
  /**
   * 구매 수량 한도 — 한 주문에, 그리고 한 계정이 통틀어. 적지 않으면 한도가 없다.
   *
   * **시연 자료에 하나는 둔다.** 한도가 걸린 상품이 없으면 장바구니·주문서·상세의 그 자리를
   * 아무 길도 지나지 않는다.
   */
  maxPerOrder?: number;
  maxPerUser?: number;

  /**
   * 예약 할인(타임세일)의 창. 적지 않으면 "지금부터 끝없이"(예전처럼 바로 걸린 할인).
   *
   * **시연 자료에 하나는 둔다.** 창이 걸린 상품이 없으면 파생 칸 자가 점검이 그 길을 한 번도
   * 지나지 않는다 — 시드를 돌려도 "예약 할인은 멀쩡하다" 가 아무 뜻이 없다.
   */
  saleStartsAt?: Date;
  saleEndsAt?: Date;
  colors: { value: string; hex: string }[];
  sizes: string[];
  /** 사이즈별 재고. 없는 사이즈는 0(품절)으로 둔다. */
  stock: Record<string, number>;
  /**
   * 평점은 시드하지 않는다.
   *
   * 집계 컬럼(ratingSum·reviewCount·ratingScore)의 진실은 reviews 테이블이고,
   * 리뷰를 쓸 때마다 원본을 다시 세어 갱신한다. 뒷받침하는 행 없이 숫자만
   * 넣어 두면 첫 리뷰가 그 숫자를 덮어써 갑자기 떨어진다.
   *
   * 두 값은 상품 정의에 남겨 두었지만 DB 에 넣지 않는다 — 나중에 실제 리뷰를
   * 시드할 때 목표치로 쓸 수 있다.
   */
  rating: number;
  reviewCount: number;
  soldCount: number;
}

/**
 * 시드 자료를 **세일 규칙이 받는 모양**으로 바꾼다.
 *
 * 자료는 짧게 쓴다 — 창이 없는 상품이 대부분이라 수백 줄에 `null` 을 두 번씩 적을 이유가 없다.
 * 대신 규칙에 넘기는 **이 자리에서 없음을 말한다.** 창은 `SalePricing` 에서 필수라, 안 적고
 * 넘기면 규칙이 "지금부터 끝없이" 로 읽어 **예약 세일을 시드하자마자 할인가로** 만든다.
 */
const salePricingOf = (p: SeedProduct) => ({
  listPrice: p.listPrice,
  salePrice: p.salePrice,
  saleStartsAt: p.saleStartsAt ?? null,
  saleEndsAt: p.saleEndsAt ?? null,
});

/**
 * 홈 히어로 문구. 예전에는 seed-banners 스크립트에만 있었다 —
 * 사진을 올리는 김에 만들던 것이라, 사진이 없는 곳에는 배너도 없었다.
 */
const BANNERS = [
  {
    eyebrow: 'EDITORIAL · 01',
    headline: '겨울을 오래\n입는 방법',
    subcopy:
      '한 벌로 계절을 나는 아우터 12선. 소재와 무게, 그리고 오래 두고 입을 만한 실루엣을 기준으로 골랐습니다.',
    ctaLabel: '기획전 보기',
    href: '/category/outer',
    tone: 'sand',
  },
  {
    eyebrow: 'EDITORIAL · 02',
    headline: '매일 입는 니트',
    subcopy: '보풀이 덜 생기는 조직과 실을 골랐습니다. 세탁 후에도 처음의 두께를 지킵니다.',
    ctaLabel: '니트 보기',
    href: '/category/knit',
    tone: 'olive',
  },
];

/** 사진을 두 장 받는 상품 — 상품 화면의 작은 사진 단추를 검사가 누를 수 있게(e2e shopping) */
const GALLERY_SEED_SLUG = 'wool-varsity-blouson';

const PRODUCTS: SeedProduct[] = [
  {
    slug: 'oversized-wool-coat', name: '오버사이즈 울 블렌드 코트',
    description: '이탈리아산 울을 62% 혼방해 무게감은 덜고 보온성은 유지했습니다. 어깨선을 낮춘 오버핏이라 두꺼운 니트를 이너로 입어도 당기지 않고, 무릎 살짝 위 기장으로 코트 특유의 부담스러움을 덜었습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-coat',
    listPrice: 413_000, salePrice: 289_000,
    colors: [{ value: '오트밀', hex: '#E6DFD3' }, { value: '차콜', hex: '#45423E' }, { value: '블랙', hex: '#181613' }],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: { S: 4, M: 12, L: 0, XL: 7 },
    rating: 4.8, reviewCount: 1204, soldCount: 3120,
  },
  {
    slug: 'short-padding-blouson', name: '숏 패딩 블루종',
    description: '가벼운 구스 충전재에 짧은 기장. 슬랙스에도 무리 없이 어울립니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-padding',
    listPrice: 198_000, salePrice: null,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '아이보리', hex: '#F0EBE2' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 30, M: 52, L: 30 },
    rating: 4.6, reviewCount: 318, soldCount: 640,
  },
  {
    slug: 'lambswool-crewneck', name: '램스울 크루넥 니트',
    description: '램스울 100%. 목둘레를 좁게 잡아 이너로 입기 편합니다.',
    brandSlug: 'atelier-k', categorySlug: 'knit-crewneck',
    listPrice: 129_000, salePrice: null,
    /*
     * **누적 한도만** 걸린 상품 — 한 주문으로 한도에 닿는다(purchase-limit 명세가 산다).
     *
     * 머플러는 1회 2개·1인 3개라 **한 주문으로는 누적 한도에 못 닿는다** — 1회 한도가 먼저
     * 걸려 주문서가 막힌다. 두 한도를 함께 보여 주는 자리는 머플러로 두고, 사 보는 자리는
     * 1회 한도가 없는 이 상품으로 가른다.
     */
    maxPerUser: 2,
    colors: [{ value: '차콜', hex: '#45423E' }, { value: '오트밀', hex: '#E6DFD3' }],
    sizes: ['M', 'L'],
    stock: { M: 4, L: 18 },
    rating: 4.9, reviewCount: 876, soldCount: 2140,
  },
  {
    slug: 'wool-double-jacket', name: '울 더블 브레스티드 자켓',
    description: '허리선을 잡아 준 더블 브레스티드. 안감까지 울로 마감했습니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-jacket',
    listPrice: 246_000, salePrice: null,
    colors: [{ value: '네이비', hex: '#2A3242' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 0, M: 0, L: 0 },
    rating: 4.9, reviewCount: 512, soldCount: 980,
  },
  {
    slug: 'cotton-twill-wide-pants', name: '코튼 트윌 와이드 팬츠',
    description: '두께감 있는 코튼 트윌. 밑단이 접히지 않게 기장을 넉넉히 뒀습니다.',
    brandSlug: 'moor', categorySlug: 'pants-wide',
    listPrice: 89_000, salePrice: 71_000,
    // 지금 열려 있고 사흘 뒤 끝나는 타임세일 — 상세의 남은 시간과 경계 배치가 밟는 자리다
    saleStartsAt: new Date(seededAt.getTime() - 24 * 60 * 60 * 1000),
    saleEndsAt: new Date(seededAt.getTime() + 3 * 24 * 60 * 60 * 1000),
    colors: [{ value: '베이지', hex: '#D9CEC4' }, { value: '블랙', hex: '#181613' }],
    sizes: ['28', '30', '32', '34'],
    stock: { '28': 40, '30': 88, '32': 76, '34': 42 },
    rating: 4.6, reviewCount: 2318, soldCount: 5240,
  },
  {
    slug: 'cable-knit-muffler', name: '케이블 니트 머플러',
    description: '울 혼방 케이블 니트. 한 바퀴 감아도 부하지 않은 두께입니다.',
    brandSlug: 'moor', categorySlug: 'accessory',
    listPrice: 68_000, salePrice: null,
    // 한정 수량 — 상세·장바구니·주문서가 그 말을 하는지 밟는 자리다
    maxPerOrder: 2, maxPerUser: 3,
    colors: [{ value: '오트밀', hex: '#E6DFD3' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['FREE'],
    stock: { FREE: 120 },
    rating: 4.5, reviewCount: 327, soldCount: 810,
  },
  {
    slug: 'heavy-cotton-hoodie', name: '헤비 코튼 후디 · 차콜',
    description: '480g 헤비 코튼. 세탁 후에도 형태가 무너지지 않습니다.',
    brandSlug: 'plain-label', categorySlug: 'knit-crewneck',
    listPrice: 98_000, salePrice: null,
    colors: [{ value: '차콜', hex: '#45423E' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 25, L: 41, XL: 19 },
    rating: 4.7, reviewCount: 1041, soldCount: 2380,
  },
  {
    slug: 'washed-denim-straight', name: '워시드 데님 스트레이트',
    description: '중청 워싱에 스트레이트 실루엣. 신축성 없는 원단입니다.',
    brandSlug: 'plain-label', categorySlug: 'pants-straight',
    listPrice: 112_000, salePrice: null,
    colors: [{ value: '인디고', hex: '#3A4A63' }],
    sizes: ['28', '30', '32'],
    stock: { '28': 22, '30': 35, '32': 28 },
    rating: 4.4, reviewCount: 211, soldCount: 470,
  },

  // ── 아래는 매대를 채우려고 나중에 더한 것들 ──────────────────────
  //
  // 처음 여덟 개는 화면을 만들면서 필요한 모양(할인 · 품절 · 옵션 많음)을
  // 하나씩 담당했다. 그것만으로는 **카테고리마다 한두 개**라 목록·필터·정렬이
  // 실제로 어떻게 보이는지 알 수 없었다. 슈즈와 가디건과 블루종은 아예
  // 비어 있었다.
  //
  // 값과 재고는 실제 있을 법한 폭으로 흩어 둔다. 전부 재고가 넉넉하면
  // 품절 표시도, 재입고 알림도, 마지막 한 장을 두고 벌어지는 일도 볼 수 없다.

  {
    slug: 'cashmere-blend-balmacaan', name: '캐시미어 혼방 발마칸 코트',
    description: '캐시미어를 12% 섞어 표면을 부드럽게 했습니다. 래글런 소매라 어깨가 좁거나 넓어도 선이 어색하지 않고, 앞을 여미지 않고 걸쳐 입어도 형태가 무너지지 않습니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-coat',
    listPrice: 529_000, salePrice: 419_000,
    colors: [{ value: '카멜', hex: '#B08A5E' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 3, M: 9, L: 5 },
    rating: 4.7, reviewCount: 412, soldCount: 980,
  },
  {
    slug: 'single-chesterfield-coat', name: '싱글 체스터필드 코트',
    description: '허리선을 살짝 잡아 정장 위에도 어울립니다. 안감을 등판까지만 넣어 봄가을에도 입을 수 있게 했습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-coat',
    listPrice: 368_000, salePrice: null,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '그레이', hex: '#8C8880' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 11, L: 6, XL: 2 },
    rating: 4.5, reviewCount: 205, soldCount: 470,
  },
  {
    slug: 'hooded-duffle-coat', name: '후드 더플 코트',
    description: '토글 여밈과 후드. 소매 안쪽에 바람막이 립을 넣어 손목으로 들어오는 바람을 줄였습니다.',
    brandSlug: 'moor', categorySlug: 'outer-coat',
    listPrice: 289_000, salePrice: 219_000,
    colors: [{ value: '네이비', hex: '#2C3446' }, { value: '오트밀', hex: '#E6DFD3' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 0, M: 4, L: 0 },
    rating: 4.4, reviewCount: 96, soldCount: 240,
  },

  {
    slug: 'long-goose-down', name: '롱 구스 다운 패딩',
    description: '무릎 아래 기장에 충전재 800필. 목이 높아 머플러 없이도 버틸 수 있고, 옆선 지퍼로 앉을 때 당기지 않습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-padding',
    listPrice: 459_000, salePrice: 329_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '카키', hex: '#5A5A48' }],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: { S: 6, M: 14, L: 9, XL: 0 },
    rating: 4.8, reviewCount: 733, soldCount: 1580,
  },
  {
    slug: 'light-down-vest', name: '라이트 다운 베스트',
    description: '자켓 안에 겹쳐 입기 좋은 두께. 접으면 주머니 하나에 들어갑니다.',
    brandSlug: 'plain-label', categorySlug: 'outer-padding',
    listPrice: 119_000, salePrice: null,
    colors: [{ value: '아이보리', hex: '#F0EBE2' }, { value: '블랙', hex: '#181613' }, { value: '올리브', hex: '#6B6B4E' }],
    sizes: ['M', 'L'],
    stock: { M: 22, L: 18 },
    rating: 4.3, reviewCount: 154, soldCount: 390,
  },

  {
    slug: 'linen-blend-blazer', name: '린넨 혼방 싱글 블레이저',
    description: '린넨을 42% 섞어 늦봄부터 초가을까지 입을 수 있습니다. 안감을 반만 넣어 가볍고, 구김이 남아도 이상해 보이지 않는 원단입니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-jacket',
    listPrice: 268_000, salePrice: 198_000,
    colors: [{ value: '베이지', hex: '#CDBFA7' }, { value: '네이비', hex: '#2C3446' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 8, M: 12, L: 3 },
    rating: 4.6, reviewCount: 288, soldCount: 610,
  },
  {
    slug: 'corduroy-work-jacket', name: '코듀로이 워크 자켓',
    description: '골이 굵은 코듀로이. 앞주머니를 크게 잡아 손을 넣어도 형태가 늘어지지 않습니다.',
    brandSlug: 'moor', categorySlug: 'outer-jacket',
    listPrice: 179_000, salePrice: null,
    colors: [{ value: '브라운', hex: '#6E5844' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 7, L: 10, XL: 4 },
    rating: 4.4, reviewCount: 121, soldCount: 265,
  },

  {
    slug: 'suede-trucker-blouson', name: '스웨이드 트러커 블루종',
    description: '허리에서 딱 떨어지는 기장. 스웨이드라 처음에는 뻣뻣하지만 몇 번 입으면 몸을 따라 접힙니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-blouson',
    listPrice: 349_000, salePrice: 279_000,
    colors: [{ value: '탠', hex: '#A67C52' }, { value: '블랙', hex: '#181613' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 2, M: 5, L: 1 },
    rating: 4.7, reviewCount: 176, soldCount: 320,
  },
  {
    slug: 'nylon-coach-jacket', name: '나일론 코치 자켓',
    description: '가벼운 나일론에 발수 가공. 소나기 정도는 털어 내고 접어서 가방에 넣을 수 있습니다.',
    brandSlug: 'plain-label', categorySlug: 'outer-blouson',
    listPrice: 98_000, salePrice: null,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '아이보리', hex: '#F0EBE2' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 25, L: 30, XL: 12 },
    rating: 4.2, reviewCount: 342, soldCount: 890,
  },
  {
    slug: 'wool-varsity-blouson', name: '울 바시티 블루종',
    description: '몸판은 울, 소매는 가죽. 립 배색을 낮은 채도로 잡아 캐주얼한 형태지만 튀지 않습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-blouson',
    listPrice: 289_000, salePrice: null,
    colors: [{ value: '차콜', hex: '#45423E' }],
    sizes: ['M', 'L'],
    stock: { M: 4, L: 6 },
    rating: 4.5, reviewCount: 88, soldCount: 190,
  },

  {
    slug: 'merino-turtleneck', name: '메리노 터틀넥 니트',
    description: '메리노 울 100%. 목을 두 번 접어 입도록 여유를 두었고, 세탁기 울 코스로 빨 수 있습니다.',
    brandSlug: 'atelier-k', categorySlug: 'knit-crewneck',
    listPrice: 149_000, salePrice: 119_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '오트밀', hex: '#E6DFD3' }, { value: '와인', hex: '#6E3140' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 9, M: 16, L: 11 },
    rating: 4.8, reviewCount: 521, soldCount: 1240,
  },
  {
    slug: 'cotton-cable-crewneck', name: '코튼 케이블 크루넥',
    description: '면 혼방이라 봄가을에 입기 좋습니다. 케이블 폭을 좁게 잡아 두께에 비해 부해 보이지 않습니다.',
    brandSlug: 'plain-label', categorySlug: 'knit-crewneck',
    listPrice: 89_000, salePrice: null,
    colors: [{ value: '아이보리', hex: '#F0EBE2' }, { value: '그레이', hex: '#8C8880' }],
    sizes: ['M', 'L'],
    stock: { M: 20, L: 14 },
    rating: 4.3, reviewCount: 198, soldCount: 520,
  },

  {
    slug: 'wool-knit-cardigan', name: '울 니트 가디건',
    description: '단추를 다 잠그면 니트처럼, 풀면 겉옷처럼 입을 수 있는 두께입니다. 앞단을 두 겹으로 대 늘어짐을 줄였습니다.',
    brandSlug: 'atelier-k', categorySlug: 'knit-cardigan',
    listPrice: 169_000, salePrice: 139_000,
    colors: [{ value: '차콜', hex: '#45423E' }, { value: '오트밀', hex: '#E6DFD3' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 5, M: 13, L: 7 },
    rating: 4.6, reviewCount: 267, soldCount: 590,
  },
  {
    slug: 'alpaca-shawl-cardigan', name: '알파카 숄 가디건',
    description: '알파카를 섞어 결이 깁니다. 숄 카라라 목이 허전하지 않고, 벨트 없이 여며 입어도 형태가 잡힙니다.',
    brandSlug: 'moor', categorySlug: 'knit-cardigan',
    listPrice: 229_000, salePrice: null,
    colors: [{ value: '카멜', hex: '#B08A5E' }, { value: '그레이', hex: '#8C8880' }],
    sizes: ['M', 'L'],
    stock: { M: 3, L: 0 },
    rating: 4.7, reviewCount: 143, soldCount: 280,
  },
  {
    slug: 'fine-gauge-cardigan', name: '파인 게이지 가디건',
    description: '얇게 짠 가디건. 셔츠 위에 겹쳐 입어도 부하지 않아 사무실에서 냉방 대비로 두기 좋습니다.',
    brandSlug: 'plain-label', categorySlug: 'knit-cardigan',
    listPrice: 79_000, salePrice: 59_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '베이지', hex: '#CDBFA7' }, { value: '네이비', hex: '#2C3446' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 18, M: 26, L: 21 },
    rating: 4.4, reviewCount: 389, soldCount: 1020,
  },

  {
    slug: 'wool-wide-slacks', name: '울 와이드 슬랙스',
    description: '허리는 밴딩, 앞은 주름. 밴딩이 겉에서 보이지 않게 안쪽으로만 넣어 정장 느낌을 남겼습니다.',
    brandSlug: 'atelier-k', categorySlug: 'pants-wide',
    listPrice: 139_000, salePrice: null,
    colors: [{ value: '차콜', hex: '#45423E' }, { value: '베이지', hex: '#CDBFA7' }],
    sizes: ['28', '30', '32', '34'],
    stock: { '28': 6, '30': 14, '32': 10, '34': 3 },
    rating: 4.5, reviewCount: 312, soldCount: 780,
  },
  {
    slug: 'linen-wide-pants', name: '린넨 와이드 팬츠',
    description: '여름용 린넨. 비침을 줄이려고 안단을 무릎까지 덧대 속옷 자국이 드러나지 않습니다.',
    brandSlug: 'moor', categorySlug: 'pants-wide',
    listPrice: 109_000, salePrice: 79_000,
    colors: [{ value: '아이보리', hex: '#F0EBE2' }, { value: '올리브', hex: '#6B6B4E' }],
    sizes: ['28', '30', '32'],
    stock: { '28': 0, '30': 8, '32': 5 },
    rating: 4.2, reviewCount: 167, soldCount: 430,
  },

  {
    slug: 'cotton-straight-chino', name: '코튼 스트레이트 치노',
    description: '무릎에서 밑단까지 폭이 일정합니다. 밑단을 한 번 접어 입어도 선이 흐트러지지 않는 두께입니다.',
    brandSlug: 'plain-label', categorySlug: 'pants-straight',
    listPrice: 89_000, salePrice: null,
    colors: [{ value: '베이지', hex: '#CDBFA7' }, { value: '블랙', hex: '#181613' }, { value: '올리브', hex: '#6B6B4E' }],
    sizes: ['28', '30', '32', '34'],
    stock: { '28': 12, '30': 24, '32': 19, '34': 7 },
    rating: 4.4, reviewCount: 455, soldCount: 1310,
  },
  {
    slug: 'raw-denim-straight', name: '로우 데님 스트레이트',
    description: '가공하지 않은 생지. 처음에는 뻣뻣하고 물이 빠지지만, 입는 사람의 주름이 그대로 남습니다.',
    brandSlug: 'moor', categorySlug: 'pants-straight',
    listPrice: 159_000, salePrice: null,
    colors: [{ value: '인디고', hex: '#31445E' }],
    sizes: ['30', '32', '34'],
    stock: { '30': 4, '32': 7, '34': 2 },
    rating: 4.6, reviewCount: 201, soldCount: 380,
  },

  {
    slug: 'leather-derby-shoes', name: '레더 더비 슈즈',
    description: '소가죽에 굿이어 웰트. 밑창을 갈아 오래 신도록 만든 구조라, 처음 몇 번은 뒤꿈치가 배깁니다.',
    brandSlug: 'atelier-k', categorySlug: 'shoes',
    listPrice: 329_000, salePrice: 259_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '브라운', hex: '#6E5844' }],
    sizes: ['250', '260', '270', '280'],
    stock: { '250': 3, '260': 8, '270': 6, '280': 2 },
    rating: 4.7, reviewCount: 234, soldCount: 470,
  },
  {
    slug: 'suede-chelsea-boots', name: '스웨이드 첼시 부츠',
    description: '옆면 고무 밴드. 발등이 높아도 신고 벗기 쉽고, 밑창을 두껍게 잡아 겨울 아스팔트에서 덜 미끄럽습니다.',
    brandSlug: 'studio-noon', categorySlug: 'shoes',
    listPrice: 289_000, salePrice: null,
    colors: [{ value: '탠', hex: '#A67C52' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['250', '260', '270'],
    stock: { '250': 0, '260': 5, '270': 4 },
    rating: 4.5, reviewCount: 158, soldCount: 310,
  },
  {
    slug: 'canvas-low-sneakers', name: '캔버스 로우 스니커즈',
    description: '면 캔버스에 고무 밑창. 세탁기에 넣어도 형태가 크게 무너지지 않게 뒤축을 단단히 잡았습니다.',
    brandSlug: 'plain-label', categorySlug: 'shoes',
    listPrice: 79_000, salePrice: 59_000,
    colors: [{ value: '아이보리', hex: '#F0EBE2' }, { value: '블랙', hex: '#181613' }],
    sizes: ['250', '260', '270', '280'],
    stock: { '250': 15, '260': 28, '270': 22, '280': 9 },
    rating: 4.3, reviewCount: 612, soldCount: 1840,
  },
  {
    slug: 'wool-felt-loafers', name: '울 펠트 로퍼',
    description: '겉은 울 펠트, 안은 양모. 실내에서 신기 좋은 두께라 슬리퍼 대신 두는 분이 많습니다.',
    brandSlug: 'moor', categorySlug: 'shoes',
    listPrice: 119_000, salePrice: null,
    colors: [{ value: '그레이', hex: '#8C8880' }, { value: '네이비', hex: '#2C3446' }],
    sizes: ['250', '260', '270'],
    stock: { '250': 7, '260': 11, '270': 6 },
    rating: 4.1, reviewCount: 87, soldCount: 210,
  },

  {
    slug: 'leather-belt-35mm', name: '레더 벨트 35mm',
    description: '소가죽 한 장을 그대로 재단했습니다. 폭 35mm 라 슬랙스와 데님 어느 쪽에도 어색하지 않습니다.',
    brandSlug: 'atelier-k', categorySlug: 'accessory',
    listPrice: 89_000, salePrice: null,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '브라운', hex: '#6E5844' }],
    sizes: ['85', '90', '95', '100'],
    stock: { '85': 9, '90': 14, '95': 10, '100': 4 },
    rating: 4.6, reviewCount: 176, soldCount: 420,
  },
  {
    slug: 'wool-beanie', name: '울 비니',
    description: '접어 쓰는 길이. 이마에 닿는 면만 면 안감을 대 울이 직접 닿지 않습니다.',
    brandSlug: 'plain-label', categorySlug: 'accessory',
    listPrice: 39_000, salePrice: 29_000,
    colors: [{ value: '차콜', hex: '#45423E' }, { value: '오트밀', hex: '#E6DFD3' }, { value: '와인', hex: '#6E3140' }],
    sizes: ['FREE'],
    stock: { FREE: 46 },
    rating: 4.4, reviewCount: 298, soldCount: 910,
  },
  {
    slug: 'leather-card-wallet', name: '레더 카드 지갑',
    description: '카드 여섯 장과 지폐 몇 장. 두께를 늘리지 않으려고 안주머니를 하나만 두었습니다.',
    brandSlug: 'studio-noon', categorySlug: 'accessory',
    listPrice: 69_000, salePrice: null,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '탠', hex: '#A67C52' }],
    sizes: ['FREE'],
    stock: { FREE: 0 },
    rating: 4.5, reviewCount: 132, soldCount: 350,
  },

  // ── 아우터를 한 쪽보다 많게 ────────────────────────────────────
  //
  // **"더 보기" 를 아무도 못 보고 있었다.** 한 쪽이 24개인데 가장 큰 목록이
  // 13개라, 갓 시드한 DB 에서는 커서 페이지네이션이 화면에 아예 안 나온다.
  // 손으로 눌러 볼 수 없으니 그 자리에 있던 결함(색·사이즈 필터를 안 들고
  // 가던 것)도 여태 안 보였다.
  //
  // 아우터를 26개로 올린다. 한 카테고리만 넘겨도 다음 쪽으로 넘어가는 길이
  // 생기고, 필터를 걸어 둔 채 넘길 때 조건이 따라오는지도 눈으로 볼 수 있다.

  {
    slug: 'melton-single-coat', name: '멜톤 싱글 코트',
    description: '밀도 높은 멜톤 원단이라 바람을 잘 막습니다. 단추를 하나만 둔 싱글 여밈이고, 안주머니를 깊게 내어 지갑이 흔들리지 않습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-coat',
    listPrice: 359_000, salePrice: 269_000,
    colors: [{ value: '카멜', hex: '#B08A5A' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 6, M: 14, L: 9 },
    rating: 4.7, reviewCount: 432, soldCount: 860,
  },
  {
    slug: 'toggle-hood-coat', name: '토글 후드 코트',
    description: '토글 여밈과 넉넉한 후드. 목도리 없이도 목이 시리지 않게 후드 깊이를 키웠습니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-coat',
    listPrice: 298_000, salePrice: null,
    colors: [{ value: '네이비', hex: '#2A3242' }, { value: '오트밀', hex: '#E6DFD3' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 3, L: 0, XL: 11 },
    rating: 4.5, reviewCount: 188, soldCount: 390,
  },
  {
    slug: 'wool-chester-coat', name: '울 체스터 코트',
    description: '어깨를 세우지 않고 자연스럽게 떨어뜨린 체스터필드. 정장 위에도 걸칠 수 있게 품을 조금 더 뒀습니다.',
    brandSlug: 'plain-label', categorySlug: 'outer-coat',
    listPrice: 268_000, salePrice: 214_000,
    colors: [{ value: '블랙', hex: '#181613' }],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: { S: 12, M: 20, L: 15, XL: 4 },
    rating: 4.6, reviewCount: 267, soldCount: 720,
  },
  {
    slug: 'alpaca-blend-robe-coat', name: '알파카 혼방 로브 코트',
    description: '허리끈으로 여미는 로브형. 알파카를 섞어 같은 두께에서 더 가볍습니다.',
    brandSlug: 'moor', categorySlug: 'outer-coat',
    listPrice: 432_000, salePrice: null,
    colors: [{ value: '베이지', hex: '#D8C9B4' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['S', 'M'],
    stock: { S: 2, M: 5 },
    rating: 4.8, reviewCount: 96, soldCount: 210,
  },
  {
    slug: 'goose-down-long-padding', name: '구스 다운 롱 패딩',
    description: '충전재 90% 구스 다운. 무릎 아래 기장이고, 허리 안쪽에 조임끈을 넣어 바람이 타고 올라오지 않습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-padding',
    listPrice: 489_000, salePrice: 391_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '카키', hex: '#5A5C4A' }],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: { S: 8, M: 0, L: 6, XL: 13 },
    rating: 4.9, reviewCount: 1043, soldCount: 2480,
  },
  {
    slug: 'lightweight-down-vest', name: '경량 다운 베스트',
    description: '니트 위에 겹쳐 입기 좋은 두께. 접으면 주머니 하나에 들어갑니다.',
    brandSlug: 'moor', categorySlug: 'outer-padding',
    listPrice: 129_000, salePrice: 96_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '아이보리', hex: '#F0EBE2' }, { value: '카키', hex: '#5A5C4A' }],
    sizes: ['M', 'L'],
    stock: { M: 24, L: 18 },
    rating: 4.3, reviewCount: 512, soldCount: 1180,
  },
  {
    slug: 'quilted-liner-jacket', name: '퀼팅 라이너 재킷',
    description: '얇은 누빔이라 코트 안에 겹쳐 입어도 당기지 않습니다. 단독으로도 입을 수 있게 목선을 정리했습니다.',
    brandSlug: 'plain-label', categorySlug: 'outer-padding',
    listPrice: 168_000, salePrice: null,
    colors: [{ value: '차콜', hex: '#45423E' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 0, M: 0, L: 1 },
    rating: 4.4, reviewCount: 133, soldCount: 300,
  },
  {
    slug: 'tweed-collarless-jacket', name: '트위드 노카라 재킷',
    description: '깃을 없애 목이 짧아 보이지 않습니다. 안감을 넣지 않아 봄가을에도 입을 수 있습니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-jacket',
    listPrice: 224_000, salePrice: 179_000,
    colors: [{ value: '아이보리', hex: '#F0EBE2' }, { value: '네이비', hex: '#2A3242' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 9, M: 16, L: 0 },
    rating: 4.7, reviewCount: 204, soldCount: 480,
  },
  {
    slug: 'suede-trucker-jacket', name: '스웨이드 트러커 재킷',
    description: '양가죽 스웨이드. 길이를 허리에 맞춰 상의가 들리지 않습니다.',
    brandSlug: 'moor', categorySlug: 'outer-jacket',
    listPrice: 398_000, salePrice: null,
    colors: [{ value: '카멜', hex: '#B08A5A' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 4, L: 7, XL: 2 },
    rating: 4.6, reviewCount: 87, soldCount: 190,
  },
  {
    slug: 'cotton-field-jacket', name: '코튼 필드 재킷',
    description: '주머니 넷을 겉으로 낸 필드형. 워싱을 한 번 거쳐 처음부터 뻣뻣하지 않습니다.',
    brandSlug: 'plain-label', categorySlug: 'outer-jacket',
    listPrice: 156_000, salePrice: 124_000,
    colors: [{ value: '카키', hex: '#5A5C4A' }, { value: '베이지', hex: '#D8C9B4' }],
    sizes: ['S', 'M', 'L', 'XL'],
    stock: { S: 14, M: 22, L: 19, XL: 6 },
    rating: 4.2, reviewCount: 341, soldCount: 900,
  },
  {
    slug: 'leather-sleeve-blouson', name: '레더 슬리브 블루종',
    description: '몸판은 울, 소매는 가죽. 밑단과 소매 끝을 립으로 마감해 바람이 들어오지 않습니다.',
    brandSlug: 'studio-noon', categorySlug: 'outer-blouson',
    listPrice: 312_000, salePrice: null,
    colors: [{ value: '네이비', hex: '#2A3242' }, { value: '블랙', hex: '#181613' }],
    sizes: ['M', 'L'],
    stock: { M: 5, L: 3 },
    rating: 4.5, reviewCount: 112, soldCount: 260,
  },
  {
    slug: 'nylon-coach-blouson', name: '나일론 코치 블루종',
    description: '비를 어느 정도 막아 주는 나일론. 스냅 단추라 장갑을 낀 채로도 여밉니다.',
    brandSlug: 'moor', categorySlug: 'outer-blouson',
    listPrice: 118_000, salePrice: 89_000,
    colors: [{ value: '블랙', hex: '#181613' }, { value: '아이보리', hex: '#F0EBE2' }],
    sizes: ['S', 'M', 'L'],
    stock: { S: 20, M: 31, L: 26 },
    rating: 4.1, reviewCount: 428, soldCount: 1320,
  },
  {
    slug: 'corduroy-blouson', name: '코듀로이 블루종',
    description: '골이 가는 코듀로이. 안감을 기모로 대 한겨울에도 이너 하나면 됩니다.',
    brandSlug: 'atelier-k', categorySlug: 'outer-blouson',
    listPrice: 186_000, salePrice: null,
    colors: [{ value: '베이지', hex: '#D8C9B4' }, { value: '차콜', hex: '#45423E' }],
    sizes: ['M', 'L', 'XL'],
    stock: { M: 11, L: 8, XL: 0 },
    rating: 4.4, reviewCount: 156, soldCount: 370,
  },
];

/**
 * 지급액이 음수인 **두 달 전** 정산 하나를 확정된 채로 심는다.
 *
 * 매출(확정)에서 수수료와 그 달 환불을 빼면 남는 것이 없고 수수료만큼 모자란다 — 가맹점이 우리에게 빚진 달이다.
 * 그런 정산은 지급하지 않고 다음 달로 넘긴다(CARRIED).
 *
 * **왜 두 달 전인가.** 음수는 확정되는 순간이 아니라 **다음 달을 확정할 때** 넘어간다(close-settlement 의
 * carryWhere). 앞 달에 심으면 그것을 넘길 다음 달이 아직 안 끝나 확정할 수 없다. 두 달 전에 두면 앞 달을
 * 확정하는 그 자리에서 이월이 일어난다.
 *
 * **주문은 심지 않는다.** 넘길지 말지는 확정된 정산 행만 보고 정한다(확정된 행은 다시 계산하지 않는다).
 * 주문까지 만들면 그 주인이 있어야 하는데 계정 시드는 이 시드보다 **뒤에** 돌아서, 새 DB 에서는 손님이 없어
 * 통째로 건너뛰었다 — 문지기에서 그렇게 한 판이 조용히 지나갔다.
 *
 * 시각은 돌릴 때마다 그때의 두 달 전으로 잡는다 — 달이 바뀌어도 같은 자리에 있어야 한다.
 */
async function seedCarryOverSettlement(): Promise<void> {
  const merchant = await prisma.merchant.upsert({
    where: { businessNumber: CARRY_MERCHANT.businessNumber },
    update: { status: 'APPROVED' },
    create: { ...CARRY_MERCHANT, status: 'APPROVED', approvedAt: new Date('2026-01-15T00:00:00Z') },
  });

  /** 두 달 전의 정산 기간 — KST 로 자른다(close-settlement 의 settlementPeriod 와 같은 경계다) */
  const kstNow = new Date(Date.now() + 9 * 60 * 60 * 1000);
  const periodStart = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth() - 2, 1) - 9 * 60 * 60 * 1000);
  const periodEnd = new Date(Date.UTC(kstNow.getUTCFullYear(), kstNow.getUTCMonth() - 1, 1) - 9 * 60 * 60 * 1000);

  await prisma.settlement.upsert({
    where: {
      merchantId_periodStart_periodEnd: { merchantId: merchant.id, periodStart, periodEnd },
    },
    // 이미 넘어갔으면(CARRIED) 되돌린다 — 시드를 다시 돌리면 검사도 같은 자리에서 다시 시작해야 한다
    update: { status: 'CONFIRMED', carriedIntoId: null, netAmount: -10_000 },
    create: {
      merchantId: merchant.id,
      periodStart, periodEnd,
      grossAmount: 50_000,
      commissionAmount: 10_000,
      commissionPercent: CARRY_MERCHANT.commissionPercent,
      refundAmount: 50_000,
      carriedAmount: 0,
      // 매출 − 수수료 − 환불. 남는 것은 수수료뿐이라 음수다
      netAmount: -10_000,
      status: 'CONFIRMED',
    },
  });
  console.log(`  이월 검사용 정산 한 건(확정·음수) — ${CARRY_MERCHANT.name}`);
}

async function main(): Promise<void> {
  // 어디에 쓰는지 먼저 밝힌다. 원격이면 승인이 없을 때 여기서 멈춘다.
  assertSeedTarget('시드');
  console.log('시드 시작');

  // ── 카테고리 (부모 먼저, 자식 나중)
  for (const [i, c] of CATEGORIES.entries()) {
    const parent = await prisma.category.upsert({
      where: { slug: c.slug },
      update: { name: c.name, sortOrder: i },
      create: { slug: c.slug, name: c.name, sortOrder: i },
    });
    for (const [j, child] of c.children.entries()) {
      await prisma.category.upsert({
        where: { slug: child.slug },
        update: { name: child.name, parentId: parent.id, sortOrder: j },
        create: { slug: child.slug, name: child.name, parentId: parent.id, sortOrder: j },
      });
    }
  }
  console.log(`  카테고리 ${CATEGORIES.length}개 (하위 포함)`);

  // ── 브랜드
  for (const b of BRANDS) {
    await prisma.brand.upsert({
      where: { slug: b.slug }, update: { name: b.name }, create: b,
    });
  }
  console.log(`  브랜드 ${BRANDS.length}개`);
  // ── 가맹점 + 브랜드 연결
  for (const m of MERCHANTS) {
    const { brands, returnAddress, ...data } = m;
    const merchant = await prisma.merchant.upsert({
      where: { businessNumber: m.businessNumber },
      update: { status: 'APPROVED', approvedAt: new Date('2026-01-15T00:00:00Z') },
      create: { ...data, status: 'APPROVED', approvedAt: new Date('2026-01-15T00:00:00Z') },
    });
    await prisma.brand.updateMany({
      where: { slug: { in: brands } },
      data: { merchantId: merchant.id },
    });
    /*
     * 계좌는 **비어 있을 때만** 채운다. 이미 적힌 것을 덮으면 화면에서 고친 계좌를 시드가 되돌린다 —
     * 반품지와 같은 판단이다. 없으면 확정된 정산을 지급할 수 없다.
     */
    await prisma.merchant.updateMany({
      where: { id: merchant.id, settlementAccount: null },
      data: {
        settlementBank: data.settlementBank,
        settlementAccount: data.settlementAccount,
        settlementHolder: data.settlementHolder,
      },
    });
    // 반품지가 없으면 이 가맹점 상품의 반품을 승인할 수 없다. 이미 있으면 두어 둔다 — 화면에서 고친 값을 시드가 덮지 않게
    await prisma.returnAddress.upsert({
      where: { merchantId: merchant.id },
      update: {},
      create: { merchantId: merchant.id, ...returnAddress },
    });
  }
  /*
   * 정지된 가맹점 — 상태는 **늘 되돌린다.** 검사가 화면에서 푸는 일은 없지만, 운영 화면에서 눌러 본 뒤
   * 시드를 다시 돌리면 정지 화면을 보는 명세가 조용히 통과해 버린다.
   */
  const SUSPENDED_REASON = '정산 계좌 명의가 사업자와 달라 확인이 필요합니다. 서류를 보내 주시면 다시 열어 드립니다.';
  await prisma.merchant.upsert({
    where: { businessNumber: SUSPENDED_MERCHANT.businessNumber },
    update: { status: 'SUSPENDED', suspendedReason: SUSPENDED_REASON },
    create: {
      ...SUSPENDED_MERCHANT, status: 'SUSPENDED', suspendedReason: SUSPENDED_REASON,
      approvedAt: new Date('2026-01-15T00:00:00Z'),
    },
  });

  // 검사가 멈춰 보는 가게 — 늘 승인된 채로 시작한다(사유도 지운다)
  await prisma.merchant.upsert({
    where: { businessNumber: PAUSABLE_MERCHANT.businessNumber },
    update: { status: 'APPROVED', suspendedReason: null },
    create: { ...PAUSABLE_MERCHANT, status: 'APPROVED', approvedAt: new Date('2026-01-15T00:00:00Z') },
  });

  await seedCarryOverSettlement();

  // 자사 상품(PLAIN LABEL)을 받는 플랫폼 반품지
  await prisma.returnAddress.upsert({
    where: { id: 'platform' },
    update: {},
    create: { id: 'platform', recipient: 'PLAIN 반품센터', phone: '010-0000-0100', postalCode: '10881', address1: '경기 파주시 회동길 00', address2: 'PLAIN 물류센터 2층' },
  });
  console.log(`  가맹점 ${MERCHANTS.length}개 + 검사용 2개(정지된 가게·멈춰 볼 가게) (PLAIN LABEL 은 자사 브랜드)`);


  // ── 상품 · 옵션 · 변형
  let variantCount = 0;
  for (const p of PRODUCTS) {
    const brand = await prisma.brand.findUniqueOrThrow({ where: { slug: p.brandSlug } });
    const category = await prisma.category.findUniqueOrThrow({ where: { slug: p.categorySlug } });

    const totalStock = Object.values(p.stock).reduce((a, b) => a + b, 0);
    const product = await prisma.product.upsert({
      where: { slug: p.slug },
      update: {
        name: p.name, description: p.description, listPrice: p.listPrice,
        // 검색이 보는 칸. 어드민 쓰기 경로와 같은 규칙을 쓴다 — 여기서
        // 빠뜨렸더니 갓 시드한 DB 에서 검색이 아무것도 못 찾았다.
        searchText: searchTextFor({ name: p.name, brandName: brand.name }),
        salePrice: p.salePrice, sellingPrice: sellingPriceOf(salePricingOf(p), seededAt),
        saleStartsAt: p.saleStartsAt ?? null, saleEndsAt: p.saleEndsAt ?? null,
        maxPerOrder: p.maxPerOrder ?? null, maxPerUser: p.maxPerUser ?? null,
        brandId: brand.id, categoryId: category.id,
        status: totalStock === 0 ? 'SOLD_OUT' : 'ACTIVE',
        // 평점 집계는 여기서 건드리지 않는다. reviews 테이블이 진실이고
        // seedReviews 가 원본을 세어 채운다. 여기서 0 으로 되돌리면
        // 시드를 두 번 돌렸을 때 이미 쌓인 리뷰의 집계가 사라진다.
        soldCount: p.soldCount,
        publishedAt: new Date('2026-07-01T00:00:00Z'),
      },
      create: {
        slug: p.slug, name: p.name, description: p.description,
        searchText: searchTextFor({ name: p.name, brandName: brand.name }),
        listPrice: p.listPrice, salePrice: p.salePrice,
        // 파는 가격은 파생값이지만 컬럼이다. 여기서 빠뜨리면 기본값 0 이
        // 되고, 가격 범위 필터와 가격순 정렬에서 상품이 통째로 사라진다.
        sellingPrice: sellingPriceOf(salePricingOf(p), seededAt),
        saleStartsAt: p.saleStartsAt ?? null, saleEndsAt: p.saleEndsAt ?? null,
        maxPerOrder: p.maxPerOrder ?? null, maxPerUser: p.maxPerUser ?? null,
        brandId: brand.id, categoryId: category.id,
        status: totalStock === 0 ? 'SOLD_OUT' : 'ACTIVE',
        // 평점은 0 에서 시작한다. 뒷받침하는 Review 행 없이 숫자만 넣으면
        // 첫 리뷰가 그 숫자를 덮어써 "리뷰 2,318개" 가 갑자기 1개가 된다.
        ratingSum: 0, reviewCount: 0,
        soldCount: p.soldCount,
        publishedAt: new Date('2026-07-01T00:00:00Z'),
      },
    });

    /*
     * **자리표시 사진 한 장.** 사진이 아예 없으면 카드에 <img> 가 안
     * 그려지고, 그러면 "받아 오는 사진이 자리보다 크지 않은가" 같은 검사가
     * 볼 것이 없어 CI 에서 아무 일도 하지 않는다 — 상품 격자는 이 매대에서
     * 사진이 가장 많이 쓰이는 자리인데 그랬다.
     *
     * 진짜 사진은 seed:photos 가 나중에 올리고, 올리면서 이 자리표시를 치운다.
     *
     * **사진이 이미 있으면 넣지 않는다.** 둘이 나란히 있으면 순서가 같아(0) 한 장만 집는
     * 카드가 회색 네모를 집는다. 진짜 사진을 올린 뒤 시드를 다시 돌리면 지운 자리표시가
     * 되살아나서 운영에서 그렇게 났다.
     */
    const imageCount = await prisma.productImage.count({ where: { productId: product.id } });
    if (imageCount === 0) await prisma.productImage.upsert({
      where: { id: `seedimg${product.id}` },
      update: {},
      create: {
        id: `seedimg${product.id}`,
        productId: product.id,
        url: '/seed/product.png',
        /*
         * 카드는 `imageUrl && imageAlt` 일 때만 사진을 그린다 — 빈 글자를
         * 넣었더니 사진이 있는데도 자리표시 색만 나왔다. 진짜 사진이
         * 받는 것과 같은 말을 적는다.
         */
        alt: `${brand.name} ${p.name}`,
        sortOrder: 0,
      },
    });
    /*
     * **한 상품에는 두 장.** 상품 화면은 사진이 두 장 이상일 때만 작은 사진 단추를 그린다. 모두 한 장이면
     * 그 단추를 누르는 검사(e2e shopping — 작은 사진을 누르면 큰 사진이 바뀐다)가 CI 에서 볼 것이 없다.
     * 위와 같이 사진이 없던 상품에만 넣는다 — 진짜 사진을 올린 상품은 건드리지 않는다.
     */
    if (imageCount === 0 && p.slug === GALLERY_SEED_SLUG) await prisma.productImage.upsert({
      where: { id: `seedimg2${product.id}` },
      update: {},
      create: {
        id: `seedimg2${product.id}`,
        productId: product.id,
        url: '/seed/product-detail.png',
        alt: `${brand.name} ${p.name} 상세`,
        sortOrder: 1,
      },
    });

    const colorGroup = await prisma.productOptionGroup.upsert({
      where: { productId_name: { productId: product.id, name: '색상' } },
      update: { sortOrder: 0 },
      create: { productId: product.id, name: '색상', sortOrder: 0 },
    });
    const sizeGroup = await prisma.productOptionGroup.upsert({
      where: { productId_name: { productId: product.id, name: '사이즈' } },
      update: { sortOrder: 1 },
      create: { productId: product.id, name: '사이즈', sortOrder: 1 },
    });

    for (const [i, c] of p.colors.entries()) {
      await prisma.productOptionValue.upsert({
        where: { groupId_value: { groupId: colorGroup.id, value: c.value } },
        update: { swatchHex: c.hex, sortOrder: i },
        create: { groupId: colorGroup.id, value: c.value, swatchHex: c.hex, sortOrder: i },
      });
    }
    for (const [i, s] of p.sizes.entries()) {
      await prisma.productOptionValue.upsert({
        where: { groupId_value: { groupId: sizeGroup.id, value: s } },
        update: { sortOrder: i },
        create: { groupId: sizeGroup.id, value: s, sortOrder: i },
      });
    }

    // 색상 × 사이즈 전 조합을 SKU로 만든다
    for (const color of p.colors) {
      const colorValue = await prisma.productOptionValue.findUniqueOrThrow({
        where: { groupId_value: { groupId: colorGroup.id, value: color.value } },
      });
      for (const size of p.sizes) {
        const sizeValue = await prisma.productOptionValue.findUniqueOrThrow({
          where: { groupId_value: { groupId: sizeGroup.id, value: size } },
        });
        const sku = `${p.slug}-${color.value}-${size}`.toUpperCase().replace(/\s+/g, '');
        await prisma.productVariant.upsert({
          where: { sku },
          update: {
            label: `${color.value} / ${size}`,
            stock: p.stock[size] ?? 0,
            isActive: true,
            optionValues: { set: [{ id: colorValue.id }, { id: sizeValue.id }] },
          },
          create: {
            sku, productId: product.id,
            label: `${color.value} / ${size}`,
            stock: p.stock[size] ?? 0,
            optionValues: { connect: [{ id: colorValue.id }, { id: sizeValue.id }] },
          },
        });
        variantCount += 1;
      }
    }
  }
  console.log(`  상품 ${PRODUCTS.length}개 · 변형 ${variantCount}개`);

  /*
   * 배송비 정책. **한 줄짜리 표라 upsert 로 심고, 있으면 건드리지 않는다** —
   * 운영이 화면에서 바꿔 둔 값을 시드가 되돌리면 안 된다. 배너가 같은 이유로
   * update 를 비워 두고 있다.
   *
   * 줄이 없어도 가게는 돌아간다(코드의 바닥값). 그래도 심는 이유는 **운영
   * 화면이 처음부터 값을 보여 주게** 하기 위해서다 — 빈 칸으로 시작하면
   * 지금 얼마를 받고 있는지 화면에서 알 수 없다.
   */
  await prisma.shippingPolicy.upsert({
    where: { id: 'default' },
    update: {},
    create: {
      id: 'default',
      baseFee: DEFAULT_SHIPPING.baseFee,
      freeThreshold: DEFAULT_SHIPPING.freeThreshold,
      remoteSurcharge: DEFAULT_SHIPPING.remoteSurcharge,
    },
  });

  /*
   * ── 쿠폰
   *
   * **창은 시드를 돌리는 날에서 센다.** 못 박은 날짜를 적어 두었더니 해가 바뀌면서 조용히
   * 만료됐다 — 쿠폰 e2e 둘이 "사용할 수 없는 쿠폰" 으로 졌고, 코드는 멀쩡했다(1월 2일에 겪었다).
   * 받기 화면에 보이라고 공개해 둔 쪽도 창이 지나 **안 보이고 있었다**: 그 화면은 늘 비어 있었고
   * 아무도 고장이라고 말해 주지 않았다.
   *
   * **다시 돌리면 낫는다** — `update` 에도 창을 적는다. 안 적으면 이미 시드된 기계에서는 만료된
   * 줄이 그대로 남아, 새 DB 로 도는 문지기만 초록이고 사람 기계는 빨갛다.
   */
  // 상품 세일 창과 같은 자를 쓴다(`seededAt`) — 한 판의 시드가 같은 "지금" 을 본다
  const YEAR = 365 * 24 * 60 * 60 * 1000;
  const couponWindow = {
    startsAt: new Date(seededAt.getTime() - YEAR),
    endsAt: new Date(seededAt.getTime() + YEAR),
  };

  await prisma.coupon.upsert({
    where: { code: 'WELCOME10000' },
    update: couponWindow,
    create: {
      code: 'WELCOME10000', name: '신규회원 10,000원 할인', kind: 'AMOUNT',
      value: 10_000, minimumOrder: 30_000,
      ...couponWindow,
    },
  });
  await prisma.coupon.upsert({
    where: { code: 'AUTUMN20' },
    // 쿠폰 받기 화면에 보이게 공개한다 — 코드를 몰라도 받는 길이 비어 있으면 화면이 늘 비어 보인다
    update: { downloadable: true, ...couponWindow },
    create: {
      downloadable: true,
      code: 'AUTUMN20', name: '시즌 아우터 20% (최대 3만원)', kind: 'PERCENT',
      percent: 20, maxDiscount: 30_000, minimumOrder: 50_000,
      ...couponWindow,
    },
  });
  console.log('  쿠폰 2개');

  // 계정은 @shop/auth 의 시드가 만든다. 비밀번호 해시를 여기서 흉내 내지 않고
  // 실제 가입 API 를 호출하기 위해서다. pnpm db:seed 가 두 단계를 이어서 돌린다.

  await seedBanners();

  await seedCollections();

  await seedSupport();
  await seedPolicies();

  await seedReviews();

  await assertDerivedColumns();

  console.log('시드 완료');
}

/**
 * 파생 칸이 원본과 맞는지 본다.
 *
 * **두 번 당한 자리다.** searchText 가 시드에서 빠져 갓 시드한 DB 에서
 * 검색이 아무것도 못 찾았고, 그것을 고친 뒤에도 sellingPrice 가 같은
 * 방식으로 빠져 서른넷 중 스물여섯이 가격 필터에서 사라졌다. 둘 다
 * 시드가 성공했다고 말하는 채로 잘못돼 있었다.
 *
 * 목록을 손으로 적지 않는다. **행을 직접 세어** 원본과 다른 것이 하나라도
 * 있으면 시드를 실패로 끝낸다. 다음에 파생 칸이 하나 더 늘면 그때 여기에
 * 한 줄을 더하는 것으로 같은 보호를 받는다.
 */
/**
 * 홈 히어로.
 *
 * **여기 없으면 갓 시드한 매대의 첫 화면이 비어 있다.** 배너는 지금까지
 * 따로 도는 스크립트(seed:banners)에만 있었는데, 그건 사진을 올리는 김에
 * 만들던 것이라 CI 와 새로 받은 사람에게는 히어로가 아예 없었다 — 홈에서
 * 가장 큰 자리이고, 캐러셀 조작 장치를 확인하는 검사도 그래서 매번
 * 건너뛰었다.
 *
 * 사진은 자리표시를 건다. 진짜 사진은 seed:banners 가 나중에 덮는다.
 */
async function seedBanners(): Promise<void> {
  const already = await prisma.banner.count();
  if (already > 0) {
    console.log(`  배너 ${already}개 (이미 있어 두었습니다)`);
    return;
  }

  for (const [i, banner] of BANNERS.entries()) {
    await prisma.banner.create({
      data: { ...banner, sortOrder: i, imageUrl: '/seed/banner.png', imageAlt: '' },
    });
  }
  console.log(`  배너 ${BANNERS.length}개`);
}

async function assertDerivedColumns(): Promise<void> {
  const rows = await prisma.product.findMany({
    select: {
      slug: true, name: true, listPrice: true, salePrice: true,
      // 창도 읽는다 — 안 읽으면 `sellingPriceOf` 가 "창 없음" 으로 보고 예약 할인을 못 본다
      saleStartsAt: true, saleEndsAt: true,
      sellingPrice: true, searchText: true,
      brand: { select: { name: true } },
    },
  });

  const broken = rows.filter(
    (r) =>
      r.sellingPrice !== sellingPriceOf(r, seededAt) ||
      r.searchText !== searchTextFor({ name: r.name, brandName: r.brand.name }),
  );

  if (broken.length > 0) {
    for (const r of broken) {
      console.error(
        `  ${r.slug}  파는가격 ${r.sellingPrice} (${sellingPriceOf(r, seededAt)} 여야 함)` +
          `  검색칸 "${r.searchText}"`,
      );
    }
    throw new Error(
      `파생 칸이 원본과 어긋난 상품 ${broken.length}개. ` +
        '가격이나 이름을 쓰는 경로가 파생 칸을 함께 쓰지 않은 것이다.',
    );
  }

  console.log(`  파생 칸 확인 — 상품 ${rows.length}개 모두 원본과 맞음`);
}

main()
  .catch((e: unknown) => {
    console.error('시드 실패:', e);
    process.exitCode = 1;
  })
  .finally(() => prisma.$disconnect());
