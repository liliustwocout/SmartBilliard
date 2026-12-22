// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser } from './api';
import { shiftMonth } from './payroll';
import type { PayrollItem, PayrollMonth } from './payroll';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-02-05T03:00:00Z') });
  window.location.hash = '#/staff';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'owner-a', display_name: 'Chủ A', must_change_password: false, venue, csrf_token: 'tok' };
const staff: AuthUser = {
  id: 7, role: 'staff', login: 'lan', display_name: 'Lan', must_change_password: false, position: 'attendant',
  permissions: ['operate_tables'], venue, csrf_token: 'tok',
};

const item: PayrollItem = {
  user_id: 7, display_name: 'Lan', login: 'lan', position: 'attendant', wage_type: 'hourly', wage_rate: 30000, contract: 'none',
  insurance_salary: 0, paid_leave_days: 0, rest_dates: [],
  shifts: [{ work_date: '2027-01-04', start: '2027-01-04T14:00', end: '2027-01-05T00:00', minutes: 600, night_minutes: 120, wage_type: 'hourly', wage_rate: 30000, base_pay_vnd: 300000 }],
  shifts_count: 1, worked_minutes: 600, monthly_days: 0, standard_days: 26, base_vnd: 300000, night_minutes: 120, night_vnd: 18000,
  overtime: [{ key: 'log-1:weekday:120', work_date: '2027-01-04', kind: 'weekday', minutes: 120, night_minutes: 120, amount_vnd: 42000, approved: false, replaces_day: false }],
  overtime_vnd: 0, bonus_vnd: 0, allowance_vnd: 0, correction_vnd: 0, gross_vnd: 318000, exempt_vnd: 18000,
  insurance_employee: {}, insurance_employee_vnd: 0, insurance_employer: {}, insurance_employer_vnd: 0,
  pit_method: 'none', taxable_vnd: 0, pit_vnd: 0, advance_vnd: 50000, damage_vnd: 0, net_vnd: 268000,
  adjustments: [{ id: 11, kind: 'ADVANCE', amount: 50000, note: '15/01' }], issues: [],
};
const january: PayrollMonth = {
  month: '2027-01', status: 'DRAFT', rules_verified: false,
  totals: { net_vnd: 268000, gross_vnd: 318000, insurance_employee_vnd: 0, insurance_employer_vnd: 0, pit_vnd: 0 },
  issues: [], items: [item],
};
const pending = { id: 'overtime_pending:7', code: 'overtime_pending', level: 'warn' as const, message: 'Có giờ tăng ca chưa duyệt, chưa tính vào lương.', user_id: 7, display_name: 'Lan' };
const openShift = { id: 'open_shift:7', code: 'open_shift', level: 'block' as const, message: 'Còn 1 ca chưa bấm tan ca trong tháng.', user_id: 7, display_name: 'Lan' };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type MockRoute = [string, (init?: RequestInit) => Response];
function mock(user: AuthUser, extra: MockRoute[] = []) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  const routes: MockRoute[] = [
    ['GET /api/auth/me', () => json(user)],
    ['GET /api/hints', () => json({ server_time: '2027-02-05T03:00:00Z', hints: [] })],
    ['GET /api/venues/1/staff', () => json([])],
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
const bodies = (calls: Array<{ key: string; init?: RequestInit }>, key: string) =>
  calls.filter(c => c.key === key).map(c => JSON.parse(String(c.init?.body ?? 'null')));

const GET_JAN = 'GET /api/venues/1/payroll/2027-01';
const FINALIZE = 'POST /api/venues/1/payroll/2027-01/finalize';

async function openTab() {
  render(<App />);
  fireEvent.click(await screen.findByRole('tab', { name: 'Bảng lương' }));
}
async function openSlip() {
  await openTab();
  fireEvent.click(await screen.findByRole('button', { name: /Lan.*268/ }));
  return screen.findByRole('dialog', { name: /Lan/ });
}

/** jsdom không tự phát sự kiện toggle của <details>. */
function openSection(title: string) {
  const details = screen.getByText(title).closest('details') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
}

describe('shiftMonth', () => {
  it('crosses the year boundary', () => {
    expect(shiftMonth('2027-01', -1)).toBe('2026-12');
    expect(shiftMonth('2026-12', 1)).toBe('2027-01');
  });
});

describe('owner payroll tab', () => {
  it('opens last month with totals, draft badge, estimate notice and export links', async () => {
    mock(owner, [[GET_JAN, () => json(january)]]);
    await openTab();
    expect(await screen.findByText('Tháng 01/2027')).toBeTruthy();
    expect(screen.getByText('Nháp')).toBeTruthy();
    expect(screen.getByTestId('payroll-net').textContent).toMatch(/268\.000/);
    expect(screen.getByText(/Ước tính, mức luật chưa đối chiếu văn bản gốc/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xuất Excel' }).getAttribute('href')).toBe('/api/venues/1/payroll/2027-01/export.xlsx');
    expect(screen.getByRole('link', { name: 'Xuất Word' }).getAttribute('href')).toBe('/api/venues/1/payroll/2027-01/export.docx');
  });

  it('cannot go past the current month', async () => {
    mock(owner, [[GET_JAN, () => json(january)], ['GET /api/venues/1/payroll/2027-02', () => json({ ...january, month: '2027-02' })]]);
    await openTab();
    await screen.findByText('Tháng 01/2027');
    fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
    expect(await screen.findByText('Tháng 02/2027')).toBeTruthy();
    expect((screen.getByRole('button', { name: 'Tháng sau' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('shows warnings from the server and only then sends the acknowledgement', async () => {
    const calls = mock(owner, [
      [FINALIZE, init => JSON.parse(String(init?.body)).acknowledged.length
        ? json({ ...january, status: 'FINALIZED' })
        : json({ detail: 'Kiểm tra các lưu ý trước khi chốt.', code: 'payroll_warnings', issues: [pending] }, 409)],
      [GET_JAN, () => json(january)],
    ]);
    await openTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Chốt lương tháng 01/2027' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chốt lương tháng 01/2027?' });
    expect(within(dialog).getByText('Sau khi chốt, sửa chấm công hoặc đơn giá sẽ không làm đổi bảng lương này.')).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Chốt lương' }));
    expect(await within(dialog).findByText(/tăng ca chưa duyệt/)).toBeTruthy();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Vẫn chốt lương' }));
    expect(await screen.findByText('Đã chốt')).toBeTruthy();
    expect(bodies(calls, FINALIZE)).toEqual([{ acknowledged: [] }, { acknowledged: ['overtime_pending:7'] }]);
  });

  it('blocks finalizing while a shift is still open', async () => {
    const calls = mock(owner, [[GET_JAN, () => json({ ...january, issues: [openShift] })]]);
    await openTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Chốt lương tháng 01/2027' }));
    const dialog = await screen.findByRole('dialog', { name: 'Chưa chốt được lương' });
    expect(within(dialog).getByText(/Còn 1 ca chưa bấm tan ca/)).toBeTruthy();
    expect(within(dialog).queryByRole('button', { name: /Chốt|Vẫn chốt/ })).toBeNull();
    expect(bodies(calls, FINALIZE)).toEqual([]);
  });

  it('approves one overtime line with its exact key and keeps other inputs', async () => {
    const calls = mock(owner, [
      ['PATCH /api/venues/1/payroll/2027-01/entries/7', () => json({
        ...january, items: [{ ...item, overtime_vnd: 42000, net_vnd: 310000, overtime: [{ ...item.overtime[0], approved: true }] }] })],
      [GET_JAN, () => json({ ...january, items: [{ ...item, paid_leave_days: 1, rest_dates: ['2027-01-03'] }] })],
    ]);
    const dialog = await openSlip();
    fireEvent.click(within(dialog).getByRole('switch', { name: /Tăng ca ngày thường 04\/01/ }));
    await waitFor(() => expect(bodies(calls, 'PATCH /api/venues/1/payroll/2027-01/entries/7')).toEqual([
      { approve: ['log-1:weekday:120'] }]));
    expect((await within(dialog).findByTestId('slip-net')).textContent).toMatch(/310\.000/);
  });

  it('adds a deduction as a negative correction and removes an advance', async () => {
    const calls = mock(owner, [
      ['POST /api/venues/1/payroll/2027-01/adjustments', () => json(january, 201)],
      ['DELETE /api/venues/1/payroll/2027-01/adjustments/11', () => json({ ...january, items: [{ ...item, adjustments: [] }] })],
      [GET_JAN, () => json(january)],
    ]);
    const dialog = await openSlip();
    openSection('Thêm tạm ứng, thưởng, khoản trừ');
    fireEvent.change(within(dialog).getByLabelText('Loại khoản'), { target: { value: 'CORRECTION_DOWN' } });
    fireEvent.change(within(dialog).getByLabelText('Số tiền (₫)'), { target: { value: '20000' } });
    fireEvent.change(within(dialog).getByLabelText('Ghi chú'), { target: { value: 'Trả thừa tháng 12' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khoản' }));
    await waitFor(() => expect(bodies(calls, 'POST /api/venues/1/payroll/2027-01/adjustments')).toEqual([
      { user_id: 7, kind: 'CORRECTION', amount: -20000, note: 'Trả thừa tháng 12' }]));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Xoá Tạm ứng (15/01)' }));
    await waitFor(() => expect(calls.some(c => c.key === 'DELETE /api/venues/1/payroll/2027-01/adjustments/11')).toBe(true));
  });

  it('locks a finalized month but offers reopen and mark paid', async () => {
    const calls = mock(owner, [
      ['POST /api/venues/1/payroll/2027-01/reopen', () => json(january)],
      [GET_JAN, () => json({ ...january, status: 'FINALIZED' })],
    ]);
    const dialog = await openSlip();
    expect(within(dialog).queryByRole('button', { name: 'Thêm khoản' })).toBeNull();
    expect(within(dialog).queryByRole('switch')).toBeNull();
    expect(screen.queryByRole('button', { name: /^Chốt lương tháng/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'Đánh dấu đã trả' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Mở lại' }));
    const reopen = await screen.findByRole('dialog', { name: 'Mở lại kỳ lương?' });
    fireEvent.change(within(reopen).getByLabelText('Lý do'), { target: { value: 'Sai công' } });
    fireEvent.click(within(reopen).getByRole('button', { name: 'Mở lại kỳ lương' }));
    await waitFor(() => expect(bodies(calls, 'POST /api/venues/1/payroll/2027-01/reopen')).toEqual([{ reason: 'Sai công' }]));
    expect(await screen.findByText('Nháp')).toBeTruthy();
  });

  it('saves region and holidays then recalculates', async () => {
    const calls = mock(owner, [
      ['GET /api/venues/1/payroll/settings', () => json({ region: '1', holidays: [] })],
      ['PUT /api/venues/1/payroll/settings', () => json({ region: '3', holidays: ['2027-01-01'] })],
      [GET_JAN, () => json(january)],
    ]);
    await openTab();
    await screen.findByText('Tháng 01/2027');
    openSection('Vùng lương và ngày lễ');
    fireEvent.change(await screen.findByLabelText('Vùng lương tối thiểu'), { target: { value: '3' } });
    fireEvent.change(screen.getByLabelText('Thêm ngày lễ'), { target: { value: '2027-01-01' } });
    fireEvent.click(screen.getByRole('button', { name: 'Thêm ngày' }));
    const loads = calls.filter(c => c.key === GET_JAN).length;
    fireEvent.click(screen.getByRole('button', { name: 'Lưu vùng và ngày lễ' }));
    await waitFor(() => expect(bodies(calls, 'PUT /api/venues/1/payroll/settings')).toEqual([{ region: '3', holidays: ['2027-01-01'] }]));
    await waitFor(() => expect(calls.filter(c => c.key === GET_JAN).length).toBe(loads + 1));
  });

  it('keeps the latest figures and says so when recalculating fails', async () => {
    let gets = 0;
    const terms = { contract: 'none', full_time: false, standard_days: 26, insured: false, insurance_salary: 0, dependants: 0, no_withholding: false, night_included: false };
    const richer = { ...january, totals: { ...january.totals, net_vnd: 310000 }, items: [{ ...item, net_vnd: 310000 }] };
    mock(owner, [
      ['POST /api/venues/1/payroll/2027-01/adjustments', () => json({ ...january, totals: { ...january.totals, net_vnd: 218000 }, items: [{ ...item, net_vnd: 218000 }] }, 201)],
      ['GET /api/venues/1/payroll/staff/7', () => json(terms)],
      ['PUT /api/venues/1/payroll/staff/7', () => json(terms)],
      [GET_JAN, () => { gets += 1; return gets === 1 ? json(january) : gets === 2 ? json({ detail: 'Mất mạng' }, 500) : json(richer); }],
    ]);
    const dialog = await openSlip();
    openSection('Thêm tạm ứng, thưởng, khoản trừ');
    fireEvent.change(await within(dialog).findByLabelText('Số tiền (₫)'), { target: { value: '50000' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khoản' }));
    await waitFor(() => expect(within(dialog).getByTestId('slip-net').textContent).toMatch(/218\.000/));
    openSection('Thông tin tính lương');
    fireEvent.click(await within(dialog).findByRole('button', { name: 'Lưu thông tin tính lương' }));
    expect(await screen.findByText(/Chưa tính lại được lương/)).toBeTruthy();
    expect(within(dialog).getByTestId('slip-net').textContent).toMatch(/218\.000/);
    expect((screen.getByRole('button', { name: 'Chốt lương tháng 01/2027' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.getByTestId('payroll-net').textContent).toMatch(/310\.000/));
    expect(screen.queryByText(/Số đang hiện là số cũ/)).toBeNull();
  });

  it('shows how many working days a monthly salary covers', async () => {
    const monthly = { ...item, wage_type: 'monthly' as const, monthly_days: 25, standard_days: 26 };
    mock(owner, [[GET_JAN, () => json({ ...january, items: [monthly] })]]);
    expect(within(await openSlip()).getByText('Lương chính (25/26 ngày công)')).toBeTruthy();
  });

  it('says that approving a rest day replaces the normal pay of a monthly employee', async () => {
    const rest = { ...item.overtime[0], kind: 'rest_day' as const, replaces_day: true };
    mock(owner, [[GET_JAN, () => json({ ...january, items: [{ ...item, overtime: [rest] }] })]]);
    expect(within(await openSlip()).getByRole('switch', { name: /Tăng ca ngày nghỉ 04\/01.*thay tiền công ngày này/ })).toBeTruthy();
  });

  it('reloads when another device already finalized the month', async () => {
    let gets = 0;
    mock(owner, [
      [FINALIZE, () => json({ detail: 'Kỳ lương đã chốt. Mở lại kỳ lương để sửa.' }, 409)],
      [GET_JAN, () => json({ ...january, status: ++gets === 1 ? 'DRAFT' : 'FINALIZED' })],
    ]);
    await openTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Chốt lương tháng 01/2027' }));
    fireEvent.click(within(await screen.findByRole('dialog', { name: 'Chốt lương tháng 01/2027?' })).getByRole('button', { name: 'Chốt lương' }));
    expect(await screen.findByText('Đã chốt')).toBeTruthy();
    expect(screen.queryByRole('dialog', { name: /Chốt lương/ })).toBeNull();
  });

  it('reloads when an edit hits a month finalized elsewhere', async () => {
    let gets = 0;
    mock(owner, [
      ['PATCH /api/venues/1/payroll/2027-01/entries/7', () => json({ detail: 'Kỳ lương đã chốt. Mở lại kỳ lương để sửa.' }, 409)],
      [GET_JAN, () => json({ ...january, status: ++gets === 1 ? 'DRAFT' : 'FINALIZED' })],
    ]);
    const dialog = await openSlip();
    fireEvent.click(within(dialog).getByRole('switch', { name: /Tăng ca/ }));
    await waitFor(() => expect(within(dialog).queryByRole('switch')).toBeNull());
    expect(screen.getByText('Đã chốt')).toBeTruthy();
  });

  it('sends mark paid once on a double tap', async () => {
    const calls = mock(owner, [
      ['POST /api/venues/1/payroll/2027-01/mark-paid', () => json({ ...january, status: 'PAID' })],
      [GET_JAN, () => json({ ...january, status: 'FINALIZED' })],
    ]);
    await openTab();
    fireEvent.click(await screen.findByRole('button', { name: 'Đánh dấu đã trả' }));
    const confirm = within(await screen.findByRole('dialog', { name: 'Đánh dấu đã trả lương?' })).getByRole('button', { name: 'Đã trả lương' });
    fireEvent.click(confirm);
    fireEvent.click(confirm);
    expect(await screen.findByText('Đã trả')).toBeTruthy();
    expect(bodies(calls, 'POST /api/venues/1/payroll/2027-01/mark-paid')).toHaveLength(1);
  });

  it('does not offer mark paid before the month ends', async () => {
    mock(owner, [[GET_JAN, () => json(january)], ['GET /api/venues/1/payroll/2027-02', () => json({ ...january, month: '2027-02', status: 'FINALIZED' })]]);
    await openTab();
    await screen.findByText('Tháng 01/2027');
    fireEvent.click(screen.getByRole('button', { name: 'Tháng sau' }));
    expect(((await screen.findByRole('button', { name: 'Đánh dấu đã trả' })) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText('Đánh dấu đã trả được sau khi hết tháng.')).toBeTruthy();
  });

  it('checks numbers in the forms and explains server validation errors', async () => {
    const terms = { contract: 'none', full_time: false, standard_days: 26, insured: false, insurance_salary: 0, dependants: 0, no_withholding: false, night_included: false };
    const PUT_TERMS = 'PUT /api/venues/1/payroll/staff/7';
    const calls = mock(owner, [
      ['GET /api/venues/1/payroll/staff/7', () => json(terms)],
      [PUT_TERMS, () => json({ detail: [{ loc: ['body', 'x'], type: 'value_error', msg: 'Value error, Ngày lễ bị trùng.' }] }, 422)],
      [GET_JAN, () => json(january)],
    ]);
    const dialog = await openSlip();
    openSection('Thêm tạm ứng, thưởng, khoản trừ');
    fireEvent.change(await within(dialog).findByLabelText('Số tiền (₫)'), { target: { value: '100000001' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Thêm khoản' }));
    expect(await within(dialog).findByText(/Số tiền tối đa 100\.000\.000/)).toBeTruthy();
    openSection('Thông tin tính lương');
    const days = await within(dialog).findByLabelText('Số ngày công chuẩn mỗi tháng');
    fireEvent.change(days, { target: { value: '' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thông tin tính lương' }));
    expect(await within(dialog).findByText('Số ngày công chuẩn phải từ 1 đến 31.')).toBeTruthy();
    expect(bodies(calls, PUT_TERMS)).toEqual([]);
    fireEvent.change(days, { target: { value: '26' } });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu thông tin tính lương' }));
    expect(await within(dialog).findByText('Ngày lễ bị trùng.')).toBeTruthy();
  });

  it('hides the tab when the plan has no staff operations', async () => {
    mock({ ...owner, venue: { ...venue, features: [] } });
    render(<App />);
    await screen.findByRole('tab', { name: 'Danh sách' });
    expect(screen.queryByRole('tab', { name: 'Bảng lương' })).toBeNull();
  });
});

describe('staff payslips', () => {
  const status = {
    is_staff: true, attendance_mode: 'any', require_clock_in_to_operate: false, wifi_configured: false, on_venue_wifi: false,
    active_log: null, today_schedules: [], upcoming_schedules: [], month_summary: null,
  };
  const { insurance_employer: _a, insurance_employer_vnd: _b, issues: _c, ...mine } = item;
  const routes = (items: unknown[]): MockRoute[] => [
    ['GET /api/venues/1/my/attendance/status', () => json(status)],
    ['GET /api/venues/1/attendance', () => json({ from: '', to: '', open_now: [], items: [] })],
    ['GET /api/venues/1/my/payslips', () => json({ items })],
  ];

  it('lists a finalized slip with its Word link and no employer share', async () => {
    window.location.hash = '#/my-shifts';
    mock(staff, routes([{ ...mine, month: '2027-01', status: 'PAID', rules_verified: false }]));
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: /Tháng 01\/2027.*268/ }));
    const dialog = await screen.findByRole('dialog', { name: 'Phiếu lương tháng 01/2027' });
    expect(within(dialog).getByText('Phụ cấp đêm (2 giờ)')).toBeTruthy();
    expect(within(dialog).queryByText(/Quán đóng/)).toBeNull();
    expect(within(dialog).getByRole('link', { name: 'Tải Word' }).getAttribute('href')).toBe('/api/venues/1/my/payslips/2027-01.docx');
  });

  it('explains the empty state', async () => {
    window.location.hash = '#/my-shifts';
    mock(staff, routes([]));
    render(<App />);
    expect(await screen.findByText('Chưa có phiếu lương. Chủ quán chốt lương xong sẽ hiện ở đây.')).toBeTruthy();
  });
});
