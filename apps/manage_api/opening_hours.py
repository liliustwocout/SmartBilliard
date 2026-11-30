"""Giờ mở cửa đặt bàn online theo từng thứ trong tuần (giờ địa phương của quán).

Thuần logic, không phụ thuộc FastAPI. Mọi mốc giờ trả ra là UTC không múi giờ (naive UTC)
khớp quy ước lưu trữ SQLite của phòng quản lý."""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.models import VenueOpeningHours

DEFAULT_OPEN_MINUTE = 420
DEFAULT_CLOSE_MINUTE = 1320
MAX_CLOSE_MINUTE = 1800
STEP = 30
MINUTES_PER_DAY = 1440


@dataclass(frozen=True)
class DayHours:
    closed: bool
    open_minute: int
    close_minute: int


Schedule = dict[int, DayHours]


def default_schedule() -> Schedule:
    return {
        weekday: DayHours(closed=False, open_minute=DEFAULT_OPEN_MINUTE, close_minute=DEFAULT_CLOSE_MINUTE)
        for weekday in range(7)
    }


def load_schedule(db: Session, venue_id: int) -> Schedule:
    """Đọc lịch giờ mở cửa của quán (chỉ đọc). Các thứ chưa lưu dùng mặc định 07:00–22:00."""
    schedule = default_schedule()
    rows = db.scalars(select(VenueOpeningHours).where(VenueOpeningHours.venue_id == venue_id)).all()
    for row in rows:
        schedule[row.weekday] = DayHours(closed=row.closed, open_minute=row.open_minute, close_minute=row.close_minute)
    return schedule


def _to_utc_naive(value: datetime) -> datetime:
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def _window_for(day: date, hours: DayHours, zone: ZoneInfo) -> tuple[datetime, datetime]:
    midnight = datetime(day.year, day.month, day.day, tzinfo=zone)
    start_utc = (midnight + timedelta(minutes=hours.open_minute)).astimezone(timezone.utc).replace(tzinfo=None)
    end_utc = (midnight + timedelta(minutes=hours.close_minute)).astimezone(timezone.utc).replace(tzinfo=None)
    return start_utc, end_utc


def windows_for_date(schedule: Schedule, day: date, zone: ZoneInfo) -> list[tuple[datetime, datetime]]:
    """Các cửa sổ mở cửa (naive UTC) giao với ngày địa phương `day`:
    gồm cửa sổ trọn vẹn của hôm trước nếu tràn qua nửa đêm và cửa sổ của chính ngày `day`,
    bỏ ngày nghỉ, sắp xếp tăng dần."""
    windows: list[tuple[datetime, datetime]] = []
    prev_day = day - timedelta(days=1)
    prev_hours = schedule[prev_day.weekday()]
    if not prev_hours.closed and prev_hours.close_minute > MINUTES_PER_DAY:
        windows.append(_window_for(prev_day, prev_hours, zone))
    day_hours = schedule[day.weekday()]
    if not day_hours.closed:
        windows.append(_window_for(day, day_hours, zone))
    windows.sort()
    return windows


def fits_open_window(schedule: Schedule, start_utc: datetime, end_utc: datetime, zone: ZoneInfo) -> bool:
    """Đúng khi [start_utc, end_utc] nằm trọn trong một cửa sổ mở cửa của ngày bắt đầu hoặc ca hôm trước tràn sang."""
    start = _to_utc_naive(start_utc)
    end = _to_utc_naive(end_utc)
    if end <= start:
        return False
    local_day = start.replace(tzinfo=timezone.utc).astimezone(zone).date()
    return any(w_start <= start and end <= w_end for w_start, w_end in windows_for_date(schedule, local_day, zone))


def next_open_date(schedule: Schedule, from_day: date, days: int = 14) -> date | None:
    """Ngày đầu tiên >= `from_day` trong phạm vi `days` ngày tới mà quán không nghỉ."""
    for offset in range(days):
        candidate = from_day + timedelta(days=offset)
        if not schedule[candidate.weekday()].closed:
            return candidate
    return None


def _format_minute(minute: int) -> str:
    if minute == MINUTES_PER_DAY:
        return "24:00"
    wrapped = minute % MINUTES_PER_DAY
    return f"{wrapped // 60:02d}:{wrapped % 60:02d}"


def describe_day(schedule: Schedule, day: date) -> str:
    """Mô tả giờ mở cửa của ngày `day`: '07:00–22:00', '08:00–02:00 (hôm sau)', hoặc 'Nghỉ'."""
    hours = schedule[day.weekday()]
    if hours.closed:
        return "Nghỉ"
    text = f"{_format_minute(hours.open_minute)}–{_format_minute(hours.close_minute)}"
    if hours.close_minute > MINUTES_PER_DAY:
        return f"{text} (hôm sau)"
    return text
