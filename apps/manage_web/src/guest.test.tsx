// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import QRCode from 'qrcode';
import { NAME_IDEAS } from './ui/nicknames';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, Availability, GameState } from './api';
import { parseRoute } from './pages/AppShell';
import { currentHash } from './router';

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn(async () => 'data:image/png;base64,demo'),
  },
}));

beforeEach(() => {
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
  window.location.hash = '';
  setCsrfToken('');
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const venue = { id: 1, name: 'Bi-a Demo', slug: 'demo' };
const guestUser: AuthUser = {
  id: 50,
  role: 'customer',
  login: 'guest-a1b2c3d4e5f6',
  display_name: 'Minh',
  must_change_password: false,
  is_guest: true,
  venue,
  csrf_token: 'tok-guest',
};
const regularCustomer: AuthUser = {
  id: 9,
  role: 'customer',
  login: '0901111111',
  display_name: 'Anh Nam',
  must_change_password: false,
  is_guest: false,
  venue,
  csrf_token: 'tok-cust',
};
const game: GameState = {
  points: 10,
  level: { name: 'Đồng', next_at: 100 },
  streak: 1,
  best_streak: 1,
  checked_in_today: false,
  checkin_mode: 'wifi',
  checkin_points: 10,
  needs_code: false,
  calendar: [{ day: '2026-12-01', checked: false }],
  next_milestone: { days: 3, bonus: 20 },
  tickets: [{ id: 7, day: '2026-12-01', expires_at: '2026-12-02T00:00:00Z' }],
  wheel: { enabled: true, prizes: [{ id: 1, name: '+20 điểm', kind: 'points', value: 20 }], daily_guarantee: false },
  vouchers: [],
  ledger: [],
};

const availability: Availability = {
  server_time: '2026-12-01T09:00:00Z',
  settings: { deposit_amount: 50000, hold_minutes: 15, refund_before_minutes: 60, noshow_grace_minutes: 15, payment_is_mock: true },
  durations: [60, 120],
  tables: [{ id: 1, name: 'Bàn 1', table_type: 'pool', hourly_rate: 60000, playing_now: false, busy: [] }],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type RouteHandler = (init?: RequestInit) => Response | Promise<Response>;
type MockRoute = [string, RouteHandler];

function mock(routes: MockRoute[]) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('landing page and routes', () => {
  it('parses #/login and #/play routes', () => {
    expect(parseRoute('#/login')).toEqual({ name: 'login' });
    expect(parseRoute('#/play')).toEqual({ name: 'play' });
  });

  it('sends "Chơi thử" to the name page, picks a random name and joins', async () => {
    const calls = mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest/wheel', () => json({ prizes: [] })],
      ['GET /api/public/guest', () => json({ enabled: true, venue_name: 'Bi-a Demo' })],
      ['POST /api/auth/guest', () => json(guestUser, 201)],
      ['GET /api/venues/1/my/game', () => json(game)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Giải pháp tính giờ, tính tiền cho quán bi-a.' }, { timeout: 5000 }) /* lần đầu tải trang giới thiệu */).toBeTruthy();
    expect(await screen.findByRole('link', { name: 'Chơi thử ngay' })).toBeTruthy();
    expect(screen.queryByLabelText('Tên của bạn')).toBeNull();
    expect(document.querySelector('input[type="password"]')).toBeNull();
    expect(screen.getByRole('link', { name: 'Quán đăng nhập' }).getAttribute('href')).toBe('#/login');
    expect(screen.getByRole('link', { name: 'Đăng nhập cho quán' }).getAttribute('href')).toBe('#/login');
    expect(await screen.findByAltText(/Mã QR/)).toBeTruthy();
    expect(QRCode.toDataURL).toHaveBeenCalledWith(`${window.location.origin}/`, expect.any(Object));

    const start = screen.getByRole('link', { name: 'Chơi thử' });
    expect(start.getAttribute('href')).toBe('#/play');
    window.location.hash = '#/play';

    const input = await screen.findByLabelText('Biệt danh');
    fireEvent.click(screen.getByRole('button', { name: 'Random' }));
    const picked = (input as HTMLInputElement).value;
    expect(NAME_IDEAS).toContain(picked);
    fireEvent.click(screen.getByRole('button', { name: 'Vào chơi' }));

    expect(await screen.findByLabelText('Thẻ thành viên')).toBeTruthy();
    const posts = calls.filter(c => c.key === 'POST /api/auth/guest');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0].init?.body))).toEqual({ nickname: picked });
  });

  it('keeps "Chơi thử" (wheel demo, no account) when guest mode is off or the fetch fails, without showing an error', async () => {
    const callsDisabled = mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest', () => json({ enabled: false, venue_name: null })],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Giải pháp tính giờ, tính tiền cho quán bi-a.' })).toBeTruthy();
    await waitFor(() => expect(callsDisabled.some(c => c.key === 'GET /api/public/guest')).toBe(true));
    expect(screen.getByRole('link', { name: 'Chơi thử' }).getAttribute('href')).toBe('#/quay-thu');
    expect(screen.queryByRole('alert')).toBeNull();

    cleanup();
    const callsError = mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest', () => Promise.reject(new Error('network'))],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Giải pháp tính giờ, tính tiền cho quán bi-a.' })).toBeTruthy();
    await waitFor(() => expect(callsError.some(c => c.key === 'GET /api/public/guest')).toBe(true));
    expect(screen.getByRole('link', { name: 'Chơi thử' }).getAttribute('href')).toBe('#/quay-thu');
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('shows the login form on #/login and does not call /api/public/guest', async () => {
    window.location.hash = '#/login';
    const calls = mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
    ]);
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Đăng nhập' })).toBeTruthy();
    expect(screen.getByLabelText('Mật khẩu')).toBeTruthy();
    expect(calls.some(c => c.key.includes('/api/public/guest'))).toBe(false);
  });
});

