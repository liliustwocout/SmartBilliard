"""Gợi ý nhắc việc chỉ đọc (read-only) cho linh vật "Billy".

Module này chỉ thực hiện truy vấn SELECT và tuyệt đối không ghi vào cơ sở dữ liệu
(không gọi db.add/commit/flush, không tạo bản ghi cài đặt mặc định, không cập nhật trạng thái hết hạn)."""
from dataclasses import dataclass
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Callable, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, is_guest, utc_naive
from apps.manage_api.booking_api import DEFAULT_BOOKING_SETTINGS
from apps.manage_api.game_api import (
    DEFAULT_CHECKIN_MODE,
    DEFAULT_MILESTONES,
    DEFAULT_WHEEL_ENABLED,
    current_streak,
    wheel_ready,
)
from apps.manage_api.models import (
    AttendanceLog,
    BilliardTable,
    Booking,
    Checkin,
    CustomerGame,
    GameSettings,
    PlaySession,
    Product,
    ShiftHandover,
    ShiftSchedule,
    SpinTicket,
    User,
    Venue,
    VenueBookingSettings,
    VenueNetwork,
    Voucher,
    WheelPrize,
)
from apps.manage_api.legal_rules import rule_on
from apps.manage_api.plans import has_feature
from apps.manage_api.staff_ops import shift_utc_bounds
from apps.manage_api.tax_api import FIRST_TAX_YEAR, year_revenue_total

CUSTOMER_BOOKING_SOON_MIN = 60
STAFF_BOOKING_DUE_BEFORE_MIN = 15
TABLE_BUSY_BEFORE_MIN = 30
LONG_SESSION_MIN = 300
LONG_OPEN_SHIFT_MIN = 840  # 14 giờ
SHIFT_CLOCK_IN_BEFORE_MIN = 15
SHIFT_CLOCK_IN_AFTER_MIN = 120
SHIFT_CLOCK_OUT_GRACE_MIN = 15
VOUCHER_EXPIRING_HOURS = 24
PLEAD_FROM_HOUR = 18
MAX_HINTS = 5
# Doanh thu năm so với mốc phải nộp thuế: (phần trăm, mức nhắc, vẻ mặt).
TAX_THRESHOLD_STEPS = ((100, "warn", "warn"), (90, "remind", "remind"), (70, "info", "guide"))
SEVERITY_ORDER = {"warn": 0, "remind": 1, "info": 2}


@dataclass
class Hint:
    id: str
    kind: str
    severity: Literal["warn", "remind", "info"]
    mood: Literal["wave", "happy", "remind", "guide", "warn", "plead"]
    message: str
    action: dict | None = None      # {"label": str, "href": str}
    sort_at: datetime | None = None  # urgency; NOT serialized


def rank(hints: list[Hint], limit: int = MAX_HINTS) -> list[Hint]:
    return sorted(
        hints,
        key=lambda h: (
            SEVERITY_ORDER[h.severity],
            h.sort_at is None,
            utc_naive(h.sort_at) if h.sort_at is not None else datetime.min,
        ),
    )[:limit]


def _to_local(value: datetime, zone: ZoneInfo) -> datetime:
    return value.replace(tzinfo=timezone.utc).astimezone(zone) if value.tzinfo is None else value.astimezone(zone)


def _is_end_of_today(value: datetime, today: str, zone: ZoneInfo) -> bool:
    local = _to_local(value, zone)
    tomorrow = date.fromisoformat(today) + timedelta(days=1)
    return (
        local.date() == tomorrow
        and local.hour == 0
        and local.minute == 0
        and local.second == 0
        and local.microsecond == 0
    )


def _fmt_time(value: datetime, today: str, zone: ZoneInfo) -> str:
    if _is_end_of_today(value, today, zone):
        return "cuối hôm nay"
    local = _to_local(value, zone)
    hm = local.strftime("%H:%M")
    return hm if local.date().isoformat() == today else f"{hm} {local.strftime('%d/%m')}"


def _greeting_part(hour: int) -> str:
    if hour < 11:
        return "sáng"
    if hour < 14:
        return "trưa"
    if hour < 18:
        return "chiều"
    return "tối"


