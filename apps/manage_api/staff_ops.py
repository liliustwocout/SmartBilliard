"""Hàm nghiệp vụ thuần cho quản lý nhân viên: phân quyền, khung ca, chấm công, tạm tính lương.

Không phụ thuộc FastAPI hay HTTP để dễ unit test và dùng chung giữa auth, staff_api và hints_api."""
from datetime import date, datetime, timedelta, timezone
from typing import Iterable, Mapping
from zoneinfo import ZoneInfo

ALL_PERMISSIONS: tuple[str, ...] = (
    "operate_tables",
    "manage_bookings",
    "manage_matches",
    "checkout",
    "manage_customers",
    "view_today_revenue",
    "void_session",
    "view_reports",
    "backdate_session",
    "manage_menu",
)

POSITIONS: tuple[str, ...] = ("attendant", "cashier", "shift_manager", "custom")
WAGE_TYPES: tuple[str, ...] = ("per_shift", "monthly", "hourly")

POSITION_LABEL = {
    "attendant": "Phục vụ",
    "cashier": "Thu ngân",
    "shift_manager": "Quản lý ca",
    "custom": "Tuỳ chỉnh",
}
WAGE_LABEL = {
    "per_shift": "Theo ca",
    "monthly": "Theo tháng",
    "hourly": "Theo giờ",
}

DEFAULT_STAFF_SETTINGS: dict = {
    "attendance_mode": "any",
    "late_grace_minutes": 10,
    "early_leave_grace_minutes": 10,
    "require_clock_in_to_operate": False,
    "handover_variance_alert_vnd": 50000,
}

POSITION_PRESETS: dict[str, dict[str, bool]] = {
    "attendant": {
        "operate_tables": True,
        "manage_bookings": True,
        "manage_matches": True,
        "checkout": False,
        "manage_customers": False,
        "view_today_revenue": False,
        "void_session": False,
        "view_reports": False,
        "backdate_session": False,
        "manage_menu": False,
    },
    "cashier": {
        "operate_tables": True,
        "manage_bookings": True,
        "manage_matches": True,
        "checkout": True,
        "manage_customers": True,
        "view_today_revenue": True,
        "void_session": False,
        "view_reports": False,
        "backdate_session": False,
        "manage_menu": False,
    },
    "shift_manager": {
        "operate_tables": True,
        "manage_bookings": True,
        "manage_matches": True,
        "checkout": True,
        "manage_customers": True,
        "view_today_revenue": True,
        "void_session": True,
        "view_reports": True,
        "backdate_session": False,
        "manage_menu": False,
    },
}


def preset_permissions(position: str | None) -> dict[str, bool]:
    base = POSITION_PRESETS.get(position or "cashier", POSITION_PRESETS["cashier"])
    return dict(base)


def sanitize_permissions(raw: Mapping[str, object] | None, *, fallback_position: str = "cashier") -> dict[str, bool]:
    base = preset_permissions(fallback_position)
    if not raw:
        return base
    for key in ALL_PERMISSIONS:
        if key in raw and isinstance(raw[key], bool):
            base[key] = raw[key]
    return base


def match_position_for_permissions(preferred: str | None, perms: Mapping[str, bool]) -> str:
    """Giữ chức danh mẫu nếu tập quyền khớp đúng preset; nếu khác thì gán 'custom'."""
    normalized = {key: bool(perms.get(key, False)) for key in ALL_PERMISSIONS}
    if preferred in POSITION_PRESETS and normalized == POSITION_PRESETS[preferred]:
        return preferred
    for name, preset in POSITION_PRESETS.items():
        if normalized == preset:
            return name
    return "custom"


def resolve_permissions(
    role: str,
    position: str | None = None,
    stored_permissions: Mapping[str, object] | None = None,
) -> dict[str, bool]:
    """Tính tập quyền hiệu lực. Owner luôn có đủ quyền; staff chưa có hồ sơ dùng preset Thu ngân."""
    if role == "owner":
        return {key: True for key in ALL_PERMISSIONS}
    if role != "staff":
        return {key: False for key in ALL_PERMISSIONS}
    return sanitize_permissions(stored_permissions, fallback_position=position or "cashier")


