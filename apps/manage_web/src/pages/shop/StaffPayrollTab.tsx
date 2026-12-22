import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { ApiError, api } from '../../api';
import { money, todayVN } from '../../format';
import {
  FIRST_PAYROLL_MONTH, PAYROLL_STATUS_LABEL, PAYROLL_STATUS_TONE, UNVERIFIED_NOTICE, dayLabel, monthLabel, shiftMonth,
} from '../../payroll';
import type { PayrollIssue, PayrollMonth, PayrollSettings } from '../../payroll';
import { POSITION_LABEL } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ConfirmDialog, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, useToast } from '../../ui/components';
import { LazySection, PayslipDialog } from './PayslipDialog';

function IssueList({ issues, onPick }: { issues: PayrollIssue[]; onPick?: (userId: number) => void }) {
  return (
    <ul className="pay-issues">
      {issues.map((issue, i) => (
        <li key={`${issue.code}-${issue.user_id ?? i}`} data-level={issue.level}>
          {issue.display_name && (onPick && issue.user_id !== undefined
            ? <button type="button" className="pay-issue-name" onClick={() => onPick(issue.user_id!)}>{issue.display_name}</button>
            : <strong>{issue.display_name}: </strong>)}
          <span>{issue.message}</span>
        </li>
      ))}
    </ul>
  );
}

function VenuePayrollSettings({ venueId, onSaved }: { venueId: number; onSaved: () => void }) {
  const toast = useToast();
  const path = `/venues/${venueId}/payroll/settings`;
  const loaded = useLoad(() => api<PayrollSettings>(path), [path]);
  const [draft, setDraft] = useState<PayrollSettings | null>(null);
  const [day, setDay] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (loaded.data) setDraft(loaded.data); }, [loaded.data]);
  if (loaded.error) return <ErrorState message={loaded.error} onRetry={loaded.reload} />;
  if (!draft) return <Skeleton height={120} />;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    try {
      setDraft(await api<PayrollSettings>(path, { method: 'PUT', body: draft }));
      toast('success', 'Đã lưu vùng lương và ngày lễ.');
      onSaved();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={submit} noValidate>
      <SelectField label="Vùng lương tối thiểu" value={draft.region} onChange={e => setDraft({ ...draft, region: e.target.value as PayrollSettings['region'] })}>
        {(['1', '2', '3', '4'] as const).map(r => <option key={r} value={r}>Vùng {r}</option>)}
      </SelectField>
      <div className="row" style={{ alignItems: 'flex-end' }}>
        <Field label="Thêm ngày lễ" type="date" value={day} onChange={e => setDay(e.target.value)} />
        <Button disabled={!day || draft.holidays.includes(day)}
          onClick={() => { setDraft({ ...draft, holidays: [...draft.holidays, day].sort() }); setDay(''); }}>Thêm ngày</Button>
      </div>
      {draft.holidays.length > 0 && (
        <div className="row">
          {draft.holidays.map(d => (
            <Button key={d} aria-label={`Bỏ ngày lễ ${dayLabel(d)}/${d.slice(0, 4)}`}
              onClick={() => setDraft({ ...draft, holidays: draft.holidays.filter(x => x !== d) })}>{dayLabel(d)}/{d.slice(0, 4)} ✕</Button>
          ))}
        </div>
      )}
      <p className="muted">Giờ làm trong ngày lễ được đề xuất tăng ca 300%.</p>
      <Button type="submit" variant="primary" loading={busy}>Lưu vùng và ngày lễ</Button>
    </form>
  );
}

