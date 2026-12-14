import { useState } from 'react';
import { api } from '../../api';
import type { AdminAnalytics, Overview } from '../../api';
import { dateTime, money } from '../../format';
import { PLAN_CODES, PLAN_LABEL } from '../../plans';
import { useLoad } from '../../useLoad';
import { BarChart } from '../../ui/BarChart';
import { Card, DataTable, EmptyState, ErrorState, Skeleton, Tabs } from '../../ui/components';
import { MascotHints } from '../../ui/MascotHints';
import { isoToVn, PlanBadge } from '../../ui/PlanPicker';

type Days = '7' | '30' | '90';
type Metric = 'sessions' | 'new_customers' | 'new_venues';
const METRICS: Array<{ id: Metric; label: string; unit: string }> = [
  { id: 'sessions', label: 'Phiên chơi', unit: 'phiên' },
  { id: 'new_customers', label: 'Khách mới', unit: 'khách' },
  { id: 'new_venues', label: 'Quán mới', unit: 'quán' },
];

function Stat({ label, value, note, tone }: { label: string; value: string | number; note?: string; tone?: 'warn' }) {
  return (
    <Card flat className={tone === 'warn' ? 'stat-card stat-warn' : 'stat-card'}>
      <div className="muted">{label}</div>
      <div className="num stat">{value}</div>
      {note && <div className="muted stat-note">{note}</div>}
    </Card>
  );
}

/** Thanh chia số quán theo gói (đọc được cả khi không nhìn màu: có chú thích số). */
function PlanSplit({ counts }: { counts: AdminAnalytics['venues_by_plan'] }) {
  const total = PLAN_CODES.reduce((sum, code) => sum + counts[code], 0);
  return (
    <div className="plan-split">
      <div className="plan-split-bar" aria-hidden="true">
        {total > 0 && PLAN_CODES.map(code => counts[code] > 0 && (
          <span key={code} className={`plan-seg plan-seg-${code.toLowerCase()}`} style={{ flexGrow: counts[code] }} />
        ))}
      </div>
      <ul className="plan-split-legend">
        {PLAN_CODES.map(code => (
          <li key={code}><span className={`plan-dot plan-seg-${code.toLowerCase()}`} aria-hidden="true" />{PLAN_LABEL[code]} <strong className="num">{counts[code]}</strong></li>
        ))}
      </ul>
    </div>
  );
}

const dayLabel = (iso: string) => iso.slice(8, 10) + '/' + iso.slice(5, 7);

