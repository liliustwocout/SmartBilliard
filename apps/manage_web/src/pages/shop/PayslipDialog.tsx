import { useEffect, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { ApiError, api } from '../../api';
import { money } from '../../format';
import {
  CONTRACT_LABEL, MAX_PAY_AMOUNT, UNVERIFIED_NOTICE, dayLabel, monthLabel, overtimeLabel, payslipLines,
} from '../../payroll';
import type { AdjustmentKind, ContractType, PayTerms, PayrollItem, PayrollMonth, Payslip } from '../../payroll';
import { formatMinutes } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Button, ErrorState, Field, Modal, SelectField, Skeleton, Switch, useToast } from '../../ui/components';

export const digits = (text: string) => Number(text.replace(/\D/g, '')) || 0;

/** Danh sách dòng tiền, dùng chung cho chủ quán và nhân viên. */
export function PayslipLines({ slip, action }: { slip: Payslip; action?: (adjustmentId: number, label: string) => ReactNode }) {
  return (
    <>
      <p className="muted">
        {slip.shifts_count} ca · {formatMinutes(slip.worked_minutes)}{slip.paid_leave_days > 0 && slip.monthly_days > 0 ? ` · nghỉ có lương ${slip.paid_leave_days} ngày` : ''}
      </p>
      <ul className="pay-lines">
        {payslipLines(slip).map(line => (
          <li key={line.key} className={line.strong ? 'is-strong' : undefined}>
            <span>{line.label}</span>
            <span className="num">{line.amount}</span>
            {line.adjustmentId !== undefined && action?.(line.adjustmentId, line.label)}
          </li>
        ))}
        <li className="is-net"><span>Thực nhận</span><span className="num" data-testid="slip-net">{money(slip.net_vnd)}</span></li>
      </ul>
    </>
  );
}

type KindChoice = Exclude<AdjustmentKind, 'CORRECTION'> | 'CORRECTION_UP' | 'CORRECTION_DOWN';
const KIND_CHOICES: Array<[KindChoice, string]> = [
  ['ADVANCE', 'Tạm ứng (trừ)'], ['BONUS', 'Thưởng (cộng)'], ['ALLOWANCE', 'Phụ cấp (cộng)'], ['DAMAGE', 'Bồi thường thiệt hại (trừ)'],
  ['CORRECTION_UP', 'Điều chỉnh tăng'], ['CORRECTION_DOWN', 'Điều chỉnh giảm'],
];

