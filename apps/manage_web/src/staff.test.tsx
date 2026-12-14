// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, HandoverCurrent, MyAttendanceStatus, RevenueReport, SessionView, StaffRow, TableRow, TimesheetReport } from './api';
import { money } from './format';
import { POSITION_PRESETS } from './staffMeta';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.location.hash = '';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'owner-a', display_name: 'Chủ A', must_change_password: false, venue, csrf_token: 'tok' };
const attendant: AuthUser = {
  id: 4, role: 'staff', login: 'pv-1', display_name: 'Phục vụ Lan', must_change_password: false,
  position: 'attendant', permissions: ['operate_tables', 'manage_bookings', 'manage_matches'], venue, csrf_token: 'tok',
};
const shiftManager: AuthUser = {
  id: 5, role: 'staff', login: 'ql-1', display_name: 'Quản lý Hùng', must_change_password: false,
  position: 'shift_manager', permissions: ['operate_tables', 'manage_bookings', 'manage_matches', 'checkout', 'manage_customers', 'view_today_revenue', 'void_session', 'view_reports'],
  venue, csrf_token: 'tok',
};

const sampleStaff: StaffRow = {
  id: 7,
  login: 'nv-lan',
  display_name: 'Lan',
  status: 'ACTIVE',
  must_change_password: false,
  created_at: '2026-11-22T03:00:00Z',
  position: 'cashier',
  phone: '0901234567',
  wage_type: 'per_shift',
  wage_rate: 150000,
  hired_date: '2026-11-01',
  note: null,
  permissions: POSITION_PRESETS.cashier,
  is_locked_login: true,
  locked_until: '2026-11-22T04:00:00Z',
  active_sessions_count: 2,
  last_seen_at: '2026-11-22T03:30:00Z',
  on_shift: true,
  current_clock_in_at: '2026-11-22T01:00:00Z',
};

const baseSession: SessionView = {
  id: 'sess-1', table_id: 2, table_name: 'Bàn 2', status: 'ACTIVE', started_at: '2026-11-22T03:00:00Z', ended_at: null,
  rate_snapshot: 60000, customer_id: null, void_reason: null, opened_by_name: 'Phục vụ Lan', closed_by_name: null,
  elapsed_seconds: 1800, billable_minutes: 30, table_amount: 30000, items_amount: 0, amount_vnd: 30000, items: [],
  deposit_applied: 0, voucher_discount: 0, amount_due: 30000,
};
const playingTable: TableRow = { id: 2, name: 'Bàn 2', table_type: 'pool', hourly_rate: 60000, status: 'ACTIVE', session: baseSession };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type MockRoute = [string, (init?: RequestInit) => Response];
function mock(user: AuthUser, extra: MockRoute[] = []) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  const routes: MockRoute[] = [
    ['GET /api/auth/me', () => json(user)],
    ['GET /api/hints', () => json({ server_time: '2026-11-22T03:00:00Z', hints: [] })],
    ['GET /api/venues/1/tables', () => json({ server_time: '2026-11-22T03:00:00Z', tables: [playingTable] })],
    ['GET /api/venues/1/revenue/today', () => json({ date: '2026-11-22', total_vnd: 120000, session_count: 2, by_table: [] })],
    ...extra,
  ];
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