export function StaffPayrollTab({ venueId }: { venueId: number }) {
  const toast = useToast();
  const thisMonth = todayVN().slice(0, 7);
  const [month, setMonth] = useState(() => {
    const previous = shiftMonth(thisMonth, -1);
    return previous < FIRST_PAYROLL_MONTH ? FIRST_PAYROLL_MONTH : previous;
  });
  const base = `/venues/${venueId}/payroll/${month}`;
  const loaded = useLoad(() => api<PayrollMonth>(base), [base]);
  const [changed, setChanged] = useState<PayrollMonth | null>(null);
  const data = changed?.month === month ? changed : loaded.data?.month === month ? loaded.data : null;

  const [picked, setPicked] = useState<number | null>(null);
  const [closing, setClosing] = useState<PayrollIssue[] | null>(null); // hộp chốt lương: các lưu ý đang hiện
  const [reopening, setReopening] = useState(false);
  const [confirmPaid, setConfirmPaid] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);

  const [refreshError, setRefreshError] = useState('');
  const version = useRef(0); // chỉ nhận kết quả mới nhất khi tính lại và lưu chồng nhau

  function accept(next: PayrollMonth) { version.current += 1; setRefreshError(''); setChanged(next); }
  /** Tính lại sau khi đổi thiết lập. Giữ số đang hiện cho tới khi có số mới; lỗi thì báo rõ là số cũ. */
  async function refresh() {
    const mine = ++version.current;
    try {
      const next = await api<PayrollMonth>(base);
      if (mine === version.current) accept(next);
    } catch (failure) {
      if (mine !== version.current) return;
      setRefreshError((failure as Error).message);
      toast('error', 'Chưa tính lại được lương, số đang hiện là số cũ.');
    }
  }
  function go(delta: number) {
    version.current += 1;
    setRefreshError(''); setChanged(null); setPicked(null); setMonth(shiftMonth(month, delta));
  }

  async function act(action: string, body: unknown, done: string) {
    if (busy) return;
    setBusy(true);
    try {
      accept(await api<PayrollMonth>(`${base}/${action}`, { body }));
      toast('success', done);
      setClosing(null); setReopening(false); setReason('');
    } catch (failure) {
      const issues = failure instanceof ApiError ? failure.issues as PayrollIssue[] | undefined : undefined;
      if (issues?.length) setClosing(issues);
      else {
        toast('error', (failure as Error).message);
        // Trạng thái kỳ đã đổi ở máy khác: bỏ hộp thoại cũ, tải lại số mới.
        if (failure instanceof ApiError && failure.status === 409) { setClosing(null); setReopening(false); void refresh(); }
      }
    } finally {
      setBusy(false);
      setConfirmPaid(false);
    }
  }

  const issues = data?.issues ?? [];
  const blocks = issues.filter(i => i.level === 'block');
  const warnings = issues.filter(i => i.level === 'warn');
  const blocked = closing?.some(i => i.level === 'block') ?? false;
  const label = monthLabel(month);

  return (
    <div className="stack">
      <div className="pay-month">
        <Button aria-label="Tháng trước" disabled={month <= FIRST_PAYROLL_MONTH} onClick={() => go(-1)}>‹</Button>
        <h2>Tháng {label}</h2>
        <Button aria-label="Tháng sau" disabled={month >= thisMonth} onClick={() => go(1)}>›</Button>
        {data && <Badge tone={PAYROLL_STATUS_TONE[data.status]}>{PAYROLL_STATUS_LABEL[data.status]}</Badge>}
      </div>

      {loaded.error && !data ? <Card><ErrorState message={loaded.error} onRetry={loaded.reload} /></Card>
        : !data ? <Skeleton height={220} />
        : data.items.length === 0 ? <EmptyState title="Chưa có nhân viên" description="Thêm nhân viên và chấm công để tính lương." />
        : (
          <>
            {refreshError && <Card><ErrorState message={`Số đang hiện là số cũ. ${refreshError}`} onRetry={() => void refresh()} /></Card>}
            <Card flat>
              <dl className="pay-totals">
                <div><dt>Tổng thực trả</dt><dd className="num" data-testid="payroll-net">{money(data.totals.net_vnd)}</dd></div>
                {data.totals.insurance_employer_vnd > 0 && <div><dt>Quán đóng bảo hiểm</dt><dd className="num">{money(data.totals.insurance_employer_vnd)}</dd></div>}
                {data.totals.pit_vnd > 0 && <div><dt>Thuế TNCN khấu trừ</dt><dd className="num">{money(data.totals.pit_vnd)}</dd></div>}
              </dl>
              {!data.rules_verified && <p className="muted">{UNVERIFIED_NOTICE}.</p>}
            </Card>

            {issues.length > 0 && (
              <details className="disclosure">
                <summary>{[blocks.length > 0 && `${blocks.length} việc cần xử lý trước khi chốt`, warnings.length > 0 && `${warnings.length} lưu ý`].filter(Boolean).join(' · ')}</summary>
                <div className="disclosure-body"><IssueList issues={issues} onPick={setPicked} /></div>
              </details>
            )}

            <ul className="pay-list">
              {data.items.map(item => (
                <li key={item.user_id}>
                  <button type="button" onClick={() => setPicked(item.user_id)}>
                    <span><strong>{item.display_name}</strong><small>{POSITION_LABEL[item.position]} · {item.shifts_count} ca</small></span>
                    <span className="num">{money(item.net_vnd)}</span>
                  </button>
                </li>
              ))}
            </ul>

            {data.status === 'DRAFT' && <Button variant="primary" size="lg" block disabled={refreshError !== ''} onClick={() => setClosing(blocks.length ? blocks : warnings)}>Chốt lương tháng {label}</Button>}
            {data.status === 'FINALIZED' && (
              <>
                <div className="pay-actions">
                  <Button variant="primary" disabled={month >= thisMonth} onClick={() => setConfirmPaid(true)}>Đánh dấu đã trả</Button>
                  <Button onClick={() => setReopening(true)}>Mở lại</Button>
                </div>
                {month >= thisMonth && <p className="muted">Đánh dấu đã trả được sau khi hết tháng.</p>}
              </>
            )}
            <div className="pay-actions">
              <a className="btn btn-secondary" href={`/api${base}/export.xlsx`} download>Xuất Excel</a>
              <a className="btn btn-secondary" href={`/api${base}/export.docx`} download>Xuất Word</a>
              <a className="btn btn-secondary" href={`/api${base}/payslips.docx`} download>Phiếu lương từng người</a>
            </div>
          </>
        )}

      <LazySection title="Vùng lương và ngày lễ"><VenuePayrollSettings venueId={venueId} onSaved={() => void refresh()} /></LazySection>

      {data && (
        <PayslipDialog venueId={venueId} data={data} item={data.items.find(i => i.user_id === picked) ?? null}
          onClose={() => setPicked(null)} onChanged={accept} onReload={() => void refresh()} />
      )}

      <Modal open={closing !== null} title={blocked ? 'Chưa chốt được lương' : `Chốt lương tháng ${label}?`} onClose={() => setClosing(null)}
        actions={<>
          <Button variant="ghost" onClick={() => setClosing(null)}>{blocked ? 'Đã hiểu' : 'Huỷ'}</Button>
          {!blocked && (
            <Button variant="primary" loading={busy}
              onClick={() => void act('finalize', { acknowledged: (closing ?? []).flatMap(i => i.id ?? []) }, `Đã chốt lương tháng ${label}.`)}>
              {closing?.length ? 'Vẫn chốt lương' : 'Chốt lương'}
            </Button>
          )}
        </>}>
        {!blocked && <p>Sau khi chốt, sửa chấm công hoặc đơn giá sẽ không làm đổi bảng lương này.</p>}
        {closing && closing.length > 0 && <IssueList issues={closing} />}
      </Modal>

      <Modal open={reopening} title="Mở lại kỳ lương?" onClose={() => setReopening(false)}
        actions={<>
          <Button variant="ghost" onClick={() => setReopening(false)}>Huỷ</Button>
          <Button variant="primary" loading={busy} disabled={reason.trim().length < 3}
            onClick={() => void act('reopen', { reason: reason.trim() }, 'Đã mở lại kỳ lương.')}>Mở lại kỳ lương</Button>
        </>}>
        <p>Số lương sẽ tính lại theo chấm công hiện tại. Nhân viên tạm thời không thấy phiếu lương tháng này.</p>
        <Field label="Lý do" value={reason} maxLength={200} onChange={e => setReason(e.target.value)} />
      </Modal>

      <ConfirmDialog open={confirmPaid} title="Đánh dấu đã trả lương?" confirmLabel="Đã trả lương"
        description="Kỳ đã trả không mở lại được. Nếu sai, thêm một dòng điều chỉnh ở tháng sau."
        onConfirm={() => void act('mark-paid', {}, 'Đã đánh dấu trả lương.')} onCancel={() => setConfirmPaid(false)} />
    </div>
  );
}
