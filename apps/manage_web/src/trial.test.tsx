// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, BookingSettings, BookingView, GameState, MatchView } from './api';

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

const checkedInGame: GameState = {
  points: 20,
  level: { name: 'Đồng', next_at: 100 },
  streak: 1,
  best_streak: 1,
  checked_in_today: true,
  checkin_mode: 'off',
  checkin_points: 10,
  needs_code: false,
  calendar: [{ day: '2026-12-01', checked: true }],
  next_milestone: { days: 3, bonus: 20 },
  tickets: [],
  wheel: { enabled: true, prizes: [{ id: 1, name: '+20 điểm', kind: 'points', value: 20 }], daily_guarantee: false },
  vouchers: [],
  ledger: [],
};

const waitingMatch = (player1Id: number, isGuest: boolean): MatchView => ({
  id: 'm1',
  venue_id: 1,
  table_id: 1,
  table_name: 'Bàn 1',
  session_id: null,
  game_type: 'pool_8',
  mode: 'ranked',
  race_to: 5,
  status: 'WAITING',
  player1: { id: player1Id, name: isGuest ? 'Minh' : 'Anh Nam', is_guest: isGuest, elo: 1000, elo_delta: null },
  player2: null,
  score1: 0,
  score2: 0,
  winner_id: null,
  submitted_by: null,
  submitted_at: null,
  confirm_deadline_at: null,
  confirm_remaining_seconds: 0,
  confirmed_by: null,
  confirm_method: null,
  dispute_reason: null,
  join_code: 'AB12CD',
  open_challenge: true,
  created_at: '2026-12-01T09:00:00Z',
  started_at: null,
  ended_at: null,
  expires_at: null,
});

const bookingSettings: BookingSettings = {
  deposit_amount: 50000,
  hold_minutes: 15,
  refund_before_minutes: 60,
  noshow_grace_minutes: 15,
  payment_is_mock: true,
};

