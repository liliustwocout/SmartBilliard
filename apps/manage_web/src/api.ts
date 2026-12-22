import type { TaxGroup } from './tax';

export interface Health { status: string; app: string; time: string }

export type Role = 'platform_admin' | 'owner' | 'staff' | 'customer';
export type StaffPosition = 'attendant' | 'cashier' | 'shift_manager' | 'custom';
export type WageType = 'per_shift' | 'monthly' | 'hourly';
export type AttendanceMode = 'any' | 'wifi';
export type StaffPermission =
  | 'operate_tables'
  | 'manage_bookings'
  | 'manage_matches'
  | 'checkout'
  | 'manage_customers'
  | 'view_today_revenue'
  | 'void_session'
  | 'view_reports'
  | 'backdate_session'
  | 'manage_menu';

export interface AuthUser {
  id: number; role: Role; login: string; display_name: string; must_change_password: boolean;
  is_guest?: boolean; is_trial?: boolean;
  permissions?: StaffPermission[];
  position?: StaffPosition | null;
  venue: ({ id: number; name: string; slug: string } & Partial<VenuePlanInfo>) | null; csrf_token: string;
}
export type PlanCode = 'BASIC' | 'STANDARD' | 'PREMIUM';
export interface VenuePlanInfo { plan: PlanCode; plan_expires_at: string | null; effective_plan: PlanCode; features: string[] }
export interface PublicGuest { enabled: boolean; venue_name: string | null }

export class ApiError extends Error {
  constructor(message: string, public status: number, public code?: string, public issues?: unknown) { super(message); }
}

let csrfToken = '';
export const setCsrfToken = (token: string) => { csrfToken = token; };

/** Lỗi kiểm dữ liệu (422) trả danh sách; lấy câu tiếng Việt do máy chủ viết, còn câu tiếng Anh mặc định thì thay bằng lời chung. */
function errorMessage(detail: unknown, status: number): string {
  if (typeof detail === 'string') return detail;
  if (!Array.isArray(detail)) return `Yêu cầu thất bại (${status})`;
  const own = detail.map(item => String((item as { msg?: unknown } | null)?.msg ?? '')).find(msg => msg.startsWith('Value error, '));
  return own?.slice('Value error, '.length) ?? 'Thông tin nhập chưa hợp lệ. Kiểm tra lại các ô rồi thử lại.';
}

export async function api<T>(path: string, options: { method?: string; body?: unknown; timeoutMs?: number } = {}): Promise<T> {
  const method = options.method ?? (options.body === undefined ? 'GET' : 'POST');
  const headers: Record<string, string> = {};
  if (options.body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && csrfToken) headers['X-CSRF-Token'] = csrfToken;
  const response = await fetch(`/api${path}`, {
    method, headers, credentials: 'same-origin',
    body: options.body === undefined ? undefined : JSON.stringify(options.body),
    signal: AbortSignal.timeout(options.timeoutMs ?? 8000),
  });
  if (!response.ok) {
    const error = await response.json().catch(() => ({}));
    throw new ApiError(errorMessage(error.detail, response.status), response.status,
      typeof error.code === 'string' ? error.code : undefined, Array.isArray(error.issues) ? error.issues : undefined);
  }
  return response.json() as Promise<T>;
}

export async function fetchHealth(timeoutMs = 5000): Promise<Health> {
  const body = await api<Health>('/health', { timeoutMs });
  if (body.app !== 'manage') throw new Error('Đang kết nối nhầm máy chủ (không phải phòng quản lý)');
  return body;
}

