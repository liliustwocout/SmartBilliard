// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';

beforeEach(() => { window.location.hash = '#/guest-wheel'; setCsrfToken(''); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const admin = { id: 1, role: 'platform_admin', login: 'admin', display_name: 'Quản trị', must_change_password: false, venue: null, csrf_token: 'tok' };
const prize = (id: number, name: string, kind: string, value: number, percent: number) =>
  ({ id, name, kind, value, percent, weight_bp: percent * 100, stock: null, voucher_valid_days: 30 });
const wheel = { enabled: true, venue_name: 'Bi-a Demo', wheel_enabled: true, total_bp: 10000, prizes: [prize(1, '+5 điểm', 'points', 5, 60), prize(2, 'Chúc may mắn', 'nothing', 0, 40)] };

function mock(body: unknown) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    if (key.endsWith('/api/auth/me')) return new Response(JSON.stringify(admin));
    if (url.endsWith('/api/admin/guest-wheel')) return new Response(JSON.stringify(body));
    return new Response('{}', { status: 404 });
  }));
  return calls;
}

describe('admin guest wheel', () => {
  it('edits a prize and saves it with the wheel switch', async () => {
    const calls = mock(wheel);
    render(<App />);
    const name = await screen.findByDisplayValue('+5 điểm');
    fireEvent.change(name, { target: { value: 'Quà mới' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu quà' }));
    await waitFor(() => expect(calls.some(c => c.key === 'PUT /api/admin/guest-wheel')).toBe(true));
    const body = JSON.parse(String(calls.find(c => c.key.startsWith('PUT'))!.init!.body));
    expect(body.wheel_enabled).toBe(true);
    expect(body.prizes[0]).toMatchObject({ id: 1, name: 'Quà mới', weight_bp: 6000 });
  });

  it('explains when trial play is off', async () => {
    mock({ enabled: false, venue_name: null, wheel_enabled: false, prizes: [], total_bp: 0 });
    render(<App />);
    expect(await screen.findByText(/Chế độ chơi thử đang tắt/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Lưu quà' })).toBeNull();
  });
});
