"""API quản lý nhân viên (Đợt 1–3): hồ sơ & phân quyền, khung ca, phân ca, chấm công, bảng công CSV và giao ca két chung."""
import csv
import io
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Callable, Literal
from uuid import uuid4
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.responses import Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select, update
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from apps.manage_api.admin import temp_password
from apps.manage_api.auth import Principal, audit, utc_naive
from apps.manage_api.models import (
    AttendanceLog,
    AuthSession,
    Payment,
    PlaySession,
    ShiftHandover,
    ShiftSchedule,
    ShiftTemplate,
    StaffProfile,
    User,
    VenueNetwork,
    VenueStaffSettings,
)
from apps.manage_api.netutil import client_ip as resolve_client_ip, ip_in_networks
from apps.manage_api.payroll_api import estimated_base, payroll_status, standard_days_by_user
from apps.manage_api.report_api import csv_safe
from apps.manage_api.security import hash_password
from apps.manage_api.staff_ops import (
    ALL_PERMISSIONS,
    DEFAULT_STAFF_SETTINGS,
    POSITION_LABEL,
    POSITION_PRESETS,
    WAGE_LABEL,
    compute_early_leave_minutes,
    compute_estimated_pay,
    compute_late_minutes,
    compute_worked_minutes,
    match_position_for_permissions,
    pick_matching_schedule,
    preset_permissions,
    resolve_permissions,
    sanitize_permissions,
    schedules_overlap,
    shift_utc_bounds,
)
from apps.manage_api.textutil import PHONE_RE, fold, normalize_phone

PositionType = Literal["attendant", "cashier", "shift_manager", "custom"]
WageType = Literal["per_shift", "monthly", "hourly"]
AttendanceMode = Literal["any", "wifi"]

MAX_WAGE = 100_000_000
MAX_CASH = 1_000_000_000
MAX_RANGE_DAYS = 366
MAX_SCHEDULE_RANGE_DAYS = 62


class StaffCreate(BaseModel):
    login: str = Field(min_length=3, max_length=120)
    display_name: str = Field(min_length=1, max_length=120)
    position: PositionType = "cashier"
    phone: str | None = Field(default=None, max_length=20)
    wage_type: WageType = "per_shift"
    wage_rate: int = Field(default=0, ge=0, le=MAX_WAGE)
    hired_date: str | None = Field(default=None, max_length=10)
    note: str | None = Field(default=None, max_length=300)
    permissions: dict[str, bool] | None = None


class StaffUpdate(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=120)
    status: Literal["ACTIVE", "DISABLED"] | None = None
    position: PositionType | None = None
    phone: str | None = Field(default=None, max_length=20)
    wage_type: WageType | None = None
    wage_rate: int | None = Field(default=None, ge=0, le=MAX_WAGE)
    hired_date: str | None = Field(default=None, max_length=10)
    note: str | None = Field(default=None, max_length=300)
    permissions: dict[str, bool] | None = None


class StaffSettingsBody(BaseModel):
    attendance_mode: AttendanceMode = "any"
    late_grace_minutes: int = Field(default=10, ge=0, le=60)
    early_leave_grace_minutes: int = Field(default=10, ge=0, le=60)
    require_clock_in_to_operate: bool = False
    handover_variance_alert_vnd: int = Field(default=50000, ge=0, le=10_000_000)


class ShiftTemplateCreate(BaseModel):
    name: str = Field(min_length=1, max_length=60)
    start_minute: int = Field(ge=0, lt=1440)
    end_minute: int = Field(gt=0, le=1800)


class ShiftTemplateUpdate(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=60)
    start_minute: int | None = Field(default=None, ge=0, lt=1440)
    end_minute: int | None = Field(default=None, gt=0, le=1800)
    status: Literal["ACTIVE", "INACTIVE"] | None = None


class ScheduleCreate(BaseModel):
    user_id: int
    work_date: str = Field(min_length=10, max_length=10)
    shift_template_id: int | None = None
    shift_name: str | None = Field(default=None, max_length=60)
    start_minute: int | None = Field(default=None, ge=0, lt=1440)
    end_minute: int | None = Field(default=None, gt=0, le=1800)
    note: str | None = Field(default=None, max_length=200)


class CopyWeekBody(BaseModel):
    source_week_start: str = Field(min_length=10, max_length=10)
    target_week_start: str = Field(min_length=10, max_length=10)


class ClockBody(BaseModel):
    note: str | None = Field(default=None, max_length=300)


class ManualAttendanceBody(BaseModel):
    user_id: int
    clock_in_at: datetime
    clock_out_at: datetime
    schedule_id: int | None = None
    adjust_reason: str = Field(min_length=3, max_length=200)
    note: str | None = Field(default=None, max_length=300)
    estimated_pay_vnd: int | None = Field(default=None, ge=0, le=MAX_WAGE)


class AdjustAttendanceBody(BaseModel):
    clock_in_at: datetime | None = None
    clock_out_at: datetime | None = None
    adjust_reason: str = Field(min_length=3, max_length=200)
    note: str | None = Field(default=None, max_length=300)
    estimated_pay_vnd: int | None = Field(default=None, ge=0, le=MAX_WAGE)


class HandoverOpenBody(BaseModel):
    opening_cash_vnd: int = Field(ge=0, le=MAX_CASH)
    note: str | None = Field(default=None, max_length=300)


class HandoverCloseBody(BaseModel):
    actual_cash_vnd: int = Field(ge=0, le=MAX_CASH)
    received_by: int | None = None
    note: str | None = Field(default=None, max_length=300)


class HandoverReviewBody(BaseModel):
    status: Literal["APPROVED", "FLAGGED"]
    review_note: str | None = Field(default=None, max_length=300)


def _iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def _clean_date(raw: str | None, field_name: str = "Ngày") -> str | None:
    if raw is None:
        return None
    stripped = raw.strip()
    if not stripped:
        return None
    try:
        return date.fromisoformat(stripped).isoformat()
    except ValueError:
        raise HTTPException(400, f"{field_name} không hợp lệ (định dạng YYYY-MM-DD).")


def _clean_phone(raw: str | None) -> str | None:
    if raw is None:
        return None
    stripped = raw.strip()
    if not stripped:
        return None
    phone = normalize_phone(stripped)
    if not PHONE_RE.fullmatch(phone):
        raise HTTPException(400, "Số điện thoại cần đủ 10 chữ số, bắt đầu bằng 0.")
    return phone


def _to_utc_naive(dt: datetime) -> datetime:
    return utc_naive(dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc))


