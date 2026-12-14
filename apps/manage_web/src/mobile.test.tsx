// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, Availability, BookingView, GameState, Hint, HintsResponse, SessionView, TableRow } from './api';
import { AuthProvider } from './auth';
import { mobileTabsFor } from './pages/AppShell';
import { DataTable } from './ui/components';
import { MascotDock } from './ui/MascotDock';
import { useMediaQuery } from './useMediaQuery';

function stubMobileMatchMedia() {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('899px') || query.includes('reduced-motion'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.location.hash = '';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'o', display_name: 'Chủ A', must_change_password: false, venue, csrf_token: 'tok' };
const admin: AuthUser = { id: 1, role: 'platform_admin', login: 'admin', display_name: 'Quản trị', must_change_password: false, venue: null, csrf_token: 'tok' };
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type MockRoute = [string, (init?: RequestInit) => Response];
function mock(routes: MockRoute[]) {
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
}

describe('mobile layout and navigation', () => {
  it('mobileTabsFor gives operators and admins their main tabs', () => {
    expect(mobileTabsFor('owner')).toEqual(['#/', '#/history', '#/reports']);
    expect(mobileTabsFor('staff')).toEqual(['#/', '#/history', '#/reports']);
    expect(mobileTabsFor('platform_admin')).toEqual(['#/', '#/venues', '#/audit']);
  });

  it('bottom tab bar and more sheet on phones', async () => {
    stubMobileMatchMedia();
    window.location.hash = '#/history';
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/sessions', () => json({ total: 0, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Điều hướng nhanh' });
    expect(within(nav).getByRole('link', { name: 'Bàn' }).getAttribute('href')).toBe('#/');
    const history = within(nav).getByRole('link', { name: 'Lịch sử' });
    expect(history.getAttribute('href')).toBe('#/history');
    expect(history.getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('link', { name: 'Báo cáo' }).getAttribute('href')).toBe('#/reports');
    expect(within(nav).getAllByRole('link').map(a => a.textContent)).toEqual(['Bàn', 'Lịch sử', 'Báo cáo']);

    // Quản lý: chỉ nhóm thiết lập quán, không có phần tài khoản.
    fireEvent.click(within(nav).getByRole('button', { name: 'Quản lý' }));
    const manage = screen.getByRole('dialog', { name: 'Quản lý' });
    expect(within(manage).getByRole('link', { name: 'Bàn và giá' })).toBeTruthy();
    expect(within(manage).getByRole('link', { name: 'Nhân viên' })).toBeTruthy();
    expect(within(manage).queryByRole('link', { name: 'Đặt bàn' })).toBeNull();
    expect(within(manage).queryByRole('button', { name: 'Đăng xuất' })).toBeNull();
    fireEvent.click(within(manage).getByRole('button', { name: 'Đóng' }));

    // Thêm: mọi mục còn lại + tài khoản.
    const more = within(nav).getByRole('button', { name: 'Thêm' });
    expect(more.getAttribute('aria-current')).toBeNull();
    fireEvent.click(more);
    const dialog = screen.getByRole('dialog', { name: 'Thêm' });
    for (const name of ['Đặt bàn', 'Khách hàng', 'Mã check-in', 'Nhật ký']) {
      expect(within(dialog).getByRole('link', { name })).toBeTruthy();
    }
    expect(within(dialog).queryByRole('link', { name: 'Bàn và giá' })).toBeNull();
    expect(within(dialog).queryByRole('link', { name: 'Lịch sử phiên' })).toBeNull();
    expect(within(dialog).getByRole('button', { name: 'Đăng xuất' })).toBeTruthy();
  });

  it('Quản lý tab is highlighted on a settings page', async () => {
    stubMobileMatchMedia();
    window.location.hash = '#/staff';
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Điều hướng nhanh' });
    expect(within(nav).getByRole('button', { name: 'Quản lý' }).getAttribute('aria-current')).toBe('page');
    expect(within(nav).getByRole('button', { name: 'Thêm' }).getAttribute('aria-current')).toBeNull();
  });

  it('admin gets admin tabs', async () => {
    stubMobileMatchMedia();
    window.location.hash = '#/';
    mock([
      ['GET /api/auth/me', () => json(admin)],
      ['GET /api/admin/overview', () => json({ venues: { active: 2, suspended: 0 }, users: { owner: 2, staff: 3, customer: 10 } })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const nav = await screen.findByRole('navigation', { name: 'Điều hướng nhanh' });
    expect(within(nav).getByRole('link', { name: 'Tổng quan' }).getAttribute('href')).toBe('#/');
    expect(within(nav).getByRole('link', { name: 'Quán' }).getAttribute('href')).toBe('#/venues');
    expect(within(nav).getByRole('link', { name: 'Nhật ký' }).getAttribute('href')).toBe('#/audit');
    expect(within(nav).getByRole('button', { name: 'Thêm' })).toBeTruthy();
  });

  it('DataTable cells carry their column label', () => {
    const rows = [{ id: '1', name: 'Bàn 1', status: 'Sẵn sàng' }];
    render(
      <DataTable
        rows={rows}
        rowKey={r => r.id}
        empty={null}
        columns={[
          { key: 'name', header: 'Tên', render: r => r.name },
          { key: 'status', header: 'Trạng thái', render: r => r.status },
        ]}
      />,
    );
    const cells = screen.getAllByRole('cell');
    expect(cells).toHaveLength(2);
    expect(cells[0].getAttribute('data-label')).toBe('Tên');
    expect(cells[1].getAttribute('data-label')).toBe('Trạng thái');
  });

  it('customer cancel dialog says what happens to the deposit', async () => {
    const customer: AuthUser = { id: 9, role: 'customer', login: '0901111111', display_name: 'Anh Nam', must_change_password: false, venue, csrf_token: 'tok' };
    const startAt = new Date(Date.now() + 30 * 60_000).toISOString();
    const endAt = new Date(Date.now() + 90 * 60_000).toISOString();
    const booking: BookingView = {
      id: 'b-soon',
      table_id: 1,
      table_name: 'Bàn 1',
      status: 'CONFIRMED',
      start_at: startAt,
      end_at: endAt,
      expires_at: null,
      session_id: null,
      created_at: '2026-11-30T09:00:00Z',
      deposit: { amount: 50000, status: 'PAID', provider: 'mock', is_mock: true, applied_amount: 0, refunded_amount: 0 },
    };
    window.location.hash = '#/my/bookings';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/booking-settings', () => json({ deposit_amount: 50000, hold_minutes: 15, refund_before_minutes: 60, noshow_grace_minutes: 30, payment_is_mock: true })],
      ['GET /api/venues/1/my/bookings', () => json([booking])],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T10:00:00Z', hints: [] })],
    ]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Huỷ lịch' }));
    const dialog = await screen.findByRole('dialog', { name: 'Huỷ lịch đặt này?' });
    expect(within(dialog).getByRole('button', { name: 'Giữ lịch' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: /^Huỷ lịch, mất cọc/ })).toBeTruthy();
  });

  it('checkout puts the amount due first and keeps void away from the pay button', async () => {
    const activeSession: SessionView = {
      id: 'sess-1',
      table_id: 2,
      table_name: 'Bàn 2',
      status: 'ACTIVE',
      started_at: '2026-11-30T03:00:00Z',
      ended_at: null,
      rate_snapshot: 60000,
      customer_id: null,
      void_reason: null,
      elapsed_seconds: 3725,
      billable_minutes: 63,
      table_amount: 63000,
      items_amount: 0,
      amount_vnd: 63000,
      items: [],
      deposit_applied: 0,
      voucher_discount: 0,
      amount_due: 63000,
    };
    const playingTable: TableRow = { id: 2, name: 'Bàn 2', table_type: 'pool', hourly_rate: 60000, status: 'ACTIVE', session: activeSession };
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-11-30T04:02:05Z', tables: [playingTable] })],
      ['GET /api/venues/1/revenue/today', () => json({ date: '2026-11-30', total_vnd: 0, session_count: 0, by_table: [] })],
      ['GET /api/venues/1/sessions/sess-1/quote', () => json(activeSession)],
      ['GET /api/venues/1/products', () => json([])],
      ['GET /api/venues/1/customers', () => json({ total: 0, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T04:02:05Z', hints: [] })],
    ]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /^Tính tiền Bàn/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết Bàn 2' });
    await within(dialog).findByTestId('quote-amount');

    const dueLabel = within(dialog).getByText('Cần thu');
    const itemsHeading = within(dialog).getByText('Dịch vụ đã gọi');
    expect(dueLabel.compareDocumentPosition(itemsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const footer = dialog.querySelector('.modal-actions') as HTMLElement;
    expect(footer).toBeTruthy();
    expect(within(footer).getByRole('button', { name: /^Thanh toán/ })).toBeTruthy();

    const voidButton = within(dialog).getByRole('button', { name: 'Huỷ phiên mở nhầm…' });
    expect(voidButton.closest('.modal-actions')).toBeNull();
  });

  it('staff bookings list comes before the deposit rules', async () => {
    const booking: BookingView = {
      id: 'b-9',
      table_id: 1,
      table_name: 'Bàn 1',
      status: 'CONFIRMED',
      start_at: '2026-11-30T05:00:00Z',
      end_at: '2026-11-30T06:00:00Z',
      expires_at: null,
      session_id: null,
      created_at: '2026-11-30T03:00:00Z',
      deposit: { amount: 50000, status: 'PAID', provider: 'mock', is_mock: true, applied_amount: 0, refunded_amount: 0 },
      customer: { id: 9, name: 'Anh Nam', phone: '0901111111' },
    };
    window.location.hash = '#/bookings';
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/bookings', () => json([booking])],
      ['GET /api/venues/1/booking-settings', () => json({ deposit_amount: 50000, hold_minutes: 15, refund_before_minutes: 60, noshow_grace_minutes: 30, payment_is_mock: true })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T04:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const rowCell = await screen.findByText('Anh Nam · 0901111111');
    const summary = screen.getByText('Luật đặt bàn và tiền cọc');
    expect(rowCell.compareDocumentPosition(summary) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    const details = summary.closest('details') as HTMLDetailsElement;
    expect(details).toBeTruthy();
    expect(details.open).toBe(false);
  });

  it('useMediaQuery follows changes', () => {
    let current = false;
    const listeners = new Set<() => void>();
    vi.stubGlobal('matchMedia', (query: string) => ({
      get matches() { return current; },
      media: query,
      addEventListener(_event: string, cb: () => void) { listeners.add(cb); },
      removeEventListener(_event: string, cb: () => void) { listeners.delete(cb); },
    }));
    function Probe() {
      const match = useMediaQuery('(max-width: 899px)');
      return <span data-testid="mq">{String(match)}</span>;
    }
    render(<Probe />);
    expect(screen.getByTestId('mq').textContent).toBe('false');
    act(() => {
      current = true;
      listeners.forEach(cb => cb());
    });
    expect(screen.getByTestId('mq').textContent).toBe('true');
    act(() => {
      current = false;
      listeners.forEach(cb => cb());
    });
    expect(screen.getByTestId('mq').textContent).toBe('false');
  });

  const customer: AuthUser = { id: 9, role: 'customer', login: '0901111111', display_name: 'Anh Nam', must_change_password: false, venue, csrf_token: 'tok' };
  const minimalGame: GameState = {
    points: 100,
    level: { name: 'Bạc', next_at: 500 },
    streak: 2,
    best_streak: 4,
    checked_in_today: true,
    checkin_mode: 'wifi',
    checkin_points: 10,
    needs_code: false,
    calendar: [],
    next_milestone: null,
    tickets: [],
    wheel: { enabled: false, prizes: [], daily_guarantee: false },
    vouchers: [],
    ledger: [],
  };

  it('Hiện Billy is a 44px switch', async () => {
    window.location.hash = '#/my/profile';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const toggle = (await screen.findByRole('switch', { name: 'Hiện Billy' })) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    expect(toggle.closest('label.switch')).toBeTruthy();
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(window.localStorage.getItem(`tronvo:muted:${customer.id}`)).toBe('1');
  });

  it('booking bar summarises the chosen table', async () => {
    const availability: Availability = {
      server_time: new Date().toISOString(),
      settings: { deposit_amount: 50000, hold_minutes: 15, refund_before_minutes: 60, noshow_grace_minutes: 30, payment_is_mock: true },
      durations: [60],
      tables: [
        { id: 1, name: 'Bàn 1', table_type: 'pool', hourly_rate: 60000, playing_now: false, busy: [] },
        { id: 2, name: 'Bàn 2', table_type: 'pool', hourly_rate: 80000, playing_now: false, busy: [] },
      ],
    };
    window.location.hash = '#/my/book';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/availability', () => json(availability)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    const group = await screen.findByRole('radiogroup', { name: 'Chọn bàn' });
    const card1 = within(group).getByRole('radio', { name: /Bàn 1/ });
    const card2 = within(group).getByRole('radio', { name: /Bàn 2/ });
    fireEvent.click(card2);
    const bar = document.querySelector('.booking-bar') as HTMLElement;
    expect(bar).toBeTruthy();
    expect(bar.textContent).toContain('Bàn 2');
    expect(card2.textContent).toContain('Đã chọn');
    expect(card1.textContent).not.toContain('Đã chọn');
  });

  it('spin win shows the happy mascot, a miss does not celebrate', async () => {
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    const spinGame: GameState = {
      ...minimalGame,
      tickets: [{ id: 41, day: '2026-11-30', expires_at: '2026-12-01T00:00:00Z' }],
      wheel: {
        enabled: true,
        prizes: [
          { id: 1, name: '+20 điểm', kind: 'points', value: 20 },
          { id: 2, name: 'Chúc may mắn', kind: 'nothing', value: 0 },
        ],
        daily_guarantee: false,
      },
    };
    window.location.hash = '#/my/spin';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(spinGame)],
      ['POST /api/venues/1/my/spins/41/spin', () => json({
        duplicate: false,
        prize: { id: 1, name: '+20 điểm', kind: 'points', value: 20 },
        prize_index: 0,
        voucher: null,
        points: 120,
      })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quay (1 lượt)' }));
    const winDialog = await screen.findByRole('dialog', { name: 'Chúc mừng bạn!' });
    expect(winDialog.querySelector('img.tronvo-img')).toBeTruthy();
    expect(winDialog.classList.contains('win-good')).toBe(true);

    cleanup();
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(spinGame)],
      ['POST /api/venues/1/my/spins/41/spin', () => json({
        duplicate: false,
        prize: { id: 2, name: 'Chúc may mắn', kind: 'nothing', value: 0 },
        prize_index: 1,
        voucher: null,
        points: 100,
      })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Quay (1 lượt)' }));
    const missDialog = await screen.findByRole('dialog', { name: 'Lần này chưa may mắn' });
    expect(missDialog.querySelector('img.tronvo-img')).toBeTruthy();
    expect(missDialog.classList.contains('win-miss')).toBe(true);
  });

  it('greeting does not pop the mascot bubble', async () => {
    const greetingHint: Hint = {
      id: 'g1',
      kind: 'greeting',
      severity: 'info',
      mood: 'wave',
      message: 'Chào buổi tối Anh Nam!',
      action: null,
    };
    const remindHint: Hint = {
      id: 'r1',
      kind: 'spin',
      severity: 'remind',
      mood: 'remind',
      message: 'Bạn có 1 lượt quay hôm nay.',
      action: null,
    };

    const calls1: string[] = [];
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      calls1.push(key);
      if (key === 'GET /api/auth/me') return json(customer);
      if (key === 'GET /api/hints') return json({ server_time: '2026-11-30T12:00:00Z', hints: [greetingHint] } satisfies HintsResponse);
      return json({ detail: 'not mocked' }, 404);
    }));
    render(<AuthProvider><MascotDock /></AuthProvider>);
    await waitFor(() => expect(calls1).toContain('GET /api/hints'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });

    const cat = screen.getByRole('button', { name: 'Billy' });
    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();
    expect(cat.querySelector('.tronvo-badge')).toBeNull();

    fireEvent.click(cat);
    const greetDialog = screen.getByRole('dialog', { name: 'Billy nói' });
    expect(greetDialog.textContent).toContain(greetingHint.message);

    cleanup();
    window.localStorage.clear();
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [greetingHint, remindHint] } satisfies HintsResponse)],
    ]);
    render(<AuthProvider><MascotDock /></AuthProvider>);
    const remindDialog = await screen.findByRole('dialog', { name: 'Billy nói' });
    expect(remindDialog.textContent).toContain(remindHint.message);
    expect(remindDialog.textContent).not.toContain(greetingHint.message);
    expect(screen.queryByRole('button', { name: 'Lời nhắc tiếp theo' })).toBeNull();
  });

  it('top bar uses the tab label on phones', async () => {
    stubMobileMatchMedia();
    window.location.hash = '#/';
    mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-11-30T12:00:00Z', tables: [] })],
      ['GET /api/venues/1/revenue/today', () => json({ date: '2026-11-30', total_vnd: 0, session_count: 0, by_table: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    await screen.findByRole('navigation', { name: 'Điều hướng nhanh' });
    const topLabel = document.querySelector('.sidebar-page');
    expect(topLabel?.textContent).toBe('Bàn');
  });

  it('customer nav indicator tracks active index for regular and guest users', async () => {
    window.location.hash = '#/my/wallet';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    await screen.findByRole('heading', { name: 'Ví của tôi' });
    const indicator = document.querySelector('.cx-nav-indicator');
    expect(indicator).toBeTruthy();
    expect(indicator?.getAttribute('style')).toContain('--cx-nav-index: 3');

    cleanup();
    const guest: AuthUser = { ...customer, id: 50, login: 'guest-a1b2c3d4e5f6', display_name: 'Minh', is_guest: true };
    window.location.hash = '#/my/wallet';
    mock([
      ['GET /api/auth/me', () => json(guest)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] })],
    ]);
    render(<App />);
    await screen.findByRole('heading', { name: 'Ví của tôi' });
    const guestIndicator = document.querySelector('.cx-nav-indicator');
    expect(guestIndicator).toBeTruthy();
    expect(guestIndicator?.getAttribute('style')).toContain('--cx-nav-index: 3');
  });
});
