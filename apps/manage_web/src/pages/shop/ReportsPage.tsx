import { useState } from 'react';
import type { ReactNode } from 'react';
import { api } from '../../api';
import type { RevenueReport } from '../../api';
import { useAuth } from '../../auth';
import { hasFeature } from '../../plans';
import { addDays, money, todayVN } from '../../format';
import { useLoad } from '../../useLoad';
import { BarChart } from '../../ui/BarChart';
import { Button, Card, DataTable, EmptyState, ErrorState, Field, Skeleton, Tabs } from '../../ui/components';

type Preset = 'today' | '7d' | '30d' | 'month' | 'custom';
type Group = 'day' | 'week' | 'month';

export function rangeFor(preset: Exclude<Preset, 'custom'>, today = todayVN()): { from: string; to: string } {
  if (preset === 'today') return { from: today, to: today };
  if (preset === '7d') return { from: addDays(today, -6), to: today };
  if (preset === '30d') return { from: addDays(today, -29), to: today };
  return { from: `${today.slice(0, 8)}01`, to: today };
}

/** Nhãn ngắn cho cột: ngày dd/MM, tuần "T dd/MM" (đầu tuần), tháng MM/yyyy. */
export function periodLabel(key: string, group: Group): string {
  if (group === 'month') return `${key.slice(5, 7)}/${key.slice(0, 4)}`;
  const label = `${key.slice(8, 10)}/${key.slice(5, 7)}`;
  return group === 'week' ? `T ${label}` : label;
}

const GROUP_TABS: Array<{ id: Group; label: string }> = [{ id: 'day', label: 'Theo ngày' }, { id: 'week', label: 'Theo tuần' }, { id: 'month', label: 'Theo tháng' }];
const PRESETS: Array<{ id: Preset; label: string }> = [{ id: 'today', label: 'Hôm nay' }, { id: '7d', label: '7 ngày' }, { id: '30d', label: '30 ngày' }, { id: 'month', label: 'Tháng' }, { id: 'custom', label: 'Tuỳ chọn' }];

function Mini({ label, value, testId }: { label: string; value: string; testId?: string }) {
  return <div><dt>{label}</dt><dd className="num" data-testid={testId}>{value}</dd></div>;
}

/** Mục báo cáo thu gọn: tiêu đề + số chính, bấm để mở chi tiết. */
function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return (
    <details className="report-sec">
      <summary><span className="report-sec-title">{title}</span>{hint && <span className="muted num">{hint}</span>}</summary>
      <div className="report-sec-body">{children}</div>
    </details>
  );
}