function AdjustmentForm({ busy, onAdd }: { busy: boolean; onAdd: (body: { kind: AdjustmentKind; amount: number; note: string }) => Promise<boolean> }) {
  const [kind, setKind] = useState<KindChoice>('ADVANCE');
  const [amount, setAmount] = useState('');
  const [note, setNote] = useState('');
  const [error, setError] = useState('');

  async function submit(event: FormEvent) {
    event.preventDefault();
    const value = digits(amount);
    const isCorrection = kind === 'CORRECTION_UP' || kind === 'CORRECTION_DOWN';
    if (!value) { setError('Nhập số tiền lớn hơn 0.'); return; }
    if (value > MAX_PAY_AMOUNT) { setError(`Số tiền tối đa ${money(MAX_PAY_AMOUNT)}.`); return; }
    if ((isCorrection || kind === 'DAMAGE') && note.trim().length < 3) { setError('Khoản này cần ghi lý do (tối thiểu 3 ký tự).'); return; }
    setError('');
    const done = await onAdd({
      kind: isCorrection ? 'CORRECTION' : kind, amount: kind === 'CORRECTION_DOWN' ? -value : value, note: note.trim(),
    });
    if (done) { setAmount(''); setNote(''); }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <SelectField label="Loại khoản" value={kind} onChange={e => setKind(e.target.value as KindChoice)}>
        {KIND_CHOICES.map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </SelectField>
      <Field label="Số tiền (₫)" inputMode="numeric" value={amount} onChange={e => setAmount(e.target.value)} />
      <Field label="Ghi chú" value={note} maxLength={200} onChange={e => setNote(e.target.value)} error={error} />
      <Button type="submit" loading={busy}>Thêm khoản</Button>
    </form>
  );
}

function TermsForm({ venueId, userId, onSaved }: { venueId: number; userId: number; onSaved: () => void }) {
  const toast = useToast();
  const path = `/venues/${venueId}/payroll/staff/${userId}`;
  const loaded = useLoad(() => api<PayTerms>(path), [path]);
  const [draft, setDraft] = useState<PayTerms | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (loaded.data) setDraft(loaded.data); }, [loaded.data]);

  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;
  if (!draft) return <Skeleton height={160} />;
  const set = (patch: Partial<PayTerms>) => setDraft({ ...draft, ...patch });

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!draft) return;
    if (draft.standard_days < 1) { setError('Số ngày công chuẩn phải từ 1 đến 31.'); return; }
    if (draft.insurance_salary > MAX_PAY_AMOUNT) { setError(`Mức lương đóng bảo hiểm tối đa ${money(MAX_PAY_AMOUNT)}.`); return; }
    setBusy(true); setError('');
    try {
      await api(path, { method: 'PUT', body: draft });
      toast('success', 'Đã lưu thông tin tính lương.');
      onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <SelectField label="Hợp đồng" value={draft.contract} onChange={e => set({ contract: e.target.value as ContractType })}>
        {(Object.keys(CONTRACT_LABEL) as ContractType[]).map(id => <option key={id} value={id}>{CONTRACT_LABEL[id]}</option>)}
      </SelectField>
      <Switch label="Làm toàn thời gian" checked={draft.full_time} onChange={full_time => set({ full_time })} />
      <Field label="Số ngày công chuẩn mỗi tháng" inputMode="numeric" value={String(draft.standard_days)}
        onChange={e => set({ standard_days: Math.min(31, digits(e.target.value)) })} hint="Dùng cho lương tháng. Thường là 26." />
      <Switch label="Tham gia bảo hiểm bắt buộc" checked={draft.insured} onChange={insured => set({ insured })} />
      {draft.insured && (
        <Field label="Mức lương đóng bảo hiểm (₫)" inputMode="numeric" value={String(draft.insurance_salary)}
          onChange={e => set({ insurance_salary: digits(e.target.value) })} />
      )}
      {draft.contract === 'ge3m' ? (
        <Field label="Số người phụ thuộc" inputMode="numeric" value={String(draft.dependants)}
          onChange={e => set({ dependants: Math.min(20, digits(e.target.value)) })} />
      ) : (
        <Switch label="Có cam kết để không khấu trừ thuế 10%" checked={draft.no_withholding} onChange={no_withholding => set({ no_withholding })} />
      )}
      <Switch label="Đơn giá đã gồm phụ cấp đêm" checked={draft.night_included} onChange={night_included => set({ night_included })} />
      {error && <p className="field-error" role="alert">{error}</p>}
      <Button type="submit" loading={busy}>Lưu thông tin tính lương</Button>
    </form>
  );
}

/** Một phần thu gọn; nội dung chỉ dựng khi mở để không gọi API thừa. */
export function LazySection({ title, children }: { title: string; children: ReactNode }) {
  const [opened, setOpened] = useState(false);
  return (
    <details className="disclosure" onToggle={e => { if (e.currentTarget.open) setOpened(true); }}>
      <summary>{title}</summary>
      {opened && <div className="disclosure-body">{children}</div>}
    </details>
  );
}