export interface VenueSummary extends Partial<VenuePlanInfo> {
  id: number; name: string; slug: string; status: 'ACTIVE' | 'SUSPENDED'; created_at: string;
  counts: { owners: number; staff: number; customers: number };
  owner: { id: number; login: string; display_name: string; status: string; must_change_password: boolean } | null;
}
export interface Page<T> { total: number; items: T[] }
export interface CustomerRow { id: number; login: string; display_name: string; status: 'ACTIVE' | 'DISABLED'; created_at: string }
export interface AuditRow {
  id: number; at: string; actor_user_id: number | null; actor_login: string | null; venue_id: number | null; venue_name?: string | null; action: string; target: string | null; detail: Record<string, unknown>;
}
export interface Overview { venues: { active: number; suspended: number }; users: { owner: number; staff: number; customer: number } }
export interface AnalyticsVenueBrief { id: number; name: string; plan: PlanCode; plan_expires_at: string | null }
export interface AdminAnalytics {
  days: number; today: string;
  venues_by_plan: Record<PlanCode, number>; suspended: number; mrr: number;
  expiring_soon: AnalyticsVenueBrief[]; expired: AnalyticsVenueBrief[];
  inactive: Array<{ id: number; name: string; last_activity: string | null }>;
  series: Array<{ date: string; new_venues: number; sessions: number; new_customers: number }>;
  venues: Array<AnalyticsVenueBrief & { slug: string; status: 'ACTIVE' | 'SUSPENDED'; effective_plan: PlanCode; last_activity: string | null; sessions_30d: number }>;
}
export interface CreatedVenue { venue: VenueSummary; owner_temp_password: string }

export type TableType = 'pool' | 'carom' | 'snooker' | 'other';
export interface SessionView {
  id: string; table_id: number; table_name: string | null; status: 'ACTIVE' | 'PAID' | 'VOID';
  started_at: string; ended_at: string | null; rate_snapshot: number; customer_id: number | null; void_reason: string | null;
  opened_by_id?: number; closed_by_id?: number | null; opened_by_name?: string | null; closed_by_name?: string | null;
  elapsed_seconds: number; billable_minutes: number; amount_vnd: number;
  table_amount: number; items_amount: number; items?: ItemLine[]; deposit_applied: number; amount_due: number; voucher_discount: number; available_vouchers?: QuoteVoucher[];
  /** Tiền khách trả trước tại quầy; collect_now = còn phải thu thêm, change_due = trả lại khách. */
  prepaid?: number; collect_now?: number; change_due?: number;
  /** Chỉ có ở GET /tables: tiền cọc lịch đặt khách đã trả. */
  deposit_paid?: number;
}
export interface ItemLine { id: number; product_id: number; name: string; unit_price: number; quantity: number; amount: number }
export interface TableRow {
  id: number; name: string; table_type: TableType; hourly_rate: number; status: 'ACTIVE' | 'INACTIVE'; session: SessionView | null;
}
export interface TablesResponse { server_time: string; tables: TableRow[] }
export interface Revenue { date: string; total_vnd: number; session_count: number; by_table: Array<{ table_id: number; table_name: string | null; sessions: number; amount_vnd: number }> }
export type PaymentMethod = 'cash' | 'transfer';

export interface StaffRow {
  id: number;
  login: string;
  display_name: string;
  status: 'ACTIVE' | 'DISABLED';
  must_change_password: boolean;
  created_at: string;
  position?: StaffPosition;
  phone?: string | null;
  wage_type?: WageType;
  wage_rate?: number;
  hired_date?: string | null;
  note?: string | null;
  permissions?: Record<StaffPermission, boolean>;
  is_locked_login?: boolean;
  locked_until?: string | null;
  active_sessions_count?: number;
  last_seen_at?: string | null;
  on_shift?: boolean;
  current_clock_in_at?: string | null;
}

export interface StaffSettings {
  attendance_mode: AttendanceMode;
  late_grace_minutes: number;
  early_leave_grace_minutes: number;
  require_clock_in_to_operate: boolean;
  handover_variance_alert_vnd: number;
  wifi_configured: boolean;
}

export interface ShiftTemplateRow {
  id: number;
  name: string;
  start_minute: number;
  end_minute: number;
  status: 'ACTIVE' | 'INACTIVE';
  created_at: string;
}

