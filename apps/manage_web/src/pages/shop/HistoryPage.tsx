import { useState } from 'react';
import { api } from '../../api';
import type { Page, SessionView, StaffRow } from '../../api';
import { useAuth } from '../../auth';
import { dateTime, duration, money } from '../../format';
import { hasPermission } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, EmptyState, ErrorState, Field, SelectField, Skeleton } from '../../ui/components';
import { InvoiceDialog } from '../../ui/InvoiceDialog';

const PAGE = 25;
type StatusFilter = '' | 'ACTIVE' | 'PAID' | 'VOID';

/** "22:17 14/12" ngắn gọn cho dòng thu gọn. */
function shortTime(iso: string | null): string {
  if (!iso) return '—';
  const full = dateTime(iso);
  return full.replace(/\/\d{2,4}$/, '');
}

function operator(s: SessionView): string {
  const opener = s.opened_by_name;
  const closer = s.closed_by_name;
  if (!opener && !closer) return '—';
  if (!closer || closer === opener) return opener ?? closer ?? '—';
  return `${opener} → ${closer}`;
}

function StatusBadge({ status }: { status: SessionView['status'] }) {
  if (status === 'PAID') return <Badge tone="ok">Đã thanh toán</Badge>;
  if (status === 'ACTIVE') return <Badge tone="warn">Đang chơi</Badge>;
  return <Badge tone="danger">Đã huỷ</Badge>;
}

export function HistoryPage() {
  const { state } = useAuth();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isOwner = user?.role === 'owner';
  const canFull = isOwner || hasPermission(user, 'view_reports');
  const [status, setStatus] = useState<StatusFilter>('');
  const [staffId, setStaffId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [page, setPage] = useState(0);
  const [invoiceFor, setInvoiceFor] = useState<string | null>(null);
  const staffList = useLoad(
    async () => (isOwner && venueId ? api<StaffRow[]>(`/venues/${venueId}/staff`).catch(() => []) : []),
    [venueId, isOwner],
  );

  const query = new URLSearchParams({ limit: String(PAGE), offset: String(page * PAGE) });
  if (status) query.set('status', status);
  if (canFull && from) query.set('date_from', from);
  if (canFull && to) query.set('date_to', to);
  if (canFull && staffId) query.set('staff_id', staffId);
  const { data, error, reload } = useLoad(
    () => api<Page<SessionView>>(`/venues/${venueId}/sessions?${query.toString()}`), [venueId, status, staffId, from, to, page]);
  const showStaff = isOwner && (staffList.data?.length ?? 0) > 0;
  const extraFilters = [from, to, staffId].filter(Boolean).length;
  const canInvoice = hasPermission(user, 'checkout');
  const pages = data ? Math.max(1, Math.ceil(data.total / PAGE)) : 1;

  return (
    <>
      <div className="page-head"><h1>Lịch sử phiên</h1></div>
      <div className="hist-filters">
        <SelectField label="Trạng thái" value={status} onChange={e => { setStatus(e.target.value as StatusFilter); setPage(0); }}>
          <option value="">Tất cả</option><option value="PAID">Đã thanh toán</option><option value="ACTIVE">Đang chơi</option><option value="VOID">Đã huỷ</option>
        </SelectField>
        {(canFull || showStaff) && (
          <details className="hist-more">
            <summary>Lọc thêm{extraFilters > 0 ? ` (${extraFilters})` : ''}</summary>
            <div className="hist-more-body">
              {canFull && <>
                <Field label="Từ ngày" type="date" value={from} onChange={e => { setFrom(e.target.value); setPage(0); }} />
                <Field label="Đến ngày" type="date" value={to} onChange={e => { setTo(e.target.value); setPage(0); }} />
              </>}
              {showStaff && (
                <SelectField label="Nhân viên" value={staffId} onChange={e => { setStaffId(e.target.value); setPage(0); }}>
                  <option value="">Tất cả nhân sự</option>
                  {user && <option value={String(user.id)}>{user.display_name} (Chủ quán)</option>}
                  {(staffList.data ?? []).map(s => <option key={s.id} value={String(s.id)}>{s.display_name}</option>)}
                </SelectField>
              )}
            </div>
          </details>
        )}
      </div>
      {!canFull && <p className="muted">Nhân viên chỉ xem được các phiên của hôm nay.</p>}
      {error ? <Card><ErrorState message={error} onRetry={reload} /></Card>
        : !data ? <Skeleton height={220} />
        : (
          data.items.length === 0 ? <Card><EmptyState title="Chưa có phiên nào" description={canFull ? 'Không có phiên khớp bộ lọc.' : 'Hôm nay chưa có phiên chơi nào.'} /></Card> : (
            <ul className="hist-list">
              {data.items.map(s => (
                <li key={s.id}>
                  <details className="hist-row" data-status={s.status}>
                    <summary>
                      <span className="hist-main">
                        <strong>{s.table_name ?? '—'}</strong>
                        <small className="muted num">{shortTime(s.started_at)} · {duration(s.elapsed_seconds)}</small>
                      </span>
                      <span className="hist-side">
                        <strong className="num">{s.status === 'VOID' ? '—' : money(s.amount_vnd)}</strong>
                        <StatusBadge status={s.status} />
                      </span>
                    </summary>
                    <dl className="hist-detail">
                      <div><dt>Bắt đầu</dt><dd className="num">{dateTime(s.started_at)}</dd></div>
                      <div><dt>Kết thúc</dt><dd className="num">{dateTime(s.ended_at)}</dd></div>
                      <div><dt>Thời gian</dt><dd className="num">{duration(s.elapsed_seconds)}</dd></div>
                      <div><dt>Mở / Thu ngân</dt><dd>{operator(s)}</dd></div>
                      {s.void_reason && <div><dt>Lý do huỷ</dt><dd>{s.void_reason}</dd></div>}
                    </dl>
                    {s.status === 'PAID' && canInvoice && <Button size="sm" onClick={() => setInvoiceFor(s.id)}>Xem hoá đơn</Button>}
                  </details>
                </li>
              ))}
            </ul>
          )
        )}
      {data && data.total > PAGE && (
        <div className="row" style={{ justifyContent: 'space-between' }}>
          <span className="muted">Trang {page + 1}/{pages} · {data.total} phiên</span>
          <div className="row">
            <Button size="sm" disabled={page === 0} onClick={() => setPage(page - 1)}>Trước</Button>
            <Button size="sm" disabled={page + 1 >= pages} onClick={() => setPage(page + 1)}>Sau</Button>
          </div>
        </div>
      )}
      <InvoiceDialog venueId={venueId} sessionId={invoiceFor} onClose={() => setInvoiceFor(null)} />
    </>
  );
}
