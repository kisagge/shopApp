import type React from 'react';
import { render, screen } from '@testing-library/react';
import { won } from '@shop/core';
import { describe, it, expect } from 'vitest';
import { ProductCard } from '../src/components/product-card';
import { expectNoA11yViolations } from './a11y';

const base = {
  href: '/product/oversized-wool-coat',
  brand: 'STUDIO NOON',
  name: '오버사이즈 울 블렌드 코트',
  price: won(289_000),
};

describe('ProductCard', () => {
  it('상품명이 제목 요소로 렌더된다 — 목록 훑기가 가능해야 한다', () => {
    render(<ProductCard {...base} />);
    expect(screen.getByRole('heading', { name: base.name })).toBeInTheDocument();
  });

  it('카드 전체가 상세로 가는 링크다', () => {
    render(<ProductCard {...base} />);
    expect(screen.getByRole('link')).toHaveAttribute('href', base.href);
  });

  it('할인 정보를 스크린리더에 한 번만 전달한다 — 뱃지와 가격이 겹쳐 읽히면 안 된다', () => {
    render(<ProductCard {...base} listPrice={won(413_000)} discountPercent={30} />);
    expect(screen.getAllByText('할인')).toHaveLength(1);
    expect(screen.getByText('정가')).toBeInTheDocument();
  });

  it('품절이면 색이 아니라 텍스트로 알리고, NEW 뱃지는 띄우지 않는다', () => {
    render(<ProductCard {...base} soldOut isNew />);
    expect(screen.getByText('품절')).toBeInTheDocument();
    // 살 수 없는 상품에 NEW를 남겨두면 오해를 부른다
    expect(screen.queryByText('NEW')).not.toBeInTheDocument();
  });

  it('품절이어도 상세로는 갈 수 있다 — 재입고 알림을 신청해야 한다', () => {
    render(<ProductCard {...base} soldOut />);
    expect(screen.getByRole('link')).toHaveAttribute('href', base.href);
  });

  it('이미지가 있으면 의미 있는 alt를 단다', () => {
    render(<ProductCard {...base} image={{ src: '/a.jpg', alt: `${base.name} 착용 컷` }} />);
    expect(screen.getByRole('img', { name: `${base.name} 착용 컷` })).toBeInTheDocument();
  });

  it('플레이스홀더는 장식이라 보조기기에 노출하지 않는다', () => {
    render(<ProductCard {...base} />);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('리뷰 수를 천단위로 끊어 표시한다', () => {
    render(<ProductCard {...base} rating={4.8} reviewCount={1204} />);
    expect(screen.getByText('리뷰 1,204개')).toBeInTheDocument();
    expect(screen.getByText('4.8')).toBeInTheDocument();
  });

  it('locale 을 넘기면 그 말로 그린다 — 이 패키지는 요청을 모른다', () => {
    // linkComponent 와 같은 결이다. 쓰는 쪽이 알려 준다.
    render(<ProductCard {...base} locale="en" soldOut rating={4.8} reviewCount={1} />);
    expect(screen.getByText('Sold out')).toBeInTheDocument();
    // 영어는 개수에 따라 모양이 바뀐다
    expect(screen.getByText('1 review')).toBeInTheDocument();
  });

  it('기본은 평범한 a 태그다 — packages/ui 는 라우터를 모른다', () => {
    render(<ProductCard {...base} />);
    expect(screen.getByRole('link').tagName).toBe('A');
  });

  it('linkComponent 를 넘기면 그것으로 렌더한다', () => {
    const Spy = ({ href, className, children }: { href: string; className?: string; children: React.ReactNode }) => (
      <a href={href} className={className} data-router="next">
        {children}
      </a>
    );
    render(<ProductCard {...base} linkComponent={Spy} />);
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('data-router', 'next');
    expect(link).toHaveAttribute('href', base.href);
  });

  it('접근성 위반이 없다', async () => {
    const { container } = render(
      <ProductCard {...base} listPrice={won(413_000)} discountPercent={30} rating={4.8} reviewCount={1204} />,
    );
    await expectNoA11yViolations(container);
  });

  it('품절 상태에서도 접근성 위반이 없다', async () => {
    const { container } = render(<ProductCard {...base} soldOut />);
    await expectNoA11yViolations(container);
  });

  /**
   * 자리표시 그림은 카드가 만들지 않고 **받아서 넘긴다.**
   *
   * 이 패키지는 next 를 모르므로 blur 를 직접 쓸 수 없다 — sizes·priority 와
   * 같은 결이다. 넘기는 것을 빠뜨리면 아무 오류 없이 그냥 안 깔리므로,
   * 넘어가는지를 여기서 본다.
   */
  it('자리표시 그림을 이미지 컴포넌트에 그대로 넘긴다', () => {
    const seen: Record<string, unknown>[] = [];
    const Spy = (props: Record<string, unknown>) => {
      seen.push(props);
      return null;
    };

    render(
      <ProductCard
        {...base}
        image={{ src: '/a.jpg', alt: '코트', blurDataUrl: 'data:image/webp;base64,AAAA' }}
        imageComponent={Spy as never}
      />,
    );

    expect(seen[0]?.['blurDataUrl']).toBe('data:image/webp;base64,AAAA');
  });

  it('자리표시가 없으면 속성 자체를 넘기지 않는다', () => {
    const seen: Record<string, unknown>[] = [];
    const Spy = (props: Record<string, unknown>) => {
      seen.push(props);
      return null;
    };

    render(
      <ProductCard {...base} image={{ src: '/a.jpg', alt: '코트' }} imageComponent={Spy as never} />,
    );

    // undefined 를 넘기면 exactOptionalPropertyTypes 아래에서 값이 있는 것과
    // 구분되지 않는다. 아예 빼는 편이 정확하다.
    expect(seen[0]).not.toHaveProperty('blurDataUrl');
  });
});

/**
 * **기간 한정은 카드의 다른 곳에서 전해지지 않는 말이다.**
 *
 * 할인율 뱃지는 `aria-hidden` 이다 — 그 숫자는 아래 가격이 이미 읽어 주기 때문이다. 그런데
 * "기간 한정" 은 가격에도 이름에도 없다. 가리면 손님은 그것이 한시적인 줄 모른다.
 */
describe('기간 한정 세일', () => {
  it('뱃지를 붙이고 읽어 준다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)} discountPercent={20}
        limitedTime
      />,
    );

    expect(screen.getByText('기간 한정')).toBeDefined();
  });

  it('할인율과 함께 보인다 — 한 자리에 겹쳐 두면 하나가 가려진다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)} discountPercent={20}
        limitedTime
      />,
    );

    /*
     * `20%` 는 뱃지와 가격 두 곳에 나온다 — 화면 전체에서 세면 어느 쪽인지 모른다. 주장은
     * "둘이 같은 묶음에 **함께** 쌓인다" 이므로 그 묶음 안에서 본다.
     */
    const column = screen.getByText('기간 한정').parentElement;
    expect(column?.textContent, '할인율과 기간 한정이 같은 자리에 쌓이지 않는다').toContain('20%');
  });

  it('창이 없으면 아무 말도 하지 않는다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)} discountPercent={20}
      />,
    );

    expect(screen.queryByText('기간 한정')).toBeNull();
  });

  it('품절이면 뱃지 대신 품절을 말한다 — 살 수 없는 물건의 남은 기한은 뜻이 없다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)} discountPercent={20}
        limitedTime soldOut
      />,
    );

    expect(screen.queryByText('기간 한정')).toBeNull();
    expect(screen.getByText('품절')).toBeDefined();
  });
});