def permission_list(perms: Mapping[str, bool]) -> list[str]:
    return [key for key in ALL_PERMISSIONS if perms.get(key, False)]


def shift_utc_bounds(work_date: str, start_minute: int, end_minute: int, zone: ZoneInfo) -> tuple[datetime, datetime]:
    """Quy đổi ngày làm việc + phút bắt đầu/kết thúc (giờ quán, hỗ trợ qua nửa đêm <= 1800) về UTC không múi giờ."""
    day = date.fromisoformat(work_date)
    day_start_local = datetime(day.year, day.month, day.day, tzinfo=zone)
    start_local = day_start_local + timedelta(minutes=start_minute)
    end_local = day_start_local + timedelta(minutes=end_minute)
    to_utc = lambda dt: dt.astimezone(timezone.utc).replace(tzinfo=None)
    return to_utc(start_local), to_utc(end_local)


def schedules_overlap(
    date_a: str,
    start_a: int,
    end_a: int,
    date_b: str,
    start_b: int,
    end_b: int,
    zone: ZoneInfo,
) -> bool:
    a0, a1 = shift_utc_bounds(date_a, start_a, end_a, zone)
    b0, b1 = shift_utc_bounds(date_b, start_b, end_b, zone)
    return a0 < b1 and b0 < a1


def compute_late_minutes(clock_in_utc: datetime, scheduled_start_utc: datetime, grace_minutes: int) -> int:
    diff_sec = (clock_in_utc - scheduled_start_utc).total_seconds()
    if diff_sec <= grace_minutes * 60:
        return 0
    return int(diff_sec // 60)


def compute_early_leave_minutes(clock_out_utc: datetime, scheduled_end_utc: datetime, grace_minutes: int) -> int:
    diff_sec = (scheduled_end_utc - clock_out_utc).total_seconds()
    if diff_sec <= grace_minutes * 60:
        return 0
    return int(diff_sec // 60)


def compute_worked_minutes(clock_in_utc: datetime, clock_out_utc: datetime) -> int:
    diff_sec = (clock_out_utc - clock_in_utc).total_seconds()
    if diff_sec <= 0:
        return 0
    return int(diff_sec // 60)


def compute_estimated_pay(wage_type: str, wage_rate: int, worked_minutes: int) -> int:
    """Tính tiền công tạm tính của 1 ca (VND số nguyên):
    - wage_rate == 0: chỉ chấm công, trả 0.
    - per_shift: đúng đơn giá 1 ca.
    - monthly: 0 ở dòng ca (lương tháng hiện ở dòng tổng bảng công).
    - hourly: nhân phút thực tế rồi làm tròn nửa lên tới 1.000 ₫ (số nguyên thuần, không sai số float).
    """
    if wage_rate <= 0:
        return 0
    if wage_type == "per_shift":
        return int(wage_rate)
    if wage_type == "monthly":
        return 0
    if wage_type == "hourly":
        if worked_minutes <= 0:
            return 0
        return ((worked_minutes * wage_rate) + 30_000) // 60_000 * 1_000
    return 0


def pick_matching_schedule(
    candidates: Iterable[tuple[int, str, int, int]],
    clock_in_utc: datetime,
    zone: ZoneInfo,
    *,
    window_before_minutes: int = 120,
    window_after_minutes: int = 240,
) -> tuple[int, datetime, datetime] | None:
    """Chọn lịch phân ca phù hợp nhất với thời điểm vào ca: ưu tiên ca đang chứa clock_in hoặc gần giờ bắt đầu nhất."""
    best: tuple[float, int, datetime, datetime] | None = None
    for sched_id, work_date, start_min, end_min in candidates:
        start_utc, end_utc = shift_utc_bounds(work_date, start_min, end_min, zone)
        if clock_in_utc < start_utc - timedelta(minutes=window_before_minutes):
            continue
        if clock_in_utc > min(end_utc, start_utc + timedelta(minutes=window_after_minutes)):
            continue
        distance = abs((clock_in_utc - start_utc).total_seconds())
        if best is None or distance < best[0]:
            best = (distance, sched_id, start_utc, end_utc)
    if best is None:
        return None
    return best[1], best[2], best[3]
