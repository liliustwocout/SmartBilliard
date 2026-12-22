// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser } from './api';
import { missingMonthsBefore } from './tax';
import type { TaxEstimate, TaxYear } from './tax';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2027-06-30T05:00:00Z') });
  window.location.hash = '#/tax';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.useRealTimers(); });

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'owner-a', display_name: 'Chủ A', must_change_password: false, venue, csrf_token: 'tok' };
const staff: AuthUser = { ...owner, id: 7, role: 'staff', login: 'lan', display_name: 'Lan', position: 'attendant', permissions: ['manage_menu', 'operate_tables'] };

const estimate = (total: number, over: boolean, vat: number, byRevenue: number, byIncome: number): TaxEstimate => ({
  total_vnd: total, over_threshold: over, vat: { SERVICE: vat }, vat_vnd: vat,
  pit_revenue: { before_vnd: byRevenue, after_vnd: byRevenue, available: true },
  pit_income: { before_vnd: byIncome, after_vnd: byIncome, profit_vnd: total, rate_bp: 1500 },
});
const months = ['01', '02', '03', '04', '05', '06'].map(m => ({
  month: `2027-${m}`, groups: { SERVICE: 100_000_000 }, app_groups: { SERVICE: 100_000_000 }, manual_groups: {}, app_vnd: 100_000_000, manual_vnd: 0,
}));
const under: TaxYear = {
  year: 2027, computed: true, through_month: 6, rules_verified: false,
  profile: { taxpayer_name: '', tax_code: '', business_address: '', pit_method: 'REVENUE', reduction_confirmed: false },
  months, revenue: { SERVICE: 600_000_000 }, total_vnd: 600_000_000, threshold_vnd: 1_000_000_000, progress_bp: 6000,
  unclassified: { amount_vnd: 0, products: [] }, costs: { invoiced_vnd: 0, uninvoiced_vnd: 0, payroll_vnd: 0 },
  estimate: estimate(600_000_000, false, 0, 0, 0), projected_estimate: estimate(1_152_000_000, true, 57_600_000, 3_040_000, 172_800_000),
  forecast: { daily_vnd: 3_000_000, cross_date: '2027-11-11', projected: { SERVICE: 1_152_000_000 }, deadlines: [] },
  method_used: 'REVENUE', paid: { vat_vnd: 0, pit_vnd: 0 }, due: { vat_vnd: 0, pit_vnd: 0 }, crossed_on: null,
  deadlines: [{ code: 'revenue_notice', label: 'Thông báo doanh thu năm 2027', due: '2028-01-31', weekend: false }],
  entries: [], cost_entries: [], payments: [],
};
const over: TaxYear = {
  ...under, total_vnd: 1_200_000_000, revenue: { SERVICE: 1_200_000_000 }, progress_bp: 12_000, projected_estimate: null, crossed_on: '2027-06-20',
  estimate: estimate(1_200_000_000, true, 60_000_000, 4_000_000, 180_000_000), forecast: { daily_vnd: 3_000_000, cross_date: null, projected: {}, deadlines: [] },
  paid: { vat_vnd: 20_000_000, pit_vnd: 5_000_000 }, due: { vat_vnd: 40_000_000, pit_vnd: -1_000_000 },
  payments: [{ id: 3, quarter: 1, tax: 'VAT', amount: 20_000_000, paid_on: '2027-04-20', note: '' }],
  deadlines: [
    { code: 'quarter_1', label: 'Tờ khai và nộp thuế quý 1/2027', due: '2027-04-30', weekend: false },
    { code: 'quarter_2', label: 'Tờ khai và nộp thuế quý 2/2027', due: '2027-07-31', weekend: true },
  ],
};
const unclassified: TaxYear = {
  ...over, estimate: null, due: null, method_used: null, unclassified: { amount_vnd: 50_000, products: [{ id: 5, name: 'Nước suối', amount_vnd: 50_000 }] },
};
const y2026: TaxYear = {
  ...under, year: 2026, computed: false, total_vnd: 812_000_000, estimate: null, projected_estimate: null, forecast: null, due: null, method_used: null, deadlines: [],
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
type MockRoute = [string, (init?: RequestInit) => Response];
function mock(user: AuthUser, extra: MockRoute[] = []) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  const routes: MockRoute[] = [
    ['GET /api/auth/me', () => json(user)],
    ['GET /api/hints', () => json({ server_time: '2027-06-30T05:00:00Z', hints: [] })],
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
const GET_2027 = 'GET /api/venues/1/tax/2027';

/** jsdom không tự phát sự kiện toggle của <details>. */
async function openSection(title: string) {
  const details = (await screen.findByText(title)).closest('details') as HTMLDetailsElement;
  details.open = true;
  fireEvent(details, new Event('toggle'));
  return within(details);
}

describe('owner tax page', () => {
  it('shows progress, the forecast date and the full-year projection below the threshold', async () => {
    mock(owner, [[GET_2027, () => json(under)]]);
    render(<App />);
    const bar = await screen.findByRole('progressbar', { name: /1 tỷ|mốc/ });
    expect(bar.getAttribute('aria-valuenow')).toBe('60');
    expect(screen.getByTestId('tax-total').textContent).toMatch(/600\.000\.000/);
    expect(screen.getByText(/Dự kiến vượt mốc khoảng 11\/11\/2027/)).toBeTruthy();
    expect(screen.getByText('Nếu giữ tốc độ này, cả năm ước tính')).toBeTruthy();
    expect(screen.getByText(/57\.600\.000/)).toBeTruthy();
    expect(screen.getByText(/31\/01\/2028/)).toBeTruthy();
    expect(screen.getByText(/Ước tính, mức luật chưa đối chiếu văn bản gốc/)).toBeTruthy();
    expect(screen.getByText(/App không nộp tờ khai thay bạn/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Xuất Excel' }).getAttribute('href')).toBe('/api/venues/1/tax/2027/export.xlsx');
    expect(screen.getByRole('link', { name: 'Xuất Word' }).getAttribute('href')).toBe('/api/venues/1/tax/2027/export.docx');
    expect(screen.queryByText(/Quán dùng app từ/)).toBeNull();
  });

  it('shows what is still due, overpayment, both methods and the next deadline above the threshold', async () => {
    mock(owner, [[GET_2027, () => json(over)]]);
    render(<App />);
    expect((await screen.findByTestId('tax-due-vat')).textContent).toMatch(/40\.000\.000/);
    expect(screen.getByTestId('tax-due-pit').textContent).toMatch(/Nộp thừa 1\.000\.000/);
    expect(within(screen.getByTestId('pit-REVENUE')).getByText('Đang chọn')).toBeTruthy();
    expect(within(screen.getByTestId('pit-INCOME')).queryByText('Đang chọn')).toBeNull();
    expect(screen.getByTestId('pit-INCOME').textContent).toMatch(/180\.000\.000/);
    expect(screen.getByTestId('tax-next-deadline').textContent).toMatch(/quý 2\/2027.*31\/07\/2027.*cuối tuần/);
  });

  it('hides tax numbers and links to the menu while products are unclassified', async () => {
    mock(owner, [[GET_2027, () => json(unclassified)]]);
    render(<App />);
    expect(await screen.findByText(/Nước suối/)).toBeTruthy();
    expect(screen.getByRole('link', { name: 'Phân nhóm trong Menu dịch vụ' }).getAttribute('href')).toBe('#/menu');
    expect(screen.queryByTestId('tax-due-vat')).toBeNull();
    expect(screen.queryByTestId('pit-REVENUE')).toBeNull();
    expect(screen.getByText(/App không nộp tờ khai thay bạn/)).toBeTruthy();
  });

  it('shows only the total for 2026 and stops at 2026 and at the current year', async () => {
    mock(owner, [[GET_2027, () => json(under)], ['GET /api/venues/1/tax/2026', () => json(y2026)]]);
    render(<App />);
    await screen.findByTestId('tax-total');
    expect((screen.getByRole('button', { name: 'Năm sau' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Năm trước' }));
    await waitFor(() => expect(screen.getByTestId('tax-total').textContent).toMatch(/812\.000\.000/));
    expect(screen.getByText(/App tính thuế từ kỳ 2027/)).toBeTruthy();
    expect(screen.queryByRole('progressbar')).toBeNull();
    expect((screen.getByRole('button', { name: 'Năm trước' }) as HTMLButtonElement).disabled).toBe(true);
  });

  it('reminds the owner to enter the months before the venue used the app', async () => {
    const late = { ...under, months: months.map((m, i) => (i < 3 ? { ...m, app_vnd: 0, groups: {}, app_groups: {} } : m)) };
    mock(owner, [[GET_2027, () => json(late)]]);
    render(<App />);
    expect(await screen.findByText(/Quán dùng app từ tháng 4\. Nhập doanh thu các tháng trước để mốc 1 tỷ tính đúng/)).toBeTruthy();
    const entry = (month: string) => ({ ...late, entries: [{ id: 1, month, tax_group: 'SERVICE' as const, amount: 0, note: '' }] });
    expect(missingMonthsBefore(entry('2027-06'))).toBe(4);
    expect(missingMonthsBefore(entry('2027-03'))).toBeNull();
  });

  it('adds revenue made outside the app and shows the recalculated year', async () => {
    const calls = mock(owner, [
      ['POST /api/venues/1/tax/revenue-entries', () => json({ ...under, total_vnd: 700_000_000,
        entries: [{ id: 9, month: '2027-02', tax_group: 'GOODS', amount: 100_000_000, note: 'Cơ sở 2' }] }, 201)],
      ['DELETE /api/venues/1/tax/revenue-entries/9', () => json(under)],
      [GET_2027, () => json(under)],
    ]);
    render(<App />);
    const section = await openSection('Doanh thu ngoài app');
    fireEvent.click(section.getByRole('button', { name: 'Thêm doanh thu' }));
    expect(section.getByText('Nhập số tiền.')).toBeTruthy();
    fireEvent.change(section.getByLabelText('Tháng'), { target: { value: '2027-02' } });
    fireEvent.change(section.getByLabelText('Nhóm thuế'), { target: { value: 'GOODS' } });
    fireEvent.change(section.getByLabelText('Số tiền (₫)'), { target: { value: '100.000.000' } });
    fireEvent.change(section.getByLabelText('Ghi chú'), { target: { value: 'Cơ sở 2' } });
    fireEvent.click(section.getByRole('button', { name: 'Thêm doanh thu' }));
    await waitFor(() => expect(screen.getByTestId('tax-total').textContent).toMatch(/700\.000\.000/));
    expect(bodies(calls, 'POST /api/venues/1/tax/revenue-entries')).toEqual([{ month: '2027-02', tax_group: 'GOODS', amount: 100_000_000, note: 'Cơ sở 2' }]);
    fireEvent.click(section.getByRole('button', { name: /Xoá.*02\/2027/ }));
    await waitFor(() => expect(screen.getByTestId('tax-total').textContent).toMatch(/600\.000\.000/));
  });

  it('records a payment and a cost', async () => {
    const calls = mock(owner, [
      ['POST /api/venues/1/tax/payments', () => json(over, 201)], ['POST /api/venues/1/tax/cost-entries', () => json(over, 201)], [GET_2027, () => json(over)],
    ]);
    render(<App />);
    const paid = await openSection('Thuế đã nộp');
    expect(paid.getByText(/Quý 1.*GTGT/)).toBeTruthy();
    fireEvent.change(paid.getByLabelText('Loại thuế'), { target: { value: 'PIT' } });
    fireEvent.change(paid.getByLabelText('Số tiền (₫)'), { target: { value: '5000000' } });
    fireEvent.click(paid.getByRole('button', { name: 'Ghi đã nộp' }));
    await waitFor(() => expect(bodies(calls, 'POST /api/venues/1/tax/payments')).toEqual([
      { year: 2027, quarter: 2, tax: 'PIT', amount: 5_000_000, paid_on: '2027-06-30', note: '' }]));
    const cost = await openSection('Chi phí');
    fireEvent.change(cost.getByLabelText('Số tiền (₫)'), { target: { value: '7000000' } });
    fireEvent.click(cost.getByRole('button', { name: 'Thêm chi phí' }));
    await waitFor(() => expect(bodies(calls, 'POST /api/venues/1/tax/cost-entries')).toEqual([
      { month: '2027-06', category: 'RENT', amount: 7_000_000, has_invoice: true, note: '' }]));
  });

  it('saves the tax profile, then recalculates, and says so when the new numbers cannot be loaded', async () => {
    let gets = 0;
    const calls = mock(owner, [
      ['PUT /api/venues/1/tax/profile', init => json(JSON.parse(String(init?.body)))],
      [GET_2027, () => (++gets === 2 ? json({ detail: 'Máy chủ bận.' }, 503) : json(over))],
    ]);
    render(<App />);
    const section = await openSection('Hồ sơ thuế');
    fireEvent.change(section.getByLabelText('Mã số thuế'), { target: { value: '0123456789' } });
    fireEvent.change(section.getByLabelText('Cách tính thuế TNCN'), { target: { value: 'INCOME' } });
    fireEvent.click(section.getByRole('button', { name: 'Lưu hồ sơ thuế' }));
    expect(await screen.findByText(/Số đang hiện là số cũ/)).toBeTruthy();
    expect(bodies(calls, 'PUT /api/venues/1/tax/profile')[0]).toMatchObject({ tax_code: '0123456789', pit_method: 'INCOME' });
    fireEvent.click(screen.getByRole('button', { name: 'Thử lại' }));
    await waitFor(() => expect(screen.queryByText(/Số đang hiện là số cũ/)).toBeNull());
  });

  it('keeps unsaved profile edits when another entry is saved', async () => {
    mock(owner, [
      ['POST /api/venues/1/tax/cost-entries', () => json({ ...over, profile: { ...over.profile }, costs: { ...over.costs, invoiced_vnd: 7_000_000 } }, 201)],
      [GET_2027, () => json(over)],
    ]);
    render(<App />);
    const profile = await openSection('Hồ sơ thuế');
    fireEvent.change(profile.getByLabelText('Mã số thuế'), { target: { value: '0123456789' } });
    fireEvent.change(profile.getByLabelText('Cách tính thuế TNCN'), { target: { value: 'INCOME' } });
    const cost = await openSection('Chi phí');
    fireEvent.change(cost.getByLabelText('Số tiền (₫)'), { target: { value: '7000000' } });
    fireEvent.click(cost.getByRole('button', { name: 'Thêm chi phí' }));
    await screen.findByText('Đã thêm chi phí.');
    await new Promise(resolve => setTimeout(resolve, 50)); // chờ trang vẽ lại với số liệu mới
    expect((profile.getByLabelText('Mã số thuế') as HTMLInputElement).value).toBe('0123456789');
    expect((profile.getByLabelText('Cách tính thuế TNCN') as HTMLSelectElement).value).toBe('INCOME');
  });

  it('loads the year again when a save finishes after a newer refresh', async () => {
    let finishPost: (response: Response) => void = () => {};
    let saved = false;
    const withEntry = { ...under, total_vnd: 700_000_000 };
    mock(owner, [
      ['POST /api/venues/1/tax/revenue-entries', () => new Promise<Response>(resolve => { finishPost = resolve; }) as unknown as Response],
      ['PUT /api/venues/1/tax/profile', init => json(JSON.parse(String(init?.body)))],
      [GET_2027, () => json(saved ? withEntry : { ...under, crossed_on: null, total_vnd: 600_000_001 })],
    ]);
    render(<App />);
    const revenue = await openSection('Doanh thu ngoài app');
    fireEvent.change(revenue.getByLabelText('Số tiền (₫)'), { target: { value: '100000000' } });
    fireEvent.click(revenue.getByRole('button', { name: 'Thêm doanh thu' }));
    const profile = await openSection('Hồ sơ thuế');
    fireEvent.click(profile.getByRole('button', { name: 'Lưu hồ sơ thuế' }));
    await screen.findByText('Đã lưu hồ sơ thuế.');
    await new Promise(resolve => setTimeout(resolve, 50));
    saved = true;
    finishPost(json(withEntry, 201));
    await waitFor(() => expect(screen.getByTestId('tax-total').textContent).toMatch(/700\.000\.000/));
  });

  it('names the filing deadline that comes with the forecast crossing', async () => {
    const forecast = { ...under.forecast!, deadlines: [{ code: 'quarter_4', label: 'Tờ khai và nộp thuế quý 4/2027', due: '2028-01-31', weekend: false }] };
    mock(owner, [[GET_2027, () => json({ ...under, forecast })]]);
    render(<App />);
    expect((await screen.findByTestId('tax-forecast-deadlines')).textContent).toMatch(/Nếu vượt mốc như dự kiến.*quý 4\/2027.*31\/01\/2028/);
  });

  it('says that deadlines of 2026 are not tracked during January 2027', async () => {
    vi.setSystemTime(new Date('2027-01-05T05:00:00Z'));
    mock(owner, [[GET_2027, () => json({ ...under, months: months.slice(0, 1) })]]);
    render(<App />);
    expect(await screen.findByText(/App không theo dõi hạn nộp của kỳ 2026/)).toBeTruthy();
  });

  it('is only for owners and only on plans with tax', async () => {
    const calls = mock(staff, [['GET /api/venues/1/tables', () => json({ server_time: 't', tables: [] })]]);
    render(<App />);
    await screen.findAllByText('Lan');
    expect(screen.queryByRole('link', { name: 'Thuế' })).toBeNull();
    expect(calls.some(c => c.key.includes('/tax'))).toBe(false);
    cleanup();
    const basic = mock({ ...owner, venue: { ...venue, features: [] } });
    render(<App />);
    expect(await screen.findByText('Gói Tiêu chuẩn')).toBeTruthy();
    expect(basic.some(c => c.key.includes('/tax'))).toBe(false);
  });
});

describe('tax group in the menu', () => {
  const water = { id: 5, name: 'Nước suối', price: 10_000, status: 'ACTIVE', tax_group: null };
  const chalk = { id: 6, name: 'Phấn', price: 20_000, status: 'ACTIVE', tax_group: 'GOODS' };

  it('marks unclassified products and sends the chosen group', async () => {
    window.location.hash = '#/menu';
    const calls = mock(owner, [
      ['GET /api/venues/1/products', () => json([water, chalk])], ['PATCH /api/venues/1/products/5', () => json({ ...water, tax_group: 'FOOD_SERVICE' })],
      ['PATCH /api/venues/1/products/6', () => json({ ...chalk, tax_group: null })],
    ]);
    render(<App />);
    expect(await screen.findAllByText('Chưa phân nhóm thuế')).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: 'Sửa' })[0]);
    let dialog = within(await screen.findByRole('dialog', { name: 'Sửa Nước suối' }));
    expect(dialog.getByText(/Phấn, găng tay bán lẻ: Bán hàng hoá/)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('Nhóm thuế'), { target: { value: 'FOOD_SERVICE' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(bodies(calls, 'PATCH /api/venues/1/products/5')).toEqual([{ name: 'Nước suối', price: 10_000, tax_group: 'FOOD_SERVICE' }]));
    fireEvent.click(screen.getAllByRole('button', { name: 'Sửa' })[1]);
    dialog = within(await screen.findByRole('dialog', { name: 'Sửa Phấn' }));
    expect((dialog.getByLabelText('Nhóm thuế') as HTMLSelectElement).value).toBe('GOODS');
    expect(dialog.getByText(/doanh thu đã bán giữ nhóm cũ/)).toBeTruthy();
    fireEvent.change(dialog.getByLabelText('Nhóm thuế'), { target: { value: '' } });
    fireEvent.click(dialog.getByRole('button', { name: 'Lưu thay đổi' }));
    await waitFor(() => expect(bodies(calls, 'PATCH /api/venues/1/products/6')).toEqual([{ name: 'Phấn', price: 20_000, tax_group: null }]));
  });

  it('is hidden on plans without tax', async () => {
    window.location.hash = '#/menu';
    mock({ ...owner, venue: { ...venue, features: [] } }, [['GET /api/venues/1/products', () => json([water])]]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Sửa' }));
    expect(within(await screen.findByRole('dialog', { name: 'Sửa Nước suối' })).queryByLabelText('Nhóm thuế')).toBeNull();
    expect(screen.queryByText('Chưa phân nhóm thuế')).toBeNull();
  });
});