/**
 * **수량 한정도 카드의 다른 곳에서 전해지지 않는 말이다.**
 *
 * 담아 보고서야 "한 번에 2개까지" 를 아는 것은 늦다. 기간 한정과 **함께** 설 수 있다 — 한정 수량
 * 타임세일이 바로 그런 물건이라, 둘 중 하나를 가리면 손님은 그 물건을 반쯤만 알게 된다.
 */
describe('수량 한정', () => {
  it('뱃지를 붙이고 읽어 준다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)}
        limitedQuantity
      />,
    );

    expect(screen.getByText('수량 한정')).toBeDefined();
  });

  it('기간 한정과 함께 쌓인다 — 한정 수량 타임세일이 그런 물건이다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)} discountPercent={20}
        limitedTime limitedQuantity
      />,
    );

    const column = screen.getByText('수량 한정').parentElement;
    expect(column?.textContent, '둘 중 하나가 가려진다').toContain('기간 한정');
  });

  it('한도가 없으면 아무 말도 하지 않는다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)}
      />,
    );

    expect(screen.queryByText('수량 한정')).toBeNull();
  });

  it('품절이면 뱃지 대신 품절을 말한다 — 못 사는 물건의 한도는 뜻이 없다', () => {
    render(
      <ProductCard
        href="/product/x" brand="MOOR" name="와이드 팬츠"
        price={won(71_000)} listPrice={won(89_000)}
        limitedQuantity soldOut
      />,
    );

    expect(screen.queryByText('수량 한정')).toBeNull();
    expect(screen.getByText('품절')).toBeDefined();
  });
});
