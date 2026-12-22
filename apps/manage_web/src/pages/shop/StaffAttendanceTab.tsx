import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { AttendanceListResponse, AttendanceMode, AttendanceRow, StaffRow, StaffSettings } from '../../api';
import { addDays, dateTime, money, todayVN } from '../../format';
import { formatMinutes } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, Switch, useToast } from '../../ui/components';

function toLocalInput(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  // Format in Asia/Ho_Chi_Minh (UTC+7)
  const shifted = new Date(d.getTime() + 7 * 3600 * 1000);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${shifted.getUTCFullYear()}-${pad(shifted.getUTCMonth() + 1)}-${pad(shifted.getUTCDate())}T${pad(shifted.getUTCHours())}:${pad(shifted.getUTCMinutes())}`;
}

function localInputToIso(val: string): string | null {
  if (!val) return null;
  const d = new Date(`${val}:00+07:00`);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

function AttendanceModal({
  venueId,
  editing,
  staffList,
  open,
  onClose,
  onSaved,
}: {
  venueId: number;
  editing: AttendanceRow | null;
  staffList: StaffRow[];
  open: boolean;
  onClose: () => void;
  onSaved: (payrollLocked: boolean) => void;
}) {
  const [userId, setUserId] = useState('');
  const [clockIn, setClockIn] = useState('');
  const [clockOut, setClockOut] = useState('');
  const [reason, setReason] = useState('');
  const [note, setNote] = useState('');
  const [payOverride, setPayOverride] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setUserId(String(editing.user_id));
      setClockIn(toLocalInput(editing.clock_in_at));
      setClockOut(toLocalInput(editing.clock_out_at) || toLocalInput(new Date().toISOString()));
      setReason(editing.adjust_reason ?? '');
      setNote(editing.note ?? '');
      setPayOverride(editing.estimated_pay_vnd > 0 ? String(editing.estimated_pay_vnd) : '');
    } else {
      const today = todayVN();
      setUserId(String(staffList[0]?.id ?? ''));
      setClockIn(`${today}T08:00`);
      setClockOut(`${today}T14:00`);
      setReason('');
      setNote('');
      setPayOverride('');
    }
    setError('');
  }, [open, editing, staffList]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const cinIso = localInputToIso(clockIn);
    const coutIso = localInputToIso(clockOut);
    if (!editing && !userId) { setError('Chọn nhân viên.'); return; }
    if (!cinIso || !coutIso) { setError('Nhập đủ giờ vào ca và giờ tan ca.'); return; }
    if (reason.trim().length < 3) { setError('Nhập lý do chỉnh sửa / bổ sung (tối thiểu 3 ký tự).'); return; }
    let payVal: number | null = null;
    if (payOverride.trim() !== '') {
      const parsed = Number(payOverride);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100_000_000) {
        setError('Tiền công điều chỉnh phải là số nguyên từ 0 đến 100.000.000 ₫.');
        return;
      }
      payVal = parsed;
    }
    setBusy(true); setError('');
    let saved: { payroll_locked?: boolean };
    try {
      if (editing) {
        saved = await api(`/venues/${venueId}/attendance/${editing.id}`, {
          method: 'PATCH',
          body: {
            clock_in_at: cinIso,
            clock_out_at: coutIso,
            adjust_reason: reason.trim(),
            note: note.trim() || null,
            estimated_pay_vnd: payVal,
          },
        });
      } else {
        saved = await api(`/venues/${venueId}/attendance/manual`, {
          body: {
            user_id: Number(userId),
            clock_in_at: cinIso,
            clock_out_at: coutIso,
            adjust_reason: reason.trim(),
            note: note.trim() || null,
            estimated_pay_vnd: payVal,
          },
        });
      }
      onSaved(Boolean(saved.payroll_locked));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={editing ? `Chỉnh sửa công · ${editing.staff_name}` : 'Chấm công hộ / Bổ sung ca'} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        {!editing && (
          <SelectField label="Nhân viên" value={userId} onChange={e => setUserId(e.target.value)}>
            <option value="">Chọn nhân viên…</option>
            {staffList.map(s => <option key={s.id} value={s.id}>{s.display_name} ({s.login})</option>)}
          </SelectField>
        )}
        <Field label="Giờ vào ca" type="datetime-local" value={clockIn} onChange={e => setClockIn(e.target.value)} />
        <Field label="Giờ tan ca" type="datetime-local" value={clockOut} onChange={e => setClockOut(e.target.value)} />
        <Field
          label="Tiền công ca (₫, bỏ trống để hệ thống tự tính)"
          inputMode="numeric"
          value={payOverride}
          onChange={e => setPayOverride(e.target.value)}
          hint="Chỉ nhập nếu muốn ghi đè tiền công buổi này (VD: làm nửa ca)."
        />
        <Field label="Lý do chỉnh sửa / bổ sung" value={reason} onChange={e => setReason(e.target.value)} placeholder="Ví dụ: Quên bấm tan ca lúc đóng cửa" />
        <Field label="Ghi chú (tuỳ chọn)" value={note} onChange={e => setNote(e.target.value)} />
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={busy}>Lưu chấm công</Button>
        </div>
      </form>
    </Modal>
  );
}

export function StaffAttendanceTab({ venueId, staffList }: { venueId: number; staffList: StaffRow[] }) {
  const toast = useToast();
  const [from, setFrom] = useState(() => addDays(todayVN(), -13));
  const [to, setTo] = useState(() => todayVN());
  const [filterStaff, setFilterStaff] = useState('');
  const [modal, setModal] = useState<{ open: boolean; editing: AttendanceRow | null }>({ open: false, editing: null });

  const settings = useLoad(() => api<StaffSettings>(`/venues/${venueId}/staff-settings`), [venueId]);
  const [draft, setDraft] = useState<StaffSettings | null>(null);
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);

  const qs = new URLSearchParams({ date_from: from, date_to: to });
  if (filterStaff) qs.set('user_id', filterStaff);
  const attendance = useLoad(
    () => api<AttendanceListResponse>(`/venues/${venueId}/attendance?${qs.toString()}`),
    [venueId, from, to, filterStaff],
  );

  async function saveSettings(e: FormEvent) {
    e.preventDefault();
    if (!draft) return;
    setSavingSettings(true);
    try {
      const updated = await api<StaffSettings>(`/venues/${venueId}/staff-settings`, {
        method: 'PUT',
        body: {
          attendance_mode: draft.attendance_mode,
          late_grace_minutes: draft.late_grace_minutes,
          early_leave_grace_minutes: draft.early_leave_grace_minutes,
          require_clock_in_to_operate: draft.require_clock_in_to_operate,
          handover_variance_alert_vnd: draft.handover_variance_alert_vnd,
        },
      });
      setDraft(updated);
      toast('success', 'Đã lưu cài đặt chấm công & giao ca.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setSavingSettings(false);
    }
  }

  return (
    <div className="stack">
      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>Đang trong ca lúc này ({attendance.data?.open_now.length ?? 0})</h2>
            <Button variant="primary" size="sm" disabled={staffList.length === 0} onClick={() => setModal({ open: true, editing: null })}>Chấm công hộ</Button>
          </div>
          {!attendance.data ? <Skeleton height={64} />
            : attendance.data.open_now.length === 0 ? <p className="muted">Hiện chưa có nhân viên nào đang trong ca.</p>
            : (
              <div className="grid-cards">
                {attendance.data.open_now.map(log => (
                  <Card key={log.id} flat>
                    <div className="stack" style={{ gap: 6 }}>
                      <div className="row" style={{ justifyContent: 'space-between' }}>
                        <strong>{log.staff_name}</strong>
                        <Badge tone="ok">Đang trực</Badge>
                      </div>
                      <div className="muted">Vào ca: <span className="num">{dateTime(log.clock_in_at)}</span>{log.shift_name ? ` · ${log.shift_name}` : ''}</div>
                      {log.late_minutes > 0 && <Badge tone="warn">Trễ {log.late_minutes} phút</Badge>}
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" onClick={() => setModal({ open: true, editing: log })}>Chốt / Sửa giờ</Button>
                      </div>
                    </div>
                  </Card>
                ))}
              </div>
            )}
        </div>
      </Card>

      <details className="disclosure">
        <summary>Cài đặt chấm công &amp; cảnh báo lệch két</summary>
        <div className="disclosure-body">
          {!draft ? <Skeleton height={100} /> : (
            <form className="stack" onSubmit={saveSettings}>
              <div className="grid-cards">
                <SelectField
                  label="Chế độ chấm công"
                  value={draft.attendance_mode}
                  onChange={e => setDraft({ ...draft, attendance_mode: e.target.value as AttendanceMode })}
                >
                  <option value="any">Tự do (chấm công trên mọi mạng)</option>
                  <option value="wifi">Chỉ cho chấm công khi dùng Wi-Fi quán</option>
                </SelectField>
                <Field
                  label="Dung sai đi trễ (phút)"
                  inputMode="numeric"
                  value={String(draft.late_grace_minutes)}
                  onChange={e => setDraft({ ...draft, late_grace_minutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
                />
                <Field
                  label="Dung sai về sớm (phút)"
                  inputMode="numeric"
                  value={String(draft.early_leave_grace_minutes)}
                  onChange={e => setDraft({ ...draft, early_leave_grace_minutes: Math.max(0, Math.min(60, Number(e.target.value) || 0)) })}
                />
                <Field
                  label="Ngưỡng lệch két báo Telegram (₫)"
                  inputMode="numeric"
                  value={String(draft.handover_variance_alert_vnd)}
                  onChange={e => setDraft({ ...draft, handover_variance_alert_vnd: Math.max(0, Number(e.target.value) || 0) })}
                  hint="Gửi Telegram khi lệch két giao ca lớn hơn mức này."
                />
              </div>
              {draft.attendance_mode === 'wifi' && !draft.wifi_configured && (
                <p className="field-error" role="alert">
                  Quán chưa khai báo IP Wi-Fi. Hãy vào mục <a href="#/game">Tích điểm, quay thưởng</a> để thêm IP mạng quán.
                </p>
              )}
              <Switch
                label="Bắt buộc nhân viên chấm công vào ca mới được mở bàn và tính tiền"
                checked={draft.require_clock_in_to_operate}
                onChange={checked => setDraft({ ...draft, require_clock_in_to_operate: checked })}
              />
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <Button type="submit" variant="primary" loading={savingSettings}>Lưu cài đặt</Button>
              </div>
            </form>
          )}
        </div>
      </details>

      <div className="stack">
        <h2>Nhật ký chấm công</h2>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Từ ngày" type="date" value={from} max={to} onChange={e => e.target.value && setFrom(e.target.value)} />
          <Field label="Đến ngày" type="date" value={to} min={from} onChange={e => e.target.value && setTo(e.target.value)} />
          <SelectField label="Nhân viên" value={filterStaff} onChange={e => setFilterStaff(e.target.value)}>
            <option value="">Tất cả nhân viên</option>
            {staffList.map(s => <option key={s.id} value={s.id}>{s.display_name}</option>)}
          </SelectField>
        </div>

        {attendance.error ? <Card><ErrorState message={attendance.error} onRetry={attendance.reload} /></Card>
          : !attendance.data ? <Skeleton height={180} />
          : (
            <DataTable
              rows={attendance.data.items}
              rowKey={r => r.id}
              empty={<EmptyState title="Chưa có bản ghi chấm công" description="Khi nhân viên bấm Vào ca / Tan ca hoặc bạn chấm công hộ, dữ liệu sẽ hiện ở đây." />}
              columns={[
                { key: 'staff', header: 'Nhân viên', render: r => <><strong>{r.staff_name}</strong>{r.shift_name && <div className="muted">{r.shift_name}</div>}</> },
                { key: 'in', header: 'Vào ca', render: r => <span className="num">{dateTime(r.clock_in_at)}</span> },
                { key: 'out', header: 'Tan ca', render: r => <span className="num">{dateTime(r.clock_out_at)}</span> },
                { key: 'dur', header: 'Thời lượng', render: r => <span className="num">{r.status === 'OPEN' ? 'Đang làm' : formatMinutes(r.worked_minutes)}</span> },
                {
                  key: 'status',
                  header: 'Ghi nhận',
                  render: r => (
                    <div className="row" style={{ gap: 6 }}>
                      {r.status === 'OPEN' ? <Badge tone="warn">Đang mở</Badge>
                        : r.status === 'ADJUSTED' ? <Badge tone="info">Đã chỉnh tay</Badge>
                        : <Badge tone="ok">Hoàn tất</Badge>}
                      {r.late_minutes > 0 && <Badge tone="danger">Trễ {r.late_minutes}p</Badge>}
                      {r.early_leave_minutes > 0 && <Badge tone="warn">Về sớm {r.early_leave_minutes}p</Badge>}
                    </div>
                  ),
                },
                { key: 'pay', header: 'Tạm tính', align: 'right', render: r => <span className="num">{r.estimated_pay_vnd > 0 ? money(r.estimated_pay_vnd) : '—'}</span> },
                { key: 'act', header: '', align: 'right', render: r => <Button size="sm" variant="ghost" onClick={() => setModal({ open: true, editing: r })}>Sửa</Button> },
              ]}
            />
          )}
      </div>

      <AttendanceModal
        venueId={venueId}
        editing={modal.editing}
        staffList={staffList}
        open={modal.open}
        onClose={() => setModal({ open: false, editing: null })}
        onSaved={locked => {
          setModal({ open: false, editing: null });
          attendance.reload();
          toast('success', 'Đã cập nhật chấm công.');
          if (locked) toast('info', 'Kỳ lương tháng này đã chốt. Số lương không đổi; muốn tính lại hãy mở lại kỳ lương.');
        }}
      />
    </div>
  );
}
