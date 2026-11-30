// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, Availability, BookingSettings, OpeningDay, OpeningHours } from './api';

beforeEach(() => {
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-11-22T03:00:00Z')); // 10:00 giờ Việt Nam (today = 2026-11-22)
  window.location.hash = '';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.useRealTimers(); vi.unstubAllGlobals(); });

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const customer: AuthUser = { id: 9, role: 'customer', login: '0901111111', display_name: 'Anh Nam', must_change_password: false, venue, csrf_token: 'tok' };
const staff: AuthUser = { ...customer, id: 3, role: 'staff', login: 's', display_name: 'Thu ngân' };
const owner: AuthUser = { ...staff, id: 2, role: 'owner', login: 'o', display_name: 'Chủ A' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type Route = [string, (init?: RequestInit) => Response];
function mock(routes: Route[]) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}
const bodyOf = (calls: Array<{ key: string; init?: RequestInit }>, key: string) =>
  JSON.parse(String(calls.find(c => c.key === key)?.init?.body ?? 'null'));

const settings: BookingSettings = {
  deposit_amount: 50000,
  hold_minutes: 15,
  refund_before_minutes: 60,
  noshow_grace_minutes: 30,
  payment_is_mock: true,
};

function defaultDays(): OpeningDay[] {
  return Array.from({ length: 7 }, (_, weekday) => ({
    weekday,
    closed: false,
    open_minute: 420,
    close_minute: 1320,
  }));
}

function makeAvailability(overrides: Partial<Availability>): Availability {
  return {
    server_time: '2026-11-22T03:00:00Z',
    settings,
    durations: [30, 60, 90],
    open_windows: [{ start_at: '2026-11-22T00:00:00Z', end_at: '2026-11-22T15:00:00Z' }],
    closed_today: false,
    next_open_date: '2026-11-22',
    hours_text: '07:00–22:00',
    tables: [{ id: 1, name: 'Bàn 1', table_type: 'pool', hourly_rate: 60000, playing_now: false, busy: [] }],
    ...overrides,
  };
}

describe('opening hours', () => {
  it('customer sees only slots inside opening hours', async () => {
    window.location.hash = '#/my/book';
    const tomorrow = makeAvailability({
      open_windows: [{ start_at: '2026-11-23T00:00:00Z', end_at: '2026-11-23T15:00:00Z' }],
      closed_today: false,
      next_open_date: '2026-11-23',
      hours_text: '07:00–22:00',
    });
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/availability?date=2026-11-23', () => json(tomorrow)],
      ['GET /api/venues/1/availability?date=2026-11-22', () => json(makeAvailability({}))],
      ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const dayStrip = await screen.findByRole('radiogroup', { name: 'Chọn ngày' });
    fireEvent.click(within(dayStrip).getAllByRole('radio')[1]); // 2026-11-23 (ngày mai)

    const slots = await screen.findByRole('radiogroup', { name: 'Giờ bắt đầu' });
    expect(await within(slots).findByRole('radio', { name: '07:00' })).toBeTruthy();
    expect(within(slots).queryByRole('radio', { name: '06:30' })).toBeNull();
    expect((within(slots).getByRole('radio', { name: '21:00' }) as HTMLButtonElement).disabled).toBe(false);
    expect((within(slots).getByRole('radio', { name: '21:30' }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Giờ mở cửa: 07:00–22:00')).toBeTruthy();
  });

  it('closed day offers the next open day', async () => {
    window.location.hash = '#/my/book';
    const closed = makeAvailability({
      open_windows: [],
      closed_today: true,
      next_open_date: '2026-11-24',
      hours_text: 'Nghỉ',
    });
    const nextOpen = makeAvailability({
      open_windows: [{ start_at: '2026-11-24T00:00:00Z', end_at: '2026-11-24T15:00:00Z' }],
      closed_today: false,
      next_open_date: '2026-11-24',
      hours_text: '07:00–22:00',
    });
    const calls = mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/availability?date=2026-11-24', () => json(nextOpen)],
      ['GET /api/venues/1/availability?date=2026-11-22', () => json(closed)],
      ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByText('Quán nghỉ ngày này.')).toBeTruthy();
    const nextBtn = screen.getByRole('button', { name: 'Xem ngày 24/11' });
    fireEvent.click(nextBtn);
    await waitFor(() => expect(calls.some(c => c.key === 'GET /api/venues/1/availability?date=2026-11-24')).toBe(true));
    expect(await screen.findByText('Giờ mở cửa: 07:00–22:00')).toBeTruthy();
  });

  it('owner edits and saves opening hours', async () => {
    window.location.hash = '#/bookings';
    const initial: OpeningHours = { days: defaultDays(), is_default: true };
    const calls = mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/bookings', () => json([])],
      ['GET /api/venues/1/booking-settings', () => json(settings)],
      ['GET /api/venues/1/opening-hours', () => json(initial)],
      ['PUT /api/venues/1/opening-hours', init => {
        const body = JSON.parse(String(init?.body ?? '{}')) as { days: OpeningDay[] };
        return json({ days: body.days, is_default: false, outside_bookings: 0 } satisfies OpeningHours);
      }],
      ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ]);
    render(<App />);

    fireEvent.click(await screen.findByText('Giờ mở cửa'));
    const monday = await screen.findByRole('group', { name: 'Thứ 2' });
    fireEvent.change(within(monday).getByLabelText('Đóng'), { target: { value: '1560' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng giờ Thứ 2 cho cả tuần' }));
    const sunday = screen.getByRole('group', { name: 'Chủ nhật' });
    fireEvent.click(within(sunday).getByRole('switch', { name: 'Mở cửa' }));
    fireEvent.click(screen.getByRole('button', { name: 'Lưu giờ mở cửa' }));

    expect(await screen.findByText('Đã lưu giờ mở cửa.')).toBeTruthy();
    const sent = bodyOf(calls, 'PUT /api/venues/1/opening-hours') as { days: OpeningDay[] };
    expect(sent.days).toHaveLength(7);
    for (const day of sent.days) {
      if (day.weekday === 6) {
        expect(day.closed).toBe(true);
      } else {
        expect(day.closed).toBe(false);
        expect(day.close_minute).toBe(1560);
      }
    }
  });

  it('saving warns about bookings outside the new hours', async () => {
    window.location.hash = '#/bookings';
    const initial: OpeningHours = { days: defaultDays(), is_default: true };
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/bookings', () => json([])],
      ['GET /api/venues/1/booking-settings', () => json(settings)],
      ['GET /api/venues/1/opening-hours', () => json(initial)],
      ['PUT /api/venues/1/opening-hours', () => json({ days: defaultDays(), is_default: false, outside_bookings: 2 } satisfies OpeningHours)],
      ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ]);
    render(<App />);

    fireEvent.click(await screen.findByText('Giờ mở cửa'));
    await screen.findByRole('group', { name: 'Thứ 2' });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu giờ mở cửa' }));

    expect(await screen.findByText(/Có 2 lịch đặt sắp tới nằm ngoài giờ mới/)).toBeTruthy();
  });

  it('staff do not see the hours editor', async () => {
    window.location.hash = '#/bookings';
    mock([
      ['GET /api/auth/me', () => json(staff)],
      ['GET /api/venues/1/bookings', () => json([])],
      ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ]);
    render(<App />);

    expect(await screen.findByText('Chưa có lịch đặt')).toBeTruthy();
    expect(screen.queryByText('Giờ mở cửa')).toBeNull();
  });
});
