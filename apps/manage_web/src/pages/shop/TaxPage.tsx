import { useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { api } from '../../api';
import { useAuth } from '../../auth';
import { money, todayVN } from '../../format';
import { UNVERIFIED_NOTICE, monthLabel } from '../../payroll';
import {
  COST_LABEL, FIRST_TAX_YEAR, FIRST_YEAR, MAX_TAX_AMOUNT, NOT_FILED_NOTICE, PIT_METHOD_LABEL, TAX_GROUPS, TAX_GROUP_LABEL, TAX_KIND_LABEL, dateLabel, missingMonthsBefore, percent,
} from '../../tax';
import type { CostCategory, PitMethod, TaxEstimate, TaxGroup, TaxKind, TaxProfile, TaxYear } from '../../tax';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ErrorState, Field, SelectField, Skeleton, Switch, useToast } from '../../ui/components';
import { LazySection, digits } from './PayslipDialog';

type Save = (path: string, options: { method?: string; body?: unknown }, done: string) => Promise<boolean>;

const due = (amount: number) => (amount < 0 ? `Nộp thừa ${money(-amount)}` : money(amount));

/** Hai cách tính TNCN đặt cạnh nhau. App không khuyên chọn cách nào. */
function PitCompare({ estimate, chosen }: { estimate: TaxEstimate; chosen: PitMethod }) {
  const card = (method: PitMethod, amount: ReactNode, detail: string) => (
    <div className="tax-method" data-testid={`pit-${method}`} data-chosen={chosen === method || undefined}>
      <span>TNCN {PIT_METHOD_LABEL[method].toLowerCase()}</span>
      <strong className="num">{amount}</strong>
      <small>{detail}</small>
      {chosen === method && <Badge tone="info">Đang chọn</Badge>}
    </div>
  );
  return (
    <div className="tax-methods">
      {card('REVENUE', estimate.pit_revenue.available ? money(estimate.pit_revenue.after_vnd) : 'Không áp dụng',
        estimate.pit_revenue.available ? 'Tính trên phần doanh thu vượt mốc' : 'Doanh thu đã quá mức được chọn')}
      {card('INCOME', money(estimate.pit_income.after_vnd), `${percent(estimate.pit_income.rate_bp)} của ${money(estimate.pit_income.profit_vnd)} sau chi phí`)}
    </div>
  );
}

function AmountForm({ submitLabel, busy, allowZero, children, onSubmit }: {
  submitLabel: string; busy: boolean; allowZero?: boolean; children: ReactNode; onSubmit: (amount: number, note: string) => Promise<boolean>;
}) {
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const amount = digits(text);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!/\d/.test(text)) { setError('Nhập số tiền.'); return; }
    if (!amount && !allowZero) { setError('Nhập số tiền lớn hơn 0.'); return; }
    if (amount > MAX_TAX_AMOUNT) { setError(`Số tiền tối đa ${money(MAX_TAX_AMOUNT)}.`); return; }
    setError('');
    if (await onSubmit(amount, note.trim())) { setText(''); setNote(''); }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      {children}
      <Field label="Số tiền (₫)" inputMode="numeric" value={text} onChange={e => setText(e.target.value)} error={error}
        hint={amount ? money(amount) : undefined} />
      <Field label="Ghi chú" value={note} maxLength={200} onChange={e => setNote(e.target.value)} />
      <Button type="submit" loading={busy}>{submitLabel}</Button>
    </form>
  );
}

function EntryList({ rows, busy, onDelete }: { rows: Array<{ id: number; label: string; amount: number; note: string }>; busy: boolean; onDelete: (id: number) => void }) {
  if (rows.length === 0) return null;
  return (
    <ul className="pay-lines">
      {rows.map(row => (
        <li key={row.id}>
          <span>{row.label}{row.note && <small className="muted"> {row.note}</small>}</span>
          <span className="num">{money(row.amount)}</span>
          <Button variant="ghost" className="pay-remove" disabled={busy} aria-label={`Xoá ${row.label}`} onClick={() => onDelete(row.id)}>✕</Button>
        </li>
      ))}
    </ul>
  );
}

function MonthSelect({ data, value, onChange }: { data: TaxYear; value: string; onChange: (month: string) => void }) {
  return (
    <SelectField label="Tháng" value={value} onChange={e => onChange(e.target.value)}>
      {data.months.map(m => <option key={m.month} value={m.month}>{monthLabel(m.month)}</option>)}
    </SelectField>
  );
}