describe('guest join flow', () => {
  it('shows a disabled message on #/play when guest mode is off', async () => {
    window.location.hash = '#/play';
    mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest', () => json({ enabled: false, venue_name: null })],
    ]);
    render(<App />);

    expect(await screen.findByText('Chơi thử đang tắt.')).toBeTruthy();
    expect(screen.getAllByRole('link', { name: /Về trang giới thiệu/ })[0].getAttribute('href')).toBe('#/');
  });

  it('sends {nickname}, prevents double POST while submitting, and opens the customer home', async () => {
    window.location.hash = '#/play';
    let resolveJoin!: (res: Response) => void;
    const joinPromise = new Promise<Response>(resolve => { resolveJoin = resolve; });
    const calls = mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest', () => json({ enabled: true, venue_name: 'Bi-a Demo' })],
      ['POST /api/auth/guest', () => joinPromise],
      ['GET /api/venues/1/my/game', () => json(game)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    const input = await screen.findByLabelText('Biệt danh');
    expect(input.getAttribute('maxlength')).toBe('24');

    fireEvent.change(input, { target: { value: 'Minh' } });
    const submitBtn = screen.getByRole('button', { name: 'Vào chơi' });
    fireEvent.click(submitBtn);
    fireEvent.click(submitBtn);

    const posts = calls.filter(c => c.key === 'POST /api/auth/guest');
    expect(posts).toHaveLength(1);
    expect(JSON.parse(String(posts[0].init?.body))).toEqual({ nickname: 'Minh' });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    resolveJoin(json(guestUser, 201));
    expect(await screen.findByLabelText('Thẻ thành viên')).toBeTruthy();
    await waitFor(() => expect(currentHash()).toBe(`#/c/${guestUser.venue!.slug}`));

    // Đổi trang trong app vẫn giữ tên quán trên địa chỉ.
    window.location.hash = '#/my/spin';
    await waitFor(() => expect(currentHash()).toBe(`#/c/${guestUser.venue!.slug}/my/spin`));
    expect(parseRoute(currentHash())).toEqual({ name: 'my-spin' });
  });

  it('shows the server message on a 429 response', async () => {
    window.location.hash = '#/play';
    mock([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập.' }, 401)],
      ['GET /api/public/guest', () => json({ enabled: true, venue_name: 'Bi-a Demo' })],
      ['POST /api/auth/guest', () => json({ detail: 'Lượt chơi thử trong giờ này đã đầy. Hãy thử lại sau.' }, 429)],
    ]);
    render(<App />);

    const input = await screen.findByLabelText('Biệt danh');
    fireEvent.change(input, { target: { value: 'Minh' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào chơi' }));

    expect(await screen.findByText('Lượt chơi thử trong giờ này đã đầy. Hãy thử lại sau.')).toBeTruthy();
  });
});

describe('guest and regular customer UI', () => {
  it('gives guests all 5 tabs including "Đặt bàn", shows updated trial notice and full tiles, and allows /my/book', async () => {
    window.location.hash = '#/';
    const calls = mock([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/game', () => json(game)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByLabelText('Thẻ thành viên')).toBeTruthy();
    const nav = screen.getByRole('navigation', { name: 'Điều hướng khách' });
    expect(within(nav).getAllByRole('link')).toHaveLength(5);
    expect(within(nav).getByRole('link', { name: 'Đặt bàn' })).toBeTruthy();
    expect(screen.getByText('Bản chơi thử: điểm và voucher không có giá trị quy đổi. Đối thủ, quầy và camera là mô phỏng.')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Ghép trận QR/ }).getAttribute('href')).toBe('#/t/choi-thu');
    expect(screen.getByRole('link', { name: /Lịch sử chơi/ }).getAttribute('href')).toBe('#/my/history');
    expect(screen.queryByText(/wifi của quán/)).toBeNull();
    expect(calls.some(c => c.key.includes('/my/bookings'))).toBe(true);

    cleanup();
    window.location.hash = '#/my/book';
    mock([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/availability', () => json(availability)],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);
    expect(await screen.findByRole('heading', { level: 1, name: 'Đặt bàn' })).toBeTruthy();
  });

  it('hides guest login id, shows booking/history links and simulated password card, and confirms before logout', async () => {
    window.location.hash = '#/my/profile';
    const calls = mock([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/game', () => json(game)],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
      ['POST /api/auth/logout', () => json({ ok: true })],
      ['GET /api/public/guest/wheel', () => json({ prizes: [] })],
      ['GET /api/public/guest', () => json({ enabled: true, venue_name: 'Bi-a Demo' })],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Minh' })).toBeTruthy();
    expect(screen.queryByText(guestUser.login)).toBeNull();
    expect(screen.getByRole('link', { name: /Lịch đặt bàn/ })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Lịch sử chơi/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Đổi mật khẩu' })).toBeTruthy();
    expect(screen.getByRole('link', { name: /Ví và voucher/ })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    expect(calls.some(c => c.key === 'POST /api/auth/logout')).toBe(false);
    const dialog = await screen.findByRole('dialog', { name: 'Đăng xuất khỏi bản chơi thử?' });
    expect(within(dialog).getByText('Đăng xuất sẽ mất tài khoản chơi thử, gồm điểm và voucher.')).toBeTruthy();

    fireEvent.click(within(dialog).getByRole('button', { name: 'Huỷ' }));
    expect(calls.some(c => c.key === 'POST /api/auth/logout')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Đăng xuất' }));
    const confirmDialog = await screen.findByRole('dialog', { name: 'Đăng xuất khỏi bản chơi thử?' });
    fireEvent.click(within(confirmDialog).getByRole('button', { name: 'Đăng xuất' }));

    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/auth/logout')).toBe(true));
    expect(await screen.findByRole('heading', { level: 1, name: 'Giải pháp tính giờ, tính tiền cho quán bi-a.' })).toBeTruthy();
    expect(currentHash()).toBe('#/');
  });

  it('keeps all 5 bottom navigation items for regular customers', async () => {
    window.location.hash = '#/';
    mock([
      ['GET /api/auth/me', () => json(regularCustomer)],
      ['GET /api/venues/1/my/game', () => json(game)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    await screen.findByLabelText('Thẻ thành viên');
    const nav = screen.getByRole('navigation', { name: 'Điều hướng khách' });
    expect(within(nav).getAllByRole('link')).toHaveLength(5);
    expect(within(nav).getByRole('link', { name: 'Đặt bàn' })).toBeTruthy();
    expect(screen.queryByText(/Bản chơi thử:/)).toBeNull();
    expect(screen.queryByRole('link', { name: /Ghép trận QR/ })).toBeNull();
  });
});
