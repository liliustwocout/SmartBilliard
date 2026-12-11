// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { fmtClock, spoken, TableClock } from './ui/landing/TableClock';

afterEach(() => { cleanup(); vi.useRealTimers(); });

describe('landing table clock', () => {
  it('formats the running time and the spoken duration', () => {
    expect(fmtClock(0)).toBe('00:00:00');
    expect(fmtClock(3725)).toBe('01:02:05');
    expect(spoken(8)).toBe('8 giây');
    expect(spoken(192)).toBe('3 phút 12 giây');
    expect(spoken(3900)).toBe('1 giờ 5 phút');
    expect(spoken(0)).toBe('0 giây');
  });

  it('shows money at the example rate and prints a receipt after "Tính tiền"', async () => {
    const start = Date.UTC(2026, 11, 11, 2, 0, 0);
    const onStop = vi.fn();
    const { rerender } = render(<TableClock start={start} end={null} seconds={90} onStop={onStop} onReset={() => {}} />);
    // 60.000 ₫/giờ × 90 giây = 1.500 ₫
    expect(screen.getByText('00:01:30')).toBeTruthy();
    expect(screen.getByText('1.500')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tính tiền' }));
    expect(onStop).toHaveBeenCalledOnce();

    rerender(<TableClock start={start} end={start + 90_000} seconds={90} onStop={onStop} onReset={() => {}} />);
    const receipt = await screen.findByRole('status'); // chờ nút cũ rời đi (AnimatePresence)
    expect(receipt.textContent).toContain('Hoá đơn ví dụ');
    expect(receipt.textContent).toContain('1 phút 30 giây');
    expect(receipt.textContent).toContain('1.500 ₫');
    expect(screen.getByRole('button', { name: 'Mở bàn mới' })).toBeTruthy();
  });
});
