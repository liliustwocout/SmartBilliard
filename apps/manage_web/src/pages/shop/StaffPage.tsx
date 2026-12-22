import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { StaffPermission, StaffPosition, StaffRow, WageType } from '../../api';
import { useAuth } from '../../auth';
import { hasFeature } from '../../plans';
import { dateTime, money } from '../../format';
import { PERMISSION_ITEMS, POSITION_DESC, POSITION_LABEL, POSITION_PRESETS, WAGE_TYPE_LABEL, WAGE_UNIT_LABEL } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, Switch, Tabs, useToast } from '../../ui/components';
import { CredentialsDialog } from '../../ui/CredentialsDialog';
import { StaffAttendanceTab } from './StaffAttendanceTab';
import { StaffHandoverTab } from './StaffHandoverTab';
import { StaffPayrollTab } from './StaffPayrollTab';
import { StaffScheduleTab } from './StaffScheduleTab';
import { StaffTimesheetTab } from './StaffTimesheetTab';

type StaffTab = 'roster' | 'schedule' | 'attendance' | 'timesheet' | 'payroll' | 'handover';

function StaffFormModal({
  venueId,
  editing,
  open,
  onClose,
  onCreated,
  onUpdated,
}: {
  venueId: number;
  editing: StaffRow | null;
  open: boolean;
  onClose: () => void;
  onCreated: (login: string, password: string) => void;
  onUpdated: () => void;
}) {
  const [login, setLogin] = useState('');
  const [name, setName] = useState('');
  const [phone, setPhone] = useState('');
  const [position, setPosition] = useState<StaffPosition>('cashier');
  const [wageType, setWageType] = useState<WageType>('per_shift');
  const [wageRate, setWageRate] = useState('0');
  const [hiredDate, setHiredDate] = useState('');
  const [note, setNote] = useState('');
  const [perms, setPerms] = useState<Record<StaffPermission, boolean>>(() => ({ ...POSITION_PRESETS.cashier }));
  const [customTouched, setCustomTouched] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    if (editing) {
      const pos = editing.position ?? 'cashier';
      setLogin(editing.login);
      setName(editing.display_name);
      setPhone(editing.phone ?? '');
      setPosition(pos);
      setWageType(editing.wage_type ?? 'per_shift');
      setWageRate(String(editing.wage_rate ?? 0));
      setHiredDate(editing.hired_date ?? '');
      setNote(editing.note ?? '');
      setPerms(editing.permissions ? { ...POSITION_PRESETS.cashier, ...editing.permissions } : { ...POSITION_PRESETS[pos === 'custom' ? 'cashier' : pos] });
      setCustomTouched(pos === 'custom');
    } else {
      setLogin('');
      setName('');
      setPhone('');
      setPosition('cashier');
      setWageType('per_shift');
      setWageRate('0');
      setHiredDate('');
      setNote('');
      setPerms({ ...POSITION_PRESETS.cashier });
      setCustomTouched(false);
    }
    setError('');
  }, [open, editing]);

  function selectPosition(next: StaffPosition) {
    setPosition(next);
    if (next !== 'custom') {
      setPerms({ ...POSITION_PRESETS[next] });
      setCustomTouched(false);
    }
  }

  function togglePerm(key: StaffPermission, checked: boolean) {
    setPerms(prev => ({ ...prev, [key]: checked }));
    setCustomTouched(true);
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!editing && (!login.trim() || !name.trim())) {
      setError('Nhập tên nhân viên và tên đăng nhập.');
      return;
    }
    if (!name.trim()) {
      setError('Nhập tên nhân viên.');
      return;
    }
    const wageVal = wageRate.trim() === '' ? 0 : Number(wageRate);
    if (!Number.isInteger(wageVal) || wageVal < 0 || wageVal > 100_000_000) {
      setError('Mức lương là số nguyên từ 0 đến 100.000.000 ₫.');
      return;
    }

    setBusy(true); setError('');
    try {
      if (editing) {
        const body: Record<string, unknown> = {
          display_name: name.trim(),
          phone: phone.trim() || null,
          position,
          wage_type: wageType,
          wage_rate: wageVal,
          hired_date: hiredDate || null,
          note: note.trim() || null,
        };
        if (customTouched || position === 'custom') {
          body.permissions = perms;
        }
        await api(`/venues/${venueId}/staff/${editing.id}`, { method: 'PATCH', body });
        onUpdated();
      } else {
        const body: Record<string, unknown> = {
          login: login.trim(),
          display_name: name.trim(),
        };
        if (position !== 'cashier') body.position = position;
        if (phone.trim()) body.phone = phone.trim();
        if (wageType !== 'per_shift') body.wage_type = wageType;
        if (wageVal > 0) body.wage_rate = wageVal;
        if (hiredDate) body.hired_date = hiredDate;
        if (note.trim()) body.note = note.trim();
        if (customTouched || position === 'custom') body.permissions = perms;
        const result = await api<{ staff: StaffRow; temp_password: string }>(`/venues/${venueId}/staff`, { body });
        onCreated(result.staff.login, result.temp_password);
      }
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title={editing ? `Sửa nhân viên · ${editing.display_name}` : 'Thêm nhân viên'} onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Tên nhân viên" value={name} onChange={e => setName(e.target.value)} />
        {!editing && (
          <Field
            label="Tên đăng nhập"
            value={login}
            onChange={e => setLogin(e.target.value)}
            hint="Email, mã nhân viên hoặc số điện thoại (tối thiểu 3 ký tự, duy nhất toàn hệ thống)."
          />
        )}
        <div className="row">
          <div style={{ flex: '1 1 160px' }}>
            <Field label="Số điện thoại liên hệ" inputMode="tel" value={phone} onChange={e => setPhone(e.target.value)} placeholder="Không bắt buộc" />
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <Field label="Ngày bắt đầu làm" type="date" value={hiredDate} onChange={e => setHiredDate(e.target.value)} />
          </div>
        </div>

        <SelectField label="Chức danh & nhóm quyền" value={position} onChange={e => selectPosition(e.target.value as StaffPosition)}>
          <option value="attendant">Phục vụ (chỉ mở bàn, gọi món, đặt bàn)</option>
          <option value="cashier">Thu ngân (mặc định — đủ thao tác quầy &amp; thu tiền)</option>
          <option value="shift_manager">Quản lý ca (thêm huỷ phiên có cảnh báo &amp; xem báo cáo)</option>
          {position === 'custom' && <option value="custom">Tuỳ chỉnh riêng</option>}
        </SelectField>
        {position !== 'custom' && <p className="field-hint">{POSITION_DESC[position]}</p>}

        <details className="disclosure">
          <summary>Tuỳ chỉnh quyền chi tiết</summary>
          <div className="disclosure-body">
            <p className="muted">Chỉ mở khi cần bật/tắt riêng từng quyền cho nhân viên này. Các quyền nhạy cảm vẫn ghi nhật ký và bắn cảnh báo Telegram về chủ quán.</p>
            {PERMISSION_ITEMS.map(item => (
              <div key={item.key} className="stack" style={{ gap: 2 }}>
                <Switch
                  label={item.sensitive ? `${item.label} (nhạy cảm)` : item.label}
                  checked={Boolean(perms[item.key])}
                  onChange={checked => togglePerm(item.key, checked)}
                />
                <span className="field-hint">{item.hint}</span>
              </div>
            ))}
          </div>
        </details>

        <div className="row">
          <div style={{ flex: '1 1 160px' }}>
            <SelectField label="Hình thức tính công" value={wageType} onChange={e => setWageType(e.target.value as WageType)}>
              <option value="per_shift">Theo ca cố định (mặc định)</option>
              <option value="monthly">Lương cứng theo tháng</option>
              <option value="hourly">Theo giờ (part-time)</option>
            </SelectField>
          </div>
          <div style={{ flex: '1 1 160px' }}>
            <Field
              label={`Mức lương tham chiếu (₫${WAGE_UNIT_LABEL[wageType]})`}
              inputMode="numeric"
              value={wageRate}
              onChange={e => setWageRate(e.target.value)}
              hint="Để 0 nếu chỉ muốn chấm công, không tính tiền."
            />
          </div>
        </div>

        <Field label="Ghi chú nội bộ" value={note} onChange={e => setNote(e.target.value)} placeholder="Không bắt buộc" />

        {error && <p className="field-error" role="alert">{error}</p>}
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={busy}>{editing ? 'Lưu thay đổi' : 'Thêm nhân viên'}</Button>
        </div>
      </form>
    </Modal>
  );
}