export function PayslipDialog({ venueId, data, item, onClose, onChanged, onReload }: {
  venueId: number;
  data: PayrollMonth;
  item: PayrollItem | null;
  onClose: () => void;
  onChanged: (next: PayrollMonth) => void;
  onReload: () => void;
}) {
  const toast = useToast();
  const [busy, setBusy] = useState(false);
  const [leave, setLeave] = useState('0');
  useEffect(() => { setLeave(String(item?.paid_leave_days ?? 0)); }, [item?.user_id, item?.paid_leave_days]);
  if (!item) return null;

  const base = `/venues/${venueId}/payroll/${data.month}`;
  const draft = data.status === 'DRAFT';

  async function run(call: () => Promise<PayrollMonth>): Promise<boolean> {
    setBusy(true);
    try {
      onChanged(await call());
      return true;
    } catch (failure) {
      toast('error', (failure as Error).message);
      if (failure instanceof ApiError && failure.status === 409) onReload(); // kỳ vừa được chốt ở máy khác
      return false;
    } finally {
      setBusy(false);
    }
  }

  const slip = item;
  // Chỉ gửi phần vừa đổi, để không đè lên thay đổi từ máy khác.
  const saveEntry = (patch: { paid_leave_days?: number; add_rest_dates?: string[]; remove_rest_dates?: string[]; approve?: string[]; unapprove?: string[] }) =>
    run(() => api<PayrollMonth>(`${base}/entries/${slip.user_id}`, { method: 'PATCH', body: patch }));

  const workedDates = [...new Set(slip.shifts.map(s => s.work_date))];
  const wordLink = `/api${base}/payslips.docx?user_id=${slip.user_id}`;

  return (
    <Modal open title={`${slip.display_name} · tháng ${monthLabel(data.month)}`} onClose={onClose}
      actions={<><a className="btn btn-secondary" href={wordLink} download>Tải Word</a><Button variant="primary" onClick={onClose}>Đóng</Button></>}>
      <PayslipLines slip={slip} action={draft ? (id, label) => (
        <Button variant="ghost" className="pay-remove" aria-label={`Xoá ${label}`} disabled={busy}
          onClick={() => void run(() => api<PayrollMonth>(`${base}/adjustments/${id}`, { method: 'DELETE' }))}>Xoá</Button>
      ) : undefined} />
      {slip.insurance_employer_vnd > 0 && <p className="muted">Quán đóng bảo hiểm thêm <span className="num">{money(slip.insurance_employer_vnd)}</span></p>}
      {!data.rules_verified && <p className="muted">{UNVERIFIED_NOTICE}.</p>}
      {slip.issues.length > 0 && (
        <ul className="pay-issues">
          {slip.issues.map(issue => <li key={issue.code} data-level={issue.level}>{issue.message}</li>)}
        </ul>
      )}

      {draft && (
        <>
          {slip.overtime.length > 0 && (
            <div className="stack">
              <h3>Duyệt tăng ca</h3>
              {slip.overtime.map(line => (
                <Switch key={line.key} disabled={busy} checked={line.approved}
                  label={`${overtimeLabel(line)}: ${money(line.amount_vnd)}${line.replaces_day ? ', thay tiền công ngày này' : ''}`}
                  onChange={checked => void saveEntry(checked ? { approve: [line.key] } : { unapprove: [line.key] })} />
              ))}
            </div>
          )}

          <LazySection title="Thêm tạm ứng, thưởng, khoản trừ">
            <AdjustmentForm busy={busy} onAdd={body => run(() => api<PayrollMonth>(`${base}/adjustments`, { body: { user_id: slip.user_id, ...body } }))} />
          </LazySection>

          <LazySection title="Ngày nghỉ">
            <form className="stack" onSubmit={e => { e.preventDefault(); void saveEntry({ paid_leave_days: Math.min(31, digits(leave)) }); }}>
              <Field label="Số ngày nghỉ có lương" inputMode="numeric" value={leave} onChange={e => setLeave(e.target.value)}
                hint="Chỉ tính cho lương tháng." />
              <Button type="submit" loading={busy}>Lưu ngày nghỉ có lương</Button>
            </form>
            <SelectField label="Đánh dấu ngày nghỉ tuần có đi làm" value="" disabled={busy}
              onChange={e => { if (e.target.value) void saveEntry({ add_rest_dates: [e.target.value] }); }}>
              <option value="">Chọn ngày…</option>
              {workedDates.filter(d => !slip.rest_dates.includes(d)).map(d => <option key={d} value={d}>{dayLabel(d)}</option>)}
            </SelectField>
            {slip.rest_dates.length > 0 && (
              <div className="row">
                {slip.rest_dates.map(d => (
                  <Button key={d} disabled={busy} aria-label={`Bỏ ngày nghỉ ${dayLabel(d)}`}
                    onClick={() => void saveEntry({ remove_rest_dates: [d] })}>{dayLabel(d)} ✕</Button>
                ))}
              </div>
            )}
          </LazySection>

          <LazySection title="Thông tin tính lương">
            <TermsForm venueId={venueId} userId={slip.user_id} onSaved={onReload} />
          </LazySection>
        </>
      )}
    </Modal>
  );
}