export interface ShiftScheduleRow {
  id: number;
  user_id: number;
  staff_name: string;
  shift_template_id: number | null;
  shift_name: string;
  work_date: string;
  start_minute: number;
  end_minute: number;
  note: string | null;
  attendance_id: string | null;
  attendance_status: 'OPEN' | 'CLOSED' | 'ADJUSTED' | null;
}

export interface ShiftSchedulesResponse {
  from: string;
  to: string;
  items: ShiftScheduleRow[];
}

export interface AttendanceRow {
  id: string;
  user_id: number;
  staff_name: string;
  schedule_id: number | null;
  shift_name: string | null;
  scheduled_start_minute: number | null;
  scheduled_end_minute: number | null;
  work_date: string;
  clock_in_at: string;
  clock_out_at: string | null;
  status: 'OPEN' | 'CLOSED' | 'ADJUSTED';
  clock_in_method: 'web' | 'wifi' | 'owner_manual';
  late_minutes: number;
  early_leave_minutes: number;
  worked_minutes: number | null;
  elapsed_seconds: number;
  wage_type: WageType;
  wage_rate: number;
  estimated_pay_vnd: number;
  note: string | null;
  adjusted_by_name: string | null;
  adjust_reason: string | null;
}

export interface AttendanceListResponse {
  from: string;
  to: string;
  open_now: AttendanceRow[];
  items: AttendanceRow[];
}

export interface MyAttendanceStatus {
  is_staff: boolean;
  attendance_mode: AttendanceMode;
  require_clock_in_to_operate: boolean;
  wifi_configured: boolean;
  on_venue_wifi: boolean;
  active_log: AttendanceRow | null;
  today_schedules: ShiftScheduleRow[];
  upcoming_schedules: ShiftScheduleRow[];
  month_summary: {
    month: string;
    shifts_count: number;
    worked_minutes: number;
    late_count: number;
    late_minutes: number;
    wage_type: WageType;
    wage_rate: number;
    estimated_pay_vnd: number;
  } | null;
}

export interface TimesheetRow {
  user_id: number;
  display_name: string;
  login: string;
  status: 'ACTIVE' | 'DISABLED';
  position: StaffPosition;
  wage_type: WageType;
  wage_rate: number;
  shifts_count: number;
  open_shifts_count: number;
  worked_minutes: number;
  late_count: number;
  late_minutes: number;
  early_leave_count: number;
  early_leave_minutes: number;
  shift_pay_vnd: number;
  monthly_salary_vnd: number;
  total_estimated_vnd: number;
}

export interface TimesheetReport {
  from: string;
  to: string;
  totals: {
    staff_count: number;
    shifts_count: number;
    worked_minutes: number;
    late_count: number;
    total_estimated_vnd: number;
  };
  items: TimesheetRow[];
}

export interface HandoverCashierBreakdown {
  user_id: number;
  display_name: string;
  cash: number;
  transfer: number;
  payments: number;
}

export interface HandoverRow {
  id: string;
  status: 'OPEN' | 'SUBMITTED' | 'APPROVED' | 'FLAGGED';
  opened_by: number;
  opened_by_name: string;
  closed_by: number | null;
  closed_by_name: string | null;
  received_by: number | null;
  received_by_name: string | null;
  opened_at: string;
  closed_at: string | null;
  opening_cash_vnd: number;
  expected_cash_vnd: number;
  expected_transfer_vnd: number;
  expected_drawer_cash_vnd: number;
  sessions_paid_count: number;
  sessions_voided_count: number;
  actual_cash_vnd: number | null;
  variance_vnd: number | null;
  handover_note: string | null;
  reviewed_by_name: string | null;
  reviewed_at: string | null;
  review_note: string | null;
  by_cashier?: HandoverCashierBreakdown[];
}

export interface HandoverCurrent {
  open: HandoverRow | null;
  suggested_opening_cash_vnd: number;
  operators: Array<{ id: number; display_name: string; role: Role }>;
}
export interface ProductRow { id: number; name: string; price: number; status: 'ACTIVE' | 'INACTIVE'; tax_group?: TaxGroup | null }
export interface Invoice {
  venue_name: string; invoice_no: string; table_name: string; started_at: string; ended_at: string; billable_minutes: number; rate: number;
  table_amount: number; items: ItemLine[]; items_amount: number; total: number; voucher_discount: number; deposit_applied: number; amount_due: number; payment_method: PaymentMethod | null;
  cashier: string | null; customer: string | null; prepaid?: number;
}

