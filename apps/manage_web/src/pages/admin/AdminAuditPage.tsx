import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { AuditRow, Page, VenueSummary } from '../../api';
import { dateTime, todayVN } from '../../format';
import { useLoad } from '../../useLoad';
import { Button, DataTable, EmptyState, ErrorState, Field, Skeleton } from '../../ui/components';
import { Combobox } from '../../ui/Combobox';

export const ACTION_LABEL: Record<string, string> = {
  login_ok: 'Đăng nhập', login_failed: 'Đăng nhập sai', login_blocked_locked: 'Đăng nhập bị chặn (đang khoá)',
  login_blocked_disabled: 'Đăng nhập bị chặn (tài khoản khoá)', account_locked: 'Khoá tạm do nhập sai nhiều lần',
  logout: 'Đăng xuất', password_changed: 'Đổi mật khẩu', admin_created: 'Tạo admin', venue_created: 'Tạo quán',
  venue_updated: 'Cập nhật quán', owner_password_reset: 'Đặt lại mật khẩu chủ quán', user_status_changed: 'Đổi trạng thái tài khoản',
  staff_created: 'Tạo nhân viên', staff_updated: 'Cập nhật nhân viên', staff_permissions_updated: 'Đổi phân quyền nhân viên',
  staff_password_reset: 'Đặt lại mật khẩu nhân viên', staff_unlocked: 'Mở khoá đăng nhập nhân viên',
  staff_sessions_revoked: 'Đăng xuất thiết bị nhân viên', staff_settings_updated: 'Đổi cài đặt chấm công/giao ca',
  shift_template_created: 'Thêm khung ca', shift_template_updated: 'Sửa khung ca',
  shift_scheduled: 'Phân ca làm việc', shift_week_copied: 'Chép lịch phân ca tuần', shift_schedule_deleted: 'Xoá lịch phân ca',
  attendance_clock_in: 'Chấm công vào ca', attendance_clock_out: 'Chấm công tan ca',
  attendance_manual_created: 'Bổ sung chấm công', attendance_adjusted: 'Chỉnh sửa chấm công', timesheet_exported: 'Xuất CSV bảng công',
  payroll_settings_updated: 'Đổi vùng lương/ngày lễ', payroll_terms_updated: 'Đổi thông tin tính lương', payroll_entry_updated: 'Duyệt tăng ca/ngày nghỉ',
  payroll_adjusted: 'Thêm/xoá khoản lương', payroll_finalized: 'Chốt lương', payroll_reopened: 'Mở lại kỳ lương', payroll_paid: 'Đánh dấu đã trả lương',
  payroll_exported: 'Xuất bảng lương',
  tax_entry_changed: 'Thêm/xoá số liệu thuế', tax_profile_updated: 'Đổi hồ sơ thuế', tax_exported: 'Xuất số liệu thuế',
  shift_handover_opened: 'Mở két giao ca', shift_handover_closed: 'Chốt két giao ca', shift_handover_reviewed: 'Duyệt biên bản giao ca',
  customer_created: 'Quầy tạo khách', customer_registered: 'Khách tự đăng ký', customer_status_changed: 'Khoá/mở khoá khách',
  customer_password_reset: 'Đặt lại mật khẩu khách', table_created: 'Thêm bàn', table_updated: 'Sửa bàn',
  product_created: 'Thêm món', product_updated: 'Sửa món', session_opened: 'Mở bàn', session_paid: 'Thanh toán phiên',
  session_voided: 'Huỷ phiên', session_start_changed: 'Chỉnh giờ bắt đầu', session_customer_set: 'Gắn khách vào phiên',
  item_added: 'Thêm món vào phiên', item_removed: 'Bỏ món khỏi phiên', booking_created: 'Khách đặt bàn',
  booking_cancelled: 'Khách huỷ lịch đặt', booking_cancelled_by_staff: 'Quầy huỷ lịch đặt', booking_checked_in: 'Nhận bàn từ lịch đặt',
  booking_no_show: 'Khách không đến', booking_settings_changed: 'Đổi luật đặt bàn/cọc', deposit_paid_mock: 'Trả cọc (mô phỏng)',
  checkin: 'Khách check-in', checkin_rejected: 'Check-in bị từ chối', game_settings_changed: 'Đổi cấu hình gamification',
  networks_changed: 'Đổi mạng wifi check-in', wheel_changed: 'Đổi vòng quay', wheel_spin: 'Khách quay thưởng', report_exported: 'Xuất báo cáo',
  opening_hours_updated: 'Đổi giờ mở cửa', table_qr_rotated: 'Đổi mã QR bàn', edge_agent_created: 'Thêm máy highlight', guest_joined: 'Khách vào chơi thử',
  match_disputed: 'Trận bị báo sai tỷ số', match_resolved_completed: 'Quầy chốt kết quả trận', match_resolved_cancelled: 'Quầy huỷ trận',
};

