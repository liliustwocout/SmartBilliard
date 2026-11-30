// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, BookingView, SessionView, TableRow } from './api';
import { mobileTabsFor } from './pages/AppShell';
import { DataTable } from './ui/components';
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
    expect(mobileTabsFor('owner')).toEqual(['#/', '#/bookings', '#/customers', '#/checkin-code']);
    expect(mobileTabsFor('staff')).toEqual(['#/', '#/bookings', '#/customers', '#/checkin-code']);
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
    expect(within(nav).getByRole('link', { name: 'Đặt bàn' }).getAttribute('href')).toBe('#/bookings');
    expect(within(nav).getByRole('link', { name: 'Khách' }).getAttribute('href')).toBe('#/customers');
    expect(within(nav).getByRole('link', { name: 'Check-in' }).getAttribute('href')).toBe('#/checkin-code');

    const more = within(nav).getByRole('button', { name: 'Thêm' });
    expect(more.getAttribute('aria-current')).toBe('page');

    fireEvent.click(more);
    const dialog = screen.getByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Lịch sử phiên' })).toBeTruthy();
    expect(within(dialog).getByRole('button', { name: 'Đăng xuất' })).toBeTruthy();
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
    fireEvent.click(await screen.findByRole('button', { name: 'Tính tiền' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chi tiết Bàn 2' });
    await within(dialog).findByTestId('quote-amount');

    const dueLabel = within(dialog).getByText('Cần thu');
    const itemsHeading = within(dialog).getByText('Dịch vụ đã gọi');
    expect(dueLabel.compareDocumentPosition(itemsHeading) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();

    const footer = dialog.querySelector('.modal-actions') as HTMLElement;
    expect(footer).toBeTruthy();
    expect(within(footer).getByRole('button', { name: /^Đã thu/ })).toBeTruthy();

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
});