function RevenueSection({ data, busy, save }: { data: TaxYear; busy: boolean; save: Save }) {
  const [month, setMonth] = useState(data.months[data.months.length - 1].month);
  const [group, setGroup] = useState<TaxGroup>('SERVICE');
  return (
    <>
      <p className="muted">Nhập doanh thu các tháng trước khi dùng app và cơ sở khác cùng mã số thuế. Doanh thu trong app đã tự cộng.</p>
      <EntryList busy={busy} rows={data.entries.map(e => ({ ...e, label: `${monthLabel(e.month)} · ${TAX_GROUP_LABEL[e.tax_group]}` }))}
        onDelete={id => void save(`/revenue-entries/${id}`, { method: 'DELETE' }, 'Đã xoá khoản doanh thu.')} />
      <AmountForm submitLabel="Thêm doanh thu" busy={busy} allowZero
        onSubmit={(amount, note) => save('/revenue-entries', { body: { month, tax_group: group, amount, note } }, 'Đã thêm doanh thu.')}>
        <MonthSelect data={data} value={month} onChange={setMonth} />
        <SelectField label="Nhóm thuế" value={group} onChange={e => setGroup(e.target.value as TaxGroup)}>
          {TAX_GROUPS.map(g => <option key={g} value={g}>{TAX_GROUP_LABEL[g]}</option>)}
        </SelectField>
      </AmountForm>
    </>
  );
}

function CostSection({ data, busy, save }: { data: TaxYear; busy: boolean; save: Save }) {
  const [month, setMonth] = useState(data.months[data.months.length - 1].month);
  const [category, setCategory] = useState<CostCategory>('RENT');
  const [invoiced, setInvoiced] = useState(true);
  return (
    <>
      <p className="muted">Chỉ dùng cho cách tính theo thu nhập. App chỉ trừ chi phí có hoá đơn và lương các kỳ đã chốt.</p>
      <dl className="pay-totals tax-plain">
        <div><dt>Có hoá đơn</dt><dd className="num">{money(data.costs.invoiced_vnd)}</dd></div>
        <div><dt>Lương các kỳ đã chốt</dt><dd className="num">{money(data.costs.payroll_vnd)}</dd></div>
        {data.costs.uninvoiced_vnd > 0 && <div><dt>Không hoá đơn (không trừ)</dt><dd className="num">{money(data.costs.uninvoiced_vnd)}</dd></div>}
      </dl>
      <EntryList busy={busy} rows={data.cost_entries.map(c => ({ ...c, label: `${monthLabel(c.month)} · ${COST_LABEL[c.category]}${c.has_invoice ? '' : ' (không hoá đơn)'}` }))}
        onDelete={id => void save(`/cost-entries/${id}`, { method: 'DELETE' }, 'Đã xoá chi phí.')} />
      <AmountForm submitLabel="Thêm chi phí" busy={busy}
        onSubmit={(amount, note) => save('/cost-entries', { body: { month, category, amount, has_invoice: invoiced, note } }, 'Đã thêm chi phí.')}>
        <MonthSelect data={data} value={month} onChange={setMonth} />
        <SelectField label="Loại chi phí" value={category} onChange={e => setCategory(e.target.value as CostCategory)}>
          {(Object.keys(COST_LABEL) as CostCategory[]).map(c => <option key={c} value={c}>{COST_LABEL[c]}</option>)}
        </SelectField>
        <Switch label="Có hoá đơn" checked={invoiced} onChange={setInvoiced} />
      </AmountForm>
    </>
  );
}

function PaymentSection({ data, busy, save }: { data: TaxYear; busy: boolean; save: Save }) {
  const [quarter, setQuarter] = useState(Math.ceil(data.through_month / 3));
  const [tax, setTax] = useState<TaxKind>('VAT');
  const [paidOn, setPaidOn] = useState(todayVN());
  return (
    <>
      <p className="muted">Ghi lại số đã nộp để biết còn phải nộp bao nhiêu. App không chuyển tiền.</p>
      <EntryList busy={busy} rows={data.payments.map(p => ({ ...p, label: `Quý ${p.quarter} · ${TAX_KIND_LABEL[p.tax]} · ${dateLabel(p.paid_on)}` }))}
        onDelete={id => void save(`/payments/${id}`, { method: 'DELETE' }, 'Đã xoá khoản đã nộp.')} />
      <AmountForm submitLabel="Ghi đã nộp" busy={busy}
        onSubmit={(amount, note) => save('/payments', { body: { year: data.year, quarter, tax, amount, paid_on: paidOn, note } }, 'Đã ghi số thuế đã nộp.')}>
        <SelectField label="Quý" value={quarter} onChange={e => setQuarter(Number(e.target.value))}>
          {[1, 2, 3, 4].map(q => <option key={q} value={q}>Quý {q}/{data.year}</option>)}
        </SelectField>
        <SelectField label="Loại thuế" value={tax} onChange={e => setTax(e.target.value as TaxKind)}>
          <option value="VAT">Thuế GTGT</option>
          <option value="PIT">Thuế TNCN</option>
        </SelectField>
        <Field label="Ngày nộp" type="date" value={paidOn} max={todayVN()} onChange={e => setPaidOn(e.target.value)} />
      </AmountForm>
    </>
  );
}

