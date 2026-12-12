import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { ShiftScheduleRow, ShiftSchedulesResponse, ShiftTemplateRow, StaffRow } from '../../api';
import { addDays, todayVN } from '../../format';
import { formatShiftRange, minuteToHm, mondayOfWeek, parseHmToMinute } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, useToast } from '../../ui/components';

const WEEKDAY_LABELS = ['T2', 'T3', 'T4', 'T5', 'T6', 'T7', 'CN'];

function shortDay(iso: string): string {
  return `${iso.slice(8, 10)}/${iso.slice(5, 7)}`;
}

function TemplateModal({ venueId, editing, open, onClose, onSaved }:
  { venueId: number; editing: ShiftTemplateRow | null; open: boolean; onClose: () => void; onSaved: () => void }) {
  const [name, setName] = useState('');
  const [startHm, setStartHm] = useState('08:00');
  const [endHm, setEndHm] = useState('14:00');
  const [overnight, setOvernight] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      setName(editing.name);
      setStartHm(minuteToHm(editing.start_minute));
      setEndHm(minuteToHm(editing.end_minute));
      setOvernight(editing.end_minute > 1440);
    } else {
      setName('');
      setStartHm('08:00');
      setEndHm('14:00');
      setOvernight(false);
    }
    setError('');
  }, [open, editing]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    const startMin = parseHmToMinute(startHm, false);
    const endMin = parseHmToMinute(endHm, overnight);
    if (!name.trim()) { setError('Nhập tên khung ca (VD: Ca sáng, Ca tối).'); return; }
    if (startMin === null || endMin === null) { setError('Giờ không hợp lệ.'); return; }
    if (endMin <= startMin) { setError('Giờ kết thúc phải sau giờ bắt đầu (bật "Qua nửa đêm" nếu ca kết thúc sáng hôm sau).'); return; }
    if (endMin > 1800) { setError('Ca qua đêm chỉ hỗ trợ tối đa tới 06:00 hôm sau.'); return; }
    setBusy(true); setError('');
    try {
      const body = { name: name.trim(), start_minute: startMin, end_minute: endMin };
      if (editing) await api(`/venues/${venueId}/shifts/templates/${editing.id}`, { method: 'PATCH', body });
      else await api(`/venues/${venueId}/shifts/templates`, { body });
      onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={editing ? `Sửa ${editing.name}` : 'Thêm khung ca mẫu'} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Tên ca" value={name} onChange={e => setName(e.target.value)} placeholder="Ví dụ: Ca sáng, Ca tối" />
        <div className="row">
          <div style={{ flex: '1 1 130px' }}>
            <Field label="Bắt đầu" type="time" value={startHm} onChange={e => setStartHm(e.target.value)} />
          </div>
          <div style={{ flex: '1 1 130px' }}>
            <Field label="Kết thúc" type="time" value={endHm} onChange={e => setEndHm(e.target.value)} />
          </div>
        </div>
        <label className="row" style={{ gap: 'var(--space-2)' }}>
          <input type="checkbox" checked={overnight} onChange={e => setOvernight(e.target.checked)} />
          <span>Kết thúc sau nửa đêm (hôm sau, tối đa 06:00)</span>
        </label>
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={busy}>{editing ? 'Lưu khung ca' : 'Thêm khung ca'}</Button>
        </div>
      </form>
    </Modal>
  );
}

