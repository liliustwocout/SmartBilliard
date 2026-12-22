from datetime import date, datetime

from sqlalchemy import Boolean, CheckConstraint, Date, DateTime, ForeignKey, Index, Integer, JSON, String, text
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column

ROLES = ("platform_admin", "owner", "staff", "customer")


class Base(DeclarativeBase):
    """Metadata riêng của phòng quản lý; không dùng chung với apps.api.models.Base."""


class Venue(Base):
    """Một quán (tenant). Mọi dữ liệu nghiệp vụ sau này đều gắn venue_id."""
    __tablename__ = "venues"
    __table_args__ = (CheckConstraint("status IN ('ACTIVE', 'SUSPENDED')"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    name: Mapped[str] = mapped_column(String(120))
    slug: Mapped[str] = mapped_column(String(60), unique=True)
    status: Mapped[str] = mapped_column(String(12), default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime)
    # Gói: BASIC / STANDARD / PREMIUM (xem plans.py). Hạn là ngày lịch giờ Việt Nam, rỗng = không hạn.
    plan: Mapped[str] = mapped_column(String(12), default="PREMIUM", server_default="PREMIUM")
    plan_expires_at: Mapped[date | None] = mapped_column(Date, nullable=True)


class User(Base):
    __tablename__ = "users"
    __table_args__ = (
        CheckConstraint("role IN ('platform_admin', 'owner', 'staff', 'customer')"),
        CheckConstraint("status IN ('ACTIVE', 'DISABLED')"),
        # Admin/chủ quán/nhân viên: tên đăng nhập duy nhất toàn hệ thống.
        Index("uq_staff_login", "login", unique=True, sqlite_where=text("role != 'customer'")),
        # Khách: duy nhất trong từng quán (cùng SĐT ở hai quán là hai tài khoản độc lập).
        Index("uq_customer_login_per_venue", "venue_id", "login", unique=True, sqlite_where=text("role = 'customer'")),
        # Admin không thuộc quán nào; các vai trò còn lại bắt buộc có quán.
        CheckConstraint("(role = 'platform_admin' AND venue_id IS NULL) OR (role != 'platform_admin' AND venue_id IS NOT NULL)"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    role: Mapped[str] = mapped_column(String(20))
    login: Mapped[str] = mapped_column(String(120))
    display_name: Mapped[str] = mapped_column(String(120))
    password_hash: Mapped[str] = mapped_column(String(255))
    venue_id: Mapped[int | None] = mapped_column(ForeignKey("venues.id"), nullable=True, index=True)
    status: Mapped[str] = mapped_column(String(12), default="ACTIVE")
    must_change_password: Mapped[bool] = mapped_column(default=False)
    failed_attempts: Mapped[int] = mapped_column(Integer, default=0)
    locked_until: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class AuthSession(Base):
    """Phiên đăng nhập. Chỉ lưu băm của token; csrf_token dùng cho request ghi."""
    __tablename__ = "auth_sessions"
    id: Mapped[int] = mapped_column(primary_key=True)
    token_hash: Mapped[str] = mapped_column(String(64), unique=True)
    csrf_token: Mapped[str] = mapped_column(String(64))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    last_seen_at: Mapped[datetime] = mapped_column(DateTime)
    expires_at: Mapped[datetime] = mapped_column(DateTime)


class AuditLog(Base):
    """Sổ ghi chỉ thêm: ai làm gì, lúc nào. Không chứa mật khẩu/token."""
    __tablename__ = "audit_log"
    id: Mapped[int] = mapped_column(primary_key=True)
    at: Mapped[datetime] = mapped_column(DateTime, index=True)
    actor_user_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    venue_id: Mapped[int | None] = mapped_column(ForeignKey("venues.id"), nullable=True, index=True)
    action: Mapped[str] = mapped_column(String(60))
    target: Mapped[str | None] = mapped_column(String(120), nullable=True)
    detail: Mapped[dict] = mapped_column(JSON, default=dict)


class BilliardTable(Base):
    __tablename__ = "billiard_tables"
    __table_args__ = (
        CheckConstraint("hourly_rate >= 0 AND hourly_rate <= 10000000"),
        CheckConstraint("status IN ('ACTIVE', 'INACTIVE')"),
        Index("uq_table_name_per_venue", "venue_id", "name", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    table_type: Mapped[str] = mapped_column(String(20), default="pool")
    hourly_rate: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime)


class PlaySession(Base):
    """Phiên chơi. Giá chốt (rate_snapshot) lúc mở bàn; tiền do backend tính khi checkout."""
    __tablename__ = "play_sessions"
    __table_args__ = (
        Index("one_active_session_per_table", "table_id", unique=True, sqlite_where=text("status = 'ACTIVE'")),
        CheckConstraint("status IN ('ACTIVE', 'PAID', 'VOID')"),
        CheckConstraint("rate_snapshot >= 0"),
        CheckConstraint("total_amount IS NULL OR total_amount >= 0"),
        CheckConstraint("prepaid_amount >= 0"),
        Index("ix_sessions_venue_started", "venue_id", "started_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    table_id: Mapped[int] = mapped_column(ForeignKey("billiard_tables.id"))
    customer_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    started_at: Mapped[datetime] = mapped_column(DateTime)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    rate_snapshot: Mapped[int] = mapped_column(Integer)
    total_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    table_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    items_amount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    billable_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    opened_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    closed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    void_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    booking_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    deposit_applied: Mapped[int | None] = mapped_column(Integer, nullable=True)
    voucher_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    voucher_discount: Mapped[int | None] = mapped_column(Integer, nullable=True)
    # Tiền khách trả trước tại quầy lúc mở bàn (hoặc nộp thêm khi đang chơi). Không đổi tổng hoá đơn;
    # lúc tính tiền quầy chỉ thu thêm phần còn thiếu hoặc trả lại phần thừa.
    prepaid_amount: Mapped[int] = mapped_column(Integer, default=0, server_default="0")


class Payment(Base):
    """Ghi nhận thanh toán thủ công (tiền mặt/chuyển khoản). Chưa có cổng thanh toán."""
    __tablename__ = "payments"
    __table_args__ = (CheckConstraint("method IN ('cash', 'transfer')"), CheckConstraint("amount >= 0"))
    id: Mapped[int] = mapped_column(primary_key=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("play_sessions.id"), unique=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    method: Mapped[str] = mapped_column(String(10))
    amount: Mapped[int] = mapped_column(Integer)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Product(Base):
    """Món/dịch vụ bán thêm trong phiên (nước uống, phấn, đồ ăn...)."""
    __tablename__ = "products"
    __table_args__ = (
        CheckConstraint("price >= 0 AND price <= 10000000"),
        CheckConstraint("status IN ('ACTIVE', 'INACTIVE')"),
        Index("uq_product_name_per_venue", "venue_id", "name", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    price: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime)
    # Nhóm tính thuế: SERVICE / FOOD_SERVICE / GOODS (xem tax.py); rỗng = chưa phân nhóm.
    tax_group: Mapped[str | None] = mapped_column(String(16), nullable=True)


class SessionItem(Base):
    """Dòng dịch vụ của một phiên; tên và giá được chốt lúc thêm."""
    __tablename__ = "session_items"
    __table_args__ = (CheckConstraint("quantity >= 1 AND quantity <= 99"), CheckConstraint("unit_price >= 0"))
    id: Mapped[int] = mapped_column(primary_key=True)
    session_id: Mapped[str] = mapped_column(ForeignKey("play_sessions.id"), index=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    product_id: Mapped[int] = mapped_column(ForeignKey("products.id"))
    name_snapshot: Mapped[str] = mapped_column(String(80))
    unit_price: Mapped[int] = mapped_column(Integer)
    quantity: Mapped[int] = mapped_column(Integer)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
    # Nhóm thuế lúc gọi món, để đổi nhóm sau này không đổi doanh thu cũ. Rỗng thì lấy nhóm hiện tại của món.
    tax_group_snapshot: Mapped[str | None] = mapped_column(String(16), nullable=True)


class VenueBookingSettings(Base):
    """Luật đặt bàn của từng quán (chủ quán chỉnh)."""
    __tablename__ = "venue_booking_settings"
    __table_args__ = (
        CheckConstraint("deposit_amount >= 0 AND deposit_amount <= 1000000"),
        CheckConstraint("hold_minutes >= 5 AND hold_minutes <= 120"),
        CheckConstraint("refund_before_minutes >= 0 AND refund_before_minutes <= 2880"),
        CheckConstraint("noshow_grace_minutes >= 5 AND noshow_grace_minutes <= 240"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    deposit_amount: Mapped[int] = mapped_column(Integer, default=50000)
    hold_minutes: Mapped[int] = mapped_column(Integer, default=15)
    refund_before_minutes: Mapped[int] = mapped_column(Integer, default=60)
    noshow_grace_minutes: Mapped[int] = mapped_column(Integer, default=30)


class VenueOpeningHours(Base):
    """Giờ mở cửa cho đặt bàn online theo từng thứ (0 = Thứ 2 … 6 = Chủ nhật, giờ quán)."""
    __tablename__ = "venue_opening_hours"
    __table_args__ = (
        CheckConstraint("weekday >= 0 AND weekday <= 6"),
        CheckConstraint("open_minute >= 0 AND open_minute < close_minute AND close_minute <= 1800"),
        CheckConstraint("open_minute % 30 = 0 AND close_minute % 30 = 0"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    weekday: Mapped[int] = mapped_column(Integer, primary_key=True)
    closed: Mapped[bool] = mapped_column(Boolean, default=False)
    open_minute: Mapped[int] = mapped_column(Integer)
    close_minute: Mapped[int] = mapped_column(Integer)


class Booking(Base):
    __tablename__ = "bookings"
    __table_args__ = (
        CheckConstraint("status IN ('PENDING', 'CONFIRMED', 'CHECKED_IN', 'CANCELLED', 'EXPIRED', 'NO_SHOW')"),
        CheckConstraint("end_at > start_at"),
        Index("ix_bookings_table_start", "table_id", "start_at"),
        Index("ix_bookings_venue_start", "venue_id", "start_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    table_id: Mapped[int] = mapped_column(ForeignKey("billiard_tables.id"))
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    start_at: Mapped[datetime] = mapped_column(DateTime)
    end_at: Mapped[datetime] = mapped_column(DateTime)
    status: Mapped[str] = mapped_column(String(12), default="PENDING")
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    cancelled_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class Deposit(Base):
    """Tiền cọc đặt bàn. Hiện chỉ có nhà cung cấp 'mock' (giả lập, không thu tiền thật)."""
    __tablename__ = "deposits"
    __table_args__ = (
        CheckConstraint("status IN ('PENDING', 'PAID', 'APPLIED', 'REFUNDED', 'FORFEITED', 'CANCELLED')"),
        CheckConstraint("amount > 0 AND applied_amount >= 0 AND refunded_amount >= 0"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    booking_id: Mapped[str] = mapped_column(ForeignKey("bookings.id"), unique=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    amount: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(12), default="PENDING")
    provider: Mapped[str] = mapped_column(String(20))
    provider_ref: Mapped[str] = mapped_column(String(60))
    applied_amount: Mapped[int] = mapped_column(Integer, default=0)
    refunded_amount: Mapped[int] = mapped_column(Integer, default=0)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    settled_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


# ---------------- Gamification ----------------

class VenueNetwork(Base):
    """IP/CIDR công cộng của quán, dùng để xác minh check-in qua wifi quán."""
    __tablename__ = "venue_networks"
    __table_args__ = (Index("uq_network_per_venue", "venue_id", "cidr", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    cidr: Mapped[str] = mapped_column(String(50))
    label: Mapped[str | None] = mapped_column(String(60), nullable=True)


class GameSettings(Base):
    __tablename__ = "game_settings"
    __table_args__ = (
        CheckConstraint("checkin_mode IN ('off', 'wifi', 'code', 'wifi_or_code', 'wifi_and_code')"),
        CheckConstraint("checkin_points >= 0 AND checkin_points <= 1000"),
        CheckConstraint("min_daily_prizes >= 0 AND min_daily_prizes <= 2"),
        CheckConstraint("max_daily_prizes >= min_daily_prizes AND max_daily_prizes <= 50"),
        CheckConstraint("expected_daily_checkins >= 1 AND expected_daily_checkins <= 1000"),
        CheckConstraint("spin_expiry_days >= 1 AND spin_expiry_days <= 14"),
        CheckConstraint("code_rotation_seconds >= 60 AND code_rotation_seconds <= 3600"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    checkin_mode: Mapped[str] = mapped_column(String(16), default="wifi")
    checkin_points: Mapped[int] = mapped_column(Integer, default=10)
    streak_milestones: Mapped[list] = mapped_column(JSON, default=list)
    wheel_enabled: Mapped[bool] = mapped_column(Boolean, default=True)
    min_daily_prizes: Mapped[int] = mapped_column(Integer, default=1)
    max_daily_prizes: Mapped[int] = mapped_column(Integer, default=2)
    expected_daily_checkins: Mapped[int] = mapped_column(Integer, default=20)
    spin_expiry_days: Mapped[int] = mapped_column(Integer, default=1)
    code_secret: Mapped[str] = mapped_column(String(64), default="")
    code_rotation_seconds: Mapped[int] = mapped_column(Integer, default=300)


class CustomerGame(Base):
    __tablename__ = "customer_game"
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    points: Mapped[int] = mapped_column(Integer, default=0)
    streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    last_checkin_day: Mapped[str | None] = mapped_column(String(10), nullable=True)


class Checkin(Base):
    __tablename__ = "checkins"
    __table_args__ = (Index("uq_checkin_per_day", "venue_id", "customer_id", "day", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[str] = mapped_column(String(10))
    method: Mapped[str] = mapped_column(String(20))
    ip: Mapped[str] = mapped_column(String(45))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class PointLedger(Base):
    """Sổ điểm chỉ thêm. (reason, ref) duy nhất theo khách nên mọi khoản cộng đều idempotent."""
    __tablename__ = "point_ledger"
    __table_args__ = (Index("uq_ledger_ref", "venue_id", "customer_id", "reason", "ref", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    delta: Mapped[int] = mapped_column(Integer)
    reason: Mapped[str] = mapped_column(String(30))
    ref: Mapped[str] = mapped_column(String(60))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class WheelPrize(Base):
    __tablename__ = "wheel_prizes"
    __table_args__ = (
        CheckConstraint("kind IN ('points', 'discount_vnd', 'free_minutes', 'gift', 'nothing')"),
        CheckConstraint("weight_bp >= 0 AND weight_bp <= 10000"),
        CheckConstraint("status IN ('ACTIVE', 'INACTIVE')"),
        CheckConstraint("value >= 0"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    kind: Mapped[str] = mapped_column(String(16))
    value: Mapped[int] = mapped_column(Integer, default=0)
    weight_bp: Mapped[int] = mapped_column(Integer)  # 10000 = 100%
    stock_remaining: Mapped[int | None] = mapped_column(Integer, nullable=True)  # None = không giới hạn
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    position: Mapped[int] = mapped_column(Integer, default=0)
    voucher_valid_days: Mapped[int] = mapped_column(Integer, default=30)


class WheelDailyPlan(Base):
    """Kế hoạch thưởng đảm bảo của một ngày: vị trí các lượt quay được định sẵn là trúng."""
    __tablename__ = "wheel_daily_plan"
    __table_args__ = (Index("uq_plan_day", "venue_id", "day", unique=True),)
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    day: Mapped[str] = mapped_column(String(10))
    expected: Mapped[int] = mapped_column(Integer)
    guaranteed: Mapped[list] = mapped_column(JSON, default=list)
    min_prizes: Mapped[int] = mapped_column(Integer)
    max_prizes: Mapped[int] = mapped_column(Integer)
    spin_count: Mapped[int] = mapped_column(Integer, default=0)
    prizes_given: Mapped[int] = mapped_column(Integer, default=0)
    guaranteed_given: Mapped[int] = mapped_column(Integer, default=0)


class SpinTicket(Base):
    __tablename__ = "spin_tickets"
    __table_args__ = (CheckConstraint("status IN ('UNUSED', 'USED', 'EXPIRED')"),)
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    day: Mapped[str] = mapped_column(String(10))
    status: Mapped[str] = mapped_column(String(8), default="UNUSED")
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    checkin_id: Mapped[int] = mapped_column(ForeignKey("checkins.id"), unique=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class SpinResult(Base):
    """Kết quả quay: lưu bản chụp giải và tỷ lệ tại thời điểm quay."""
    __tablename__ = "spin_results"
    id: Mapped[int] = mapped_column(primary_key=True)
    ticket_id: Mapped[int] = mapped_column(ForeignKey("spin_tickets.id"), unique=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    prize_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    prize_name: Mapped[str] = mapped_column(String(80))
    prize_kind: Mapped[str] = mapped_column(String(16))
    prize_value: Mapped[int] = mapped_column(Integer)
    odds_bp: Mapped[int] = mapped_column(Integer)
    spin_index: Mapped[int] = mapped_column(Integer)
    forced: Mapped[bool] = mapped_column(Boolean, default=False)
    day: Mapped[str] = mapped_column(String(10))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class Voucher(Base):
    __tablename__ = "vouchers"
    __table_args__ = (
        CheckConstraint("kind IN ('discount_vnd', 'free_minutes')"),
        CheckConstraint("status IN ('UNUSED', 'USED', 'EXPIRED')"),
        CheckConstraint("value > 0"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    code: Mapped[str] = mapped_column(String(12), unique=True)
    kind: Mapped[str] = mapped_column(String(16))
    value: Mapped[int] = mapped_column(Integer)
    label: Mapped[str] = mapped_column(String(80))
    status: Mapped[str] = mapped_column(String(8), default="UNUSED")
    expires_at: Mapped[datetime] = mapped_column(DateTime)
    source_result_id: Mapped[int | None] = mapped_column(Integer, nullable=True)
    used_session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


# ---------------- QR Matching & Xếp hạng ----------------

class TableQrToken(Base):
    """Mã QR cố định theo bàn (có thể xoay mã khi cần), tách bảng riêng để giữ nguyên schema billiard_tables."""
    __tablename__ = "table_qr_tokens"
    table_id: Mapped[int] = mapped_column(ForeignKey("billiard_tables.id"), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    code: Mapped[str] = mapped_column(String(24), unique=True, index=True)
    rotated_at: Mapped[datetime] = mapped_column(DateTime)


class VenueMatchSettings(Base):
    """Cài đặt thi đấu QR theo từng quán (tách bảng riêng để giữ nguyên schema venues)."""
    __tablename__ = "venue_match_settings"
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    allow_friendly: Mapped[bool] = mapped_column(Boolean, default=True)
    allow_guest_qr: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class Match(Base):
    """Trận thi đấu qua QR tại bàn. Độc lập với tính tiền phiên chơi."""
    __tablename__ = "matches"
    __table_args__ = (
        CheckConstraint("game_type IN ('pool_8', 'pool_9', 'pool_10', 'carom', 'snooker')"),
        CheckConstraint("mode IN ('ranked', 'friendly')"),
        CheckConstraint("race_to >= 1 AND race_to <= 21"),
        CheckConstraint("status IN ('WAITING', 'IN_PROGRESS', 'PENDING_CONFIRM', 'COMPLETED', 'DISPUTED', 'CANCELLED', 'EXPIRED')"),
        CheckConstraint("score1 >= 0 AND score1 <= 99 AND score2 >= 0 AND score2 <= 99"),
        Index(
            "one_active_match_per_table",
            "table_id",
            unique=True,
            sqlite_where=text("status IN ('WAITING', 'IN_PROGRESS', 'PENDING_CONFIRM')"),
        ),
        Index("ix_matches_venue_status", "venue_id", "status"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    table_id: Mapped[int] = mapped_column(ForeignKey("billiard_tables.id"), index=True)
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    game_type: Mapped[str] = mapped_column(String(16), default="pool_8")
    mode: Mapped[str] = mapped_column(String(16), default="ranked")
    race_to: Mapped[int] = mapped_column(Integer, default=5)
    status: Mapped[str] = mapped_column(String(20), default="WAITING")
    player1_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    player2_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True, index=True)
    score1: Mapped[int] = mapped_column(Integer, default=0)
    score2: Mapped[int] = mapped_column(Integer, default=0)
    winner_id: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    submitted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    submitted_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    confirm_deadline_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    confirmed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    confirm_method: Mapped[str | None] = mapped_column(String(16), nullable=True)
    dispute_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    join_code: Mapped[str] = mapped_column(String(10), index=True)
    open_challenge: Mapped[bool] = mapped_column(Boolean, default=False)
    created_at: Mapped[datetime] = mapped_column(DateTime)
    started_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    ended_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


class PlayerRating(Base):
    """Bảng điểm Elo của cơ thủ tại từng quán."""
    __tablename__ = "player_ratings"
    __table_args__ = (
        CheckConstraint("elo >= 100"),
        CheckConstraint("matches_played >= 0 AND wins >= 0 AND losses >= 0"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    elo: Mapped[int] = mapped_column(Integer, default=1000)
    matches_played: Mapped[int] = mapped_column(Integer, default=0)
    wins: Mapped[int] = mapped_column(Integer, default=0)
    losses: Mapped[int] = mapped_column(Integer, default=0)
    win_streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class PlayerDisciplineRating(Base):
    """Bảng điểm Elo tách theo từng bộ môn (pool/carom/snooker) tại từng quán."""
    __tablename__ = "player_discipline_ratings"
    __table_args__ = (
        CheckConstraint("discipline IN ('pool', 'carom', 'snooker')"),
        CheckConstraint("elo >= 100"),
        CheckConstraint("matches_played >= 0 AND wins >= 0 AND losses >= 0"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    discipline: Mapped[str] = mapped_column(String(16), primary_key=True)
    elo: Mapped[int] = mapped_column(Integer, default=1000)
    matches_played: Mapped[int] = mapped_column(Integer, default=0)
    wins: Mapped[int] = mapped_column(Integer, default=0)
    losses: Mapped[int] = mapped_column(Integer, default=0)
    win_streak: Mapped[int] = mapped_column(Integer, default=0)
    best_streak: Mapped[int] = mapped_column(Integer, default=0)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class MatchRatingLedger(Base):
    """Sổ biến động Elo theo trận; ràng buộc duy nhất (match_id, customer_id) chống cộng trùng."""
    __tablename__ = "match_rating_ledger"
    __table_args__ = (
        Index("uq_rating_ledger_match_player", "match_id", "customer_id", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    match_id: Mapped[str] = mapped_column(ForeignKey("matches.id"), index=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    customer_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    elo_before: Mapped[int] = mapped_column(Integer)
    elo_delta: Mapped[int] = mapped_column(Integer)
    elo_after: Mapped[int] = mapped_column(Integer)
    created_at: Mapped[datetime] = mapped_column(DateTime)


# ---------------- Bản chơi thử ----------------

class GuestTrialState(Base):
    """Dữ liệu mô phỏng của một khách chơi thử, tách khỏi mọi bảng vận hành (xem trial.py)."""
    __tablename__ = "guest_trials"
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    data: Mapped[dict] = mapped_column(JSON, default=dict)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


# ---------------- Highlight Edge <-> Cloud ----------------

class VenueEdgeAgent(Base):
    """Máy Edge đặt tại quán để cắt clip Highlight cục bộ và đẩy MP4 lên Cloud."""
    __tablename__ = "venue_edge_agents"
    __table_args__ = (
        CheckConstraint("status IN ('ACTIVE', 'REVOKED')"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    name: Mapped[str] = mapped_column(String(80))
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, index=True)
    status: Mapped[str] = mapped_column(String(12), default="ACTIVE")
    highlight_enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    last_seen_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class VenueHighlightClip(Base):
    """Yêu cầu và tệp MP4 Highlight gắn với bàn/trận đấu QR tại quán."""
    __tablename__ = "venue_highlight_clips"
    __table_args__ = (
        CheckConstraint("status IN ('QUEUED', 'PROCESSING', 'READY', 'FAILED', 'EXPIRED')"),
        CheckConstraint("pre_seconds >= 3 AND pre_seconds <= 60"),
        CheckConstraint("post_seconds >= 0 AND post_seconds <= 15"),
        Index("ix_venue_highlights_venue_created", "venue_id", "created_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    table_id: Mapped[int] = mapped_column(ForeignKey("billiard_tables.id"), index=True)
    match_id: Mapped[str | None] = mapped_column(ForeignKey("matches.id"), nullable=True, index=True)
    session_id: Mapped[str | None] = mapped_column(String(36), nullable=True)
    requested_by: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    edge_agent_id: Mapped[int | None] = mapped_column(ForeignKey("venue_edge_agents.id"), nullable=True)
    status: Mapped[str] = mapped_column(String(16), default="QUEUED")
    pre_seconds: Mapped[int] = mapped_column(Integer, default=20)
    post_seconds: Mapped[int] = mapped_column(Integer, default=3)
    duration_seconds: Mapped[float | None] = mapped_column(nullable=True)
    size_bytes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    storage_key: Mapped[str | None] = mapped_column(String(160), nullable=True)
    share_token: Mapped[str | None] = mapped_column(String(32), unique=True, nullable=True)
    error_message: Mapped[str | None] = mapped_column(String(200), nullable=True)
    requested_at: Mapped[datetime] = mapped_column(DateTime)
    completed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    expires_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


# ---------------- Cảnh báo vận hành (Telegram) ----------------

class VenueAlertSettings(Base):
    """Cấu hình nhận cảnh báo theo quán (tắt mặc định để đảm bảo chủ động bật)."""
    __tablename__ = "venue_alert_settings"
    __table_args__ = (
        CheckConstraint("cooldown_seconds >= 30 AND cooldown_seconds <= 86400"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    enabled: Mapped[bool] = mapped_column(Boolean, default=False)
    notify_unbilled: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_camera_offline: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_session_void: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_start_backdate: Mapped[bool] = mapped_column(Boolean, default=True)
    notify_match_dispute: Mapped[bool] = mapped_column(Boolean, default=True)
    include_snapshot: Mapped[bool] = mapped_column(Boolean, default=False)
    cooldown_seconds: Mapped[int] = mapped_column(Integer, default=600)


class VenueAlertChannel(Base):
    """Kênh nhận cảnh báo của quán (hiện hỗ trợ Telegram Bot API, sẵn sàng mở rộng Zalo OA)."""
    __tablename__ = "venue_alert_channels"
    __table_args__ = (
        CheckConstraint("channel_type IN ('telegram')"),
        CheckConstraint("status IN ('PENDING', 'ACTIVE', 'DISABLED')"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    channel_type: Mapped[str] = mapped_column(String(20), default="telegram")
    label: Mapped[str] = mapped_column(String(80))
    recipient_id: Mapped[str | None] = mapped_column(String(64), nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="PENDING")
    link_code: Mapped[str | None] = mapped_column(String(32), unique=True, nullable=True, index=True)
    link_expires_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class AlertDelivery(Base):
    """Nhật ký gửi cảnh báo và khoá chống gửi trùng (dedupe_key + cooldown)."""
    __tablename__ = "alert_deliveries"
    __table_args__ = (
        CheckConstraint("status IN ('SENT', 'FAILED', 'SUPPRESSED')"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    channel_id: Mapped[int | None] = mapped_column(
        ForeignKey("venue_alert_channels.id", ondelete="SET NULL"),
        nullable=True,
    )
    event_type: Mapped[str] = mapped_column(String(32), index=True)
    dedupe_key: Mapped[str | None] = mapped_column(String(120), nullable=True, index=True)
    title: Mapped[str] = mapped_column(String(160))
    body: Mapped[str] = mapped_column(String(1000))
    has_photo: Mapped[bool] = mapped_column(Boolean, default=False)
    status: Mapped[str] = mapped_column(String(16))
    attempts: Mapped[int] = mapped_column(Integer, default=1)
    error_message: Mapped[str | None] = mapped_column(String(250), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime, index=True)
    sent_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)


# ---------------- Quản lý nhân viên, ca làm, chấm công & giao ca ----------------

class StaffProfile(Base):
    """Hồ sơ mở rộng, chức danh, mức lương tham chiếu và phân quyền chi tiết của nhân viên (tách khỏi users)."""
    __tablename__ = "staff_profiles"
    __table_args__ = (
        CheckConstraint("position IN ('attendant', 'cashier', 'shift_manager', 'custom')"),
        CheckConstraint("wage_type IN ('per_shift', 'monthly', 'hourly')"),
        CheckConstraint("wage_rate >= 0 AND wage_rate <= 100000000"),
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    position: Mapped[str] = mapped_column(String(24), default="cashier")
    phone: Mapped[str | None] = mapped_column(String(20), nullable=True)
    wage_type: Mapped[str] = mapped_column(String(12), default="per_shift")
    wage_rate: Mapped[int] = mapped_column(Integer, default=0)
    permissions: Mapped[dict] = mapped_column(JSON, default=dict)
    hired_date: Mapped[str | None] = mapped_column(String(10), nullable=True)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class VenueStaffSettings(Base):
    """Cài đặt chấm công & ngưỡng cảnh báo lệch két theo quán."""
    __tablename__ = "venue_staff_settings"
    __table_args__ = (
        CheckConstraint("attendance_mode IN ('any', 'wifi')"),
        CheckConstraint("late_grace_minutes >= 0 AND late_grace_minutes <= 60"),
        CheckConstraint("early_leave_grace_minutes >= 0 AND early_leave_grace_minutes <= 60"),
        CheckConstraint("handover_variance_alert_vnd >= 0 AND handover_variance_alert_vnd <= 10000000"),
    )
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    attendance_mode: Mapped[str] = mapped_column(String(12), default="any")
    late_grace_minutes: Mapped[int] = mapped_column(Integer, default=10)
    early_leave_grace_minutes: Mapped[int] = mapped_column(Integer, default=10)
    require_clock_in_to_operate: Mapped[bool] = mapped_column(Boolean, default=False)
    handover_variance_alert_vnd: Mapped[int] = mapped_column(Integer, default=50000)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class ShiftTemplate(Base):
    """Khung ca mẫu của quán (hỗ trợ ca qua nửa đêm tới 06:00 hôm sau: end_minute <= 1800)."""
    __tablename__ = "shift_templates"
    __table_args__ = (
        CheckConstraint("start_minute >= 0 AND start_minute < 1440"),
        CheckConstraint("end_minute > start_minute AND end_minute <= 1800"),
        CheckConstraint("status IN ('ACTIVE', 'INACTIVE')"),
        Index("uq_shift_template_name_per_venue", "venue_id", "name", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    name: Mapped[str] = mapped_column(String(60))
    start_minute: Mapped[int] = mapped_column(Integer)
    end_minute: Mapped[int] = mapped_column(Integer)
    status: Mapped[str] = mapped_column(String(10), default="ACTIVE")
    created_at: Mapped[datetime] = mapped_column(DateTime)


class ShiftSchedule(Base):
    """Lịch phân ca của nhân viên theo ngày (giờ quán). Chốt snapshot tên & giờ ca lúc phân."""
    __tablename__ = "shift_schedules"
    __table_args__ = (
        CheckConstraint("start_minute >= 0 AND start_minute < 1440"),
        CheckConstraint("end_minute > start_minute AND end_minute <= 1800"),
        Index("uq_schedule_staff_date_start", "venue_id", "user_id", "work_date", "start_minute", unique=True),
        Index("ix_schedules_venue_date", "venue_id", "work_date"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    shift_template_id: Mapped[int | None] = mapped_column(ForeignKey("shift_templates.id"), nullable=True)
    shift_name: Mapped[str] = mapped_column(String(60))
    work_date: Mapped[str] = mapped_column(String(10))
    start_minute: Mapped[int] = mapped_column(Integer)
    end_minute: Mapped[int] = mapped_column(Integer)
    note: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class AttendanceLog(Base):
    """Bản ghi chấm công vào/tan ca. Mỗi nhân viên tối đa 1 ca OPEN tại một thời điểm."""
    __tablename__ = "attendance_logs"
    __table_args__ = (
        CheckConstraint("status IN ('OPEN', 'CLOSED', 'ADJUSTED')"),
        CheckConstraint("clock_in_method IN ('web', 'wifi', 'owner_manual')"),
        CheckConstraint("wage_type_snapshot IN ('per_shift', 'monthly', 'hourly')"),
        CheckConstraint("late_minutes >= 0 AND early_leave_minutes >= 0 AND wage_rate_snapshot >= 0 AND estimated_pay_vnd >= 0"),
        Index("one_open_attendance_per_staff", "user_id", unique=True, sqlite_where=text("status = 'OPEN'")),
        Index("ix_attendance_venue_date", "venue_id", "work_date"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), index=True)
    schedule_id: Mapped[int | None] = mapped_column(ForeignKey("shift_schedules.id"), nullable=True)
    work_date: Mapped[str] = mapped_column(String(10))
    clock_in_at: Mapped[datetime] = mapped_column(DateTime)
    clock_out_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="OPEN")
    clock_in_method: Mapped[str] = mapped_column(String(16), default="web")
    clock_in_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    clock_out_ip: Mapped[str | None] = mapped_column(String(45), nullable=True)
    late_minutes: Mapped[int] = mapped_column(Integer, default=0)
    early_leave_minutes: Mapped[int] = mapped_column(Integer, default=0)
    worked_minutes: Mapped[int | None] = mapped_column(Integer, nullable=True)
    wage_type_snapshot: Mapped[str] = mapped_column(String(12), default="per_shift")
    wage_rate_snapshot: Mapped[int] = mapped_column(Integer, default=0)
    estimated_pay_vnd: Mapped[int] = mapped_column(Integer, default=0)
    note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    adjusted_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    adjust_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)
    created_at: Mapped[datetime] = mapped_column(DateTime)


class ShiftHandover(Base):
    """Bàn giao két thu ngân chung theo quán (tối đa 1 phiên két OPEN mỗi quán)."""
    __tablename__ = "shift_handovers"
    __table_args__ = (
        CheckConstraint("status IN ('OPEN', 'SUBMITTED', 'APPROVED', 'FLAGGED')"),
        CheckConstraint("opening_cash_vnd >= 0 AND expected_cash_vnd >= 0 AND expected_transfer_vnd >= 0"),
        CheckConstraint("actual_cash_vnd IS NULL OR actual_cash_vnd >= 0"),
        Index("one_open_handover_per_venue", "venue_id", unique=True, sqlite_where=text("status = 'OPEN'")),
        Index("ix_handovers_venue_opened", "venue_id", "opened_at"),
    )
    id: Mapped[str] = mapped_column(String(36), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    opened_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    closed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    received_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    opened_at: Mapped[datetime] = mapped_column(DateTime)
    closed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    status: Mapped[str] = mapped_column(String(12), default="OPEN")
    opening_cash_vnd: Mapped[int] = mapped_column(Integer, default=0)
    expected_cash_vnd: Mapped[int] = mapped_column(Integer, default=0)
    expected_transfer_vnd: Mapped[int] = mapped_column(Integer, default=0)
    sessions_paid_count: Mapped[int] = mapped_column(Integer, default=0)
    sessions_voided_count: Mapped[int] = mapped_column(Integer, default=0)
    actual_cash_vnd: Mapped[int | None] = mapped_column(Integer, nullable=True)
    variance_vnd: Mapped[int | None] = mapped_column(Integer, nullable=True)
    handover_note: Mapped[str | None] = mapped_column(String(300), nullable=True)
    reviewed_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    reviewed_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    review_note: Mapped[str | None] = mapped_column(String(300), nullable=True)


class VenuePayrollSettings(Base):
    """Vùng lương tối thiểu và ngày lễ hưởng lương của quán."""
    __tablename__ = "venue_payroll_settings"
    __table_args__ = (CheckConstraint("region IN ('1', '2', '3', '4')"),)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    region: Mapped[str] = mapped_column(String(1), default="1")
    holidays: Mapped[list] = mapped_column(JSON, default=list)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class StaffPayrollProfile(Base):
    """Thông tin tính lương của nhân viên, tách khỏi hồ sơ vì chỉ chủ quán được xem."""
    __tablename__ = "staff_payroll_profiles"
    __table_args__ = (
        CheckConstraint("contract IN ('none', 'lt1m', 'm1_3', 'ge3m')"),
        CheckConstraint("standard_days BETWEEN 1 AND 31"),
        CheckConstraint("insurance_salary >= 0 AND dependants >= 0"),
    )
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), index=True)
    contract: Mapped[str] = mapped_column(String(8), default="none")
    full_time: Mapped[bool] = mapped_column(Boolean, default=False)
    standard_days: Mapped[int] = mapped_column(Integer, default=26)
    insured: Mapped[bool] = mapped_column(Boolean, default=False)
    insurance_salary: Mapped[int] = mapped_column(Integer, default=0)
    dependants: Mapped[int] = mapped_column(Integer, default=0)
    no_withholding: Mapped[bool] = mapped_column(Boolean, default=False)
    night_included: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class PayrollRun(Base):
    """Kỳ lương tháng của quán. Khi chốt, số liệu nằm ở PayrollEntry.snapshot và không tính lại."""
    __tablename__ = "payroll_runs"
    __table_args__ = (
        CheckConstraint("status IN ('DRAFT', 'FINALIZED', 'PAID')"),
        Index("uq_payroll_run_month", "venue_id", "month", unique=True),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    month: Mapped[str] = mapped_column(String(7))
    status: Mapped[str] = mapped_column(String(12), default="DRAFT")
    rules_snapshot: Mapped[dict | None] = mapped_column(JSON, nullable=True)
    finalized_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    finalized_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    paid_at: Mapped[datetime | None] = mapped_column(DateTime, nullable=True)
    paid_by: Mapped[int | None] = mapped_column(ForeignKey("users.id"), nullable=True)
    reopen_reason: Mapped[str | None] = mapped_column(String(200), nullable=True)


class PayrollEntry(Base):
    """Phần chủ quán nhập cho một nhân viên trong kỳ, và phiếu lương đã chốt (snapshot)."""
    __tablename__ = "payroll_entries"
    __table_args__ = (CheckConstraint("paid_leave_days BETWEEN 0 AND 31"),)
    run_id: Mapped[int] = mapped_column(ForeignKey("payroll_runs.id"), primary_key=True)
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"), primary_key=True, index=True)
    paid_leave_days: Mapped[int] = mapped_column(Integer, default=0)
    rest_dates: Mapped[list] = mapped_column(JSON, default=list)
    approved_overtime: Mapped[list] = mapped_column(JSON, default=list)
    snapshot: Mapped[dict | None] = mapped_column(JSON(none_as_null=True), nullable=True)


class PayrollAdjustment(Base):
    """Khoản cộng/trừ trong kỳ. Không có loại phạt tiền: luật không cho phạt tiền thay kỷ luật."""
    __tablename__ = "payroll_adjustments"
    __table_args__ = (
        CheckConstraint("kind IN ('BONUS', 'ALLOWANCE', 'CORRECTION', 'ADVANCE', 'DAMAGE')"),
        CheckConstraint("kind = 'CORRECTION' OR amount > 0"),
        Index("ix_payroll_adjustments_run_user", "run_id", "user_id"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    run_id: Mapped[int] = mapped_column(ForeignKey("payroll_runs.id"))
    user_id: Mapped[int] = mapped_column(ForeignKey("users.id"))
    kind: Mapped[str] = mapped_column(String(12))
    amount: Mapped[int] = mapped_column(Integer)
    note: Mapped[str] = mapped_column(String(200), default="")
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


# ---------------- Thuế hộ kinh doanh ----------------

class VenueTaxProfile(Base):
    """Thông tin người nộp thuế và cách tính chủ quán đã chọn."""
    __tablename__ = "venue_tax_profiles"
    __table_args__ = (CheckConstraint("pit_method IN ('REVENUE', 'INCOME')"),)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"), primary_key=True)
    taxpayer_name: Mapped[str] = mapped_column(String(120), default="")
    tax_code: Mapped[str] = mapped_column(String(14), default="")
    business_address: Mapped[str] = mapped_column(String(200), default="")
    pit_method: Mapped[str] = mapped_column(String(8), default="REVENUE")
    reduction_confirmed: Mapped[bool] = mapped_column(Boolean, default=False)
    updated_at: Mapped[datetime] = mapped_column(DateTime)


class TaxRevenueEntry(Base):
    """Doanh thu ngoài app của cùng mã số thuế (cơ sở khác, các tháng trước khi dùng app)."""
    __tablename__ = "tax_revenue_entries"
    __table_args__ = (
        CheckConstraint("tax_group IN ('SERVICE', 'FOOD_SERVICE', 'GOODS')"),
        CheckConstraint("amount >= 0"),
        Index("ix_tax_revenue_venue_month", "venue_id", "month"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    month: Mapped[str] = mapped_column(String(7))
    tax_group: Mapped[str] = mapped_column(String(16))
    amount: Mapped[int] = mapped_column(Integer)
    note: Mapped[str] = mapped_column(String(200), default="")
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class TaxCostEntry(Base):
    """Chi phí theo tháng, chỉ dùng khi tính thuế theo thu nhập. Quỹ lương lấy từ kỳ lương đã chốt."""
    __tablename__ = "tax_cost_entries"
    __table_args__ = (
        CheckConstraint("category IN ('RENT', 'UTILITIES', 'PURCHASE', 'REPAIR', 'OTHER')"),
        CheckConstraint("amount > 0"),
        Index("ix_tax_cost_venue_month", "venue_id", "month"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    month: Mapped[str] = mapped_column(String(7))
    category: Mapped[str] = mapped_column(String(10))
    amount: Mapped[int] = mapped_column(Integer)
    has_invoice: Mapped[bool] = mapped_column(Boolean)
    note: Mapped[str] = mapped_column(String(200), default="")
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)


class TaxPayment(Base):
    """Số thuế chủ quán tự ghi là đã nộp. App không nộp thay."""
    __tablename__ = "tax_payments"
    __table_args__ = (
        CheckConstraint("quarter BETWEEN 1 AND 4"),
        CheckConstraint("tax IN ('VAT', 'PIT')"),
        CheckConstraint("amount > 0"),
        Index("ix_tax_payments_venue_year", "venue_id", "year"),
    )
    id: Mapped[int] = mapped_column(primary_key=True)
    venue_id: Mapped[int] = mapped_column(ForeignKey("venues.id"))
    year: Mapped[int] = mapped_column(Integer)
    quarter: Mapped[int] = mapped_column(Integer)
    tax: Mapped[str] = mapped_column(String(3))
    amount: Mapped[int] = mapped_column(Integer)
    paid_on: Mapped[date] = mapped_column(Date)
    note: Mapped[str] = mapped_column(String(200), default="")
    created_by: Mapped[int] = mapped_column(ForeignKey("users.id"))
    created_at: Mapped[datetime] = mapped_column(DateTime)