const ACTIONS = Object.entries(ACTION_LABEL).sort((a, b) => a[1].localeCompare(b[1], 'vi'));

interface Filters { action: string; venueId: string; q: string; from: string; to: string }
const EMPTY: Filters = { action: '', venueId: '', q: '', from: '', to: '' };

/** Nhật ký toàn hệ thống cho quản trị; có `venueId` thì là nhật ký của riêng quán đó (chủ quán). */
export function AdminAuditPage({ venueId }: { venueId?: number }) {
  const ownVenue = venueId !== undefined;
  const [filters, setFilters] = useState<Filters>(EMPTY);
  const [debouncedQ, setDebouncedQ] = useState('');
  const venues = useLoad(async () => ownVenue ? null : api<Page<VenueSummary>>('/admin/venues?limit=200'), []);
  useEffect(() => {
    const timer = setTimeout(() => setDebouncedQ(filters.q.trim()), 300);
    return () => clearTimeout(timer);
  }, [filters.q]);

  const params = new URLSearchParams({ limit: '200' });
  if (filters.action) params.set('action', filters.action);
  if (filters.venueId) params.set('venue_id', filters.venueId);
  if (debouncedQ) params.set('q', debouncedQ);
  if (filters.from) params.set('date_from', filters.from);
  if (filters.to) params.set('date_to', filters.to);
  const { data, error, loading, reload } = useLoad(() => api<AuditRow[]>(`${ownVenue ? `/venues/${venueId}` : '/admin'}/audit?${params.toString()}`), [params.toString()]);

  const active = filters.action !== '' || filters.venueId !== '' || filters.q !== '' || filters.from !== '' || filters.to !== '';
  const set = (patch: Partial<Filters>) => setFilters(current => ({ ...current, ...patch }));
  const today = todayVN();

  return (
    <>
      <div className="page-head">
        <h1>Nhật ký hoạt động</h1>
        <Button onClick={reload} loading={loading && data !== null}>Tải lại</Button>
      </div>

      <form className="filter-bar" role="search" aria-label="Bộ lọc nhật ký" onSubmit={e => e.preventDefault()}>
        <Combobox label="Hành động" value={filters.action} onChange={action => set({ action })} emptyLabel="Tất cả hành động"
          options={ACTIONS.map(([value, label]) => ({ value, label }))} />
        {!ownVenue && <Combobox label="Quán" value={filters.venueId} onChange={venueId => set({ venueId })} emptyLabel="Tất cả quán"
          options={(venues.data?.items ?? []).map(v => ({ value: String(v.id), label: v.name, hint: v.slug }))} />}
        <Field label="Tìm theo đối tượng hoặc người làm" placeholder={ownVenue ? 'Ví dụ: Bàn 1, 0901234567' : 'Ví dụ: bi-a-dai-nam, admin'} value={filters.q} onChange={e => set({ q: e.target.value })} />
        <Field label="Từ ngày" type="date" max={filters.to || today} value={filters.from} onChange={e => set({ from: e.target.value })} />
        <Field label="Đến ngày" type="date" min={filters.from || undefined} max={today} value={filters.to} onChange={e => set({ to: e.target.value })} />
        <Button variant="ghost" disabled={!active} onClick={() => setFilters(EMPTY)}>Xoá bộ lọc</Button>
      </form>

      {error && !data ? <ErrorState message={error} onRetry={reload} />
        : !data ? <Skeleton height={240} />
        : (
          <>
            <p className="muted" role="status">{active ? `${data.length} kết quả khớp bộ lọc` : `${data.length} hoạt động gần nhất`}{data.length >= 200 ? ' (hiện tối đa 200, hãy thu hẹp bộ lọc)' : ''}</p>
            <DataTable rows={data} rowKey={r => String(r.id)}
              empty={active
                ? <EmptyState title="Không có hoạt động khớp" description="Thử bỏ bớt điều kiện hoặc mở rộng khoảng ngày." action={<Button onClick={() => setFilters(EMPTY)}>Xoá bộ lọc</Button>} />
                : <EmptyState title="Chưa có hoạt động" description={ownVenue ? 'Mở bàn, thu tiền, đặt lịch và thay đổi cài đặt của quán sẽ được ghi tại đây.' : 'Đăng nhập, tạo quán và đổi trạng thái tài khoản sẽ được ghi tại đây.'} />}
              columns={[
                { key: 'at', header: 'Thời gian', render: r => dateTime(r.at) },
                { key: 'action', header: 'Hành động', render: r => ACTION_LABEL[r.action] ?? r.action },
                ...(ownVenue ? [] : [{ key: 'venue', header: 'Quán', render: (r: AuditRow) => r.venue_name ?? '—' }]),
                { key: 'target', header: 'Đối tượng', render: r => r.target ?? '—' },
                { key: 'actor', header: 'Người thực hiện', render: r => r.actor_login ?? '—' },
              ]} />
          </>
        )}
    </>
  );
}