export type BookingStatus = 'PENDING' | 'CONFIRMED' | 'CHECKED_IN' | 'CANCELLED' | 'EXPIRED' | 'NO_SHOW';
export type DepositStatus = 'PENDING' | 'PAID' | 'APPLIED' | 'REFUNDED' | 'FORFEITED' | 'CANCELLED';
export interface DepositView { amount: number; status: DepositStatus; provider: string; is_mock: boolean; applied_amount: number; refunded_amount: number }
export interface BookingView {
  id: string; table_id: number; table_name: string | null; status: BookingStatus; start_at: string; end_at: string; expires_at: string | null;
  session_id: string | null; created_at: string; deposit: DepositView | null; customer?: { id: number; name: string; phone: string };
}
export interface BookingSettings { deposit_amount: number; hold_minutes: number; refund_before_minutes: number; noshow_grace_minutes: number; payment_is_mock: boolean }
export interface OpeningDay { weekday: number; closed: boolean; open_minute: number; close_minute: number }
export interface OpeningHours { days: OpeningDay[]; is_default: boolean; outside_bookings?: number }
export interface Availability {
  server_time: string; settings: BookingSettings; durations: number[];
  open_windows?: Array<{ start_at: string; end_at: string }>;
  closed_today?: boolean;
  next_open_date?: string | null;
  hours_text?: string;
  tables: Array<{ id: number; name: string; table_type: TableType; hourly_rate: number; playing_now: boolean; busy: Array<{ start_at: string; end_at: string }> }>;
}
export interface MySession { id: string; table_name: string | null; started_at: string; ended_at: string | null; billable_minutes: number | null; total: number | null; deposit_applied: number }
export interface PublicVenue { name: string; slug: string }

export type PrizeKind = 'points' | 'discount_vnd' | 'free_minutes' | 'gift' | 'nothing';
export interface WheelPrizePublic { id: number; name: string; kind: PrizeKind; value: number }
export interface VoucherView { id: number; code: string; label: string; kind: 'discount_vnd' | 'free_minutes'; value: number; expires_at: string }
export interface GameState {
  points: number; level: { name: string; next_at: number | null }; streak: number; best_streak: number; checked_in_today: boolean;
  checkin_mode: CheckinMode; checkin_points: number; needs_code: boolean; calendar: Array<{ day: string; checked: boolean }>;
  next_milestone: { days: number; bonus: number } | null; tickets: Array<{ id: number; day: string; expires_at: string }>;
  wheel: { enabled: boolean; prizes: WheelPrizePublic[]; daily_guarantee: boolean }; vouchers: VoucherView[];
  ledger: Array<{ delta: number; reason: string; at: string }>;
}
export interface SpinResultView {
  duplicate: boolean; prize: { id: number | null; name: string; kind: PrizeKind; value: number }; prize_index: number | null;
  voucher: { code: string; label: string; expires_at: string } | null; points: number;
}
export interface CheckinResult { already_checked_in: boolean; points_added: number; streak_bonus?: number; streak: number; ticket_id: number | null; points?: number }
export type CheckinMode = 'off' | 'wifi' | 'code' | 'wifi_or_code' | 'wifi_and_code';
export interface GameSettingsData {
  checkin_mode: CheckinMode; checkin_points: number; streak_milestones: Array<{ days: number; bonus: number }>; wheel_enabled: boolean;
  min_daily_prizes: number; max_daily_prizes: number; expected_daily_checkins: number; spin_expiry_days: number; code_rotation_seconds: number;
}
export interface OwnerPrize { id: number; name: string; kind: PrizeKind; value: number; percent: number; weight_bp: number; stock: number | null; voucher_valid_days: number }
export interface GuestWheel { enabled: boolean; venue_name: string | null; wheel_enabled: boolean; prizes: OwnerPrize[]; total_bp: number }
export interface GameStats {
  day: string; checkins_today: number;
  plan: { expected: number; min_prizes: number; max_prizes: number; spins: number; prizes_given: number; guaranteed_total: number; guaranteed_given: number; created: boolean };
  recent: Array<{ at: string; customer: string; prize: string; kind: PrizeKind }>;
}
export interface CheckinCode { mode: CheckinMode; enabled: boolean; code: string; expires_in_seconds: number; rotation_seconds: number }
export interface QuoteVoucher { id: number; code: string; label: string; kind: 'discount_vnd' | 'free_minutes'; value: number; expires_at: string }