export function StaffPage() {
  const { state } = useAuth();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const [tab, setTab] = useState<StaffTab>('roster');
  const staffOps = hasFeature(state.status === 'ready' ? state.user : null, 'staff_ops');

  const [query, setQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('');
  const [posFilter, setPosFilter] = useState('');

  const staff = useLoad(() => api<StaffRow[]>(`/venues/${venueId}/staff`), [venueId]);
  const [formModal, setFormModal] = useState<{ open: boolean; editing: StaffRow | null }>({ open: false, editing: null });
  const [credentials, setCredentials] = useState<{ login: string; password: string } | null>(null);
  const [reset, setReset] = useState<StaffRow | null>(null);
  const [confirmLock, setConfirmLock] = useState<StaffRow | null>(null);
  const [confirmRevoke, setConfirmRevoke] = useState<StaffRow | null>(null);

  const allStaff = staff.data ?? [];
  const needle = query.trim().toLowerCase();
  const filtered = allStaff.filter(s => {
    if (statusFilter === 'LOCKED' && !s.is_locked_login) return false;
    if ((statusFilter === 'ACTIVE' || statusFilter === 'DISABLED') && s.status !== statusFilter) return false;
    if (posFilter && (s.position ?? 'cashier') !== posFilter) return false;
    if (needle) {
      const text = `${s.display_name} ${s.login} ${s.phone ?? ''}`.toLowerCase();
      if (!text.includes(needle)) return false;
    }
    return true;
  });

  const activeCount = allStaff.filter(s => s.status === 'ACTIVE').length;
  const onShiftCount = allStaff.filter(s => s.on_shift).length;
  const attentionCount = allStaff.filter(s => s.must_change_password || s.is_locked_login).length;

  async function toggleStatus(row: StaffRow) {
    const next = row.status === 'ACTIVE' ? 'DISABLED' : 'ACTIVE';
    try {
      await api(`/venues/${venueId}/staff/${row.id}`, { method: 'PATCH', body: { status: next } });
      toast('success', next === 'DISABLED' ? `Đã khoá ${row.display_name}.` : `Đã mở khoá ${row.display_name}.`);
      staff.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setConfirmLock(null);
    }
  }

  async function confirmReset() {
    if (!reset) return;
    try {
      const result = await api<{ login: string; temp_password: string }>(`/venues/${venueId}/staff/${reset.id}/reset-password`, { method: 'POST', body: {} });
      setCredentials({ login: result.login, password: result.temp_password });
      staff.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setReset(null);
    }
  }

  async function unlockLogin(row: StaffRow) {
    try {
      await api(`/venues/${venueId}/staff/${row.id}/unlock`, { method: 'POST', body: {} });
      toast('success', `Đã mở khoá đăng nhập sai cho ${row.display_name}.`);
      staff.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    }
  }

  async function revokeSessions() {
    if (!confirmRevoke) return;
    try {
      const res = await api<{ revoked: number }>(`/venues/${venueId}/staff/${confirmRevoke.id}/revoke-sessions`, { method: 'POST', body: {} });
      toast('success', `Đã đăng xuất ${confirmRevoke.display_name} khỏi ${res.revoked} thiết bị.`);
      staff.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setConfirmRevoke(null);
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>Nhân viên</h1>
        {tab === 'roster' && (
          <Button variant="primary" onClick={() => setFormModal({ open: true, editing: null })}>Thêm nhân viên</Button>
        )}
      </div>

      <Tabs
        label="Quản lý nhân viên"
        value={tab}
        onChange={setTab}
        tabs={[
          { id: 'roster', label: 'Danh sách' },
          // Ca làm, chấm công, giao ca thuộc gói Tiêu chuẩn.
          ...(staffOps ? [
            { id: 'schedule' as const, label: 'Ca & Phân ca' },
            { id: 'attendance' as const, label: 'Chấm công' },
            { id: 'timesheet' as const, label: 'Bảng công' },
            { id: 'payroll' as const, label: 'Bảng lương' },
            { id: 'handover' as const, label: 'Giao ca' },
          ] : []),
        ]}
      />

      {tab === 'roster' && (
        <>
          {allStaff.length > 0 && (
            <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <Card flat><div className="muted">Đang hoạt động</div><div className="num stat">{activeCount}/{allStaff.length}</div></Card>
              <Card flat><div className="muted">Đang trong ca</div><div className="num stat">{onShiftCount}</div></Card>
              <Card flat><div className="muted">Cần lưu ý (MK tạm / khoá sai)</div><div className="num stat">{attentionCount}</div></Card>
            </div>
          )}

          {allStaff.length > 0 && (
            <div className="row" style={{ alignItems: 'flex-end' }}>
              <div style={{ flex: '1 1 220px', maxWidth: 340 }}>
                <Field label="Tìm nhân viên" placeholder="Tên, tên đăng nhập hoặc SĐT" value={query} onChange={e => setQuery(e.target.value)} />
              </div>
              <SelectField label="Trạng thái" value={statusFilter} onChange={e => setStatusFilter(e.target.value)}>
                <option value="">Tất cả</option>
                <option value="ACTIVE">Hoạt động</option>
                <option value="LOCKED">Đang khoá nhập sai</option>
                <option value="DISABLED">Đã khoá tài khoản</option>
              </SelectField>
              <SelectField label="Chức danh" value={posFilter} onChange={e => setPosFilter(e.target.value)}>
                <option value="">Tất cả</option>
                <option value="attendant">Phục vụ</option>
                <option value="cashier">Thu ngân</option>
                <option value="shift_manager">Quản lý ca</option>
                <option value="custom">Tuỳ chỉnh</option>
              </SelectField>
            </div>
          )}

          {staff.error ? <Card><ErrorState message={staff.error} onRetry={staff.reload} /></Card>
            : !staff.data ? <Skeleton height={180} />
            : (
              <DataTable
                rows={filtered}
                rowKey={s => String(s.id)}
                empty={
                  <EmptyState
                    title={allStaff.length === 0 ? 'Chưa có nhân viên' : 'Không có nhân viên khớp bộ lọc'}
                    description={
                      allStaff.length === 0
                        ? 'Thêm nhân viên, phân quyền theo vị trí và theo dõi chấm công ca làm việc.'
                        : 'Thử bỏ bớt điều kiện tìm kiếm.'
                    }
                    action={allStaff.length === 0 ? <Button variant="primary" onClick={() => setFormModal({ open: true, editing: null })}>Thêm nhân viên</Button> : undefined}
                  />
                }
                columns={[
                  {
                    key: 'name',
                    header: 'Nhân viên',
                    render: s => (
                      <div>
                        <div className="row" style={{ gap: 6 }}>
                          <strong>{s.display_name}</strong>
                          <Badge tone="info">{POSITION_LABEL[s.position ?? 'cashier']}</Badge>
                          {s.on_shift && <Badge tone="ok">Trong ca</Badge>}
                        </div>
                        {(s.wage_rate ?? 0) > 0 && (
                          <div className="muted">{WAGE_TYPE_LABEL[s.wage_type ?? 'per_shift']}: <span className="num">{money(s.wage_rate ?? 0)}{WAGE_UNIT_LABEL[s.wage_type ?? 'per_shift']}</span></div>
                        )}
                      </div>
                    ),
                  },
                  {
                    key: 'login',
                    header: 'Đăng nhập & Liên hệ',
                    render: s => (
                      <div>
                        <div className="num">{s.login}</div>
                        {s.phone && <div className="muted num">{s.phone}</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Trạng thái',
                    render: s => (
                      <div className="row" style={{ gap: 6 }}>
                        {s.status === 'DISABLED' ? <Badge tone="danger">Đã khoá</Badge>
                          : s.is_locked_login ? <Badge tone="danger">Khoá tạm do nhập sai</Badge>
                          : s.must_change_password ? <Badge tone="warn">Chưa đổi mật khẩu tạm</Badge>
                          : <Badge tone="ok">Hoạt động</Badge>}
                      </div>
                    ),
                  },
                  {
                    key: 'activity',
                    header: 'Hoạt động gần nhất',
                    render: s => (
                      <div>
                        <div>{s.last_seen_at ? dateTime(s.last_seen_at) : dateTime(s.created_at)}</div>
                        {(s.active_sessions_count ?? 0) > 0 && <div className="muted">{s.active_sessions_count} thiết bị đang đăng nhập</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'act',
                    header: '',
                    align: 'right',
                    render: s => (
                      <div className="row" style={{ justifyContent: 'flex-end' }}>
                        <Button size="sm" onClick={() => setFormModal({ open: true, editing: s })}>Sửa</Button>
                        {s.is_locked_login && <Button size="sm" variant="secondary" onClick={() => void unlockLogin(s)}>Mở khoá sai MK</Button>}
                        {(s.active_sessions_count ?? 0) > 0 && <Button size="sm" variant="ghost" onClick={() => setConfirmRevoke(s)}>Đăng xuất</Button>}
                        <Button size="sm" variant="ghost" onClick={() => setReset(s)}>Đặt lại mật khẩu</Button>
                        <Button
                          size="sm"
                          variant={s.status === 'ACTIVE' ? 'danger' : 'secondary'}
                          onClick={() => s.status === 'ACTIVE' ? setConfirmLock(s) : void toggleStatus(s)}
                        >
                          {s.status === 'ACTIVE' ? 'Khoá' : 'Mở khoá'}
                        </Button>
                      </div>
                    ),
                  },
                ]}
              />
            )}
        </>
      )}

      {tab === 'schedule' && <StaffScheduleTab venueId={venueId} staffList={allStaff} />}
      {tab === 'attendance' && <StaffAttendanceTab venueId={venueId} staffList={allStaff} />}
      {tab === 'payroll' && <StaffPayrollTab venueId={venueId} />}
      {tab === 'timesheet' && <StaffTimesheetTab venueId={venueId} />}
      {tab === 'handover' && <StaffHandoverTab venueId={venueId} />}

      <StaffFormModal
        venueId={venueId}
        editing={formModal.editing}
        open={formModal.open}
        onClose={() => setFormModal({ open: false, editing: null })}
        onCreated={(login, password) => {
          setFormModal({ open: false, editing: null });
          setCredentials({ login, password });
          staff.reload();
        }}
        onUpdated={() => {
          setFormModal({ open: false, editing: null });
          toast('success', 'Đã cập nhật thông tin nhân viên.');
          staff.reload();
        }}
      />
      <CredentialsDialog
        open={credentials !== null}
        title="Tài khoản nhân viên"
        recipient="nhân viên"
        login={credentials?.login ?? ''}
        password={credentials?.password ?? ''}
        onClose={() => setCredentials(null)}
      />
      <ConfirmDialog
        open={reset !== null}
        danger
        title={`Đặt lại mật khẩu của ${reset?.display_name ?? ''}?`}
        description="Nhân viên bị đăng xuất khỏi mọi thiết bị và phải đổi mật khẩu bằng mật khẩu tạm mới."
        confirmLabel="Đặt lại mật khẩu"
        onCancel={() => setReset(null)}
        onConfirm={() => void confirmReset()}
      />
      <ConfirmDialog
        open={confirmLock !== null}
        danger
        title={`Khoá tài khoản ${confirmLock?.display_name ?? ''}?`}
        description="Nhân viên sẽ bị đăng xuất ngay khỏi mọi thiết bị và không đăng nhập lại được cho tới khi bạn mở khoá."
        confirmLabel="Khoá nhân viên"
        onCancel={() => setConfirmLock(null)}
        onConfirm={() => confirmLock && void toggleStatus(confirmLock)}
      />
      <ConfirmDialog
        open={confirmRevoke !== null}
        title={`Đăng xuất ${confirmRevoke?.display_name ?? ''} khỏi mọi thiết bị?`}
        description="Tất cả phiên đang mở trên điện thoại và máy tính của nhân viên này sẽ hết hạn ngay lập tức. Mật khẩu vẫn giữ nguyên."
        confirmLabel="Đăng xuất ngay"
        onCancel={() => setConfirmRevoke(null)}
        onConfirm={() => void revokeSessions()}
      />
    </>
  );
}