describe('Wave 1: staff profiles, permissions, self password and staff reports', () => {
  it('edits staff profile, unlocks login lockout, and revokes sessions', async () => {
    window.location.hash = '#/staff';
    const calls = mock(owner, [
      ['GET /api/venues/1/staff', () => json([sampleStaff])],
      ['PATCH /api/venues/1/staff/7', () => json({ ...sampleStaff, display_name: 'Lan Ca Tối', position: 'shift_manager' })],
      ['POST /api/venues/1/staff/7/unlock', () => json({ ...sampleStaff, is_locked_login: false })],
      ['POST /api/venues/1/staff/7/revoke-sessions', () => json({ ok: true, revoked: 2 })],
    ]);
    render(<App />);
    expect(await screen.findByText('Khoá tạm do nhập sai')).toBeTruthy();
    expect(screen.getByText('Trong ca')).toBeTruthy();

    // Unlock login
    fireEvent.click(screen.getByRole('button', { name: 'Mở khoá sai MK' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/staff/7/unlock')).toBe(true));

    // Revoke sessions with confirm dialog (target button inside table, not sidebar logout)
    const table = screen.getByRole('table');
    fireEvent.click(within(table).getByRole('button', { name: 'Đăng xuất' }));
    const revDialog = await screen.findByRole('dialog', { name: 'Đăng xuất Lan khỏi mọi thiết bị?' });
    fireEvent.click(within(revDialog).getByRole('button', { name: 'Đăng xuất ngay' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/staff/7/revoke-sessions')).toBe(true));

    // Edit staff modal
    fireEvent.click(within(table).getByRole('button', { name: 'Sửa' }));
    const editDialog = await screen.findByRole('dialog', { name: 'Sửa nhân viên · Lan' });
    fireEvent.change(within(editDialog).getByLabelText('Tên nhân viên'), { target: { value: 'Lan Ca Tối' } });
    fireEvent.change(within(editDialog).getByLabelText('Chức danh & nhóm quyền'), { target: { value: 'shift_manager' } });
    fireEvent.click(within(editDialog).getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(bodyOf(calls, 'PATCH /api/venues/1/staff/7')).toMatchObject({
      display_name: 'Lan Ca Tối',
      position: 'shift_manager',
    }));
  });

  it('attendant opens table tile in order-only mode without checkout, prepaid edit, revenue today or customers link', async () => {
    mock(attendant, [
      ['GET /api/venues/1/sessions/sess-1/quote', () => json(baseSession)],
      ['GET /api/venues/1/products', () => json([])],
      ['GET /api/venues/1/customers', () => json({ total: 0, items: [] })],
    ]);
    render(<App />);
    const tile = await screen.findByRole('button', { name: /Bàn 2/ });
    expect(screen.queryByTestId('revenue-today')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Khách hàng' })).toBeNull();
    expect(screen.getByRole('link', { name: 'Ca & Chấm công' })).toBeTruthy();

    fireEvent.click(tile);
    const dlg = await screen.findByRole('dialog', { name: 'Chi tiết Bàn 2' });
    await within(dlg).findByTestId('quote-amount');
    expect(within(dlg).queryByRole('button', { name: /^Thanh toán/ })).toBeNull();
    expect(within(dlg).queryByLabelText('Tiền trả trước (₫)')).toBeNull();
    expect(within(dlg).getByText(/chỉ hỗ trợ mở bàn và gọi dịch vụ/)).toBeTruthy();
  });

  it('shift_manager can see Reports page with by_staff performance without CSV export', async () => {
    window.location.hash = '#/reports';
    const report: RevenueReport = {
      from: '2026-10-24', to: '2026-11-22', group: 'day',
      totals: { revenue: 150000, sessions: 2, table_amount: 120000, items_amount: 30000, voucher_discount: 0, deposit_applied: 0, collected_cash: 150000, collected_transfer: 0 },
      series: [{ key: '2026-11-22', revenue: 150000, sessions: 2 }],
      by_table: [{ table_id: 2, table_name: 'Bàn 2', sessions: 2, minutes: 120, revenue: 150000 }],
      by_staff: [{ user_id: 5, display_name: 'Quản lý Hùng', role: 'staff', sessions_opened: 2, sessions_closed: 2, sessions_voided: 0, revenue: 150000, collected_cash: 150000, collected_transfer: 0, items_amount: 30000 }],
      top_items: [],
      sessions_by_start_hour: Array(24).fill(0),
    };
    mock(shiftManager, [['GET /api/venues/1/reports/revenue', () => json(report)]]);
    render(<App />);
    expect(await screen.findByText('Hiệu suất theo nhân viên')).toBeTruthy();
    expect(screen.getAllByText('Quản lý Hùng').length).toBeGreaterThan(0);
    expect(screen.queryByRole('link', { name: 'Xuất CSV hoá đơn' })).toBeNull();
  });

  it('allows owner or staff to change own password from sidebar modal', async () => {
    const calls = mock(owner, [['POST /api/auth/change-password', () => json({ ok: true })]]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi mật khẩu' }));
    const dlg = await screen.findByRole('dialog', { name: 'Đổi mật khẩu' });
    fireEvent.change(within(dlg).getByLabelText('Mật khẩu hiện tại'), { target: { value: 'OldPass-2026!' } });
    fireEvent.change(within(dlg).getByLabelText('Mật khẩu mới'), { target: { value: 'NewPass-2026!' } });
    fireEvent.change(within(dlg).getByLabelText('Nhập lại mật khẩu mới'), { target: { value: 'NewPass-2026!' } });
    fireEvent.click(within(dlg).getByRole('button', { name: 'Lưu mật khẩu mới' }));
    await waitFor(() => expect(bodyOf(calls, 'POST /api/auth/change-password')).toEqual({
      current_password: 'OldPass-2026!',
      new_password: 'NewPass-2026!',
    }));
  });
});

describe('Wave 2 & 3: schedules, attendance, timesheet, MyShiftsPage and cash handover', () => {
  it('switches across owner StaffPage tabs: timesheet and shared cash drawer handover', async () => {
    window.location.hash = '#/staff';
    const timesheet: TimesheetReport = {
      from: '2026-11-01', to: '2026-11-22',
      totals: { staff_count: 1, shifts_count: 10, worked_minutes: 3600, late_count: 1, total_estimated_vnd: 1500000 },
      items: [{
        user_id: 7, display_name: 'Lan', login: 'nv-lan', status: 'ACTIVE', position: 'cashier',
        wage_type: 'per_shift', wage_rate: 150000, shifts_count: 10, open_shifts_count: 0,
        worked_minutes: 3600, late_count: 1, late_minutes: 15, early_leave_count: 0, early_leave_minutes: 0,
        shift_pay_vnd: 1500000, monthly_salary_vnd: 0, total_estimated_vnd: 1500000,
      }],
    };
    const handoverCurrent: HandoverCurrent = {
      open: {
        id: 'h-1', status: 'OPEN', opened_by: 7, opened_by_name: 'Lan', closed_by: null, closed_by_name: null,
        received_by: null, received_by_name: null, opened_at: '2026-11-22T01:00:00Z', closed_at: null,
        opening_cash_vnd: 500000, expected_cash_vnd: 120000, expected_transfer_vnd: 50000,
        expected_drawer_cash_vnd: 620000, sessions_paid_count: 3, sessions_voided_count: 0,
        actual_cash_vnd: null, variance_vnd: null, handover_note: null, reviewed_by_name: null, reviewed_at: null, review_note: null,
      },
      suggested_opening_cash_vnd: 500000,
      operators: [{ id: 2, display_name: 'Chủ A', role: 'owner' }, { id: 7, display_name: 'Lan', role: 'staff' }],
    };

    const calls = mock(owner, [
      ['GET /api/venues/1/staff', () => json([sampleStaff])],
      ['GET /api/venues/1/reports/timesheet', () => json(timesheet)],
      ['GET /api/venues/1/handovers/current', () => json(handoverCurrent)],
      ['GET /api/venues/1/handovers', () => json({ items: [] })],
      ['POST /api/venues/1/handovers/h-1/close', () => json({ ...handoverCurrent.open, status: 'SUBMITTED', actual_cash_vnd: 600000, variance_vnd: -20000 })],
    ]);

    render(<App />);
    await screen.findByText('Lan');

    fireEvent.click(screen.getByRole('tab', { name: 'Bảng công' }));
    expect((await screen.findAllByText(money(1500000))).length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'Xuất CSV bảng công' }).getAttribute('href')).toContain('/api/venues/1/reports/timesheet.csv');

    fireEvent.click(screen.getByRole('tab', { name: 'Giao ca' }));
    expect(await screen.findByText('Két thu ngân chung của quán')).toBeTruthy();
    expect(screen.getAllByText(money(620000)).length).toBeGreaterThan(0);

    fireEvent.click(screen.getByRole('button', { name: 'Chốt & bàn giao két' }));
    const closeDlg = await screen.findByRole('dialog', { name: 'Chốt & bàn giao két thu ngân' });
    fireEvent.change(within(closeDlg).getByLabelText('Tiền mặt thực đếm tại két (₫)'), { target: { value: '600000' } });
    fireEvent.click(within(closeDlg).getByRole('button', { name: 'Xác nhận chốt ca' }));
    await waitFor(() => expect(bodyOf(calls, 'POST /api/venues/1/handovers/h-1/close')).toMatchObject({ actual_cash_vnd: 600000 }));
  });

  it('staff clocks in on MyShiftsPage and views upcoming schedule', async () => {
    window.location.hash = '#/my-shifts';
    const myStatus: MyAttendanceStatus = {
      is_staff: true,
      attendance_mode: 'wifi',
      require_clock_in_to_operate: false,
      wifi_configured: true,
      on_venue_wifi: true,
      active_log: null,
      today_schedules: [{ id: 1, user_id: 4, staff_name: 'Phục vụ Lan', shift_template_id: 1, shift_name: 'Ca sáng', work_date: '2026-11-22', start_minute: 480, end_minute: 840, note: null, attendance_id: null, attendance_status: null }],
      upcoming_schedules: [{ id: 1, user_id: 4, staff_name: 'Phục vụ Lan', shift_template_id: 1, shift_name: 'Ca sáng', work_date: '2026-11-22', start_minute: 480, end_minute: 840, note: null, attendance_id: null, attendance_status: null }],
      month_summary: { month: '2026-11', shifts_count: 5, worked_minutes: 1800, late_count: 0, late_minutes: 0, wage_type: 'per_shift', wage_rate: 150000, estimated_pay_vnd: 750000 },
    };
    const calls = mock(attendant, [
      ['GET /api/venues/1/my/attendance/status', () => json(myStatus)],
      ['GET /api/venues/1/attendance', () => json({ from: '2026-11-01', to: '2026-11-22', open_now: [], items: [] })],
      ['POST /api/venues/1/my/attendance/clock-in', () => json({ id: 'att-1', status: 'OPEN' }, 201)],
    ]);
    render(<App />);
    expect(await screen.findByText('Đúng Wi-Fi quán')).toBeTruthy();
    expect(screen.getByText('Ca sáng')).toBeTruthy();
    expect(screen.getByText(money(750000))).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Chấm công vào ca' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/my/attendance/clock-in')).toBe(true));
  });
});
