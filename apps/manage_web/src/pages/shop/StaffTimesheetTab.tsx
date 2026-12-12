import { useState } from 'react';
import { api } from '../../api';
import type { TimesheetReport } from '../../api';
import { addDays, money, todayVN } from '../../format';
import { formatMinutes, POSITION_LABEL, WAGE_TYPE_LABEL, WAGE_UNIT_LABEL } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Card, DataTable, EmptyState, ErrorState, Field, Skeleton, Tabs } from '../../ui/components';

type Preset = 'month' | 'prev_month' | '30d' | 'custom';

function monthBounds(today = todayVN()): { from: string; to: string } {
  return { from: `${today.slice(0, 8)}01`, to: today };
}

function prevMonthBounds(today = todayVN()): { from: string; to: string } {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)); // 1..12
  const py = month === 1 ? year - 1 : year;
  const pm = month === 1 ? 12 : month - 1;
  const lastDay = new Date(Date.UTC(py, pm, 0)).getUTCDate();
  const pad = (n: number) => String(n).padStart(2, '0');
  return { from: `${py}-${pad(pm)}-01`, to: `${py}-${pad(pm)}-${pad(lastDay)}` };
}

export function StaffTimesheetTab({ venueId }: { venueId: number }) {
  const [preset, setPreset] = useState<Preset>('month');
  const [range, setRange] = useState(() => monthBounds());

  function choose(next: Preset) {
    setPreset(next);
    if (next === 'month') setRange(monthBounds());
    else if (next === 'prev_month') setRange(prevMonthBounds());
    else if (next === '30d') setRange({ from: addDays(todayVN(), -29), to: todayVN() });
  }

  const query = `date_from=${range.from}&date_to=${range.to}`;
  const sheet = useLoad(() => api<TimesheetReport>(`/venues/${venueId}/reports/timesheet?${query}`), [venueId, range.from, range.to]);
  const data = sheet.data;

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end' }}>
        <Tabs
          label="Kỳ bảng công"
          value={preset}
          onChange={choose}
          tabs={[
            { id: 'month', label: 'Tháng này' },
            { id: 'prev_month', label: 'Tháng trước' },
            { id: '30d', label: '30 ngày' },
            { id: 'custom', label: 'Tuỳ chọn' },
          ]}
        />
        <a className="btn btn-secondary" href={`/api/venues/${venueId}/reports/timesheet.csv?${query}`} download>Xuất CSV bảng công</a>
      </div>

      {preset === 'custom' && (
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <Field label="Từ ngày" type="date" value={range.from} max={range.to} onChange={e => e.target.value && setRange({ ...range, from: e.target.value })} />
          <Field label="Đến ngày" type="date" value={range.to} min={range.from} max={todayVN()} onChange={e => e.target.value && setRange({ ...range, to: e.target.value })} />
        </div>
      )}

      {sheet.error && !data ? <Card><ErrorState message={sheet.error} onRetry={sheet.reload} /></Card>
        : !data ? <Skeleton height={220} />
        : (
          <>
            <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))' }}>
              <Card flat><div className="muted">Nhân viên</div><div className="num stat">{data.totals.staff_count}</div></Card>
              <Card flat><div className="muted">Tổng số ca</div><div className="num stat">{data.totals.shifts_count}</div></Card>
              <Card flat><div className="muted">Tổng thời gian</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{formatMinutes(data.totals.worked_minutes)}</div></Card>
              <Card flat><div className="muted">Lượt đi trễ</div><div className="num stat">{data.totals.late_count}</div></Card>
              <Card flat><div className="muted">Tạm tính quỹ lương</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(data.totals.total_estimated_vnd)}</div></Card>
            </div>

            <DataTable
              rows={data.items}
              rowKey={r => String(r.user_id)}
              empty={<EmptyState title="Chưa có nhân viên trong kỳ" description="Thêm nhân viên và ghi nhận chấm công để tổng hợp bảng công." />}
              columns={[
                {
                  key: 'name',
                  header: 'Nhân viên',
                  render: r => (
                    <div>
                      <strong>{r.display_name}</strong>
                      <div className="muted">{POSITION_LABEL[r.position]} · {WAGE_TYPE_LABEL[r.wage_type]}{r.wage_rate > 0 ? ` (${money(r.wage_rate)}${WAGE_UNIT_LABEL[r.wage_type]})` : ''}</div>
                    </div>
                  ),
                },
                {
                  key: 'shifts',
                  header: 'Số ca',
                  align: 'right',
                  render: r => (
                    <span className="num">
                      {r.shifts_count}
                      {r.open_shifts_count > 0 && <Badge tone="warn">+{r.open_shifts_count} mở</Badge>}
                    </span>
                  ),
                },
                { key: 'hours', header: 'Tổng giờ', align: 'right', render: r => <span className="num">{formatMinutes(r.worked_minutes)}</span> },
                {
                  key: 'late',
                  header: 'Đi trễ / Về sớm',
                  align: 'right',
                  render: r => (
                    <span className="num">
                      {r.late_count > 0 ? `${r.late_count} lần (${r.late_minutes}p)` : '0'}
                      {r.early_leave_count > 0 ? ` · sớm ${r.early_leave_count}` : ''}
                    </span>
                  ),
                },
                {
                  key: 'pay',
                  header: 'Tạm tính lương',
                  align: 'right',
                  render: r => <strong className="num">{r.total_estimated_vnd > 0 ? money(r.total_estimated_vnd) : '—'}</strong>,
                },
              ]}
            />
            <p className="muted">Tiền công chỉ mang tính tạm tính dựa trên cấu hình lương tại thời điểm chốt ca (theo ca cố định, lương tháng tham chiếu hoặc theo giờ làm tròn tới 1.000 ₫). Hệ thống không tự trừ phạt đi trễ.</p>
          </>
        )}
    </div>
  );
}