function ProfileSection({ venueId, profile, onSaved }: { venueId: number; profile: TaxProfile; onSaved: () => void }) {
  const toast = useToast();
  const [draft, setDraft] = useState(profile);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  // Mỗi lần lưu mục khác, máy chủ trả hồ sơ là đối tượng mới; chỉ nạp lại khi nội dung đổi để không mất chữ đang gõ.
  const saved = JSON.stringify(profile);
  useEffect(() => { setDraft(JSON.parse(saved) as TaxProfile); }, [saved]);
  const set = (patch: Partial<TaxProfile>) => setDraft({ ...draft, ...patch });

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true); setError('');
    try {
      await api(`/venues/${venueId}/tax/profile`, { method: 'PUT', body: draft });
      toast('success', 'Đã lưu hồ sơ thuế.');
      onSaved();
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <Field label="Tên người nộp thuế" value={draft.taxpayer_name} maxLength={120} onChange={e => set({ taxpayer_name: e.target.value })} />
      <Field label="Mã số thuế" value={draft.tax_code} maxLength={14} onChange={e => set({ tax_code: e.target.value })} />
      <Field label="Địa chỉ kinh doanh" value={draft.business_address} maxLength={200} onChange={e => set({ business_address: e.target.value })} />
      <SelectField label="Cách tính thuế TNCN" value={draft.pit_method} onChange={e => set({ pit_method: e.target.value as PitMethod })}>
        {(Object.keys(PIT_METHOD_LABEL) as PitMethod[]).map(m => <option key={m} value={m}>{PIT_METHOD_LABEL[m]}</option>)}
      </SelectField>
      <Switch label="Quán đủ điều kiện giảm 30% TNCN (kỳ 2026, 2027)" checked={draft.reduction_confirmed} onChange={checked => set({ reduction_confirmed: checked })} />
      <p className="muted">Hỏi kế toán hoặc cơ quan thuế trước khi bật mục giảm thuế hay đổi cách tính.</p>
      {error && <p className="field-error" role="alert">{error}</p>}
      <Button type="submit" loading={busy}>Lưu hồ sơ thuế</Button>
    </form>
  );
}

function EstimateCard({ data }: { data: TaxYear }) {
  const { estimate, projected_estimate: projected } = data;
  if (!estimate || !data.due || !data.method_used) return null;
  if (estimate.over_threshold) {
    return (
      <Card flat className="stack">
        <h2>Còn phải nộp (ước tính)</h2>
        <dl className="pay-totals tax-plain">
          <div><dt>Thuế GTGT</dt><dd className="num" data-testid="tax-due-vat">{due(data.due.vat_vnd)}</dd></div>
          <div><dt>Thuế TNCN</dt><dd className="num" data-testid="tax-due-pit">{due(data.due.pit_vnd)}</dd></div>
        </dl>
        <p className="muted">Tính từ đầu năm, gồm cả các quý trước, đã trừ {money(data.paid.vat_vnd + data.paid.pit_vnd)} đã nộp.</p>
        <details className="disclosure">
          <summary>Thuế GTGT theo nhóm</summary>
          <ul className="pay-lines disclosure-body">
            {TAX_GROUPS.filter(g => data.revenue[g]).map(g => (
              <li key={g}><span>{TAX_GROUP_LABEL[g]} · doanh thu {money(data.revenue[g] ?? 0)}</span><span className="num">{money(estimate.vat[g] ?? 0)}</span></li>
            ))}
          </ul>
        </details>
        <h3>Thuế TNCN từ đầu năm theo hai cách tính</h3>
        <PitCompare estimate={estimate} chosen={data.method_used} />
      </Card>
    );
  }
  const paid = data.paid.vat_vnd + data.paid.pit_vnd;
  return (
    <Card flat className="stack">
      {projected?.over_threshold ? (
        <>
          <h2>Nếu giữ tốc độ này, cả năm ước tính</h2>
          <dl className="pay-totals tax-plain">
            <div><dt>Doanh thu</dt><dd className="num">{money(projected.total_vnd)}</dd></div>
            <div><dt>Thuế GTGT</dt><dd className="num">{money(projected.vat_vnd)}</dd></div>
          </dl>
          <PitCompare estimate={projected} chosen={projected.pit_revenue.available ? data.profile.pit_method : 'INCOME'} />
        </>
      ) : <p>Doanh thu chưa vượt mốc nên số thuế ước tính đang là 0.</p>}
      {paid > 0 && <p>Đã ghi nộp {money(paid)} dù chưa vượt mốc, tạm tính là nộp thừa.</p>}
    </Card>
  );
}

