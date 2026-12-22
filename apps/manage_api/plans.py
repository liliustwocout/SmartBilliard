"""Gói của từng quán và tính năng mỗi gói.

Gói cao gồm mọi tính năng của gói thấp hơn. Quầy (bàn, tính tiền, menu, lịch sử,
báo cáo doanh thu, tài khoản nhân viên) thuộc mọi gói nên không có feature riêng.
Giá tháng giữ khớp với `PLANS` trong apps/manage_web/src/ui/LandingParts.tsx.
"""
from __future__ import annotations

import re
from datetime import date, datetime, timezone
from zoneinfo import ZoneInfo

from fastapi import HTTPException

PLAN_CODES = ("BASIC", "STANDARD", "PREMIUM")
PLAN_LABELS = {"BASIC": "Cơ bản", "STANDARD": "Tiêu chuẩn", "PREMIUM": "Cao cấp"}
PLAN_PRICES = {"BASIC": 100_000, "STANDARD": 200_000, "PREMIUM": 500_000}
DEFAULT_PLAN = "PREMIUM"  # quán có trước khi có gói và API tạo quán không gửi gói

FEATURE_MIN_PLAN = {
    "staff_ops": "STANDARD",
    "report_export": "STANDARD",
    "loyalty": "STANDARD",
    "booking": "STANDARD",
    "matches": "STANDARD",
    "tax": "STANDARD",
    "camera_ai": "PREMIUM",
}
FEATURE_LABELS = {
    "staff_ops": "Ca làm, chấm công, giao ca",
    "report_export": "Xuất báo cáo CSV",
    "loyalty": "Tích điểm, check-in, vòng quay",
    "booking": "Đặt bàn online",
    "matches": "Thi đấu QR",
    "tax": "Thuế hộ kinh doanh",
    "camera_ai": "Camera AI, cảnh báo, highlight",
}

# Phần đường dẫn sau /api/venues/{id}/ → feature. Kiểm theo thứ tự: mục cụ thể trước.
_PATH_RULES: list[tuple[re.Pattern[str], str]] = [
    (re.compile(p), f) for p, f in [
        (r"^matches/[^/]+/highlights(/|$)", "camera_ai"),
        (r"^(my/)?highlights(/|$)", "camera_ai"),
        (r"^edge-agents(/|$)", "camera_ai"),
        (r"^alert-settings(/|$)", "camera_ai"),
        (r"^alerts(/|$)", "camera_ai"),
        (r"^(shifts|attendance|handovers|staff-settings)(/|$)", "staff_ops"),
        (r"^my/attendance(/|$)", "staff_ops"),
        (r"^reports/timesheet", "staff_ops"),
        (r"^(payroll|my/payslips)(/|$)", "staff_ops"),
        (r"^tax(/|$)", "tax"),
        (r"^reports/export\.csv$", "report_export"),
        (r"^my/(game|checkin|spins)(/|$)", "loyalty"),
        (r"^(game-settings|networks|wheel|checkin-code|game-stats)(/|$)", "loyalty"),
        (r"^(booking-settings|opening-hours|availability|bookings)(/|$)", "booking"),
        (r"^my/bookings(/|$)", "booking"),
        (r"^tables/[^/]+/qr(/|$)", "matches"),
        (r"^tables/by-code(/|$)", "matches"),
        (r"^(matches|leaderboard|match-settings)(/|$)", "matches"),
        (r"^my/matches(/|$)", "matches"),
    ]
]


def today_local(now: datetime, tz: str = "Asia/Ho_Chi_Minh") -> date:
    if now.tzinfo is None:
        now = now.replace(tzinfo=timezone.utc)
    return now.astimezone(ZoneInfo(tz)).date()


def plan_rank(plan: str) -> int:
    return PLAN_CODES.index(plan) if plan in PLAN_CODES else 0


def effective_plan(venue, today: date) -> str:
    """Gói đang có hiệu lực: hết hạn (sau hết ngày ghi hạn) thì về Cơ bản."""
    plan = venue.plan if venue.plan in PLAN_CODES else "BASIC"
    expires = venue.plan_expires_at
    if expires is not None and today > expires:
        return "BASIC"
    return plan


def features_for(plan: str) -> list[str]:
    rank = plan_rank(plan)
    return [f for f, need in FEATURE_MIN_PLAN.items() if plan_rank(need) <= rank]


def venue_plan_view(venue, today: date) -> dict:
    current = effective_plan(venue, today)
    return {
        "plan": venue.plan,
        "plan_expires_at": venue.plan_expires_at.isoformat() if venue.plan_expires_at else None,
        "effective_plan": current,
        "features": features_for(current),
    }


def feature_for_path(rest: str) -> str | None:
    """`rest` là phần sau /api/venues/{id}/, không có dấu / ở đầu."""
    for pattern, feature in _PATH_RULES:
        if pattern.search(rest):
            return feature
    return None


def plan_required_body(feature: str) -> dict:
    need = FEATURE_MIN_PLAN[feature]
    return {
        "detail": f"{FEATURE_LABELS[feature]} thuộc gói {PLAN_LABELS[need]}. Liên hệ SmartBilliard để nâng cấp.",
        "code": "plan_required",
        "feature": feature,
        "required_plan": need,
    }


def has_feature(venue, feature: str, today: date) -> bool:
    return feature in features_for(effective_plan(venue, today))


def ensure_feature(venue, feature: str, today: date) -> None:
    """Dùng ở chỗ middleware không thấy quán từ đường dẫn (ví dụ endpoint của Edge agent)."""
    if not has_feature(venue, feature, today):
        body = plan_required_body(feature)
        raise HTTPException(403, body["detail"], headers={"X-Plan-Required": feature})
