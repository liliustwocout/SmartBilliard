import type { AuthUser, StaffPermission, StaffPosition, WageType } from './api';

export const POSITION_LABEL: Record<StaffPosition, string> = {
  attendant: 'Phục vụ',
  cashier: 'Thu ngân',
  shift_manager: 'Quản lý ca',
  custom: 'Tuỳ chỉnh',
};

export const POSITION_DESC: Record<Exclude<StaffPosition, 'custom'>, string> = {
  attendant: 'Mở bàn, gọi đồ uống/dịch vụ, nhận đặt bàn và xử lý trận QR. Không thu tiền hay xem doanh thu.',
  cashier: 'Đủ thao tác quầy hằng ngày: mở bàn, gọi món, thu tiền, giao ca két, tạo khách và xem doanh thu hôm nay.',
  shift_manager: 'Mọi quyền Thu ngân, thêm quyền huỷ phiên mở nhầm (bắn cảnh báo Telegram) và xem báo cáo nhiều ngày.',
};

export const WAGE_TYPE_LABEL: Record<WageType, string> = {
  per_shift: 'Theo ca cố định',
  monthly: 'Lương cứng tháng',
  hourly: 'Theo giờ (part-time)',
};

export const WAGE_UNIT_LABEL: Record<WageType, string> = {
  per_shift: '/ca',
  monthly: '/tháng',
  hourly: '/giờ',
};

export interface PermissionMeta {
  key: StaffPermission;
  label: string;
  hint: string;
  sensitive?: boolean;
}

export const PERMISSION_ITEMS: PermissionMeta[] = [
  { key: 'operate_tables', label: 'Mở bàn & gọi món', hint: 'Mở bàn mới, thêm/bỏ đồ uống và gắn khách vào bàn.' },
  { key: 'manage_bookings', label: 'Xử lý đặt bàn', hint: 'Xem lịch đặt, nhận bàn, đánh dấu không đến hoặc huỷ lịch.' },
  { key: 'manage_matches', label: 'Phân xử thi đấu QR', hint: 'Xem danh sách trận và chốt/huỷ trận bị báo sai tỷ số.' },
  { key: 'checkout', label: 'Thu tiền & giao ca két', hint: 'Chốt hoá đơn, in hoá đơn và mở/chốt két thu ngân.' },
  { key: 'manage_customers', label: 'Tạo khách tại quầy', hint: 'Tra cứu và tạo tài khoản khách mới.' },
  { key: 'view_today_revenue', label: 'Xem doanh thu hôm nay', hint: 'Xem thẻ doanh thu hôm nay và lịch sử phiên trong ngày.' },
  { key: 'void_session', label: 'Huỷ phiên mở nhầm', hint: 'Bắt buộc nhập lý do, ghi nhật ký và bắn cảnh báo Telegram về chủ quán.', sensitive: true },
  { key: 'view_reports', label: 'Xem báo cáo & lịch sử nhiều ngày', hint: 'Xem biểu đồ doanh thu nhiều ngày (không xuất file CSV).' },
  { key: 'backdate_session', label: 'Lùi giờ bắt đầu phiên', hint: 'Sửa giờ mở bàn về quá khứ gần, ghi nhật ký và bắn cảnh báo Telegram.', sensitive: true },
  { key: 'manage_menu', label: 'Chỉnh sửa menu dịch vụ', hint: 'Thêm món mới, sửa giá hoặc ngừng bán món.' },
];

export const POSITION_PRESETS: Record<Exclude<StaffPosition, 'custom'>, Record<StaffPermission, boolean>> = {
  attendant: {
    operate_tables: true,
    manage_bookings: true,
    manage_matches: true,
    checkout: false,
    manage_customers: false,
    view_today_revenue: false,
    void_session: false,
    view_reports: false,
    backdate_session: false,
    manage_menu: false,
  },
  cashier: {
    operate_tables: true,
    manage_bookings: true,
    manage_matches: true,
    checkout: true,
    manage_customers: true,
    view_today_revenue: true,
    void_session: false,
    view_reports: false,
    backdate_session: false,
    manage_menu: false,
  },
  shift_manager: {
    operate_tables: true,
    manage_bookings: true,
    manage_matches: true,
    checkout: true,
    manage_customers: true,
    view_today_revenue: true,
    void_session: true,
    view_reports: true,
    backdate_session: false,
    manage_menu: false,
  },
};

export function hasPermission(user: AuthUser | null | undefined, perm: StaffPermission): boolean {
  if (!user) return false;
  if (user.role === 'owner') return true;
  if (user.role !== 'staff') return false;
  if (Array.isArray(user.permissions)) {
    return user.permissions.includes(perm);
  }
  return POSITION_PRESETS.cashier[perm];
}

export function formatMinutes(totalMinutes: number | null | undefined): string {
  if (totalMinutes === null || totalMinutes === undefined) return '—';
  const m = Math.max(0, Math.round(totalMinutes));
  const h = Math.floor(m / 60);
  const rem = m % 60;
  if (h === 0) return `${rem} phút`;
  if (rem === 0) return `${h} giờ`;
  return `${h}g ${rem}p`;
}

export function minuteToHm(minute: number): string {
  const wrapped = ((minute % 1440) + 1440) % 1440;
  const hh = String(Math.floor(wrapped / 60)).padStart(2, '0');
  const mm = String(wrapped % 60).padStart(2, '0');
  return `${hh}:${mm}`;
}

export function formatShiftRange(startMinute: number, endMinute: number): string {
  const start = minuteToHm(startMinute);
  const end = minuteToHm(endMinute);
  return endMinute > 1440 ? `${start} – ${end} (+1)` : `${start} – ${end}`;
}

export function parseHmToMinute(hm: string, overnight = false): number | null {
  const match = /^(\d{2}):(\d{2})$/.exec(hm.trim());
  if (!match) return null;
  const h = Number(match[1]);
  const m = Number(match[2]);
  if (h < 0 || h > 23 || m < 0 || m > 59) return null;
  return h * 60 + m + (overnight ? 1440 : 0);
}

export function mondayOfWeek(isoDate: string): string {
  const base = new Date(`${isoDate}T00:00:00+07:00`);
  const day = base.getUTCDay(); // with +07:00, getDay in UTC+7:
  // Use simple UTC offset shift +7h
  const shifted = new Date(base.getTime() + 7 * 3600 * 1000);
  const dow = shifted.getUTCDay(); // 0=Sun..6=Sat
  const diff = dow === 0 ? -6 : 1 - dow;
  shifted.setUTCDate(shifted.getUTCDate() + diff);
  const y = shifted.getUTCFullYear();
  const mo = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const da = String(shifted.getUTCDate()).padStart(2, '0');
  void day;
  return `${y}-${mo}-${da}`;
}