function YearSummary({ data }: { data: TaxYear }) {
  if (!data.computed) {
    return (
      <Card flat className="stack">
        <dl className="pay-totals"><div><dt>Tổng doanh thu {data.year}</dt><dd className="num" data-testid="tax-total">{money(data.total_vnd)}</dd></div></dl>
        <p className="muted">App tính thuế từ kỳ 2027. Năm {data.year} chỉ hiện tổng doanh thu để bạn đối chiếu.</p>
      </Card>
    );
  }
  const over = data.total_vnd > data.threshold_vnd;
  const percentDone = Math.floor(data.progress_bp / 100);
  return (
    <Card flat className="stack">
      <dl className="pay-totals"><div><dt>Doanh thu từ đầu năm</dt><dd className="num" data-testid="tax-total">{money(data.total_vnd)}</dd></div></dl>
      <div className="tax-bar" role="progressbar" aria-label={`So với mốc ${money(data.threshold_vnd)}`} aria-valuemin={0} aria-valuemax={100}
        aria-valuenow={Math.min(100, percentDone)} data-over={over || undefined}>
        <span style={{ width: `${Math.min(100, data.progress_bp / 100)}%` }} />
      </div>
      <p>{over ? `Đã vượt mốc phải nộp thuế ${money(data.threshold_vnd)}.` : `${percentDone}% của mốc phải nộp thuế ${money(data.threshold_vnd)}.`}</p>
      {!over && data.forecast && (
        <p className="muted">{data.forecast.cross_date
          ? `Dự kiến vượt mốc khoảng ${dateLabel(data.forecast.cross_date)}, theo doanh thu gần đây trong app.`
          : 'Theo doanh thu gần đây trong app, năm nay chưa tới mốc.'}</p>
      )}
    </Card>
  );
}

