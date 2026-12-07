// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { monthlyAfter, PricingPlans, saleOff } from './ui/LandingParts';

afterEach(cleanup);

describe('PricingPlans', () => {
  it('rounds the discounted monthly price to whole thousand VND', () => {
    expect(monthlyAfter(100000, 0)).toBe(100000);
    expect(monthlyAfter(100000, 5)).toBe(95000);
    expect(monthlyAfter(200000, 15)).toBe(170000);
    expect(monthlyAfter(500000, 20)).toBe(400000);
  });

  it('shows each plan as a sale from its list price, and a deeper sale when paying 12 months ahead', () => {
    expect(saleOff(140000, 100000)).toBe(29);
    render(<PricingPlans />);
    // Theo tháng: giá bán giữ nguyên giá gốc, giá niêm yết gạch ngang, % sale khác nhau theo gói.
    const premium = () => screen.getByRole('heading', { name: 'Cao cấp' }).closest('li')!;
    expect(screen.getByText('−29%')).toBeTruthy();
    expect(screen.getByText('−33%')).toBeTruthy();
    expect(premium().textContent).toContain('800.000 ₫');
    expect(premium().textContent).toContain('500.000 ₫');
    expect(premium().textContent).toContain('−38%');

    fireEvent.click(screen.getByRole('radio', { name: /12 tháng/ }));
    expect(screen.getByRole('radio', { name: /12 tháng/ }).getAttribute('aria-checked')).toBe('true');
    // Cao cấp trả trước 12 tháng: giảm thêm 10% → 450.000 ₫/tháng, −44% so với 800.000 ₫, tổng 5.400.000 ₫.
    expect(premium().textContent).toContain('450.000 ₫');
    expect(premium().textContent).toContain('−44%');
    expect(premium().textContent).toContain('5.400.000');
  });
});