export interface StaffRevenueRow {
  user_id: number;
  display_name: string;
  role: Role;
  sessions_opened: number;
  sessions_closed: number;
  sessions_voided: number;
  revenue: number;
  collected_cash: number;
  collected_transfer: number;
  items_amount: number;
}

export interface RevenueReport {
  from: string; to: string; group: 'day' | 'week' | 'month';
  totals: { revenue: number; sessions: number; table_amount: number; items_amount: number; voucher_discount: number; deposit_applied: number; collected_cash: number; collected_transfer: number };
  series: Array<{ key: string; revenue: number; sessions: number }>;
  by_table: Array<{ table_id: number; table_name: string | null; sessions: number; minutes: number; revenue: number }>;
  by_staff?: StaffRevenueRow[];
  top_items: Array<{ name: string; quantity: number; amount: number }>;
  sessions_by_start_hour: number[];
}

export type HintSeverity = 'warn' | 'remind' | 'info';
export type MascotMood = 'wave' | 'happy' | 'remind' | 'guide' | 'warn' | 'plead';
export interface Hint { id: string; kind: string; severity: HintSeverity; mood: MascotMood; message: string; action: { label: string; href: string } | null }
export interface HintsResponse { server_time: string; hints: Hint[] }

export type GameType = 'pool_8' | 'pool_9' | 'pool_10' | 'carom' | 'snooker';
export type Discipline = 'pool' | 'carom' | 'snooker';
export type LeaderboardDiscipline = 'all' | Discipline;
export type MatchMode = 'ranked' | 'friendly';
export type MatchStatus = 'WAITING' | 'IN_PROGRESS' | 'PENDING_CONFIRM' | 'COMPLETED' | 'DISPUTED' | 'CANCELLED' | 'EXPIRED';
export type RatingStatus = 'applied' | 'friendly' | 'guest' | 'daily_pair_cap';

export interface EloTier {
  code: string;
  name: string;
  min_elo: number;
  next_elo: number | null;
  next_name: string | null;
}

export interface VenueMatchSettings {
  allow_friendly: boolean;
  allow_guest_qr: boolean;
  platform_guest_venue: boolean;
  effective_guest_qr: boolean;
  updated_at: string | null;
}