export function AdminOverviewPage() {
  const [days, setDays] = useState<Days>('30');
  const [metric, setMetric] = useState<Metric>('sessions');
  const overview = useLoad(() => api<Overview>('/admin/overview'), []);
  const { data, error, loading, reload } = useLoad(() => api<AdminAnalytics>(`/admin/analytics?days=${days}`), [days]);
  const unit = METRICS.find(m => m.id === metric)!.unit;
  const active = data ? PLAN_CODES.reduce((sum, code) => sum + data.venues_by_plan[code], 0) : 0;
  const totalSessions = data ? data.series.reduce((sum, d) => sum + d.sessions, 0) : 0;
  const attention = data ? [
    ...data.expired.map(v => ({ id: v.id, name: v.name, text: `Gói ${PLAN_LABEL[v.plan]} hết hạn ${isoToVn(v.plan_expires_at ?? '')}, đang chạy như Cơ bản` })),
    ...data.expiring_soon.map(v => ({ id: v.id, name: v.name, text: `Gói ${PLAN_LABEL[v.plan]} hết hạn ${isoToVn(v.plan_expires_at ?? '')}` })),
    ...data.inactive.map(v => ({ id: v.id, name: v.name, text: v.last_activity ? `Không có phiên chơi từ ${dateTime(v.last_activity)}` : 'Chưa có phiên chơi nào' })),
  ] : [];

  return (
    <>
      <MascotHints />
      <div className="page-head">
        <h1>Tổng quan hệ thống</h1>
        <Tabs label="Khoảng thời gian" value={days} onChange={setDays}
          tabs={[{ id: '7', label: '7 ngày' }, { id: '30', label: '30 ngày' }, { id: '90', label: '90 ngày' }]} />
      </div>
      {error && <ErrorState message={error} onRetry={reload} />}
      {loading && !data && <div className="grid-cards"><Skeleton height={110} /><Skeleton height={110} /><Skeleton height={110} /></div>}
      {data && (
        <div className="stack analytics">
          <div className="analytics-stats">
            <Card flat className="stat-card stat-wide">
              <div className="muted">Quán đang hoạt động</div>
              <div className="num stat">{active}</div>
              <PlanSplit counts={data.venues_by_plan} />
              {data.suspended > 0 && <div className="muted stat-note">Tạm ngưng: {data.suspended}</div>}
            </Card>
            <Stat label="Doanh thu thuê bao dự kiến" value={money(data.mrr)} note="Mỗi tháng, theo giá gói, chưa trừ giảm giá trả trước" />
            <Stat label={`Phiên chơi ${data.days} ngày`} value={totalSessions.toLocaleString('vi-VN')} note="Toàn hệ thống" />
            <Stat label="Khách hàng" value={overview.data?.users.customer ?? '—'} note={overview.data ? `${overview.data.users.owner} chủ quán · ${overview.data.users.staff} nhân viên` : undefined} />
            <Stat label="Sắp hết hạn (14 ngày)" value={data.expiring_soon.length + data.expired.length}
              note={data.expired.length ? `${data.expired.length} quán đã hết hạn` : undefined} tone={data.expiring_soon.length + data.expired.length ? 'warn' : undefined} />
            <Stat label="Không hoạt động 7 ngày" value={data.inactive.length} tone={data.inactive.length ? 'warn' : undefined} />
          </div>

          <Card>
            <div className="stack">
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <h2>Theo ngày</h2>
                <Tabs label="Chỉ số" value={metric} onChange={setMetric} tabs={METRICS.map(m => ({ id: m.id, label: m.label }))} />
              </div>
              <BarChart ariaLabel={`${METRICS.find(m => m.id === metric)!.label} theo ngày, ${data.days} ngày gần nhất`}
                bars={data.series.map(d => ({ label: dayLabel(d.date), value: d[metric] }))}
                format={n => `${n.toLocaleString('vi-VN')} ${unit}`} axisFormat={n => String(Math.round(n))} />
            </div>
          </Card>

          {attention.length > 0 && (
            <Card>
              <div className="stack">
                <h2>Cần chú ý</h2>
                <ul className="attention-list">
                  {attention.map((item, i) => (
                    <li key={`${item.id}-${i}`}><a href={`#/venues/${item.id}`}><strong>{item.name}</strong></a><span className="muted">{item.text}</span></li>
                  ))}
                </ul>
              </div>
            </Card>
          )}

          <div className="stack">
            <h2>Các quán</h2>
            <DataTable rows={data.venues} rowKey={v => String(v.id)}
              empty={<EmptyState title="Chưa có quán nào" description="Tạo quán ở mục Quán để bắt đầu." />}
              columns={[
                { key: 'name', header: 'Quán', render: v => <a href={`#/venues/${v.id}`}><strong>{v.name}</strong></a> },
                { key: 'plan', header: 'Gói', render: v => <PlanBadge venue={v} /> },
                { key: 'expires', header: 'Hạn', render: v => (v.plan_expires_at ? isoToVn(v.plan_expires_at) : 'Không giới hạn') },
                { key: 'status', header: 'Trạng thái', render: v => (v.status === 'ACTIVE' ? 'Hoạt động' : 'Tạm ngưng') },
                { key: 'last', header: 'Phiên gần nhất', render: v => (v.last_activity ? dateTime(v.last_activity) : '—') },
                { key: 'sessions', header: 'Phiên 30 ngày', align: 'right', render: v => <span className="num">{v.sessions_30d}</span> },
              ]} />
          </div>
        </div>
      )}
    </>
  );
}
