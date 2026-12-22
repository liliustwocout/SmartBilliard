import { useMemo, useState } from 'react';
import { api } from '../../api';
import type { AttendanceListResponse, MyAttendanceStatus } from '../../api';
import { useAuth } from '../../auth';
import { dateTime, duration, money } from '../../format';
import { formatMinutes, formatShiftRange, hasPermission, POSITION_LABEL, WAGE_TYPE_LABEL, WAGE_UNIT_LABEL } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { useNow } from '../../useNow';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Skeleton, useToast } from '../../ui/components';
import { MyPayslips } from './MyPayslips';
import { CashDrawerCard } from './StaffHandoverTab';

export function MyShiftsPage() {
  const { state } = useAuth();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const canCheckout = hasPermission(user, 'checkout');

  const status = useLoad(() => api<MyAttendanceStatus>(`/venues/${venueId}/my/attendance/status`), [venueId]);
  const history = useLoad(() => api<AttendanceListResponse>(`/venues/${venueId}/attendance?limit=30`), [venueId]);
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const now = useNow(1000);
  const fetchedAt = useMemo(() => Date.now(), [status.data]); // eslint-disable-line react-hooks/exhaustive-deps

  async function doClock(action: 'in' | 'out') {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/my/attendance/clock-${action}`, {
        body: { note: note.trim() || null },
      });
      setNote('');
      toast('success', action === 'in' ? 'Đã chấm công vào ca.' : 'Đã chấm công tan ca.');
      status.reload();
      history.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const data = status.data;
  const active = data?.active_log ?? null;
  const elapsed = active ? active.elapsed_seconds + Math.max(0, (now - fetchedAt) / 1000) : 0;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Ca làm &amp; Chấm công</h1>
          {user?.position && <p className="muted">Vị trí của bạn: <strong>{POSITION_LABEL[user.position]}</strong></p>}
        </div>
      </div>

      {status.error ? <Card><ErrorState message={status.error} onRetry={status.reload} /></Card>
        : !data ? <Skeleton height={160} />
        : (
          <>
            <Card>
              <div className="stack">
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <div className="row">
                    <h2>{active ? 'Đang trong ca làm việc' : 'Chấm công vào ca'}</h2>
                    {active ? <Badge tone="ok">Đang trực</Badge> : <Badge>Chưa vào ca</Badge>}
                    {data.attendance_mode === 'wifi' && (
                      data.on_venue_wifi
                        ? <Badge tone="ok">Đúng Wi-Fi quán</Badge>
                        : <Badge tone="danger">Cần kết nối Wi-Fi quán</Badge>
                    )}
                  </div>
                  {active && <span className="num stat" style={{ marginTop: 0 }}>{duration(elapsed)}</span>}
                </div>

                {active && (
                  <p className="muted">
                    Vào ca lúc <strong className="num">{dateTime(active.clock_in_at)}</strong>
                    {active.shift_name ? ` · ${active.shift_name}` : ''}
                    {active.late_minutes > 0 ? ` · Trễ ${active.late_minutes} phút` : ''}
                  </p>
                )}

                {!active && data.today_schedules.length > 0 && (
                  <p className="muted">
                    Lịch hôm nay: {data.today_schedules.map(s => `${s.shift_name} (${formatShiftRange(s.start_minute, s.end_minute)})`).join(', ')}
                  </p>
                )}

                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div style={{ flex: '1 1 240px' }}>
                    <Field
                      label="Ghi chú ca (tuỳ chọn)"
                      value={note}
                      onChange={e => setNote(e.target.value)}
                      placeholder={active ? 'Ghi chú khi tan ca…' : 'Ví dụ: Đi thay ca cho Minh'}
                    />
                  </div>
                  {active ? (
                    <Button variant="primary" size="lg" loading={busy} onClick={() => void doClock('out')}>Chấm công tan ca</Button>
                  ) : (
                    <Button variant="primary" size="lg" loading={busy} onClick={() => void doClock('in')}>Chấm công vào ca</Button>
                  )}
                </div>
              </div>
            </Card>

            {data.month_summary && (
              <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
                <Card flat><div className="muted">Ca tháng {data.month_summary.month}</div><div className="num stat">{data.month_summary.shifts_count}</div></Card>
                <Card flat><div className="muted">Tổng giờ làm</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{formatMinutes(data.month_summary.worked_minutes)}</div></Card>
                <Card flat><div className="muted">Lần đi trễ</div><div className="num stat">{data.month_summary.late_count}</div></Card>
                {data.month_summary.wage_rate > 0 && (
                  <Card flat>
                    <div className="muted">Tạm tính ({WAGE_TYPE_LABEL[data.month_summary.wage_type]})</div>
                    <div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(data.month_summary.estimated_pay_vnd)}</div>
                    <div className="muted">{money(data.month_summary.wage_rate)}{WAGE_UNIT_LABEL[data.month_summary.wage_type]}</div>
                  </Card>
                )}
              </div>
            )}

            <MyPayslips venueId={venueId} />

            {canCheckout && <CashDrawerCard venueId={venueId} />}

            <div className="stack">
              <h2>Lịch trực 7 ngày tới</h2>
              <DataTable
                rows={data.upcoming_schedules}
                rowKey={s => String(s.id)}
                empty={<EmptyState title="Chưa có lịch phân ca sắp tới" description="Khi chủ quán phân ca cho bạn, lịch trực sẽ hiện ở đây." />}
                columns={[
                  { key: 'date', header: 'Ngày', render: s => <strong className="num">{s.work_date}</strong> },
                  { key: 'shift', header: 'Ca làm', render: s => s.shift_name },
                  { key: 'time', header: 'Khung giờ', render: s => <span className="num">{formatShiftRange(s.start_minute, s.end_minute)}</span> },
                  {
                    key: 'status',
                    header: 'Trạng thái',
                    render: s => s.attendance_status === 'OPEN' ? <Badge tone="warn">Đang làm</Badge>
                      : s.attendance_status ? <Badge tone="ok">Đã chấm công</Badge>
                      : <Badge tone="info">Đã phân ca</Badge>,
                  },
                ]}
              />
            </div>

            <div className="stack">
              <h2>Lịch sử chấm công gần đây</h2>
              {history.error ? <ErrorState message={history.error} onRetry={history.reload} />
                : !history.data ? <Skeleton height={160} />
                : (
                  <DataTable
                    rows={history.data.items}
                    rowKey={r => r.id}
                    empty={<EmptyState title="Chưa có lịch sử chấm công" description="Các buổi vào ca và tan ca của bạn sẽ được lưu tại đây." />}
                    columns={[
                      { key: 'date', header: 'Ngày', render: r => <strong className="num">{r.work_date}</strong> },
                      { key: 'in', header: 'Vào ca', render: r => <span className="num">{dateTime(r.clock_in_at)}</span> },
                      { key: 'out', header: 'Tan ca', render: r => <span className="num">{dateTime(r.clock_out_at)}</span> },
                      { key: 'dur', header: 'Thời lượng', render: r => <span className="num">{r.status === 'OPEN' ? 'Đang làm' : formatMinutes(r.worked_minutes)}</span> },
                      {
                        key: 'flag',
                        header: 'Ghi chú',
                        render: r => (
                          <div className="row" style={{ gap: 6 }}>
                            {r.status === 'ADJUSTED' && <Badge tone="info">Chủ quán chỉnh</Badge>}
                            {r.late_minutes > 0 && <Badge tone="danger">Trễ {r.late_minutes}p</Badge>}
                            {r.early_leave_minutes > 0 && <Badge tone="warn">Về sớm {r.early_leave_minutes}p</Badge>}
                            {r.note && <span className="muted">{r.note}</span>}
                          </div>
                        ),
                      },
                    ]}
                  />
                )}
            </div>
          </>
        )}
    </>
  );
}