export function TaxPage() {
  const { state } = useAuth();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const today = todayVN();
  const thisYear = Number(today.slice(0, 4));
  const [year, setYear] = useState(thisYear);
  const base = `/venues/${venueId}/tax`;
  const loaded = useLoad(() => api<TaxYear>(`${base}/${year}`), [base, year]);
  const [changed, setChanged] = useState<TaxYear | null>(null);
  const [refreshError, setRefreshError] = useState('');
  const [busy, setBusy] = useState(false);
  const version = useRef(0); // chỉ nhận kết quả mới nhất khi lưu và tải lại chồng nhau
  const shownYear = useRef(year);
  shownYear.current = year;
  const data = changed?.year === year ? changed : loaded.data?.year === year ? loaded.data : null;

  function accept(next: TaxYear) { version.current += 1; setRefreshError(''); setChanged(next); }
  async function refresh() {
    const mine = ++version.current;
    try {
      const next = await api<TaxYear>(`${base}/${year}`);
      if (mine === version.current) accept(next);
    } catch (failure) {
      if (mine === version.current) setRefreshError((failure as Error).message);
    }
  }
  function go(delta: number) { version.current += 1; setRefreshError(''); setChanged(null); setYear(year + delta); }

  const save: Save = async (path, options, done) => {
    if (busy) return false;
    setBusy(true);
    const mine = version.current;
    try {
      const next = await api<TaxYear>(`${base}${path}`, options);
      if (mine === version.current) accept(next);
      else if (next.year === shownYear.current) void refresh(); // có lượt tải mới hơn chen vào: tải lại để thấy khoản vừa lưu
      toast('success', done);
      return true;
    } catch (failure) {
      toast('error', (failure as Error).message);
      return false;
    } finally { setBusy(false); }
  };

  const missingBefore = data?.computed ? missingMonthsBefore(data) : null;
  const next = data?.deadlines.find(d => d.due >= today) ?? null;
  const quarters = data ? [1, 2, 3, 4].filter(q => 3 * q - 2 <= data.through_month) : [];

  return (
    <>
      <div className="page-head"><h1>Thuế</h1></div>
      <div className="stack">
        <div className="pay-month">
          <Button aria-label="Năm trước" disabled={year <= FIRST_YEAR} onClick={() => go(-1)}>‹</Button>
          <h2>Năm {year}</h2>
          <Button aria-label="Năm sau" disabled={year >= thisYear} onClick={() => go(1)}>›</Button>
        </div>

        {loaded.error && !data ? <Card><ErrorState message={loaded.error} onRetry={loaded.reload} /></Card>
          : !data ? <Skeleton height={220} />
          : (
            <>
              {refreshError && <Card><ErrorState message={`Số đang hiện là số cũ. ${refreshError}`} onRetry={() => void refresh()} /></Card>}
              <YearSummary data={data} />
              {missingBefore && (
                <ul className="pay-issues"><li>Quán dùng app từ tháng {missingBefore}. Nhập doanh thu các tháng trước để mốc 1 tỷ tính đúng, ở mục Doanh thu ngoài app bên dưới. Nếu quán mới mở thì nhập 0 cho một tháng trước đó.</li></ul>
              )}
              {data.unclassified.amount_vnd > 0 && (
                <Card flat className="stack">
                  <h2>{data.computed ? 'Chưa tính được số thuế' : 'Món chưa phân nhóm thuế'}</h2>
                  <p>{money(data.unclassified.amount_vnd)} doanh thu là của món chưa phân nhóm thuế{data.computed ? '' : '. Phân nhóm trước để năm 2027 tính được ngay'}.</p>
                  <ul className="pay-lines">
                    {data.unclassified.products.slice(0, 5).map(p => <li key={p.id}><span>{p.name}</span><span className="num">{money(p.amount_vnd)}</span></li>)}
                  </ul>
                  {data.unclassified.products.length > 5 && <p className="muted">và {data.unclassified.products.length - 5} món khác.</p>}
                  <a className="btn btn-primary" href="#/menu">Phân nhóm trong Menu dịch vụ</a>
                </Card>
              )}
              <EstimateCard data={data} />
              {next && (
                <Card flat className="stack">
                  <p data-testid="tax-next-deadline"><strong>Hạn gần nhất:</strong> {next.label}, {dateLabel(next.due)}{next.weekend ? ' (rơi vào cuối tuần, hỏi cơ quan thuế ngày được dời)' : ''}</p>
                  {data.forecast && data.forecast.deadlines.length > 0 && (
                    <p data-testid="tax-forecast-deadlines"><strong>Nếu vượt mốc như dự kiến:</strong> {data.forecast.deadlines.map(d => `${d.label}, ${dateLabel(d.due)}`).join('; ')}</p>
                  )}
                  {year === FIRST_TAX_YEAR && today <= `${year}-01-31` && (
                    <p className="muted">App không theo dõi hạn nộp của kỳ {year - 1}. Hỏi kế toán hoặc cơ quan thuế nếu quán còn việc của năm đó.</p>
                  )}
                  {data.deadlines.length > 1 && (
                    <details className="disclosure">
                      <summary>Tất cả các hạn</summary>
                      <ul className="pay-lines disclosure-body">
                        {data.deadlines.map(d => <li key={d.code}><span>{d.label}</span><span className="num">{dateLabel(d.due)}</span></li>)}
                      </ul>
                    </details>
                  )}
                </Card>
              )}
              <p className="muted">{data.computed && !data.rules_verified && `${UNVERIFIED_NOTICE}. `}{NOT_FILED_NOTICE}</p>
              <div className="pay-actions">
                <a className="btn btn-secondary" href={`/api${base}/${year}/export.xlsx`} download>Xuất Excel</a>
                <a className="btn btn-secondary" href={`/api${base}/${year}/export.docx`} download>Xuất Word</a>
              </div>

              <LazySection title="Bảng kê từng quý">
                <div className="pay-actions">
                  {quarters.map(q => <a key={q} className="btn btn-secondary" href={`/api${base}/${year}/export.docx?quarter=${q}`} download>Word quý {q}</a>)}
                </div>
              </LazySection>
              <LazySection key={`revenue-${year}`} title="Doanh thu ngoài app"><RevenueSection data={data} busy={busy} save={save} /></LazySection>
              {data.computed && (
                <>
                  <LazySection key={`cost-${year}`} title="Chi phí"><CostSection data={data} busy={busy} save={save} /></LazySection>
                  <LazySection key={`paid-${year}`} title="Thuế đã nộp"><PaymentSection data={data} busy={busy} save={save} /></LazySection>
                </>
              )}
              <LazySection title="Hồ sơ thuế"><ProfileSection venueId={venueId} profile={data.profile} onSaved={() => void refresh()} /></LazySection>
            </>
          )}
      </div>
    </>
  );
}