function AssignShiftModal({
  venueId,
  open,
  staffList,
  templates,
  defaultUserId,
  defaultDate,
  onClose,
  onSaved,
}: {
  venueId: number;
  open: boolean;
  staffList: StaffRow[];
  templates: ShiftTemplateRow[];
  defaultUserId: number | null;
  defaultDate: string;
  onClose: () => void;
  onSaved: () => void;
}) {
  const activeTemplates = templates.filter(t => t.status === 'ACTIVE');
  const activeStaff = staffList.filter(s => s.status === 'ACTIVE');
  const [userId, setUserId] = useState('');
  const [workDate, setWorkDate] = useState(defaultDate);
  const [templateId, setTemplateId] = useState('');
  const [customName, setCustomName] = useState('Ca riêng');
  const [startHm, setStartHm] = useState('08:00');
  const [endHm, setEndHm] = useState('14:00');
  const [overnight, setOvernight] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setUserId(String(defaultUserId ?? activeStaff[0]?.id ?? ''));
    setWorkDate(defaultDate);
    setTemplateId(activeTemplates[0] ? String(activeTemplates[0].id) : '');
    setCustomName('Ca riêng');
    setStartHm('08:00');
    setEndHm('14:00');
    setOvernight(false);
    setNote('');
    setError('');
  }, [open, defaultUserId, defaultDate]); // eslint-disable-line react-hooks/exhaustive-deps

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!userId) { setError('Chọn nhân viên cần phân ca.'); return; }
    if (!workDate) { setError('Chọn ngày làm việc.'); return; }
    setBusy(true); setError('');
    try {
      const payload: Record<string, unknown> = {
        user_id: Number(userId),
        work_date: workDate,
        note: note.trim() || null,
      };
      if (templateId) {
        payload.shift_template_id = Number(templateId);
      } else {
        const sMin = parseHmToMinute(startHm, false);
        const eMin = parseHmToMinute(endHm, overnight);
        if (sMin === null || eMin === null || eMin <= sMin) {
          setError('Giờ ca không hợp lệ.');
          setBusy(false);
          return;
        }
        payload.shift_name = customName.trim() || 'Ca riêng';
        payload.start_minute = sMin;
        payload.end_minute = eMin;
      }
      await api(`/venues/${venueId}/shifts/schedules`, { body: payload });
      onSaved();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Phân ca làm việc" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <SelectField label="Nhân viên" value={userId} onChange={e => setUserId(e.target.value)}>
          <option value="">Chọn nhân viên…</option>
          {activeStaff.map(s => <option key={s.id} value={s.id}>{s.display_name} ({s.login})</option>)}
        </SelectField>
        <Field label="Ngày làm việc" type="date" value={workDate} onChange={e => setWorkDate(e.target.value)} />
        <SelectField label="Khung ca" value={templateId} onChange={e => setTemplateId(e.target.value)}>
          {activeTemplates.map(t => (
            <option key={t.id} value={t.id}>{t.name} ({formatShiftRange(t.start_minute, t.end_minute)})</option>
          ))}
          <option value="">Tự nhập giờ ca…</option>
        </SelectField>
        {!templateId && (
          <>
            <Field label="Tên ca" value={customName} onChange={e => setCustomName(e.target.value)} />
            <div className="row">
              <div style={{ flex: '1 1 130px' }}>
                <Field label="Bắt đầu" type="time" value={startHm} onChange={e => setStartHm(e.target.value)} />
              </div>
              <div style={{ flex: '1 1 130px' }}>
                <Field label="Kết thúc" type="time" value={endHm} onChange={e => setEndHm(e.target.value)} />
              </div>
            </div>
            <label className="row" style={{ gap: 'var(--space-2)' }}>
              <input type="checkbox" checked={overnight} onChange={e => setOvernight(e.target.checked)} />
              <span>Kết thúc sau nửa đêm (hôm sau)</span>
            </label>
          </>
        )}
        <Field label="Ghi chú (tuỳ chọn)" value={note} onChange={e => setNote(e.target.value)} placeholder="Ví dụ: Đổi ca với Lan" />
        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={busy}>Lưu phân ca</Button>
        </div>
      </form>
    </Modal>
  );
}