export function ReportsPage() {
  const { state } = useAuth();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isOwner = user?.role === 'owner';
  const [preset, setPreset] = useState<Preset>('today');
  const [range, setRange] = useState(() => rangeFor('today'));
  const [group, setGroup] = useState<Group>('day');
  const [asTable, setAsTable] = useState(false);
  const query = `date_from=${range.from}&date_to=${range.to}`;
  const report = useLoad(() => api<RevenueReport>(`/venues/${venueId}/reports/revenue?${query}&group=${group}`), [venueId, range.from, range.to, group]);

  function choose(next: Preset) {
    setPreset(next);
    if (next !== 'custom') setRange(rangeFor(next));
  }

  const data = report.data;
  return (
    <>
      <div className="page-head report-head">
        <h1>Báo cáo</h1>
        {isOwner && hasFeature(user, 'report_export') && <a className="btn btn-secondary btn-sm" href={`/api/venues/${venueId}/reports/export.csv?${query}`} download>Xuất CSV hoá đơn</a>}
      </div>

      <div className="stack report-range">
        <Tabs label="Khoảng thời gian" value={preset} onChange={choose} tabs={PRESETS} />
        {preset === 'custom' && (
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <Field label="Từ ngày" type="date" value={range.from} max={range.to} onChange={e => e.target.value && setRange({ ...range, from: e.target.value })} />
            <Field label="Đến ngày" type="date" value={range.to} min={range.from} max={todayVN()} onChange={e => e.target.value && setRange({ ...range, to: e.target.value })} />
          </div>
        )}
      </div>

      {report.error && !data ? <Card><ErrorState message={report.error} onRetry={report.reload} /></Card>
        : !data ? <Skeleton height={300} />
        : data.totals.sessions === 0 ? (
          <Card className="report-hero">
            <div className="muted">Doanh thu</div>
            <div className="report-hero-value num" data-testid="total-revenue">{money(0)}</div>
            <p className="muted" style={{ margin: 0 }}>Chưa có doanh thu trong khoảng này. Phiên đã thanh toán sẽ hiện ở đây.</p>
          </Card>
        ) : (
          <>
            <Card className="report-hero">
              <div className="muted">Doanh thu</div>
              <div className="report-hero-value num" data-testid="total-revenue">{money(data.totals.revenue)}</div>
              <dl className="report-mini">
                <Mini label="Số phiên" value={String(data.totals.sessions)} testId="total-sessions" />
                <Mini label="Tiền giờ" value={money(data.totals.table_amount)} />
                <Mini label="Dịch vụ" value={money(data.totals.items_amount)} />
                <Mini label="Tiền mặt" value={money(data.totals.collected_cash)} />
                <Mini label="Chuyển khoản" value={money(data.totals.collected_transfer)} />
              </dl>
            </Card>

            <div className="report-secs">
              <Section title="Theo bàn" hint={`${data.by_table.length} bàn`}>
                <DataTable rows={data.by_table} rowKey={r => String(r.table_id)} empty={<EmptyState title="Không có dữ liệu" description="" />}
                  columns={[{ key: 'n', header: 'Bàn', render: r => <strong>{r.table_name}</strong> },
                    { key: 's', header: 'Phiên', align: 'right', render: r => <span className="num">{r.sessions}</span> },
                    { key: 'm', header: 'Giờ chơi', align: 'right', render: r => <span className="num">{(r.minutes / 60).toFixed(1)}</span> },
                    { key: 'r', header: 'Doanh thu', align: 'right', render: r => <span className="num">{money(r.revenue)}</span> }]} />
              </Section>
              <Section title="Doanh thu theo kỳ">
                <div className="stack">
                  <div className="row">
                    <Tabs label="Nhóm theo" value={group} onChange={setGroup} tabs={GROUP_TABS} />
                    <Button size="sm" variant="ghost" onClick={() => setAsTable(!asTable)}>{asTable ? 'Xem biểu đồ' : 'Xem dạng bảng'}</Button>
                  </div>
                  {asTable ? (
                    <DataTable rows={data.series} rowKey={r => r.key}
                      empty={<EmptyState title="Không có dữ liệu" description="" />}
                      columns={[{ key: 'k', header: 'Kỳ', render: r => periodLabel(r.key, group) },
                        { key: 's', header: 'Phiên', align: 'right', render: r => <span className="num">{r.sessions}</span> },
                        { key: 'r', header: 'Doanh thu', align: 'right', render: r => <span className="num">{money(r.revenue)}</span> }]} />
                  ) : (
                    <BarChart ariaLabel={`Doanh thu ${GROUP_TABS.find(t => t.id === group)?.label.toLowerCase()} từ ${data.from} đến ${data.to}`}
                      bars={data.series.map(r => ({ label: periodLabel(r.key, group), value: r.revenue, detail: `${r.sessions} phiên` }))} format={money} />
                  )}
                </div>
              </Section>
              <Section title="Dịch vụ bán chạy" hint={data.top_items[0] ? `${data.top_items[0].name} (${data.top_items[0].quantity})` : undefined}>
                <DataTable rows={data.top_items} rowKey={r => r.name} empty={<EmptyState title="Chưa bán dịch vụ nào" description="Món gọi thêm trong phiên sẽ hiện ở đây." />}
                  columns={[{ key: 'n', header: 'Món', render: r => r.name },
                    { key: 'q', header: 'SL', align: 'right', render: r => <span className="num">{r.quantity}</span> },
                    { key: 'a', header: 'Tiền', align: 'right', render: r => <span className="num">{money(r.amount)}</span> }]} />
              </Section>
              <Section title="Giờ khách vào chơi">
                <div className="stack">
                  <p className="muted">Số phiên bắt đầu theo từng giờ trong ngày (giờ Việt Nam).</p>
                  <BarChart ariaLabel="Số phiên theo giờ bắt đầu" format={n => `${n} phiên`} axisFormat={n => String(Math.round(n))}
                    bars={data.sessions_by_start_hour.map((n, h) => ({ label: `${h}h`, value: n }))} />
                </div>
              </Section>
              {(data.by_staff ?? []).length > 0 && (
                <Section title="Hiệu suất theo nhân viên" hint={`${(data.by_staff ?? []).length} người`}>
                <DataTable
                  rows={data.by_staff ?? []}
                  rowKey={r => String(r.user_id)}
                  empty={<EmptyState title="Không có dữ liệu" description="" />}
                  columns={[
                    { key: 'name', header: 'Nhân sự', render: r => <><strong>{r.display_name}</strong>{r.role === 'owner' && <span className="muted"> · Chủ quán</span>}</> },
                    { key: 'opened', header: 'Mở bàn', align: 'right', render: r => <span className="num">{r.sessions_opened}</span> },
                    { key: 'closed', header: 'Chốt đơn', align: 'right', render: r => <span className="num">{r.sessions_closed}</span> },
                    { key: 'voided', header: 'Huỷ', align: 'right', render: r => <span className="num">{r.sessions_voided}</span> },
                    { key: 'cash', header: 'Tiền mặt', align: 'right', render: r => <span className="num">{money(r.collected_cash)}</span> },
                    { key: 'transfer', header: 'Chuyển khoản', align: 'right', render: r => <span className="num">{money(r.collected_transfer)}</span> },
                    { key: 'rev', header: 'Doanh thu chốt', align: 'right', render: r => <strong className="num">{money(r.revenue)}</strong> },
                  ]}
                />
                </Section>
              )}
            </div>
            <p className="muted">Doanh thu là tổng hoá đơn sau voucher ({money(data.totals.voucher_discount)} đã giảm), trước khi trừ tiền cọc đặt bàn ({money(data.totals.deposit_applied)}). Tiền thu tại quầy đã trừ cọc.</p>
          </>
        )}
    </>
  );
}
