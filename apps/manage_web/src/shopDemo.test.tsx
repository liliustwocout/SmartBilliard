// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { drinkMoney, ShopDemo, timeMoney } from './ui/ShopDemo';

afterEach(cleanup);

describe('ShopDemo on the landing page', () => {
  it('computes time money in whole VND and drink money from the sample menu', () => {
    expect(timeMoney(0)).toBe(0);
    expect(timeMoney(5400)).toBe(90000);
    expect(timeMoney(1)).toBe(17); // 60.000 đ/giờ = 16,67 đ/giây, làm tròn tới đồng
    expect(timeMoney(10)).toBe(167);
    expect(drinkMoney({ water: 2, noodle: 1 })).toBe(45000);
  });

  it('runs the whole flow without calling the server: open, order, checkout, report', () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn();
    vi.stubGlobal('fetch', fetchSpy);
    render(<ShopDemo />);

    fireEvent.click(screen.getByRole('button', { name: 'Mở Bàn 2' }));
    expect(screen.queryByRole('alertdialog')).toBeNull(); // chủ quán tự bấm thì mở luôn, không hỏi lại
    expect(screen.getByRole('button', { name: 'Xem hoá đơn Bàn 2' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tua +30 phút' }));
    fireEvent.click(screen.getByRole('button', { name: 'Tua +30 phút' }));
    fireEvent.click(screen.getByRole('button', { name: 'Xem hoá đơn Bàn 2' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm Trà chanh' }));
    fireEvent.click(screen.getByRole('button', { name: 'Thêm Trà chanh' }));
    expect(screen.getByLabelText('Số Trà chanh').textContent).toBe('2');
    // 60 phút x 60.000 đ/giờ + 2 x 15.000 đ
    expect(screen.getByText('90.000 ₫')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Thu tiền' }));
    expect(screen.getByText('Doanh thu')).toBeTruthy();
    expect(screen.getByText(/Đã thu 90\.000 ₫ cho Bàn 2/)).toBeTruthy();
    expect(screen.getByText(/Dịch vụ bán chạy: Trà chanh \(2\)/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Về sơ đồ bàn' }));
    expect(screen.getByRole('button', { name: 'Mở Bàn 2' })).toBeTruthy();
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('ticks every second while a table is open and charges per second', () => {
    vi.useFakeTimers();
    render(<ShopDemo />);
    expect(screen.getAllByRole('button', { name: /^Mở Bàn / })).toHaveLength(8);
    fireEvent.click(screen.getByRole('button', { name: 'Mở Bàn 5' }));
    act(() => { vi.advanceTimersByTime(10_000); });
    expect(screen.getByText('Đang chơi 0:00:10')).toBeTruthy();
    expect(screen.getByText('167 ₫')).toBeTruthy();
    vi.useRealTimers();
  });

  it('asks staff to confirm a camera hint, but opens straight away in AI mode', () => {
    render(<ShopDemo />);
    fireEvent.click(screen.getByRole('button', { name: 'Giả lập camera thấy khách' }));
    expect(screen.getByRole('alertdialog', { name: 'Xác nhận mở Bàn 1' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(screen.getByRole('button', { name: 'Mở Bàn 1' })).toBeTruthy();

    fireEvent.click(screen.getByRole('radio', { name: 'AI tự mở bàn' }));
    fireEvent.click(screen.getByRole('button', { name: 'Giả lập camera thấy khách' }));
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(screen.getByRole('button', { name: 'Xem hoá đơn Bàn 1' })).toBeTruthy();
    expect(screen.getByText(/AI đã tự mở Bàn 1/)).toBeTruthy();
  });
});