export function StaffScheduleTab({ venueId, staffList }: { venueId: number; staffList: StaffRow[] }) {
  const toast = useToast();
  const [weekStart, setWeekStart] = useState(() => mondayOfWeek(todayVN()));
  const weekEnd = addDays(weekStart, 6);
  const weekDays = Array.from({ length: 7 }, (_, i) => addDays(weekStart, i));

  const templates = useLoad(() => api<ShiftTemplateRow[]>(`/venues/${venueId}/shifts/templates`), [venueId]);
  const schedules = useLoad(
    () => api<ShiftSchedulesResponse>(`/venues/${venueId}/shifts/schedules?date_from=${weekStart}&date_to=${weekEnd}`),
    [venueId, weekStart, weekEnd],
  );

  const [tplModal, setTplModal] = useState<{ open: boolean; editing: ShiftTemplateRow | null }>({ open: false, editing: null });
  const [assignModal, setAssignModal] = useState<{ open: boolean; userId: number | null; date: string }>({
    open: false,
    userId: null,
    date: todayVN(),
  });
  const [copying, setCopying] = useState(false);

  async function toggleTemplate(t: ShiftTemplateRow) {
    const next = t.status === 'ACTIVE' ? 'INACTIVE' : 'ACTIVE';
    try {
      await api(`/venues/${venueId}/shifts/templates/${t.id}`, { method: 'PATCH', body: { status: next } });
      toast('success', next === 'INACTIVE' ? `Đã ẩn ${t.name}.` : `Đã bật lại ${t.name}.`);
      templates.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    }
  }

  async function removeSchedule(s: ShiftScheduleRow) {
    try {
      await api(`/venues/${venueId}/shifts/schedules/${s.id}`, { method: 'DELETE' });
      toast('success', `Đã gỡ ${s.shift_name} của ${s.staff_name}.`);
      schedules.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    }
  }

  async function copyPrevWeek() {
    setCopying(true);
    try {
      const res = await api<{ created: number; skipped: number }>(`/venues/${venueId}/shifts/schedules/copy-week`, {
        body: { source_week_start: addDays(weekStart, -7), target_week_start: weekStart },
      });
      toast('success', `Đã chép ${res.created} ca từ tuần trước${res.skipped > 0 ? ` (bỏ qua ${res.skipped} ca trùng/ngừng)` : ''}.`);
      schedules.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setCopying(false);
    }
  }

  const activeStaff = staffList.filter(s => s.status === 'ACTIVE');
  const byCell = new Map<string, ShiftScheduleRow[]>();
  for (const item of schedules.data?.items ?? []) {
    const key = `${item.user_id}:${item.work_date}`;
    const list = byCell.get(key) ?? [];
    list.push(item);
    byCell.set(key, list);
  }

  return (
    <div className="stack">
      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <h2>Khung ca mẫu</h2>
              <p className="muted">Tạo sẵn các ca cố định (VD: Ca sáng, Ca chiều, Ca tối qua đêm) để phân ca nhanh.</p>
            </div>
            <Button variant="primary" size="sm" onClick={() => setTplModal({ open: true, editing: null })}>Thêm khung ca</Button>
          </div>
          {templates.error ? <ErrorState message={templates.error} onRetry={templates.reload} />
            : !templates.data ? <Skeleton height={90} />
            : (
              <DataTable
                rows={templates.data}
                rowKey={t => String(t.id)}
                empty={<EmptyState title="Chưa có khung ca mẫu" description="Thêm Ca sáng / Ca chiều / Ca tối để gán lịch cho nhân viên." action={<Button variant="primary" size="sm" onClick={() => setTplModal({ open: true, editing: null })}>Thêm khung ca</Button>} />}
                columns={[
                  { key: 'name', header: 'Tên ca', render: t => <strong>{t.name}</strong> },
                  { key: 'time', header: 'Khung giờ', render: t => <span className="num">{formatShiftRange(t.start_minute, t.end_minute)}</span> },
                  { key: 'status', header: 'Trạng thái', render: t => t.status === 'ACTIVE' ? <Badge tone="ok">Đang dùng</Badge> : <Badge>Đã ẩn</Badge> },
                  {
                    key: 'act',
                    header: '',
                    align: 'right',
                    render: t => (
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" onClick={() => setTplModal({ open: true, editing: t })}>Sửa</Button>
                        <Button size="sm" variant="ghost" onClick={() => void toggleTemplate(t)}>{t.status === 'ACTIVE' ? 'Ẩn' : 'Dùng lại'}</Button>
                      </div>
                    ),
                  },
                ]}
              />
            )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <h2>Lịch phân ca tuần</h2>
              <p className="muted">Tuần <strong className="num">{shortDay(weekStart)} – {shortDay(weekEnd)}</strong></p>
            </div>
            <div className="row">
              <Button size="sm" onClick={() => setWeekStart(addDays(weekStart, -7))}>← Tuần trước</Button>
              <Button size="sm" variant="ghost" onClick={() => setWeekStart(mondayOfWeek(todayVN()))}>Tuần này</Button>
              <Button size="sm" onClick={() => setWeekStart(addDays(weekStart, 7))}>Tuần sau →</Button>
              <Button size="sm" variant="secondary" loading={copying} onClick={() => void copyPrevWeek()}>Chép tuần trước</Button>
              <Button size="sm" variant="primary" disabled={activeStaff.length === 0} onClick={() => setAssignModal({ open: true, userId: activeStaff[0]?.id ?? null, date: weekStart })}>Phân ca</Button>
            </div>
          </div>

          {schedules.error ? <ErrorState message={schedules.error} onRetry={schedules.reload} />
            : !schedules.data ? <Skeleton height={180} />
            : activeStaff.length === 0 ? (
              <EmptyState title="Chưa có nhân viên hoạt động" description="Thêm nhân viên ở tab Danh sách trước khi phân ca." />
            ) : (
              <div className="table-wrap">
                <table className="data-table">
                  <thead>
                    <tr>
                      <th scope="col">Nhân viên</th>
                      {weekDays.map((d, idx) => (
                        <th key={d} scope="col">
                          {WEEKDAY_LABELS[idx]} <span className="num muted">{shortDay(d)}</span>
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {activeStaff.map(member => (
                      <tr key={member.id}>
                        <td data-label="Nhân viên"><strong>{member.display_name}</strong></td>
                        {weekDays.map((d, idx) => {
                          const items = byCell.get(`${member.id}:${d}`) ?? [];
                          return (
                            <td key={d} data-label={`${WEEKDAY_LABELS[idx]} ${shortDay(d)}`}>
                              <div className="stack" style={{ gap: 6 }}>
                                {items.map(s => (
                                  <div key={s.id} className="row" style={{ gap: 4, justifyContent: 'space-between', flexWrap: 'nowrap' }}>
                                    <Badge tone={s.attendance_status === 'OPEN' ? 'warn' : s.attendance_status ? 'ok' : 'info'}>
                                      {s.shift_name} ({minuteToHm(s.start_minute)})
                                    </Badge>
                                    {!s.attendance_id && (
                                      <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label={`Gỡ ${s.shift_name} ngày ${d}`}
                                        onClick={() => void removeSchedule(s)}
                                      >
                                        ✕
                                      </Button>
                                    )}
                                  </div>
                                ))}
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() => setAssignModal({ open: true, userId: member.id, date: d })}
                                >
                                  + Ca
                                </Button>
                              </div>
                            </td>
                          );
                        })}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
        </div>
      </Card>

      <TemplateModal
        venueId={venueId}
        editing={tplModal.editing}
        open={tplModal.open}
        onClose={() => setTplModal({ open: false, editing: null })}
        onSaved={() => { setTplModal({ open: false, editing: null }); templates.reload(); toast('success', 'Đã lưu khung ca.'); }}
      />
      <AssignShiftModal
        venueId={venueId}
        open={assignModal.open}
        staffList={staffList}
        templates={templates.data ?? []}
        defaultUserId={assignModal.userId}
        defaultDate={assignModal.date}
        onClose={() => setAssignModal(prev => ({ ...prev, open: false }))}
        onSaved={() => { setAssignModal(prev => ({ ...prev, open: false })); schedules.reload(); toast('success', 'Đã phân ca làm việc.'); }}
      />
    </div>
  );
}