def customer_hints(
    db: Session,
    user: User,
    now: datetime,
    zone: ZoneInfo,
    guest_venue_slug: str | None = None,
) -> list[Hint]:
    naive_now = utc_naive(now)
    local_now = now.astimezone(zone) if now.tzinfo else now.replace(tzinfo=timezone.utc).astimezone(zone)
    today = local_now.date().isoformat()
    venue_id = user.venue_id
    hints: list[Hint] = []

    if venue_id is not None:
        # 1. Đặt bàn chờ cọc & sắp tới giờ chơi
        pending_bookings = db.scalars(
            select(Booking)
            .where(
                Booking.venue_id == venue_id,
                Booking.customer_id == user.id,
                Booking.status == "PENDING",
                Booking.expires_at.is_not(None),
                Booking.expires_at > naive_now,
            )
            .order_by(Booking.expires_at.asc(), Booking.id.asc())
        ).all()

        soon_cutoff = naive_now + timedelta(minutes=CUSTOMER_BOOKING_SOON_MIN)
        soon_bookings = db.scalars(
            select(Booking)
            .where(
                Booking.venue_id == venue_id,
                Booking.customer_id == user.id,
                Booking.status == "CONFIRMED",
                Booking.start_at <= soon_cutoff,
                Booking.end_at > naive_now,
            )
            .order_by(Booking.start_at.asc(), Booking.id.asc())
        ).all()

        table_ids = {b.table_id for b in pending_bookings} | {b.table_id for b in soon_bookings}
        table_names = (
            dict(db.execute(select(BilliardTable.id, BilliardTable.name).where(BilliardTable.id.in_(table_ids))).all())
            if table_ids
            else {}
        )

        for booking in pending_bookings:
            table_name = table_names.get(booking.table_id, "bàn")
            deadline = _fmt_time(booking.expires_at, today, zone)
            hints.append(
                Hint(
                    id=f"deposit:{booking.id}",
                    kind="booking_pending_deposit",
                    severity="warn",
                    mood="warn",
                    message=f"Lịch đặt {table_name} đang chờ cọc. Bạn đặt cọc trước {deadline} để giữ chỗ nhé.",
                    action={"label": "Đặt cọc", "href": "#/my/bookings"},
                    sort_at=booking.expires_at,
                )
            )

        if soon_bookings:
            booking_settings = db.get(VenueBookingSettings, venue_id)
            refund_before_min = (
                booking_settings.refund_before_minutes
                if booking_settings is not None
                else DEFAULT_BOOKING_SETTINGS["refund_before_minutes"]
            )
            for booking in soon_bookings:
                table_name = table_names.get(booking.table_id, "bàn")
                start_str = _fmt_time(booking.start_at, today, zone)
                refund_deadline = booking.start_at - timedelta(minutes=refund_before_min)
                if naive_now < refund_deadline:
                    refund_str = _fmt_time(refund_deadline, today, zone)
                    msg = f"Sắp tới giờ chơi ở {table_name} lúc {start_str}. Huỷ trước {refund_str} vẫn được hoàn cọc."
                else:
                    msg = f"Sắp tới giờ chơi ở {table_name} lúc {start_str}. Hẹn gặp bạn ở quán!"
                hints.append(
                    Hint(
                        id=f"booking:{booking.id}",
                        kind="booking_soon",
                        severity="remind",
                        mood="remind",
                        message=msg,
                        action={"label": "Xem lịch", "href": "#/my/bookings"},
                        sort_at=booking.start_at,
                    )
                )

        # 2. Check-in & chuỗi ngày (streak)
        game_settings = db.get(GameSettings, venue_id)
        mode = game_settings.checkin_mode if game_settings is not None else DEFAULT_CHECKIN_MODE
        wheel_enabled = game_settings.wheel_enabled if game_settings is not None else DEFAULT_WHEEL_ENABLED
        milestones = game_settings.streak_milestones if game_settings is not None else DEFAULT_MILESTONES

        has_network = True
        if mode in ("wifi", "wifi_and_code"):
            has_network = (
                db.scalar(select(VenueNetwork.id).where(VenueNetwork.venue_id == venue_id).limit(1)) is not None
            )
        # Khách mời check-in không cần wifi hay mã, nên thiếu cấu hình mạng không chặn lời nhắc.
        # Tuy nhiên khách chơi nhanh qua QR tại quán thường (không phải quán demo nền tảng) không check-in/quay thưởng.
        is_qr_only = False
        if is_guest(user):
            venue_row = db.get(Venue, venue_id)
            slug_norm = guest_venue_slug.strip().lower() if guest_venue_slug else None
            is_qr_only = not (slug_norm and venue_row is not None and venue_row.slug == slug_norm)
        checkin_available = (not is_qr_only) and mode != "off" and (is_guest(user) or not (mode in ("wifi", "wifi_and_code") and not has_network))

        if checkin_available:
            checked_today = (
                db.scalar(
                    select(Checkin.id)
                    .where(Checkin.venue_id == venue_id, Checkin.customer_id == user.id, Checkin.day == today)
                    .limit(1)
                )
                is not None
            )
            if not checked_today:
                customer_game = db.get(CustomerGame, (venue_id, user.id))
                streak_raw = customer_game.streak if customer_game is not None else 0
                last_day = customer_game.last_checkin_day if customer_game is not None else None
                streak = current_streak(last_day, streak_raw, today)
                if streak >= 2:
                    next_bonus = next((bonus for days, bonus in (milestones or ()) if days == streak + 1), None)
                    if next_bonus:
                        msg = (
                            f"Bạn đã check-in {streak} ngày liên tiếp. Check-in hôm nay là đủ "
                            f"{streak + 1} ngày, được thêm {next_bonus} điểm."
                        )
                    else:
                        msg = f"Bạn đã check-in {streak} ngày liên tiếp. Hôm nay nhớ check-in để không đứt chuỗi nhé."
                    hints.append(
                        Hint(
                            id=f"streak:{today}",
                            kind="streak_at_risk",
                            severity="remind",
                            mood="plead" if local_now.hour >= PLEAD_FROM_HOUR else "remind",
                            message=msg,
                            action={"label": "Check-in", "href": "#/"},
                        )
                    )
                else:
                    hints.append(
                        Hint(
                            id=f"checkin:{today}",
                            kind="checkin_today",
                            severity="remind",
                            mood="remind",
                            message="Hôm nay bạn chưa check-in. Check-in để tích điểm nhé.",
                            action={"label": "Check-in", "href": "#/"},
                        )
                    )

        # 3. Lượt quay may mắn còn hạn
        if wheel_enabled and not is_qr_only:
            active_prizes = list(
                db.scalars(
                    select(WheelPrize).where(WheelPrize.venue_id == venue_id, WheelPrize.status == "ACTIVE")
                ).all()
            )
            if wheel_ready(active_prizes):
                tickets = db.scalars(
                    select(SpinTicket)
                    .where(
                        SpinTicket.venue_id == venue_id,
                        SpinTicket.customer_id == user.id,
                        SpinTicket.status == "UNUSED",
                        SpinTicket.expires_at > naive_now,
                    )
                    .order_by(SpinTicket.expires_at.asc(), SpinTicket.id.asc())
                ).all()
                if tickets:
                    earliest = tickets[0]
                    if _is_end_of_today(earliest.expires_at, today, zone):
                        if len(tickets) == 1:
                            msg = "Bạn có 1 lượt quay, hết hôm nay là hết hạn."
                        else:
                            msg = (
                                f"Bạn có {len(tickets)} lượt quay. Lượt sớm nhất hết hạn khi hết hôm nay."
                            )
                    else:
                        exp_str = _fmt_time(earliest.expires_at, today, zone)
                        if len(tickets) == 1:
                            msg = f"Bạn có 1 lượt quay, dùng được đến {exp_str}."
                        else:
                            msg = f"Bạn có {len(tickets)} lượt quay. Lượt sớm nhất hết hạn lúc {exp_str}."
                    hints.append(
                        Hint(
                            id=f"spin:{earliest.id}",
                            kind="spin_ticket",
                            severity="remind",
                            mood="happy",
                            message=msg,
                            action={"label": "Quay ngay", "href": "#/my/spin"},
                            sort_at=earliest.expires_at,
                        )
                    )

        # 4. Voucher sắp hết hạn trong 24 giờ
        voucher_cutoff = naive_now + timedelta(hours=VOUCHER_EXPIRING_HOURS)
        expiring_vouchers = db.scalars(
            select(Voucher)
            .where(
                Voucher.venue_id == venue_id,
                Voucher.customer_id == user.id,
                Voucher.status == "UNUSED",
                Voucher.expires_at > naive_now,
                Voucher.expires_at <= voucher_cutoff,
            )
            .order_by(Voucher.expires_at.asc(), Voucher.id.asc())
        ).all()
        for voucher in expiring_vouchers:
            exp_str = _fmt_time(voucher.expires_at, today, zone)
            hints.append(
                Hint(
                    id=f"voucher:{voucher.id}",
                    kind="voucher_expiring",
                    severity="remind",
                    mood="plead",
                    message=f"Voucher \"{voucher.label}\" hết hạn lúc {exp_str}. Nhớ dùng trước giờ đó nhé.",
                    action={"label": "Xem ví", "href": "#/my/wallet"},
                    sort_at=voucher.expires_at,
                )
            )

    # 5. Lời chào luôn thêm sau cùng
    hints.append(
        Hint(
            id=f"greeting:{today}",
            kind="greeting",
            severity="info",
            mood="wave",
            message=f"Chào buổi {_greeting_part(local_now.hour)}, {user.display_name}!",
            action=None,
            sort_at=None,
        )
    )
    return hints