export interface TableQrInfo { table_id: number; table_name: string; code: string; rotated_at: string }
export interface PublicTableInfo {
  venue_id: number; venue_name: string; venue_slug: string;
  table_id: number; table_name: string; table_type: TableType;
  allow_friendly?: boolean; guest_enabled: boolean;
}
export interface MatchPlayerBox {
  id: number; name: string; is_guest: boolean; elo: number | null; elo_delta: number | null; tier?: EloTier | null;
}
export interface MatchView {
  id: string; venue_id: number; table_id: number; table_name: string | null; session_id: string | null;
  game_type: GameType; discipline?: Discipline; mode: MatchMode; race_to: number; status: MatchStatus;
  rating_status?: RatingStatus | null;
  player1: MatchPlayerBox | null; player2: MatchPlayerBox | null;
  score1: number; score2: number; winner_id: number | null;
  submitted_by: number | null; submitted_at: string | null; confirm_deadline_at: string | null;
  confirm_remaining_seconds: number; confirmed_by: number | null; confirm_method: string | null;
  dispute_reason: string | null; join_code: string; open_challenge: boolean;
  created_at: string; started_at: string | null; ended_at: string | null; expires_at: string | null;
  duplicate?: boolean;
}
export interface TableByCodeResponse {
  table: { id: number; name: string; table_type: TableType; allowed_game_types?: GameType[] };
  allow_friendly?: boolean;
  active_match: MatchView | null;
}
export interface LeaderboardItem {
  rank: number; customer_id: number; name: string; elo: number; tier?: EloTier;
  matches_played: number; wins: number; losses: number; win_rate?: number; win_streak: number; best_streak: number;
}
export interface LeaderboardResponse {
  discipline?: LeaderboardDiscipline;
  total?: number;
  offset?: number;
  limit?: number;
  has_more?: boolean;
  items: LeaderboardItem[];
  me: {
    rank: number | null; elo: number; tier?: EloTier;
    matches_played: number; wins: number; losses: number; win_rate?: number; win_streak: number; best_streak: number;
  } | null;
  sample?: boolean;
}
export interface DisciplineRatingSummary {
  elo: number; tier: EloTier; matches_played: number; wins: number; losses: number;
  win_rate: number; win_streak: number; best_streak: number;
}
export interface MyMatchesResponse {
  active_match: MatchView | null;
  rating: {
    rank?: number | null; elo: number; tier?: EloTier;
    matches_played: number; wins: number; losses: number; win_rate?: number;
    win_streak: number; best_streak: number;
    by_discipline?: Partial<Record<Discipline, DisciplineRatingSummary>>;
  } | null;
  items: MatchView[];
}

export type HighlightJobStatus = 'QUEUED' | 'PROCESSING' | 'READY' | 'FAILED' | 'EXPIRED';
export interface EdgeAgentItem {
  id: number; name: string; status: 'ACTIVE' | 'REVOKED';
  highlight_enabled: boolean; last_seen_at: string | null; created_at: string;
}
export interface CreatedEdgeAgent { agent: EdgeAgentItem; edge_key: string }
export interface VenueHighlightClipItem {
  id: string; venue_id: number; table_id: number; table_name: string | null;
  match_id: string | null; session_id: string | null; status: HighlightJobStatus;
  pre_seconds: number; post_seconds: number; duration_seconds: number | null;
  size_bytes: number | null; share_token: string | null; error_message: string | null;
  requested_at: string; completed_at: string | null; expires_at: string; video_url: string | null;
}
export interface PublicHighlightMeta {
  id: string; venue_name: string; table_name: string | null; duration_seconds: number | null;
  created_at: string; expires_at: string; video_url: string;
}

export interface AlertSettingsResponse {
  venue_id: number;
  enabled: boolean;
  notify_unbilled: boolean;
  notify_camera_offline: boolean;
  notify_session_void: boolean;
  notify_start_backdate: boolean;
  notify_match_dispute: boolean;
  include_snapshot: boolean;
  cooldown_seconds: number;
  bot_configured: boolean;
  bot_username: string;
  webhook_configured: boolean;
}

export interface AlertChannelItem {
  id: number;
  venue_id: number;
  channel_type: 'telegram';
  label: string;
  recipient_id: string | null;
  status: 'PENDING' | 'ACTIVE' | 'DISABLED';
  link_code: string | null;
  link_expires_at: string | null;
  created_at: string;
}

export interface TelegramLinkResponse {
  channel: AlertChannelItem;
  link_code: string;
  deep_link: string | null;
  command: string;
  expires_at: string;
}

export interface AlertDeliveryItem {
  id: number;
  venue_id: number;
  channel_id: number | null;
  event_type: string;
  title: string;
  body: string;
  has_photo: boolean;
  status: 'SENT' | 'FAILED' | 'SUPPRESSED';
  attempts: number;
  error_message: string | null;
  created_at: string;
  sent_at: string | null;
}

export interface AlertTestResponse {
  ok: boolean;
  results: Array<{ channel_id: number; status: string; attempts: number; error_message: string | null }>;
}
