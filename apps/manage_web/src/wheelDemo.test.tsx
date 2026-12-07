// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { parseRoute } from './pages/AppShell';
import { DEMO_KEY, NAME_KEY, WheelDemoPage } from './pages/WheelDemoPage';

beforeEach(() => window.localStorage.clear());
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.useRealTimers(); window.localStorage.clear(); });

describe('WheelDemoPage (#/quay-thu)', () => {
  it('parses the route', () => {
    expect(parseRoute('#/quay-thu')).toEqual({ name: 'wheel-demo' });
  });

  it('allows exactly one spin per browser, in the browser only, and remembers it after reload', async () => {
    vi.useFakeTimers();
    const fetchSpy = vi.fn((url: string, init?: RequestInit) => {
      expect(init?.method ?? 'GET').toBe('GET');
      expect(String(url)).toContain('/api/public/guest/wheel');
      return Promise.reject(new Error('network'));
    });
    vi.stubGlobal('fetch', fetchSpy);
    vi.spyOn(Math, 'random').mockReturnValue(0); // ô đầu tiên của quà mẫu: "+20 điểm"

    render(<WheelDemoPage />);
    // Bước đầu: đặt biệt danh (chỉ lưu trên trình duyệt), chưa thấy vòng quay.
    expect(screen.queryByRole('button', { name: 'Quay' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Vào quay' }));
    expect(screen.getByText('Nhập biệt danh từ 2 đến 24 ký tự.')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Biệt danh'), { target: { value: '  Minh  ' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào quay' }));
    expect(window.localStorage.getItem(NAME_KEY)).toBe('Minh');
    expect(screen.getByText('Mỗi người được quay thử 1 lần')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Quay' }));
    expect(screen.getByRole('button', { name: 'Đang quay…' }).hasAttribute('disabled')).toBe(true);
    await act(async () => { vi.advanceTimersByTime(4300); });

    // Màn trúng thưởng hiện ra, đóng được.
    expect(screen.getByRole('dialog', { name: 'Trúng +20 điểm' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Tuyệt vời!' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByText('Minh quay trúng')).toBeTruthy();
    expect(screen.getByLabelText('+20 điểm')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đã quay' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByText('Bạn đã dùng lượt quay thử')).toBeTruthy();
    expect(JSON.parse(window.localStorage.getItem(DEMO_KEY)!).name).toBe('+20 điểm');

    // Mở lại trang: nhớ tên, vẫn khoá, vẫn thấy kết quả cũ.
    cleanup();
    render(<WheelDemoPage />);
    expect(screen.getByText('Minh')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đã quay' }).hasAttribute('disabled')).toBe(true);
    expect(screen.getByLabelText('+20 điểm')).toBeTruthy();
  });
});