const bookingsFixture: BookingView[] = [
  {
    id: 'b1',
    table_id: 1,
    table_name: 'Bàn 1',
    status: 'CONFIRMED',
    start_at: '2026-12-01T10:00:00Z',
    end_at: '2026-12-01T11:00:00Z',
    expires_at: null,
    session_id: null,
    created_at: '2026-12-01T08:00:00Z',
    deposit: { amount: 50000, status: 'PAID', provider: 'mock', is_mock: true, applied_amount: 0, refunded_amount: 0 },
  },
  {
    id: 'b2',
    table_id: 2,
    table_name: 'Bàn 2',
    status: 'CHECKED_IN',
    start_at: '2026-12-01T11:00:00Z',
    end_at: '2026-12-01T12:00:00Z',
    expires_at: null,
    session_id: null,
    created_at: '2026-12-01T08:30:00Z',
    deposit: null,
  },
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type RouteHandler = (init?: RequestInit) => Response | Promise<Response>;
type MockRoute = [string, RouteHandler];

function mockExact(routes: MockRoute[]) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const pathname = url.split('?')[0];
    const key = `${init?.method ?? 'GET'} ${pathname}`;
    calls.push({ key, init });
    const hit = routes.find(([exact]) => exact === key);
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('trial simulation controls', () => {
  it('lets guests simulate an extra check-in day even when checkin_mode is off, and hides it for regular customers', async () => {
    window.location.hash = '#/';
    const guestCalls = mockExact([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/game', () => json(checkedInGame)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
      ['POST /api/venues/1/my/checkin', () => json({ already_checked_in: false, points_added: 10, streak: 2, ticket_id: 99, points: 30 })],
    ]);
    render(<App />);

    const extraBtn = await screen.findByRole('button', { name: 'Giả lập thêm 1 ngày check-in' });
    fireEvent.click(extraBtn);

    await waitFor(() => expect(guestCalls.some(c => c.key === 'POST /api/venues/1/my/checkin')).toBe(true));
    const checkinPost = guestCalls.find(c => c.key === 'POST /api/venues/1/my/checkin')!;
    expect(JSON.parse(String(checkinPost.init?.body))).toEqual({ extra_day: true });

    cleanup();
    mockExact([
      ['GET /api/auth/me', () => json(regularCustomer)],
      ['GET /api/venues/1/my/game', () => json({ ...checkedInGame, checkin_mode: 'wifi' })],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/venues/1/my/matches', () => json({ active_match: null, rating: null, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByText('Bạn đã check-in hôm nay. Hẹn gặp lại ngày mai!')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Giả lập thêm 1 ngày check-in' })).toBeNull();
  });

  it('calls opponent-join trial endpoint for guests on WAITING match and hides it for regular customers', async () => {
    window.location.hash = '#/my/match/m1';
    const m = waitingMatch(guestUser.id, true);
    const guestCalls = mockExact([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/matches/m1', () => json(m)],
      ['GET /api/venues/1/highlights/availability', () => json({ enabled: false })],
      ['GET /api/venues/1/matches/m1/highlights', () => json({ items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
      ['POST /api/venues/1/my/trial/matches/m1/opponent-join', () => json({ ...m, status: 'IN_PROGRESS', player2: { id: 99, name: 'Cơ thủ máy', is_guest: true, elo: 1000, elo_delta: null } })],
    ]);
    render(<App />);

    const joinBtn = await screen.findByRole('button', { name: 'Giả lập đối thủ vào trận' });
    fireEvent.click(joinBtn);

    await waitFor(() => expect(guestCalls.some(c => c.key === 'POST /api/venues/1/my/trial/matches/m1/opponent-join')).toBe(true));

    cleanup();
    mockExact([
      ['GET /api/auth/me', () => json(regularCustomer)],
      ['GET /api/venues/1/matches/m1', () => json(waitingMatch(regularCustomer.id, false))],
      ['GET /api/venues/1/highlights/availability', () => json({ enabled: false })],
      ['GET /api/venues/1/matches/m1/highlights', () => json({ items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByText('Đang chờ đối thủ vào trận')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Giả lập đối thủ vào trận' })).toBeNull();
  });

  it('calls booking checkout trial endpoint for guests and hides booking simulation buttons for regular customers', async () => {
    window.location.hash = '#/my/bookings';
    const guestCalls = mockExact([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/bookings', () => json(bookingsFixture)],
      ['GET /api/venues/1/booking-settings', () => json(bookingSettings)],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
      ['POST /api/venues/1/my/trial/bookings/b2/checkout', () => json({ ...bookingsFixture[1], session_id: 's-trial-1' })],
    ]);
    render(<App />);

    expect(await screen.findByRole('button', { name: 'Giả lập quầy nhận bàn' })).toBeTruthy();
    const checkoutBtn = screen.getByRole('button', { name: 'Giả lập tính tiền' });
    fireEvent.click(checkoutBtn);

    await waitFor(() => expect(guestCalls.some(c => c.key === 'POST /api/venues/1/my/trial/bookings/b2/checkout')).toBe(true));
    expect(await screen.findByText('Đã tính tiền mô phỏng. Xem ở Lịch sử chơi.')).toBeTruthy();

    cleanup();
    mockExact([
      ['GET /api/auth/me', () => json(regularCustomer)],
      ['GET /api/venues/1/my/bookings', () => json(bookingsFixture)],
      ['GET /api/venues/1/booking-settings', () => json(bookingSettings)],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Bàn 1' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Giả lập quầy nhận bàn' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Giả lập tính tiền' })).toBeNull();
  });

  it('simulates password change for guests without calling /api/auth/change-password', async () => {
    window.location.hash = '#/my/profile';
    const calls = mockExact([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/game', () => json(checkedInGame)],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    fireEvent.click(await screen.findByRole('button', { name: 'Đổi mật khẩu' }));
    expect(screen.queryByLabelText('Mật khẩu hiện tại')).toBeNull();
    expect(screen.getByText('Bản chơi thử: mật khẩu không được gửi đi hay lưu lại. Đừng nhập mật khẩu thật.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Mật khẩu mới'), { target: { value: 'demo1234' } });
    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'khac' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mật khẩu mới' }));
    expect(await screen.findByText('Hai lần nhập mật khẩu mới chưa khớp.')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'demo1234' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu mật khẩu mới' }));

    expect(await screen.findByText('Đã giả lập đổi mật khẩu.')).toBeTruthy();
    expect(screen.queryByLabelText('Mật khẩu mới')).toBeNull();
    expect(calls.some(c => c.key.includes('/api/auth/change-password'))).toBe(false);
  });

  it('lets guests create a simulated session on history page and hides it for regular customers', async () => {
    window.location.hash = '#/my/history';
    const guestCalls = mockExact([
      ['GET /api/auth/me', () => json(guestUser)],
      ['GET /api/venues/1/my/sessions', () => json({ total: 0, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
      ['POST /api/venues/1/my/trial/sessions', () => json({ id: 's1' })],
    ]);
    render(<App />);

    const btn = await screen.findByRole('button', { name: 'Giả lập một lượt chơi' });
    fireEvent.click(btn);
    await waitFor(() => expect(guestCalls.some(c => c.key === 'POST /api/venues/1/my/trial/sessions')).toBe(true));

    cleanup();
    mockExact([
      ['GET /api/auth/me', () => json(regularCustomer)],
      ['GET /api/venues/1/my/sessions', () => json({ total: 0, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-12-01T09:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Lịch sử chơi' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Giả lập một lượt chơi' })).toBeNull();
  });
});