def operator_hints(db: Session, user: User, now: datetime, zone: ZoneInfo) -> list[Hint]:
    naive_now = utc_naive(now)
    local_now = now.astimezone(zone) if now.tzinfo else now.replace(tzinfo=timezone.utc).astimezone(zone)
    today = local_now.date().isoformat()
    venue_id = user.venue_id
    hints: list[Hint] = []

    if venue_id is not None:
        booking_settings = db.get(VenueBookingSettings, venue_id)
        grace_min = (
            booking_settings.noshow_grace_minutes
            if booking_settings is not None and booking_settings.noshow_grace_minutes
            else DEFAULT_BOOKING_SETTINGS["noshow_grace_minutes"]
        )

        # 1. Phiên đang chơi & lịch đặt bàn đã xác nhận
        active_sessions = db.scalars(
            select(PlaySession)
            .where(PlaySession.venue_id == venue_id, PlaySession.status == "ACTIVE")
            .order_by(PlaySession.started_at.asc(), PlaySession.id.asc())
        ).all()
        busy_table_ids = {s.table_id for s in active_sessions}
        long_sessions = [s for s in active_sessions if naive_now - s.started_at > timedelta(minutes=LONG_SESSION_MIN)]

        max_lookahead = max(TABLE_BUSY_BEFORE_MIN, STAFF_BOOKING_DUE_BEFORE_MIN)
        confirmed_bookings = db.scalars(
            select(Booking)
            .where(
                Booking.venue_id == venue_id,
                Booking.status == "CONFIRMED",
                Booking.start_at <= naive_now + timedelta(minutes=max_lookahead),
            )
            .order_by(Booking.start_at.asc(), Booking.id.asc())
        ).all()

        busy_cutoff = naive_now + timedelta(minutes=TABLE_BUSY_BEFORE_MIN)
        due_before = timedelta(minutes=STAFF_BOOKING_DUE_BEFORE_MIN)
        grace_delta = timedelta(minutes=grace_min)

        busy_bookings: list[Booking] = []
        noshow_bookings: list[Booking] = []
        due_bookings: list[Booking] = []

        for booking in confirmed_bookings:
            if naive_now < booking.start_at <= busy_cutoff and booking.table_id in busy_table_ids:
                busy_bookings.append(booking)
            if naive_now >= booking.start_at + grace_delta:
                noshow_bookings.append(booking)
            elif booking.start_at - due_before <= naive_now < booking.start_at + grace_delta:
                due_bookings.append(booking)

        relevant_bookings = busy_bookings + noshow_bookings + due_bookings
        table_ids = {b.table_id for b in relevant_bookings} | {s.table_id for s in long_sessions}
        table_names = (
            dict(db.execute(select(BilliardTable.id, BilliardTable.name).where(BilliardTable.id.in_(table_ids))).all())
            if table_ids
            else {}
        )
        customer_ids = {b.customer_id for b in relevant_bookings}
        customer_names = (
            dict(db.execute(select(User.id, User.display_name).where(User.id.in_(customer_ids))).all())
            if customer_ids
            else {}
        )

        for booking in busy_bookings:
            table_name = table_names.get(booking.table_id, "bàn")
            customer_name = customer_names.get(booking.customer_id, "khách")
            start_str = _fmt_time(booking.start_at, today, zone)
            hints.append(
                Hint(
                    id=f"busy:{booking.id}",
                    kind="booking_table_busy",
                    severity="warn",
                    mood="warn",
                    message=f"{table_name} có lịch đặt lúc {start_str} của {customer_name}, nhưng bàn vẫn đang có phiên chơi.",
                    action={"label": "Xem đặt bàn", "href": "#/bookings"},
                    sort_at=booking.start_at,
                )
            )

        for booking in noshow_bookings:
            table_name = table_names.get(booking.table_id, "bàn")
            customer_name = customer_names.get(booking.customer_id, "khách")
            start_str = _fmt_time(booking.start_at, today, zone)
            hints.append(
                Hint(
                    id=f"noshow:{booking.id}",
                    kind="booking_noshow_ready",
                    severity="warn",
                    mood="warn",
                    message=f"{table_name}: khách {customer_name} đặt lúc {start_str} đã quá giờ hẹn, có thể đánh dấu không đến.",
                    action={"label": "Xử lý", "href": "#/bookings"},
                    sort_at=booking.start_at,
                )
            )

        for booking in due_bookings:
            table_name = table_names.get(booking.table_id, "bàn")
            customer_name = customer_names.get(booking.customer_id, "khách")
            start_str = _fmt_time(booking.start_at, today, zone)
            if naive_now > booking.start_at:
                late_min = max(1, int((naive_now - booking.start_at).total_seconds() // 60))
                msg = f"{table_name}: khách {customer_name} đặt lúc {start_str} (trễ {late_min} phút)."
            else:
                msg = f"{table_name} sắp tới giờ nhận bàn lúc {start_str} — khách {customer_name}."
            hints.append(
                Hint(
                    id=f"due:{booking.id}",
                    kind="booking_due",
                    severity="remind",
                    mood="remind",
                    message=msg,
                    action={"label": "Nhận bàn", "href": "#/bookings"},
                    sort_at=booking.start_at,
                )
            )

        for session in long_sessions:
            table_name = table_names.get(session.table_id, "bàn")
            total_minutes = int((naive_now - session.started_at).total_seconds() // 60)
            hours, minutes = divmod(total_minutes, 60)
            hints.append(
                Hint(
                    id=f"long:{session.id}",
                    kind="long_session",
                    severity="remind",
                    mood="remind",
                    message=f"{table_name} đã mở {hours} giờ {minutes} phút. Kiểm tra xem có quên tính tiền không?",
                    action={"label": "Xem bàn", "href": "#/"},
                    sort_at=session.started_at,
                )
            )

        # 2. Gợi ý thiết lập quán (chỉ dành cho chủ quán)
        if user.role == "owner":
            game_settings = db.get(GameSettings, venue_id)
            mode = game_settings.checkin_mode if game_settings is not None else DEFAULT_CHECKIN_MODE
            wheel_enabled = game_settings.wheel_enabled if game_settings is not None else DEFAULT_WHEEL_ENABLED

            if mode in ("wifi", "wifi_and_code"):
                has_network = (
                    db.scalar(select(VenueNetwork.id).where(VenueNetwork.venue_id == venue_id).limit(1)) is not None
                )
                if not has_network:
                    hints.append(
                        Hint(
                            id="setup:checkin-wifi",
                            kind="setup_checkin_wifi",
                            severity="warn",
                            mood="warn",
                            message="Check-in đang yêu cầu wifi quán nhưng chưa cài đặt dải IP mạng.",
                            action={"label": "Cài check-in", "href": "#/game"},
                        )
                    )

            if wheel_enabled:
                active_prizes = list(
                    db.scalars(
                        select(WheelPrize).where(WheelPrize.venue_id == venue_id, WheelPrize.status == "ACTIVE")
                    ).all()
                )
                if not wheel_ready(active_prizes):
                    hints.append(
                        Hint(
                            id="setup:wheel",
                            kind="setup_wheel",
                            severity="warn",
                            mood="warn",
                            message="Vòng quay đang bật nhưng chưa đủ điều kiện hoạt động.",
                            action={"label": "Sửa vòng quay", "href": "#/game"},
                        )
                    )

            has_table = (
                db.scalar(select(BilliardTable.id).where(BilliardTable.venue_id == venue_id).limit(1)) is not None
            )
            if not has_table:
                hints.append(
                    Hint(
                        id="setup:tables",
                        kind="setup_tables",
                        severity="info",
                        mood="guide",
                        message="Quán chưa có bàn nào. Hãy thêm bàn để bắt đầu vận hành.",
                        action={"label": "Thêm bàn", "href": "#/tables"},
                    )
                )
            else:
                has_product = (
                    db.scalar(select(Product.id).where(Product.venue_id == venue_id).limit(1)) is not None
                )
                if not has_product:
                    hints.append(
                        Hint(
                            id="setup:menu",
                            kind="setup_menu",
                            severity="info",
                            mood="guide",
                            message="Quán chưa có món nào trong menu. Hãy thêm món để phục vụ trong phiên chơi.",
                            action={"label": "Thêm món", "href": "#/menu"},
                        )
                    )

            # 3. Gợi ý nhân sự, chấm công & giao ca (chỉ chủ quán)
            long_shifts = db.scalars(
                select(AttendanceLog)
                .where(
                    AttendanceLog.venue_id == venue_id,
                    AttendanceLog.status == "OPEN",
                    AttendanceLog.clock_in_at < naive_now - timedelta(minutes=LONG_OPEN_SHIFT_MIN),
                )
                .order_by(AttendanceLog.clock_in_at.asc())
            ).all()
            if long_shifts:
                s_uids = {a.user_id for a in long_shifts}
                s_names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(s_uids))).all())
                for att in long_shifts:
                    total_m = int((naive_now - att.clock_in_at).total_seconds() // 60)
                    h_cnt, m_cnt = divmod(total_m, 60)
                    sname = s_names.get(att.user_id, "nhân viên")
                    hints.append(
                        Hint(
                            id=f"open-shift:{att.id}",
                            kind="staff_open_shift_long",
                            severity="warn",
                            mood="warn",
                            message=f"{sname} đã vào ca {h_cnt} giờ {m_cnt} phút chưa chấm tan ca. Hãy kiểm tra và chốt công.",
                            action={"label": "Xem chấm công", "href": "#/staff"},
                            sort_at=att.clock_in_at,
                        )
                    )

            variance_handovers = db.scalars(
                select(ShiftHandover)
                .where(
                    ShiftHandover.venue_id == venue_id,
                    ShiftHandover.status == "SUBMITTED",
                    ShiftHandover.variance_vnd.is_not(None),
                    ShiftHandover.variance_vnd != 0,
                )
                .order_by(ShiftHandover.closed_at.asc())
            ).all()
            if variance_handovers:
                count_vh = len(variance_handovers)
                msg = (
                    "Có 1 biên bản giao ca bị lệch tiền két chờ bạn đối soát."
                    if count_vh == 1
                    else f"Có {count_vh} biên bản giao ca bị lệch tiền két chờ bạn đối soát."
                )
                hints.append(
                    Hint(
                        id=f"handover-review:{variance_handovers[0].id}",
                        kind="handover_pending_review",
                        severity="remind",
                        mood="remind",
                        message=msg,
                        action={"label": "Xem giao ca", "href": "#/staff"},
                        sort_at=variance_handovers[0].closed_at,
                    )
                )

            temp_staff_count = db.scalar(
                select(func.count(User.id)).where(
                    User.venue_id == venue_id,
                    User.role == "staff",
                    User.status == "ACTIVE",
                    User.must_change_password.is_(True),
                )
            ) or 0
            if temp_staff_count > 0:
                hints.append(
                    Hint(
                        id="staff:temp-password",
                        kind="staff_temp_password",
                        severity="info",
                        mood="guide",
                        message=f"Có {temp_staff_count} nhân viên chưa đổi mật khẩu tạm.",
                        action={"label": "Xem nhân viên", "href": "#/staff"},
                    )
                )

            today_local = _to_local(now, zone).date()
            if today_local.year >= FIRST_TAX_YEAR and has_feature(db.get(Venue, venue_id), "tax", today_local):
                revenue = year_revenue_total(db, venue_id, today_local.year, zone)
                threshold = rule_on("tax_threshold", today_local).value
                step = next((s for s in TAX_THRESHOLD_STEPS if revenue * 100 >= threshold * s[0]), None)
                if step:
                    percent, severity, mood = step
                    hints.append(
                        Hint(
                            id=f"tax-threshold-{today_local.year}-{percent}",
                            kind="tax_threshold",
                            severity=severity,
                            mood=mood,
                            message=(
                                f"Doanh thu năm {today_local.year} đã tới mốc phải nộp thuế. Xem số thuế ước tính và hạn nộp."
                                if percent == 100
                                else f"Doanh thu năm {today_local.year} đã đạt {percent}% mốc phải nộp thuế."
                            ),
                            action={"label": "Xem thuế", "href": "#/tax"},
                        )
                    )

        # 4. Nhắc chấm công cho nhân viên (chỉ staff)
        if user.role == "staff":
            open_att = db.scalar(
                select(AttendanceLog).where(
                    AttendanceLog.venue_id == venue_id,
                    AttendanceLog.user_id == user.id,
                    AttendanceLog.status == "OPEN",
                )
            )
            if open_att is not None:
                overdue = False
                if open_att.schedule_id is not None:
                    sched = db.get(ShiftSchedule, open_att.schedule_id)
                    if sched is not None:
                        _, s_end = shift_utc_bounds(sched.work_date, sched.start_minute, sched.end_minute, zone)
                        if naive_now >= s_end + timedelta(minutes=SHIFT_CLOCK_OUT_GRACE_MIN):
                            overdue = True
                elif naive_now - open_att.clock_in_at >= timedelta(hours=12):
                    overdue = True
                if overdue:
                    hints.append(
                        Hint(
                            id=f"clockout:{open_att.id}",
                            kind="shift_clock_out_due",
                            severity="remind",
                            mood="remind",
                            message="Ca làm việc của bạn đã quá giờ kết thúc. Nhớ chấm tan ca khi xong việc.",
                            action={"label": "Tan ca", "href": "#/my-shifts"},
                            sort_at=open_att.clock_in_at,
                        )
                    )
            else:
                day_prev = (local_now.date() - timedelta(days=1)).isoformat()
                day_next = (local_now.date() + timedelta(days=1)).isoformat()
                scheds = db.scalars(
                    select(ShiftSchedule)
                    .where(
                        ShiftSchedule.venue_id == venue_id,
                        ShiftSchedule.user_id == user.id,
                        ShiftSchedule.work_date >= day_prev,
                        ShiftSchedule.work_date <= day_next,
                    )
                    .order_by(ShiftSchedule.work_date, ShiftSchedule.start_minute)
                ).all()
                used_sids = set(
                    db.scalars(
                        select(AttendanceLog.schedule_id).where(
                            AttendanceLog.venue_id == venue_id,
                            AttendanceLog.user_id == user.id,
                            AttendanceLog.schedule_id.in_([s.id for s in scheds]),
                        )
                    ).all()
                ) if scheds else set()
                for sched in scheds:
                    if sched.id in used_sids:
                        continue
                    s_start, s_end = shift_utc_bounds(sched.work_date, sched.start_minute, sched.end_minute, zone)
                    if s_start - timedelta(minutes=SHIFT_CLOCK_IN_BEFORE_MIN) <= naive_now <= min(
                        s_end, s_start + timedelta(minutes=SHIFT_CLOCK_IN_AFTER_MIN)
                    ):
                        start_hm = _fmt_time(s_start, today, zone)
                        hints.append(
                            Hint(
                                id=f"clockin:{sched.id}",
                                kind="shift_clock_in_due",
                                severity="remind",
                                mood="remind",
                                message=f"Bạn có {sched.shift_name} lúc {start_hm}. Nhớ chấm công vào ca.",
                                action={"label": "Vào ca", "href": "#/my-shifts"},
                                sort_at=s_start,
                            )
                        )
                        break

    if not hints:
        hints.append(
            Hint(
                id=f"all-clear:{today}",
                kind="all_clear",
                severity="info",
                mood="happy",
                message="Hiện chưa có việc cần xử lý.",
                action=None,
                sort_at=None,
            )
        )
    return hints


def _group_admin_hint(
    venues: list[tuple[int, str]],
    kind: str,
    severity: Literal["warn", "remind", "info"],
    mood: Literal["warn", "remind", "guide"],
    single_message: Callable[[str], str],
    many_message: Callable[[int], str],
) -> Hint | None:
    if not venues:
        return None
    if len(venues) == 1:
        venue_id, venue_name = venues[0]
        return Hint(
            id=f"{kind}:{venue_id}",
            kind=kind,
            severity=severity,
            mood=mood,
            message=single_message(venue_name),
            action={"label": "Xem quán", "href": f"#/venues/{venue_id}"},
        )
    return Hint(
        id=f"{kind}:many",
        kind=kind,
        severity=severity,
        mood=mood,
        message=many_message(len(venues)),
        action={"label": "Xem danh sách quán", "href": "#/venues"},
    )


def admin_hints(
    db: Session,
    now: datetime,
    zone: ZoneInfo = ZoneInfo("Asia/Ho_Chi_Minh"),
) -> list[Hint]:
    local_now = now.astimezone(zone) if now.tzinfo else now.replace(tzinfo=timezone.utc).astimezone(zone)
    today = local_now.date().isoformat()

    min_owner_sq = (
        select(User.venue_id, func.min(User.id).label("owner_id"))
        .where(User.role == "owner", User.venue_id.is_not(None))
        .group_by(User.venue_id)
        .subquery()
    )
    table_counts_sq = (
        select(BilliardTable.venue_id, func.count(BilliardTable.id).label("table_count"))
        .group_by(BilliardTable.venue_id)
        .subquery()
    )
    rows = db.execute(
        select(
            Venue.id,
            Venue.name,
            User.status,
            User.must_change_password,
            func.coalesce(table_counts_sq.c.table_count, 0),
        )
        .select_from(Venue)
        .outerjoin(min_owner_sq, min_owner_sq.c.venue_id == Venue.id)
        .outerjoin(User, User.id == min_owner_sq.c.owner_id)
        .outerjoin(table_counts_sq, table_counts_sq.c.venue_id == Venue.id)
        .where(Venue.status == "ACTIVE")
        .order_by(Venue.id.asc())
    ).all()

    owner_disabled: list[tuple[int, str]] = []
    owner_temp_password: list[tuple[int, str]] = []
    no_tables: list[tuple[int, str]] = []

    for venue_id, venue_name, owner_status, must_change_password, table_count in rows:
        if owner_status == "DISABLED":
            owner_disabled.append((venue_id, venue_name))
        elif owner_status == "ACTIVE" and must_change_password:
            owner_temp_password.append((venue_id, venue_name))
        if table_count == 0:
            no_tables.append((venue_id, venue_name))

    candidates = [
        _group_admin_hint(
            owner_disabled,
            kind="venue_owner_disabled",
            severity="warn",
            mood="warn",
            single_message=lambda name: f"Chủ quán {name} đang bị khoá tài khoản.",
            many_message=lambda count: f"Có {count} quán có chủ quán đang bị khoá tài khoản.",
        ),
        _group_admin_hint(
            owner_temp_password,
            kind="venue_owner_temp_password",
            severity="remind",
            mood="remind",
            single_message=lambda name: f"Chủ quán {name} chưa đổi mật khẩu tạm.",
            many_message=lambda count: f"Có {count} quán có chủ quán chưa đổi mật khẩu tạm.",
        ),
        _group_admin_hint(
            no_tables,
            kind="venue_no_tables",
            severity="info",
            mood="guide",
            single_message=lambda name: f"Quán {name} chưa có bàn nào.",
            many_message=lambda count: f"Có {count} quán chưa có bàn nào.",
        ),
    ]
    hints = [h for h in candidates if h is not None]
    if not hints:
        hints.append(
            Hint(
                id=f"all-clear:{today}",
                kind="all_clear",
                severity="info",
                mood="happy",
                message="Hiện chưa có việc cần xử lý.",
                action=None,
                sort_at=None,
            )
        )
    return hints


def build_hints_api(
    get_db: Callable,
    current_principal: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
    guest_venue_slug: str | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api", tags=["hints"])
    zone = ZoneInfo(timezone_name)
    Db = Annotated[Session, Depends(get_db)]
    Current = Annotated[Principal, Depends(current_principal)]

    @router.get("/hints")
    def get_hints(principal: Current, db: Db):
        now = now_fn()
        user = principal.user
        if user.must_change_password:
            items: list[Hint] = []
        elif user.role == "customer":
            items = rank(customer_hints(db, user, now, zone, guest_venue_slug=guest_venue_slug))
        elif user.role in ("owner", "staff"):
            items = rank(operator_hints(db, user, now, zone))
        elif user.role == "platform_admin":
            items = rank(admin_hints(db, now, zone))
        else:
            items = []
        return {
            "server_time": utc_naive(now).isoformat() + "Z",
            "hints": [
                {
                    "id": h.id,
                    "kind": h.kind,
                    "severity": h.severity,
                    "mood": h.mood,
                    "message": h.message,
                    "action": h.action,
                }
                for h in items
            ],
        }

    return router