def build_staff_api(
    get_db: Callable,
    require_venue_roles: Callable,
    require_venue_permission: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
    trusted_proxies: tuple[str, ...] = (),
    on_alert: Callable[..., None] | None = None,
) -> APIRouter:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["staff"])
    zone = ZoneInfo(timezone_name)
    Db = Annotated[Session, Depends(get_db)]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]
    Operator = Annotated[Principal, Depends(require_venue_roles("owner", "staff"))]
    StaffOnly = Annotated[Principal, Depends(require_venue_roles("staff"))]
    CheckoutPerm = Annotated[Principal, Depends(require_venue_permission("checkout"))]

    def local_today(now: datetime | None = None) -> date:
        current = now or now_fn()
        return current.astimezone(zone).date()

    def local_dt(value: datetime) -> datetime:
        return value.replace(tzinfo=timezone.utc).astimezone(zone)

    def req_ip(request: Request) -> str:
        peer = request.client.host if request.client else None
        return resolve_client_ip(peer, request.headers.get("x-forwarded-for"), trusted_proxies) or ""

    def revoke_sessions(db: Session, user_id: int) -> int:
        rows = db.scalars(select(AuthSession).where(AuthSession.user_id == user_id)).all()
        for sess in rows:
            db.delete(sess)
        return len(rows)

    def staff_or_404(db: Session, venue_id: int, user_id: int) -> User:
        user = db.get(User, user_id)
        if user is None or user.venue_id != venue_id or user.role != "staff":
            raise HTTPException(404, "Không tìm thấy nhân viên.")
        return user

    def get_settings_values(db: Session, venue_id: int) -> dict:
        row = db.get(VenueStaffSettings, venue_id)
        if row is None:
            return dict(DEFAULT_STAFF_SETTINGS)
        return {
            "attendance_mode": row.attendance_mode,
            "late_grace_minutes": row.late_grace_minutes,
            "early_leave_grace_minutes": row.early_leave_grace_minutes,
            "require_clock_in_to_operate": row.require_clock_in_to_operate,
            "handover_variance_alert_vnd": row.handover_variance_alert_vnd,
        }

    def ensure_profile(db: Session, user: User, now: datetime) -> StaffProfile:
        profile = db.get(StaffProfile, user.id)
        if profile is None:
            profile = StaffProfile(
                user_id=user.id,
                venue_id=user.venue_id,
                position="cashier",
                wage_type="per_shift",
                wage_rate=0,
                permissions=preset_permissions("cashier"),
                updated_at=utc_naive(now),
            )
            db.add(profile)
            db.flush()
        return profile

    def staff_view(
        user: User,
        profile: StaffProfile | None,
        now_naive: datetime,
        *,
        active_sessions_count: int = 0,
        last_seen_at: datetime | None = None,
        open_attendance: AttendanceLog | None = None,
    ) -> dict:
        pos = profile.position if profile else "cashier"
        perms = resolve_permissions("staff", pos, profile.permissions if profile else None)
        locked = bool(user.locked_until and user.locked_until > now_naive)
        return {
            "id": user.id,
            "login": user.login,
            "display_name": user.display_name,
            "status": user.status,
            "must_change_password": user.must_change_password,
            "created_at": _iso(user.created_at),
            "position": pos,
            "phone": profile.phone if profile else None,
            "wage_type": profile.wage_type if profile else "per_shift",
            "wage_rate": profile.wage_rate if profile else 0,
            "hired_date": profile.hired_date if profile else None,
            "note": profile.note if profile else None,
            "permissions": perms,
            "is_locked_login": locked,
            "locked_until": _iso(user.locked_until) if locked else None,
            "active_sessions_count": active_sessions_count,
            "last_seen_at": _iso(last_seen_at),
            "on_shift": open_attendance is not None,
            "current_clock_in_at": _iso(open_attendance.clock_in_at) if open_attendance else None,
        }

    def load_staff_extras(db: Session, venue_id: int, user_ids: list[int], now_naive: datetime):
        if not user_ids:
            return {}, {}, {}, {}
        profiles = {
            p.user_id: p
            for p in db.scalars(select(StaffProfile).where(StaffProfile.user_id.in_(user_ids))).all()
        }
        sess_rows = db.execute(
            select(AuthSession.user_id, func.count(AuthSession.id), func.max(AuthSession.last_seen_at))
            .where(AuthSession.user_id.in_(user_ids), AuthSession.expires_at > now_naive)
            .group_by(AuthSession.user_id)
        ).all()
        sess_counts = {uid: int(cnt) for uid, cnt, _ in sess_rows}
        last_seen = {uid: seen for uid, _, seen in sess_rows}
        open_att = {
            a.user_id: a
            for a in db.scalars(
                select(AttendanceLog).where(
                    AttendanceLog.venue_id == venue_id,
                    AttendanceLog.user_id.in_(user_ids),
                    AttendanceLog.status == "OPEN",
                )
            ).all()
        }
        return profiles, sess_counts, last_seen, open_att

    # =========================================================================
    # ĐỢT 1: HỒ SƠ NHÂN VIÊN, PHIÊN ĐĂNG NHẬP & PHÂN QUYỀN
    # =========================================================================

    @router.get("/staff")
    def list_staff(
        venue_id: int,
        _: OwnerOnly,
        db: Db,
        q: str = "",
        status: Literal["ACTIVE", "DISABLED", "LOCKED"] | None = None,
        position: PositionType | None = None,
    ):
        now_naive = utc_naive(now_fn())
        users = db.scalars(
            select(User).where(User.venue_id == venue_id, User.role == "staff").order_by(User.id)
        ).all()
        profiles, sess_counts, last_seen, open_att = load_staff_extras(db, venue_id, [u.id for u in users], now_naive)
        needle = fold(q.strip()) if q.strip() else ""
        result = []
        for u in users:
            prof = profiles.get(u.id)
            item = staff_view(
                u,
                prof,
                now_naive,
                active_sessions_count=sess_counts.get(u.id, 0),
                last_seen_at=last_seen.get(u.id),
                open_attendance=open_att.get(u.id),
            )
            if status == "LOCKED" and not item["is_locked_login"]:
                continue
            if status in ("ACTIVE", "DISABLED") and item["status"] != status:
                continue
            if position and item["position"] != position:
                continue
            if needle:
                hay = " ".join([
                    fold(item["display_name"]),
                    fold(item["login"]),
                    fold(item["phone"] or ""),
                ])
                if needle not in hay:
                    continue
            result.append(item)
        return result

    @router.post("/staff", status_code=201)
    def create_staff(venue_id: int, body: StaffCreate, principal: OwnerOnly, db: Db):
        login = body.login.strip().lower()
        name = body.display_name.strip()
        if len(login) < 3:
            raise HTTPException(400, "Tên đăng nhập quá ngắn.")
        if not name:
            raise HTTPException(400, "Tên nhân viên không được để trống.")
        phone = _clean_phone(body.phone)
        hired_date = _clean_date(body.hired_date, "Ngày vào làm")
        note = body.note.strip() if body.note and body.note.strip() else None
        if db.scalar(select(User.id).where(User.login == login, User.role != "customer")):
            raise HTTPException(409, "Tên đăng nhập đã tồn tại.")

        if body.permissions is not None:
            perms = sanitize_permissions(body.permissions, fallback_position=body.position)
            final_pos = match_position_for_permissions(body.position, perms)
        else:
            final_pos = body.position if body.position in POSITION_PRESETS else "cashier"
            perms = preset_permissions(final_pos)

        password = temp_password()
        now = now_fn()
        naive_now = utc_naive(now)
        user = User(
            role="staff",
            login=login,
            display_name=name,
            password_hash=hash_password(password),
            venue_id=venue_id,
            must_change_password=True,
            created_at=naive_now,
        )
        db.add(user)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Tên đăng nhập đã tồn tại.")

        profile = StaffProfile(
            user_id=user.id,
            venue_id=venue_id,
            position=final_pos,
            phone=phone,
            wage_type=body.wage_type,
            wage_rate=body.wage_rate,
            permissions=perms,
            hired_date=hired_date,
            note=note,
            updated_at=naive_now,
        )
        db.add(profile)
        audit(
            db,
            now,
            "staff_created",
            actor=principal.user,
            venue_id=venue_id,
            target=login,
            detail={"position": final_pos, "wage_type": body.wage_type, "wage_rate": body.wage_rate},
        )
        db.commit()
        return {"staff": staff_view(user, profile, naive_now), "temp_password": password}

    @router.patch("/staff/{user_id}")
    def update_staff(venue_id: int, user_id: int, body: StaffUpdate, principal: OwnerOnly, db: Db):
        user = staff_or_404(db, venue_id, user_id)
        now = now_fn()
        naive_now = utc_naive(now)
        profile = ensure_profile(db, user, now)
        changes: dict = {}
        perm_changed = False

        if body.display_name is not None:
            clean_name = body.display_name.strip()
            if not clean_name:
                raise HTTPException(400, "Tên nhân viên không được để trống.")
            if clean_name != user.display_name:
                changes["display_name"] = [user.display_name, clean_name]
                user.display_name = clean_name

        if body.status is not None and body.status != user.status:
            changes["status"] = [user.status, body.status]
            user.status = body.status
            if body.status == "DISABLED":
                revoke_sessions(db, user.id)

        if "phone" in body.model_fields_set:
            phone = _clean_phone(body.phone)
            if phone != profile.phone:
                changes["phone"] = [profile.phone, phone]
                profile.phone = phone

        if body.wage_type is not None and body.wage_type != profile.wage_type:
            changes["wage_type"] = [profile.wage_type, body.wage_type]
            profile.wage_type = body.wage_type

        if body.wage_rate is not None and body.wage_rate != profile.wage_rate:
            changes["wage_rate"] = [profile.wage_rate, body.wage_rate]
            profile.wage_rate = body.wage_rate

        if "hired_date" in body.model_fields_set:
            hired = _clean_date(body.hired_date, "Ngày vào làm")
            if hired != profile.hired_date:
                changes["hired_date"] = [profile.hired_date, hired]
                profile.hired_date = hired

        if "note" in body.model_fields_set:
            clean_note = body.note.strip() if body.note and body.note.strip() else None
            if clean_note != profile.note:
                changes["note"] = [profile.note, clean_note]
                profile.note = clean_note

        current_perms = resolve_permissions("staff", profile.position, profile.permissions)
        if body.permissions is not None:
            next_perms = sanitize_permissions(body.permissions, fallback_position=body.position or profile.position)
            next_pos = match_position_for_permissions(body.position or profile.position, next_perms)
            if next_perms != current_perms:
                changes["permissions"] = [
                    [k for k in ALL_PERMISSIONS if current_perms.get(k)],
                    [k for k in ALL_PERMISSIONS if next_perms.get(k)],
                ]
                profile.permissions = next_perms
                perm_changed = True
            if next_pos != profile.position:
                changes["position"] = [profile.position, next_pos]
                profile.position = next_pos
        elif body.position is not None and body.position != profile.position:
            if body.position in POSITION_PRESETS:
                next_perms = preset_permissions(body.position)
                if next_perms != current_perms:
                    changes["permissions"] = [
                        [k for k in ALL_PERMISSIONS if current_perms.get(k)],
                        [k for k in ALL_PERMISSIONS if next_perms.get(k)],
                    ]
                    profile.permissions = next_perms
                    perm_changed = True
            changes["position"] = [profile.position, body.position]
            profile.position = body.position

        if changes:
            profile.updated_at = naive_now
            audit(
                db,
                now,
                "staff_permissions_updated" if perm_changed and set(changes) <= {"permissions", "position"} else "staff_updated",
                actor=principal.user,
                venue_id=venue_id,
                target=user.login,
                detail=changes,
            )
            db.commit()

        _, sess_counts, last_seen, open_att = load_staff_extras(db, venue_id, [user.id], naive_now)
        return staff_view(
            user,
            profile,
            naive_now,
            active_sessions_count=sess_counts.get(user.id, 0),
            last_seen_at=last_seen.get(user.id),
            open_attendance=open_att.get(user.id),
        )

    @router.post("/staff/{user_id}/reset-password")
    def reset_staff_password(venue_id: int, user_id: int, principal: OwnerOnly, db: Db):
        user = staff_or_404(db, venue_id, user_id)
        password = temp_password()
        user.password_hash, user.must_change_password = hash_password(password), True
        user.failed_attempts, user.locked_until = 0, None
        revoke_sessions(db, user.id)
        audit(db, now_fn(), "staff_password_reset", actor=principal.user, venue_id=venue_id, target=user.login)
        db.commit()
        return {"login": user.login, "temp_password": password}

    @router.post("/staff/{user_id}/unlock")
    def unlock_staff_login(venue_id: int, user_id: int, principal: OwnerOnly, db: Db):
        user = staff_or_404(db, venue_id, user_id)
        now = now_fn()
        naive_now = utc_naive(now)
        user.failed_attempts = 0
        user.locked_until = None
        audit(db, now, "staff_unlocked", actor=principal.user, venue_id=venue_id, target=user.login)
        db.commit()
        profiles, sess_counts, last_seen, open_att = load_staff_extras(db, venue_id, [user.id], naive_now)
        return staff_view(
            user,
            profiles.get(user.id),
            naive_now,
            active_sessions_count=sess_counts.get(user.id, 0),
            last_seen_at=last_seen.get(user.id),
            open_attendance=open_att.get(user.id),
        )

    @router.post("/staff/{user_id}/revoke-sessions")
    def revoke_staff_sessions(venue_id: int, user_id: int, principal: OwnerOnly, db: Db):
        user = staff_or_404(db, venue_id, user_id)
        revoked = revoke_sessions(db, user.id)
        audit(
            db,
            now_fn(),
            "staff_sessions_revoked",
            actor=principal.user,
            venue_id=venue_id,
            target=user.login,
            detail={"revoked": revoked},
        )
        db.commit()
        return {"ok": True, "revoked": revoked}

    # =========================================================================
    # ĐỢT 2: CÀI ĐẶT CHẤM CÔNG, KHUNG CA, PHÂN CA, CHẤM CÔNG & BẢNG CÔNG
    # =========================================================================

    @router.get("/staff-settings")
    def get_staff_settings(venue_id: int, _: OwnerOnly, db: Db):
        cfg = get_settings_values(db, venue_id)
        has_wifi = db.scalar(select(VenueNetwork.id).where(VenueNetwork.venue_id == venue_id).limit(1)) is not None
        return {**cfg, "wifi_configured": has_wifi}

    @router.put("/staff-settings")
    def put_staff_settings(venue_id: int, body: StaffSettingsBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        naive_now = utc_naive(now)
        row = db.get(VenueStaffSettings, venue_id)
        if row is None:
            row = VenueStaffSettings(venue_id=venue_id, updated_at=naive_now)
            db.add(row)
        row.attendance_mode = body.attendance_mode
        row.late_grace_minutes = body.late_grace_minutes
        row.early_leave_grace_minutes = body.early_leave_grace_minutes
        row.require_clock_in_to_operate = body.require_clock_in_to_operate
        row.handover_variance_alert_vnd = body.handover_variance_alert_vnd
        row.updated_at = naive_now
        audit(
            db,
            now,
            "staff_settings_updated",
            actor=principal.user,
            venue_id=venue_id,
            detail=body.model_dump(),
        )
        db.commit()
        has_wifi = db.scalar(select(VenueNetwork.id).where(VenueNetwork.venue_id == venue_id).limit(1)) is not None
        return {**get_settings_values(db, venue_id), "wifi_configured": has_wifi}

    def template_view(t: ShiftTemplate) -> dict:
        return {
            "id": t.id,
            "name": t.name,
            "start_minute": t.start_minute,
            "end_minute": t.end_minute,
            "status": t.status,
            "created_at": _iso(t.created_at),
        }

    @router.get("/shifts/templates")
    def list_shift_templates(venue_id: int, _: Operator, db: Db):
        rows = db.scalars(
            select(ShiftTemplate)
            .where(ShiftTemplate.venue_id == venue_id)
            .order_by(ShiftTemplate.start_minute, ShiftTemplate.id)
        ).all()
        return [template_view(t) for t in rows]

    @router.post("/shifts/templates", status_code=201)
    def create_shift_template(venue_id: int, body: ShiftTemplateCreate, principal: OwnerOnly, db: Db):
        name = body.name.strip()
        if not name:
            raise HTTPException(400, "Tên ca không được để trống.")
        if body.end_minute <= body.start_minute:
            raise HTTPException(400, "Giờ kết thúc phải sau giờ bắt đầu.")
        now = now_fn()
        tpl = ShiftTemplate(
            venue_id=venue_id,
            name=name,
            start_minute=body.start_minute,
            end_minute=body.end_minute,
            status="ACTIVE",
            created_at=utc_naive(now),
        )
        db.add(tpl)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Quán đã có khung ca trùng tên.")
        audit(
            db,
            now,
            "shift_template_created",
            actor=principal.user,
            venue_id=venue_id,
            target=name,
            detail={"start_minute": body.start_minute, "end_minute": body.end_minute},
        )
        db.commit()
        return template_view(tpl)

    @router.patch("/shifts/templates/{template_id}")
    def update_shift_template(venue_id: int, template_id: int, body: ShiftTemplateUpdate, principal: OwnerOnly, db: Db):
        tpl = db.get(ShiftTemplate, template_id)
        if tpl is None or tpl.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy khung ca.")
        changes: dict = {}
        next_start = body.start_minute if body.start_minute is not None else tpl.start_minute
        next_end = body.end_minute if body.end_minute is not None else tpl.end_minute
        if next_end <= next_start:
            raise HTTPException(400, "Giờ kết thúc phải sau giờ bắt đầu.")
        if body.name is not None:
            clean = body.name.strip()
            if not clean:
                raise HTTPException(400, "Tên ca không được để trống.")
            if clean != tpl.name:
                changes["name"] = [tpl.name, clean]
                tpl.name = clean
        if body.start_minute is not None and body.start_minute != tpl.start_minute:
            changes["start_minute"] = [tpl.start_minute, body.start_minute]
            tpl.start_minute = body.start_minute
        if body.end_minute is not None and body.end_minute != tpl.end_minute:
            changes["end_minute"] = [tpl.end_minute, body.end_minute]
            tpl.end_minute = body.end_minute
        if body.status is not None and body.status != tpl.status:
            changes["status"] = [tpl.status, body.status]
            tpl.status = body.status
        if changes:
            audit(
                db,
                now_fn(),
                "shift_template_updated",
                actor=principal.user,
                venue_id=venue_id,
                target=tpl.name,
                detail=changes,
            )
            try:
                db.commit()
            except IntegrityError:
                db.rollback()
                raise HTTPException(409, "Quán đã có khung ca trùng tên.")
        return template_view(tpl)

    def parse_day_range(
        date_from: str | None,
        date_to: str | None,
        *,
        default_days: int = 7,
        max_days: int = MAX_RANGE_DAYS,
        default_month: bool = False,
    ) -> tuple[date, date]:
        today = local_today()
        if default_month and not date_from and not date_to:
            start_day = today.replace(day=1)
            end_day = today
        else:
            try:
                end_day = date.fromisoformat(date_to) if date_to else today
                start_day = date.fromisoformat(date_from) if date_from else end_day - timedelta(days=default_days - 1)
            except ValueError:
                raise HTTPException(400, "Ngày không hợp lệ (định dạng YYYY-MM-DD).")
        if start_day > end_day:
            raise HTTPException(400, "Ngày bắt đầu phải trước hoặc bằng ngày kết thúc.")
        if (end_day - start_day).days + 1 > max_days:
            raise HTTPException(400, f"Chỉ xem tối đa {max_days} ngày mỗi lần.")
        return start_day, end_day

    def schedule_view(
        s: ShiftSchedule,
        user_names: dict[int, str],
        att_by_sched: dict[int, AttendanceLog],
    ) -> dict:
        att = att_by_sched.get(s.id)
        return {
            "id": s.id,
            "user_id": s.user_id,
            "staff_name": user_names.get(s.user_id, ""),
            "shift_template_id": s.shift_template_id,
            "shift_name": s.shift_name,
            "work_date": s.work_date,
            "start_minute": s.start_minute,
            "end_minute": s.end_minute,
            "note": s.note,
            "attendance_id": att.id if att else None,
            "attendance_status": att.status if att else None,
        }

    @router.get("/shifts/schedules")
    def list_schedules(
        venue_id: int,
        principal: Operator,
        db: Db,
        date_from: str | None = None,
        date_to: str | None = None,
        user_id: int | None = None,
    ):
        today = local_today()
        if not date_from and not date_to:
            monday = today - timedelta(days=today.weekday())
            start_day, end_day = monday, monday + timedelta(days=6)
        else:
            start_day, end_day = parse_day_range(date_from, date_to, default_days=7, max_days=MAX_SCHEDULE_RANGE_DAYS)

        query = select(ShiftSchedule).where(
            ShiftSchedule.venue_id == venue_id,
            ShiftSchedule.work_date >= start_day.isoformat(),
            ShiftSchedule.work_date <= end_day.isoformat(),
        )
        if principal.user.role == "staff" and not principal.permissions.get("view_reports"):
            query = query.where(ShiftSchedule.user_id == principal.user.id)
        elif user_id is not None:
            query = query.where(ShiftSchedule.user_id == user_id)

        rows = db.scalars(
            query.order_by(ShiftSchedule.work_date, ShiftSchedule.start_minute, ShiftSchedule.id)
        ).all()
        user_ids = {r.user_id for r in rows}
        user_names = (
            dict(db.execute(select(User.id, User.display_name).where(User.id.in_(user_ids))).all())
            if user_ids
            else {}
        )
        sched_ids = [r.id for r in rows]
        att_by_sched = (
            {
                a.schedule_id: a
                for a in db.scalars(select(AttendanceLog).where(AttendanceLog.schedule_id.in_(sched_ids))).all()
                if a.schedule_id is not None
            }
            if sched_ids
            else {}
        )
        return {
            "from": start_day.isoformat(),
            "to": end_day.isoformat(),
            "items": [schedule_view(r, user_names, att_by_sched) for r in rows],
        }

    def check_schedule_overlap(db: Session, venue_id: int, user_id: int, work_date: str, start_min: int, end_min: int) -> bool:
        d = date.fromisoformat(work_date)
        around = [(d - timedelta(days=1)).isoformat(), work_date, (d + timedelta(days=1)).isoformat()]
        existing = db.scalars(
            select(ShiftSchedule).where(
                ShiftSchedule.venue_id == venue_id,
                ShiftSchedule.user_id == user_id,
                ShiftSchedule.work_date.in_(around),
            )
        ).all()
        return any(
            schedules_overlap(work_date, start_min, end_min, s.work_date, s.start_minute, s.end_minute, zone)
            for s in existing
        )

    @router.post("/shifts/schedules", status_code=201)
    def create_schedule(venue_id: int, body: ScheduleCreate, principal: OwnerOnly, db: Db):
        staff_user = staff_or_404(db, venue_id, body.user_id)
        if staff_user.status != "ACTIVE":
            raise HTTPException(409, "Nhân viên đang bị khoá, không thể phân ca.")
        work_date = _clean_date(body.work_date, "Ngày làm việc")
        assert work_date is not None

        tpl_id = body.shift_template_id
        if tpl_id is not None:
            tpl = db.get(ShiftTemplate, tpl_id)
            if tpl is None or tpl.venue_id != venue_id or tpl.status != "ACTIVE":
                raise HTTPException(400, "Khung ca không tồn tại hoặc đã ngừng dùng.")
            shift_name = tpl.name
            start_min = tpl.start_minute
            end_min = tpl.end_minute
        else:
            if body.start_minute is None or body.end_minute is None:
                raise HTTPException(400, "Chọn khung ca hoặc nhập đủ giờ bắt đầu và kết thúc.")
            if body.end_minute <= body.start_minute:
                raise HTTPException(400, "Giờ kết thúc phải sau giờ bắt đầu.")
            shift_name = (body.shift_name or "Ca tuỳ chỉnh").strip() or "Ca tuỳ chỉnh"
            start_min = body.start_minute
            end_min = body.end_minute

        if check_schedule_overlap(db, venue_id, staff_user.id, work_date, start_min, end_min):
            raise HTTPException(409, "Nhân viên đã có ca trùng giờ trong khoảng này.")

        now = now_fn()
        row = ShiftSchedule(
            venue_id=venue_id,
            user_id=staff_user.id,
            shift_template_id=tpl_id,
            shift_name=shift_name,
            work_date=work_date,
            start_minute=start_min,
            end_minute=end_min,
            note=body.note.strip() if body.note and body.note.strip() else None,
            created_by=principal.user.id,
            created_at=utc_naive(now),
        )
        db.add(row)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Nhân viên đã có ca trùng giờ.")
        audit(
            db,
            now,
            "shift_scheduled",
            actor=principal.user,
            venue_id=venue_id,
            target=staff_user.login,
            detail={"work_date": work_date, "shift_name": shift_name},
        )
        db.commit()
        return schedule_view(row, {staff_user.id: staff_user.display_name}, {})

    @router.post("/shifts/schedules/copy-week")
    def copy_week_schedules(venue_id: int, body: CopyWeekBody, principal: OwnerOnly, db: Db):
        src_str = _clean_date(body.source_week_start, "Tuần nguồn")
        dst_str = _clean_date(body.target_week_start, "Tuần đích")
        assert src_str and dst_str
        src_start = date.fromisoformat(src_str)
        dst_start = date.fromisoformat(dst_str)
        if src_start == dst_start:
            raise HTTPException(400, "Tuần nguồn và tuần đích phải khác nhau.")
        delta_days = (dst_start - src_start).days
        src_end = src_start + timedelta(days=6)

        active_staff_ids = set(
            db.scalars(
                select(User.id).where(User.venue_id == venue_id, User.role == "staff", User.status == "ACTIVE")
            ).all()
        )
        sources = db.scalars(
            select(ShiftSchedule)
            .where(
                ShiftSchedule.venue_id == venue_id,
                ShiftSchedule.work_date >= src_start.isoformat(),
                ShiftSchedule.work_date <= src_end.isoformat(),
            )
            .order_by(ShiftSchedule.work_date, ShiftSchedule.start_minute)
        ).all()

        now = now_fn()
        naive_now = utc_naive(now)
        created = 0
        skipped = 0
        for s in sources:
            if s.user_id not in active_staff_ids:
                skipped += 1
                continue
            target_date = (date.fromisoformat(s.work_date) + timedelta(days=delta_days)).isoformat()
            if check_schedule_overlap(db, venue_id, s.user_id, target_date, s.start_minute, s.end_minute):
                skipped += 1
                continue
            db.add(
                ShiftSchedule(
                    venue_id=venue_id,
                    user_id=s.user_id,
                    shift_template_id=s.shift_template_id,
                    shift_name=s.shift_name,
                    work_date=target_date,
                    start_minute=s.start_minute,
                    end_minute=s.end_minute,
                    note=s.note,
                    created_by=principal.user.id,
                    created_at=naive_now,
                )
            )
            db.flush()
            created += 1

        audit(
            db,
            now,
            "shift_week_copied",
            actor=principal.user,
            venue_id=venue_id,
            detail={"from": src_str, "to": dst_str, "created": created, "skipped": skipped},
        )
        db.commit()
        return {"created": created, "skipped": skipped}

    @router.delete("/shifts/schedules/{schedule_id}")
    def delete_schedule(venue_id: int, schedule_id: int, principal: OwnerOnly, db: Db):
        row = db.get(ShiftSchedule, schedule_id)
        if row is None or row.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy lịch phân ca.")
        linked = db.scalar(select(AttendanceLog.id).where(AttendanceLog.schedule_id == schedule_id).limit(1))
        if linked is not None:
            raise HTTPException(409, "Ca này đã có bản ghi chấm công, không thể xoá.")
        staff_user = db.get(User, row.user_id)
        audit(
            db,
            now_fn(),
            "shift_schedule_deleted",
            actor=principal.user,
            venue_id=venue_id,
            target=staff_user.login if staff_user else str(row.user_id),
            detail={"work_date": row.work_date, "shift_name": row.shift_name},
        )
        db.delete(row)
        db.commit()
        return {"ok": True}

    def attendance_view(
        log: AttendanceLog,
        now_naive: datetime,
        user_names: dict[int, str],
        schedules: dict[int, ShiftSchedule],
    ) -> dict:
        sched = schedules.get(log.schedule_id) if log.schedule_id else None
        elapsed_seconds = (
            max(0, int((now_naive - log.clock_in_at).total_seconds()))
            if log.status == "OPEN"
            else (log.worked_minutes or 0) * 60
        )
        return {
            "id": log.id,
            "user_id": log.user_id,
            "staff_name": user_names.get(log.user_id, ""),
            "schedule_id": log.schedule_id,
            "shift_name": sched.shift_name if sched else None,
            "scheduled_start_minute": sched.start_minute if sched else None,
            "scheduled_end_minute": sched.end_minute if sched else None,
            "work_date": log.work_date,
            "clock_in_at": _iso(log.clock_in_at),
            "clock_out_at": _iso(log.clock_out_at),
            "status": log.status,
            "clock_in_method": log.clock_in_method,
            "late_minutes": log.late_minutes,
            "early_leave_minutes": log.early_leave_minutes,
            "worked_minutes": log.worked_minutes,
            "elapsed_seconds": elapsed_seconds,
            "wage_type": log.wage_type_snapshot,
            "wage_rate": log.wage_rate_snapshot,
            "estimated_pay_vnd": log.estimated_pay_vnd,
            "note": log.note,
            "adjusted_by_name": user_names.get(log.adjusted_by) if log.adjusted_by else None,
            "adjust_reason": log.adjust_reason,
        }

    def wifi_check(db: Session, venue_id: int, ip: str) -> tuple[bool, bool]:
        cidrs = list(db.scalars(select(VenueNetwork.cidr).where(VenueNetwork.venue_id == venue_id)).all())
        if not cidrs:
            return False, False
        return True, ip_in_networks(ip, cidrs)

    @router.get("/my/attendance/status")
    def my_attendance_status(venue_id: int, request: Request, principal: Operator, db: Db):
        now = now_fn()
        naive_now = utc_naive(now)
        today = local_today(now)
        cfg = get_settings_values(db, venue_id)
        ip = req_ip(request)
        wifi_configured, on_wifi = wifi_check(db, venue_id, ip)

        if principal.user.role != "staff":
            return {
                "is_staff": False,
                "attendance_mode": cfg["attendance_mode"],
                "require_clock_in_to_operate": cfg["require_clock_in_to_operate"],
                "wifi_configured": wifi_configured,
                "on_venue_wifi": on_wifi,
                "active_log": None,
                "today_schedules": [],
                "upcoming_schedules": [],
                "month_summary": None,
            }

        open_log = db.scalar(
            select(AttendanceLog).where(
                AttendanceLog.venue_id == venue_id,
                AttendanceLog.user_id == principal.user.id,
                AttendanceLog.status == "OPEN",
            )
        )
        upcoming_end = (today + timedelta(days=6)).isoformat()
        scheds = db.scalars(
            select(ShiftSchedule)
            .where(
                ShiftSchedule.venue_id == venue_id,
                ShiftSchedule.user_id == principal.user.id,
                ShiftSchedule.work_date >= (today - timedelta(days=1)).isoformat(),
                ShiftSchedule.work_date <= upcoming_end,
            )
            .order_by(ShiftSchedule.work_date, ShiftSchedule.start_minute)
        ).all()
        sched_map = {s.id: s for s in scheds}
        if open_log and open_log.schedule_id and open_log.schedule_id not in sched_map:
            extra_s = db.get(ShiftSchedule, open_log.schedule_id)
            if extra_s:
                sched_map[extra_s.id] = extra_s
        linked_att = (
            {
                a.schedule_id: a
                for a in db.scalars(
                    select(AttendanceLog).where(AttendanceLog.schedule_id.in_([s.id for s in scheds]))
                ).all()
                if a.schedule_id is not None
            }
            if scheds
            else {}
        )
        names = {principal.user.id: principal.user.display_name}
        today_str = today.isoformat()
        today_scheds = [schedule_view(s, names, linked_att) for s in scheds if s.work_date == today_str]
        upcoming_scheds = [schedule_view(s, names, linked_att) for s in scheds if s.work_date >= today_str]

        month_start = today.replace(day=1).isoformat()
        month_logs = db.scalars(
            select(AttendanceLog).where(
                AttendanceLog.venue_id == venue_id,
                AttendanceLog.user_id == principal.user.id,
                AttendanceLog.work_date >= month_start,
                AttendanceLog.work_date <= today_str,
                AttendanceLog.status.in_(("CLOSED", "ADJUSTED")),
            )
        ).all()
        profile = db.get(StaffProfile, principal.user.id)
        wage_type = profile.wage_type if profile else "per_shift"
        wage_rate = profile.wage_rate if profile else 0
        standard_days = standard_days_by_user(db, venue_id).get(principal.user.id, 26)
        return {
            "is_staff": True,
            "attendance_mode": cfg["attendance_mode"],
            "require_clock_in_to_operate": cfg["require_clock_in_to_operate"],
            "wifi_configured": wifi_configured,
            "on_venue_wifi": on_wifi,
            "active_log": attendance_view(open_log, naive_now, names, sched_map) if open_log else None,
            "today_schedules": today_scheds,
            "upcoming_schedules": upcoming_scheds,
            "month_summary": {
                "month": today.strftime("%Y-%m"),
                "shifts_count": len(month_logs),
                "worked_minutes": sum(l.worked_minutes or 0 for l in month_logs),
                "late_count": sum(1 for l in month_logs if l.late_minutes > 0),
                "late_minutes": sum(l.late_minutes for l in month_logs),
                "wage_type": wage_type,
                "wage_rate": wage_rate,
                "estimated_pay_vnd": estimated_base(month_logs, zone, standard_days),
            },
        }

    @router.post("/my/attendance/clock-in", status_code=201)
    def clock_in(venue_id: int, request: Request, principal: StaffOnly, db: Db, body: ClockBody | None = None):
        now = now_fn()
        naive_now = utc_naive(now)
        today = local_today(now)
        cfg = get_settings_values(db, venue_id)
        ip = req_ip(request)
        wifi_configured, on_wifi = wifi_check(db, venue_id, ip)

        method = "wifi" if on_wifi else "web"
        if cfg["attendance_mode"] == "wifi":
            if not wifi_configured:
                raise HTTPException(409, "Quán đang bật chấm công qua Wi-Fi nhưng chưa khai báo địa chỉ mạng. Hãy báo chủ quán.")
            if not on_wifi:
                raise HTTPException(403, "Cần kết nối Wi-Fi của quán để chấm công vào ca.")
            method = "wifi"

        # Tìm lịch phân ca chưa chấm công gần thời điểm hiện tại.
        around = [(today - timedelta(days=1)).isoformat(), today.isoformat(), (today + timedelta(days=1)).isoformat()]
        schedules = db.scalars(
            select(ShiftSchedule).where(
                ShiftSchedule.venue_id == venue_id,
                ShiftSchedule.user_id == principal.user.id,
                ShiftSchedule.work_date.in_(around),
            )
        ).all()
        used_sched_ids = set(
            db.scalars(
                select(AttendanceLog.schedule_id).where(
                    AttendanceLog.venue_id == venue_id,
                    AttendanceLog.user_id == principal.user.id,
                    AttendanceLog.schedule_id.in_([s.id for s in schedules]),
                )
            ).all()
        ) if schedules else set()

        candidates = [
            (s.id, s.work_date, s.start_minute, s.end_minute)
            for s in schedules
            if s.id not in used_sched_ids
        ]
        matched = pick_matching_schedule(candidates, naive_now, zone)
        sched_map = {s.id: s for s in schedules}
        schedule_id: int | None = None
        late_min = 0
        work_date = today.isoformat()
        if matched is not None:
            schedule_id, sched_start_utc, _ = matched
            work_date = sched_map[schedule_id].work_date
            late_min = compute_late_minutes(naive_now, sched_start_utc, cfg["late_grace_minutes"])

        profile = db.get(StaffProfile, principal.user.id)
        wage_type = profile.wage_type if profile else "per_shift"
        wage_rate = profile.wage_rate if profile else 0

        log = AttendanceLog(
            id=str(uuid4()),
            venue_id=venue_id,
            user_id=principal.user.id,
            schedule_id=schedule_id,
            work_date=work_date,
            clock_in_at=naive_now,
            status="OPEN",
            clock_in_method=method,
            clock_in_ip=ip or None,
            late_minutes=late_min,
            wage_type_snapshot=wage_type,
            wage_rate_snapshot=wage_rate,
            estimated_pay_vnd=0,
            note=body.note.strip() if body and body.note and body.note.strip() else None,
            created_at=naive_now,
        )
        db.add(log)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Bạn đang trong ca làm việc rồi.")

        audit(
            db,
            now,
            "attendance_clock_in",
            actor=principal.user,
            venue_id=venue_id,
            target=principal.user.login,
            detail={"method": method, "late_minutes": late_min, "schedule_id": schedule_id},
        )
        db.commit()
        return attendance_view(log, naive_now, {principal.user.id: principal.user.display_name}, sched_map)

    @router.post("/my/attendance/clock-out")
    def clock_out(venue_id: int, request: Request, principal: StaffOnly, db: Db, body: ClockBody | None = None):
        now = now_fn()
        naive_now = utc_naive(now)
        open_log = db.scalar(
            select(AttendanceLog).where(
                AttendanceLog.venue_id == venue_id,
                AttendanceLog.user_id == principal.user.id,
                AttendanceLog.status == "OPEN",
            )
        )
        if open_log is None:
            raise HTTPException(409, "Bạn chưa chấm công vào ca.")

        cfg = get_settings_values(db, venue_id)
        ip = req_ip(request)
        if cfg["attendance_mode"] == "wifi":
            wifi_configured, on_wifi = wifi_check(db, venue_id, ip)
            if not wifi_configured:
                raise HTTPException(409, "Quán đang bật chấm công qua Wi-Fi nhưng chưa khai báo địa chỉ mạng.")
            if not on_wifi:
                raise HTTPException(403, "Cần kết nối Wi-Fi của quán để chấm công tan ca.")

        worked = compute_worked_minutes(open_log.clock_in_at, naive_now)
        early = 0
        sched_map: dict[int, ShiftSchedule] = {}
        if open_log.schedule_id is not None:
            sched = db.get(ShiftSchedule, open_log.schedule_id)
            if sched is not None:
                sched_map[sched.id] = sched
                _, sched_end_utc = shift_utc_bounds(sched.work_date, sched.start_minute, sched.end_minute, zone)
                early = compute_early_leave_minutes(naive_now, sched_end_utc, cfg["early_leave_grace_minutes"])

        pay = compute_estimated_pay(open_log.wage_type_snapshot, open_log.wage_rate_snapshot, worked)
        next_note = open_log.note
        if body and body.note and body.note.strip():
            extra = body.note.strip()
            next_note = f"{next_note} · {extra}"[:300] if next_note else extra

        claimed = db.execute(
            update(AttendanceLog)
            .where(AttendanceLog.id == open_log.id, AttendanceLog.status == "OPEN")
            .values(
                status="CLOSED",
                clock_out_at=naive_now,
                clock_out_ip=ip or None,
                worked_minutes=worked,
                early_leave_minutes=early,
                estimated_pay_vnd=pay,
                note=next_note,
            )
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Ca làm việc này đã được chốt.")

        audit(
            db,
            now,
            "attendance_clock_out",
            actor=principal.user,
            venue_id=venue_id,
            target=principal.user.login,
            detail={"worked_minutes": worked, "early_leave_minutes": early, "estimated_pay_vnd": pay},
        )
        db.commit()
        db.refresh(open_log)
        return attendance_view(open_log, naive_now, {principal.user.id: principal.user.display_name}, sched_map)

    @router.get("/attendance")
    def list_attendance(
        venue_id: int,
        principal: Operator,
        db: Db,
        date_from: str | None = None,
        date_to: str | None = None,
        user_id: int | None = None,
        status: Literal["OPEN", "CLOSED", "ADJUSTED"] | None = None,
        limit: int = 100,
    ):
        start_day, end_day = parse_day_range(date_from, date_to, default_days=30, max_days=MAX_RANGE_DAYS)
        now_naive = utc_naive(now_fn())
        query = select(AttendanceLog).where(
            AttendanceLog.venue_id == venue_id,
            AttendanceLog.work_date >= start_day.isoformat(),
            AttendanceLog.work_date <= end_day.isoformat(),
        )
        if principal.user.role == "staff":
            query = query.where(AttendanceLog.user_id == principal.user.id)
        elif user_id is not None:
            query = query.where(AttendanceLog.user_id == user_id)
        if status:
            query = query.where(AttendanceLog.status == status)

        rows = db.scalars(
            query.order_by(AttendanceLog.clock_in_at.desc()).limit(max(1, min(limit, 300)))
        ).all()

        open_query = select(AttendanceLog).where(AttendanceLog.venue_id == venue_id, AttendanceLog.status == "OPEN")
        if principal.user.role == "staff":
            open_query = open_query.where(AttendanceLog.user_id == principal.user.id)
        open_rows = db.scalars(open_query.order_by(AttendanceLog.clock_in_at.asc())).all()

        all_logs = list(rows) + list(open_rows)
        uids = {l.user_id for l in all_logs} | {l.adjusted_by for l in all_logs if l.adjusted_by}
        sids = {l.schedule_id for l in all_logs if l.schedule_id}
        user_names = (
            dict(db.execute(select(User.id, User.display_name).where(User.id.in_(uids))).all()) if uids else {}
        )
        sched_map = (
            {s.id: s for s in db.scalars(select(ShiftSchedule).where(ShiftSchedule.id.in_(sids))).all()}
            if sids
            else {}
        )
        return {
            "from": start_day.isoformat(),
            "to": end_day.isoformat(),
            "open_now": [attendance_view(r, now_naive, user_names, sched_map) for r in open_rows],
            "items": [attendance_view(r, now_naive, user_names, sched_map) for r in rows],
        }

    def payroll_locked(db: Session, venue_id: int, *work_dates: str) -> bool:
        """Kỳ lương của ngày công đã chốt: vẫn sửa được chấm công nhưng số lương không đổi."""
        return any(payroll_status(db, venue_id, month) != "DRAFT" for month in {d[:7] for d in work_dates})

    @router.post("/attendance/manual", status_code=201)
    def create_manual_attendance(venue_id: int, body: ManualAttendanceBody, principal: OwnerOnly, db: Db):
        staff_user = staff_or_404(db, venue_id, body.user_id)
        cin = _to_utc_naive(body.clock_in_at)
        cout = _to_utc_naive(body.clock_out_at)
        if cout <= cin:
            raise HTTPException(400, "Giờ tan ca phải sau giờ vào ca.")
        if (cout - cin) > timedelta(hours=24):
            raise HTTPException(400, "Một ca chấm công không vượt quá 24 giờ.")
        reason = body.adjust_reason.strip()
        if len(reason) < 3:
            raise HTTPException(400, "Nhập lý do bổ sung công (tối thiểu 3 ký tự).")

        cfg = get_settings_values(db, venue_id)
        sched_map: dict[int, ShiftSchedule] = {}
        late = 0
        early = 0
        work_date = local_dt(cin).date().isoformat()
        if body.schedule_id is not None:
            sched = db.get(ShiftSchedule, body.schedule_id)
            if sched is None or sched.venue_id != venue_id or sched.user_id != staff_user.id:
                raise HTTPException(400, "Lịch phân ca không khớp với nhân viên.")
            sched_map[sched.id] = sched
            work_date = sched.work_date
            s_start, s_end = shift_utc_bounds(sched.work_date, sched.start_minute, sched.end_minute, zone)
            late = compute_late_minutes(cin, s_start, cfg["late_grace_minutes"])
            early = compute_early_leave_minutes(cout, s_end, cfg["early_leave_grace_minutes"])

        profile = db.get(StaffProfile, staff_user.id)
        wage_type = profile.wage_type if profile else "per_shift"
        wage_rate = profile.wage_rate if profile else 0
        worked = compute_worked_minutes(cin, cout)
        pay = (
            body.estimated_pay_vnd
            if body.estimated_pay_vnd is not None
            else compute_estimated_pay(wage_type, wage_rate, worked)
        )

        now = now_fn()
        naive_now = utc_naive(now)
        log = AttendanceLog(
            id=str(uuid4()),
            venue_id=venue_id,
            user_id=staff_user.id,
            schedule_id=body.schedule_id,
            work_date=work_date,
            clock_in_at=cin,
            clock_out_at=cout,
            status="ADJUSTED",
            clock_in_method="owner_manual",
            late_minutes=late,
            early_leave_minutes=early,
            worked_minutes=worked,
            wage_type_snapshot=wage_type,
            wage_rate_snapshot=wage_rate,
            estimated_pay_vnd=pay,
            note=body.note.strip() if body.note and body.note.strip() else None,
            adjusted_by=principal.user.id,
            adjust_reason=reason,
            created_at=naive_now,
        )
        db.add(log)
        audit(
            db,
            now,
            "attendance_manual_created",
            actor=principal.user,
            venue_id=venue_id,
            target=staff_user.login,
            detail={"work_date": work_date, "worked_minutes": worked, "reason": reason},
        )
        db.commit()
        names = {staff_user.id: staff_user.display_name, principal.user.id: principal.user.display_name}
        return {**attendance_view(log, naive_now, names, sched_map), "payroll_locked": payroll_locked(db, venue_id, work_date)}

    @router.patch("/attendance/{log_id}")
    def adjust_attendance(venue_id: int, log_id: str, body: AdjustAttendanceBody, principal: OwnerOnly, db: Db):
        log = db.get(AttendanceLog, log_id)
        if log is None or log.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy bản ghi chấm công.")
        old_work_date = log.work_date
        reason = body.adjust_reason.strip()
        if len(reason) < 3:
            raise HTTPException(400, "Nhập lý do chỉnh sửa công (tối thiểu 3 ký tự).")

        cin = _to_utc_naive(body.clock_in_at) if body.clock_in_at is not None else log.clock_in_at
        cout = _to_utc_naive(body.clock_out_at) if body.clock_out_at is not None else log.clock_out_at
        if cout is None:
            raise HTTPException(400, "Cần nhập giờ tan ca để hoàn tất chỉnh sửa.")
        if cout <= cin:
            raise HTTPException(400, "Giờ tan ca phải sau giờ vào ca.")
        if (cout - cin) > timedelta(hours=24):
            raise HTTPException(400, "Một ca chấm công không vượt quá 24 giờ.")

        cfg = get_settings_values(db, venue_id)
        sched_map: dict[int, ShiftSchedule] = {}
        late = 0
        early = 0
        if log.schedule_id is not None:
            sched = db.get(ShiftSchedule, log.schedule_id)
            if sched is not None:
                sched_map[sched.id] = sched
                s_start, s_end = shift_utc_bounds(sched.work_date, sched.start_minute, sched.end_minute, zone)
                late = compute_late_minutes(cin, s_start, cfg["late_grace_minutes"])
                early = compute_early_leave_minutes(cout, s_end, cfg["early_leave_grace_minutes"])
        else:
            log.work_date = local_dt(cin).date().isoformat()

        worked = compute_worked_minutes(cin, cout)
        pay = (
            body.estimated_pay_vnd
            if body.estimated_pay_vnd is not None
            else compute_estimated_pay(log.wage_type_snapshot, log.wage_rate_snapshot, worked)
        )
        log.clock_in_at = cin
        log.clock_out_at = cout
        log.status = "ADJUSTED"
        log.worked_minutes = worked
        log.late_minutes = late
        log.early_leave_minutes = early
        log.estimated_pay_vnd = pay
        if "note" in body.model_fields_set:
            log.note = body.note.strip() if body.note and body.note.strip() else None
        log.adjusted_by = principal.user.id
        log.adjust_reason = reason

        now = now_fn()
        staff_user = db.get(User, log.user_id)
        audit(
            db,
            now,
            "attendance_adjusted",
            actor=principal.user,
            venue_id=venue_id,
            target=staff_user.login if staff_user else str(log.user_id),
            detail={"log_id": log.id, "worked_minutes": worked, "estimated_pay_vnd": pay, "reason": reason},
        )
        db.commit()
        names = {
            log.user_id: staff_user.display_name if staff_user else "",
            principal.user.id: principal.user.display_name,
        }
        locked = payroll_locked(db, venue_id, old_work_date, log.work_date)
        return {**attendance_view(log, utc_naive(now), names, sched_map), "payroll_locked": locked}

    def build_timesheet_data(db: Session, venue_id: int, start_day: date, end_day: date) -> dict:
        staff_users = db.scalars(
            select(User).where(User.venue_id == venue_id, User.role == "staff").order_by(User.id)
        ).all()
        profiles = {
            p.user_id: p
            for p in db.scalars(select(StaffProfile).where(StaffProfile.venue_id == venue_id)).all()
        }
        logs = db.scalars(
            select(AttendanceLog).where(
                AttendanceLog.venue_id == venue_id,
                AttendanceLog.work_date >= start_day.isoformat(),
                AttendanceLog.work_date <= end_day.isoformat(),
            )
        ).all()

        by_user: dict[int, list[AttendanceLog]] = {}
        for log in logs:
            by_user.setdefault(log.user_id, []).append(log)
        standard_days = standard_days_by_user(db, venue_id)

        items = []
        for u in staff_users:
            u_logs = by_user.get(u.id, [])
            if u.status != "ACTIVE" and not u_logs:
                continue
            prof = profiles.get(u.id)
            pos = prof.position if prof else "cashier"
            wage_type = prof.wage_type if prof else "per_shift"
            wage_rate = prof.wage_rate if prof else 0
            closed = [l for l in u_logs if l.status in ("CLOSED", "ADJUSTED")]
            open_cnt = sum(1 for l in u_logs if l.status == "OPEN")
            worked = sum(l.worked_minutes or 0 for l in closed)
            late_cnt = sum(1 for l in closed if l.late_minutes > 0)
            late_min = sum(l.late_minutes for l in closed)
            early_cnt = sum(1 for l in closed if l.early_leave_minutes > 0)
            early_min = sum(l.early_leave_minutes for l in closed)
            shift_pay = sum(l.estimated_pay_vnd for l in closed)
            monthly_ref = wage_rate if wage_type == "monthly" else 0
            total_est = estimated_base(closed, zone, standard_days.get(u.id, 26))
            items.append({
                "user_id": u.id,
                "display_name": u.display_name,
                "login": u.login,
                "status": u.status,
                "position": pos,
                "wage_type": wage_type,
                "wage_rate": wage_rate,
                "shifts_count": len(closed),
                "open_shifts_count": open_cnt,
                "worked_minutes": worked,
                "late_count": late_cnt,
                "late_minutes": late_min,
                "early_leave_count": early_cnt,
                "early_leave_minutes": early_min,
                "shift_pay_vnd": shift_pay,
                "monthly_salary_vnd": monthly_ref,
                "total_estimated_vnd": total_est,
            })

        return {
            "from": start_day.isoformat(),
            "to": end_day.isoformat(),
            "totals": {
                "staff_count": len(items),
                "shifts_count": sum(r["shifts_count"] for r in items),
                "worked_minutes": sum(r["worked_minutes"] for r in items),
                "late_count": sum(r["late_count"] for r in items),
                "total_estimated_vnd": sum(r["total_estimated_vnd"] for r in items),
            },
            "items": items,
        }

    @router.get("/reports/timesheet")
    def get_timesheet(
        venue_id: int,
        _: OwnerOnly,
        db: Db,
        date_from: str | None = None,
        date_to: str | None = None,
    ):
        start_day, end_day = parse_day_range(date_from, date_to, default_month=True, max_days=MAX_RANGE_DAYS)
        return build_timesheet_data(db, venue_id, start_day, end_day)

    @router.get("/reports/timesheet.csv")
    def export_timesheet_csv(
        venue_id: int,
        principal: OwnerOnly,
        db: Db,
        date_from: str | None = None,
        date_to: str | None = None,
    ):
        start_day, end_day = parse_day_range(date_from, date_to, default_month=True, max_days=MAX_RANGE_DAYS)
        data = build_timesheet_data(db, venue_id, start_day, end_day)
        out = io.StringIO()
        writer = csv.writer(out)
        writer.writerow([
            "Nhân viên",
            "Đăng nhập",
            "Chức danh",
            "Hình thức lương",
            "Đơn giá (VND)",
            "Số ca hoàn tất",
            "Tổng phút làm",
            "Tổng giờ làm",
            "Số lần đi trễ",
            "Tổng phút trễ",
            "Số lần về sớm",
            "Tạm tính lương (VND)",
        ])
        for row in data["items"]:
            writer.writerow([
                csv_safe(row["display_name"]),
                csv_safe(row["login"]),
                csv_safe(POSITION_LABEL.get(row["position"], row["position"])),
                csv_safe(WAGE_LABEL.get(row["wage_type"], row["wage_type"])),
                row["wage_rate"],
                row["shifts_count"],
                row["worked_minutes"],
                f"{row['worked_minutes'] / 60:.2f}",
                row["late_count"],
                row["late_minutes"],
                row["early_leave_count"],
                row["total_estimated_vnd"],
            ])
        audit(
            db,
            now_fn(),
            "timesheet_exported",
            actor=principal.user,
            venue_id=venue_id,
            detail={"from": start_day.isoformat(), "to": end_day.isoformat(), "rows": len(data["items"])},
        )
        db.commit()
        filename = f"bang-cong_{start_day.isoformat()}_{end_day.isoformat()}.csv"
        return Response(
            "\ufeff" + out.getvalue(),
            media_type="text/csv; charset=utf-8",
            headers={"Content-Disposition": f'attachment; filename="{filename}"'},
        )

    # =========================================================================
    # ĐỢT 3: GIAO CA KÉT THU NGÂN CHUNG (1 KÉT / QUÁN) & CẢNH BÁO TELEGRAM
    # =========================================================================

    def compute_handover_totals(db: Session, venue_id: int, opened_at: datetime, end_at: datetime) -> dict:
        pay_rows = db.execute(
            select(Payment.created_by, Payment.method, func.coalesce(func.sum(Payment.amount), 0), func.count(Payment.id))
            .where(
                Payment.venue_id == venue_id,
                Payment.created_at >= opened_at,
                Payment.created_at <= end_at,
            )
            .group_by(Payment.created_by, Payment.method)
        ).all()
        cash_total = 0
        transfer_total = 0
        by_cashier: dict[int, dict] = {}
        for uid, method, amount, cnt in pay_rows:
            amt = int(amount)
            if method == "cash":
                cash_total += amt
            elif method == "transfer":
                transfer_total += amt
            entry = by_cashier.setdefault(uid, {"user_id": uid, "cash": 0, "transfer": 0, "payments": 0})
            entry[method] = entry.get(method, 0) + amt
            entry["payments"] += int(cnt)

        paid_count = db.scalar(
            select(func.count(PlaySession.id)).where(
                PlaySession.venue_id == venue_id,
                PlaySession.status == "PAID",
                PlaySession.ended_at >= opened_at,
                PlaySession.ended_at <= end_at,
            )
        ) or 0
        void_count = db.scalar(
            select(func.count(PlaySession.id)).where(
                PlaySession.venue_id == venue_id,
                PlaySession.status == "VOID",
                PlaySession.ended_at >= opened_at,
                PlaySession.ended_at <= end_at,
            )
        ) or 0

        if by_cashier:
            names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(by_cashier.keys()))).all())
            for uid, entry in by_cashier.items():
                entry["display_name"] = names.get(uid, "")

        return {
            "expected_cash_vnd": cash_total,
            "expected_transfer_vnd": transfer_total,
            "sessions_paid_count": int(paid_count),
            "sessions_voided_count": int(void_count),
            "by_cashier": sorted(by_cashier.values(), key=lambda x: -(x["cash"] + x["transfer"])),
        }

    def handover_view(
        h: ShiftHandover,
        user_names: dict[int, str],
        *,
        live_totals: dict | None = None,
    ) -> dict:
        exp_cash = live_totals["expected_cash_vnd"] if live_totals else h.expected_cash_vnd
        exp_transfer = live_totals["expected_transfer_vnd"] if live_totals else h.expected_transfer_vnd
        paid_cnt = live_totals["sessions_paid_count"] if live_totals else h.sessions_paid_count
        void_cnt = live_totals["sessions_voided_count"] if live_totals else h.sessions_voided_count
        view = {
            "id": h.id,
            "status": h.status,
            "opened_by": h.opened_by,
            "opened_by_name": user_names.get(h.opened_by, ""),
            "closed_by": h.closed_by,
            "closed_by_name": user_names.get(h.closed_by) if h.closed_by else None,
            "received_by": h.received_by,
            "received_by_name": user_names.get(h.received_by) if h.received_by else None,
            "opened_at": _iso(h.opened_at),
            "closed_at": _iso(h.closed_at),
            "opening_cash_vnd": h.opening_cash_vnd,
            "expected_cash_vnd": exp_cash,
            "expected_transfer_vnd": exp_transfer,
            "expected_drawer_cash_vnd": h.opening_cash_vnd + exp_cash,
            "sessions_paid_count": paid_cnt,
            "sessions_voided_count": void_cnt,
            "actual_cash_vnd": h.actual_cash_vnd,
            "variance_vnd": h.variance_vnd,
            "handover_note": h.handover_note,
            "reviewed_by_name": user_names.get(h.reviewed_by) if h.reviewed_by else None,
            "reviewed_at": _iso(h.reviewed_at),
            "review_note": h.review_note,
        }
        if live_totals is not None:
            view["by_cashier"] = live_totals["by_cashier"]
        return view

    @router.get("/handovers/current")
    def get_current_handover(venue_id: int, _: CheckoutPerm, db: Db):
        now_naive = utc_naive(now_fn())
        current = db.scalar(
            select(ShiftHandover).where(ShiftHandover.venue_id == venue_id, ShiftHandover.status == "OPEN")
        )
        last_closed = db.scalar(
            select(ShiftHandover)
            .where(ShiftHandover.venue_id == venue_id, ShiftHandover.status != "OPEN")
            .order_by(ShiftHandover.closed_at.desc())
            .limit(1)
        )
        suggested = last_closed.actual_cash_vnd if (last_closed and last_closed.actual_cash_vnd is not None) else 0
        operators = db.scalars(
            select(User)
            .where(User.venue_id == venue_id, User.role.in_(("owner", "staff")), User.status == "ACTIVE")
            .order_by(User.role, User.display_name)
        ).all()
        names = {u.id: u.display_name for u in operators}
        open_view = None
        if current is not None:
            if current.opened_by not in names:
                u = db.get(User, current.opened_by)
                if u:
                    names[u.id] = u.display_name
            totals = compute_handover_totals(db, venue_id, current.opened_at, now_naive)
            open_view = handover_view(current, names, live_totals=totals)

        return {
            "open": open_view,
            "suggested_opening_cash_vnd": suggested,
            "operators": [{"id": u.id, "display_name": u.display_name, "role": u.role} for u in operators],
        }

    @router.post("/handovers/open", status_code=201)
    def open_handover(venue_id: int, body: HandoverOpenBody, principal: CheckoutPerm, db: Db):
        now = now_fn()
        naive_now = utc_naive(now)
        handover = ShiftHandover(
            id=str(uuid4()),
            venue_id=venue_id,
            opened_by=principal.user.id,
            opened_at=naive_now,
            status="OPEN",
            opening_cash_vnd=body.opening_cash_vnd,
            handover_note=body.note.strip() if body.note and body.note.strip() else None,
        )
        db.add(handover)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Quán đang có ca két thu ngân mở. Hãy chốt ca hiện tại trước khi mở ca mới.")
        audit(
            db,
            now,
            "shift_handover_opened",
            actor=principal.user,
            venue_id=venue_id,
            target=handover.id[:8].upper(),
            detail={"opening_cash_vnd": body.opening_cash_vnd},
        )
        db.commit()
        totals = compute_handover_totals(db, venue_id, naive_now, naive_now)
        return handover_view(handover, {principal.user.id: principal.user.display_name}, live_totals=totals)

    @router.post("/handovers/{handover_id}/close")
    def close_handover(venue_id: int, handover_id: str, body: HandoverCloseBody, principal: CheckoutPerm, db: Db):
        handover = db.get(ShiftHandover, handover_id)
        if handover is None or handover.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy ca giao nhận két.")
        if handover.status != "OPEN":
            raise HTTPException(409, "Ca giao nhận này đã được chốt.")

        receiver: User | None = None
        if body.received_by is not None:
            receiver = db.get(User, body.received_by)
            if receiver is None or receiver.venue_id != venue_id or receiver.role not in ("owner", "staff"):
                raise HTTPException(400, "Người nhận bàn giao không thuộc quán này.")

        now = now_fn()
        naive_now = utc_naive(now)
        claimed = db.execute(
            update(ShiftHandover)
            .where(
                ShiftHandover.id == handover.id,
                ShiftHandover.venue_id == venue_id,
                ShiftHandover.status == "OPEN",
            )
            .values(status="SUBMITTED", closed_by=principal.user.id, closed_at=naive_now)
        )
        if claimed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Ca giao nhận này vừa được chốt ở nơi khác.")

        totals = compute_handover_totals(db, venue_id, handover.opened_at, naive_now)
        expected_drawer = handover.opening_cash_vnd + totals["expected_cash_vnd"]
        variance = body.actual_cash_vnd - expected_drawer

        next_note = handover.handover_note
        if body.note and body.note.strip():
            extra = body.note.strip()
            next_note = f"{next_note} · {extra}"[:300] if next_note else extra

        db.execute(
            update(ShiftHandover)
            .where(ShiftHandover.id == handover.id)
            .values(
                received_by=receiver.id if receiver else None,
                expected_cash_vnd=totals["expected_cash_vnd"],
                expected_transfer_vnd=totals["expected_transfer_vnd"],
                sessions_paid_count=totals["sessions_paid_count"],
                sessions_voided_count=totals["sessions_voided_count"],
                actual_cash_vnd=body.actual_cash_vnd,
                variance_vnd=variance,
                handover_note=next_note,
            )
        )
        audit(
            db,
            now,
            "shift_handover_closed",
            actor=principal.user,
            venue_id=venue_id,
            target=handover.id[:8].upper(),
            detail={
                "opening_cash_vnd": handover.opening_cash_vnd,
                "expected_cash_vnd": totals["expected_cash_vnd"],
                "expected_transfer_vnd": totals["expected_transfer_vnd"],
                "actual_cash_vnd": body.actual_cash_vnd,
                "variance_vnd": variance,
            },
        )
        cfg = get_settings_values(db, venue_id)
        db.commit()
        db.refresh(handover)

        threshold = cfg["handover_variance_alert_vnd"]
        if on_alert is not None and abs(variance) > threshold:
            sign = "+" if variance > 0 else "−"
            kind_txt = "thừa" if variance > 0 else "thiếu"
            on_alert(
                venue_id,
                "SHIFT_CASH_VARIANCE",
                f"Lệch két giao ca · {sign}{abs(variance):,} ₫",
                (
                    f"{principal.user.display_name} ({principal.user.login}) chốt ca két thu ngân "
                    f"{kind_txt} {abs(variance):,} ₫ "
                    f"(dự kiến {expected_drawer:,} ₫, thực đếm {body.actual_cash_vnd:,} ₫)."
                ),
                dedupe_key=f"handover:{handover.id}",
            )

        uids = {u for u in (handover.opened_by, handover.closed_by, handover.received_by) if u is not None}
        names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(uids))).all())
        return handover_view(handover, names, live_totals=totals)

    @router.get("/handovers")
    def list_handovers(
        venue_id: int,
        principal: CheckoutPerm,
        db: Db,
        date_from: str | None = None,
        date_to: str | None = None,
        status: Literal["OPEN", "SUBMITTED", "APPROVED", "FLAGGED"] | None = None,
        limit: int = 50,
    ):
        now = now_fn()
        naive_now = utc_naive(now)
        query = select(ShiftHandover).where(ShiftHandover.venue_id == venue_id)

        if principal.user.role == "staff" and not principal.permissions.get("view_reports"):
            # Thu ngân chỉ xem lịch sử giao ca 7 ngày gần đây của quán
            cutoff = naive_now - timedelta(days=7)
            query = query.where(ShiftHandover.opened_at >= cutoff)
        else:
            start_day, end_day = parse_day_range(date_from, date_to, default_days=30, max_days=MAX_RANGE_DAYS)
            to_utc = lambda d: datetime(d.year, d.month, d.day, tzinfo=zone).astimezone(timezone.utc).replace(tzinfo=None)
            query = query.where(
                ShiftHandover.opened_at >= to_utc(start_day),
                ShiftHandover.opened_at < to_utc(end_day + timedelta(days=1)),
            )

        if status:
            query = query.where(ShiftHandover.status == status)

        rows = db.scalars(
            query.order_by(ShiftHandover.opened_at.desc()).limit(max(1, min(limit, 200)))
        ).all()
        uids: set[int] = set()
        for r in rows:
            for uid in (r.opened_by, r.closed_by, r.received_by, r.reviewed_by):
                if uid is not None:
                    uids.add(uid)
        names = (
            dict(db.execute(select(User.id, User.display_name).where(User.id.in_(uids))).all())
            if uids
            else {}
        )
        items = []
        for r in rows:
            live = compute_handover_totals(db, venue_id, r.opened_at, naive_now) if r.status == "OPEN" else None
            items.append(handover_view(r, names, live_totals=live))
        return {"items": items}

    @router.post("/handovers/{handover_id}/review")
    def review_handover(venue_id: int, handover_id: str, body: HandoverReviewBody, principal: OwnerOnly, db: Db):
        handover = db.get(ShiftHandover, handover_id)
        if handover is None or handover.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy ca giao nhận két.")
        if handover.status == "OPEN":
            raise HTTPException(409, "Ca két đang mở, hãy chốt ca trước khi duyệt.")
        now = now_fn()
        handover.status = body.status
        handover.reviewed_by = principal.user.id
        handover.reviewed_at = utc_naive(now)
        handover.review_note = body.review_note.strip() if body.review_note and body.review_note.strip() else None
        audit(
            db,
            now,
            "shift_handover_reviewed",
            actor=principal.user,
            venue_id=venue_id,
            target=handover.id[:8].upper(),
            detail={"status": body.status},
        )
        db.commit()
        uids = {u for u in (handover.opened_by, handover.closed_by, handover.received_by, handover.reviewed_by) if u is not None}
        names = dict(db.execute(select(User.id, User.display_name).where(User.id.in_(uids))).all())
        return handover_view(handover, names)

    return router
