"""Xác thực, phiên, CSRF, phân quyền và cô lập theo quán."""
import secrets
import unicodedata
from collections import defaultdict, deque
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Callable

from fastapi import APIRouter, Cookie, Depends, Header, HTTPException, Request, Response
from pydantic import BaseModel, Field
from sqlalchemy import func, select
from sqlalchemy.exc import IntegrityError
from sqlalchemy.orm import Session

from apps.manage_api.models import (
    AttendanceLog,
    AuditLog,
    AuthSession,
    StaffProfile,
    User,
    Venue,
    VenueMatchSettings,
    VenueStaffSettings,
)
from apps.manage_api.netutil import client_ip as resolve_client_ip
from apps.manage_api.plans import today_local, venue_plan_view
from apps.manage_api.security import DUMMY_HASH, hash_password, new_token, password_problem, token_digest, verify_password
from apps.manage_api.staff_ops import permission_list, resolve_permissions
from apps.manage_api.textutil import PHONE_RE, normalize_phone

COOKIE = "sb_manage_session"
SAFE_METHODS = {"GET", "HEAD", "OPTIONS"}
SESSION_HOURS = 12
GUEST_PREFIX = "guest-"
GUEST_SESSION_HOURS = 168
GUEST_PASSWORD_HASH = "!guest"
MAX_FAILED = 5
LOCK_MINUTES = 15
IP_WINDOW_SECONDS = 300
IP_MAX_ATTEMPTS = 30
GENERIC_LOGIN_ERROR = "Sai tài khoản hoặc mật khẩu."


def is_guest(user: User) -> bool:
    return user.role == "customer" and user.login.startswith(GUEST_PREFIX)


def clean_nickname(raw: str) -> str:
    if len(raw) > 200:
        raise HTTPException(400, "Biệt danh cần dài từ 2 đến 24 ký tự.")
    if any(unicodedata.category(ch).startswith("C") for ch in raw):
        raise HTTPException(400, "Biệt danh không được chứa ký tự điều khiển.")
    cleaned = " ".join(raw.split())
    if not 2 <= len(cleaned) <= 24:
        raise HTTPException(400, "Biệt danh cần dài từ 2 đến 24 ký tự.")
    return cleaned


def utc_naive(value: datetime) -> datetime:
    """SQLite lưu datetime không múi giờ; quy ước toàn bộ là UTC."""
    return value.astimezone(timezone.utc).replace(tzinfo=None) if value.tzinfo else value


def audit(db: Session, now: datetime, action: str, *, actor: User | None = None, venue_id: int | None = None,
          target: str | None = None, detail: dict | None = None) -> None:
    db.add(AuditLog(at=utc_naive(now), actor_user_id=actor.id if actor else None,
                    venue_id=venue_id if venue_id is not None else (actor.venue_id if actor else None),
                    action=action, target=target, detail=detail or {}))


class LoginBody(BaseModel):
    login: str = Field(min_length=1, max_length=120)
    password: str = Field(min_length=1, max_length=200)
    venue_slug: str | None = Field(default=None, max_length=60)


class RegisterBody(BaseModel):
    venue_slug: str = Field(min_length=1, max_length=60)
    display_name: str = Field(min_length=1, max_length=120)
    phone: str = Field(min_length=1, max_length=20)
    password: str = Field(min_length=1, max_length=200)


class GuestJoinBody(BaseModel):
    nickname: str
    venue_slug: str | None = Field(default=None, max_length=60)


class ChangePasswordBody(BaseModel):
    current_password: str = Field(default="", max_length=200)
    new_password: str = Field(max_length=200)


def public_user(
    user: User,
    venue: Venue | None,
    csrf_token: str | None = None,
    *,
    is_trial: bool | None = None,
    permissions: dict[str, bool] | None = None,
    position: str | None = None,
    today: date | None = None,
) -> dict:
    extra: dict = {}
    if user.role in ("owner", "staff") and permissions is not None:
        extra["permissions"] = permission_list(permissions)
        extra["position"] = position
    return {
        "id": user.id, "role": user.role, "login": user.login, "display_name": user.display_name,
        "must_change_password": user.must_change_password,
        "is_guest": is_guest(user),
        **({"is_trial": is_trial} if is_trial is not None else {}),
        **extra,
        "venue": {"id": venue.id, "name": venue.name, "slug": venue.slug,
                  **venue_plan_view(venue, today or today_local(datetime.now(timezone.utc)))} if venue else None,
        **({"csrf_token": csrf_token} if csrf_token else {}),
    }


class Principal:
    """Người đang đăng nhập đã được xác minh cho request hiện tại."""
    def __init__(
        self,
        user: User,
        session: AuthSession,
        venue: Venue | None,
        *,
        is_trial: bool = False,
        permissions: dict[str, bool] | None = None,
        position: str | None = None,
    ):
        self.user, self.session, self.venue, self.is_trial = user, session, venue, is_trial
        self.permissions = dict(permissions) if permissions is not None else resolve_permissions(user.role)
        self.position = position


def build_auth(
    get_db: Callable,
    clock: Callable[[], datetime],
    cookie_secure: bool,
    *,
    trusted_proxies: tuple[str, ...] = (),
    ip_max_attempts: int = IP_MAX_ATTEMPTS,
    guest_venue_slug: str | None = None,
    guest_max_per_hour: int = 300,
    guest_max_per_day: int = 2000,
):
    """Tạo router + dependency gắn với DB/clock của app (không dùng biến toàn cục)."""
    router = APIRouter()
    auth_router = APIRouter(prefix="/api/auth", tags=["auth"])
    public_router = APIRouter(prefix="/api/public", tags=["public"])
    ip_hits: dict[str, deque] = defaultdict(deque)
    guest_slug = guest_venue_slug.strip().lower() or None if guest_venue_slug else None

    def active_guest_venue(db: Session) -> Venue | None:
        if not guest_slug:
            return None
        venue = db.scalar(select(Venue).where(Venue.slug == guest_slug))
        if venue is None or venue.status != "ACTIVE":
            return None
        return venue

    def is_demo_guest(user: User, venue: Venue | None) -> bool:
        return bool(is_guest(user) and guest_slug and venue is not None and venue.slug == guest_slug)

    def venue_allows_guest(db: Session, venue: Venue | None) -> bool:
        if venue is None or venue.status != "ACTIVE":
            return False
        if guest_slug and venue.slug == guest_slug:
            return True
        settings = db.get(VenueMatchSettings, venue.id)
        return bool(settings and settings.allow_friendly and settings.allow_guest_qr)

    def request_ip(request: Request) -> str:
        peer = request.client.host if request.client else None
        return resolve_client_ip(peer, request.headers.get("x-forwarded-for"), trusted_proxies) or "unknown"

    def throttle(request: Request) -> None:
        now = clock().timestamp()
        hits = ip_hits[request_ip(request)]
        while hits and now - hits[0] > IP_WINDOW_SECONDS:
            hits.popleft()
        if len(hits) >= ip_max_attempts:
            raise HTTPException(429, "Thử đăng nhập quá nhiều lần. Đợi vài phút rồi thử lại.")
        hits.append(now)

    def resolve_user_access(db: Session, user: User) -> tuple[dict[str, bool], str | None]:
        if user.role == "staff":
            profile = db.get(StaffProfile, user.id)
            pos = profile.position if profile else "cashier"
            return resolve_permissions("staff", pos, profile.permissions if profile else None), pos
        return resolve_permissions(user.role), None

    def current_principal(request: Request, db: Annotated[Session, Depends(get_db)],
                          token: Annotated[str | None, Cookie(alias=COOKIE)] = None,
                          csrf: Annotated[str | None, Header(alias="X-CSRF-Token")] = None) -> Principal:
        if not token:
            raise HTTPException(401, "Cần đăng nhập.")
        now = utc_naive(clock())
        session = db.scalar(select(AuthSession).where(AuthSession.token_hash == token_digest(token)))
        if session is None or session.expires_at <= now:
            raise HTTPException(401, "Phiên đăng nhập đã hết hạn. Hãy đăng nhập lại.")
        user = db.get(User, session.user_id)
        venue = db.get(Venue, user.venue_id) if user and user.venue_id else None
        if user is None or user.status != "ACTIVE" or (venue is not None and venue.status != "ACTIVE"):
            raise HTTPException(401, "Tài khoản hoặc quán đã bị khoá.")
        if is_guest(user) and not venue_allows_guest(db, venue):
            raise HTTPException(401, "Chế độ chơi thử đã tắt.")
        if request.method not in SAFE_METHODS and not (csrf and csrf == session.csrf_token):
            raise HTTPException(403, "Thiếu hoặc sai mã CSRF.")
        session.last_seen_at = now
        db.commit()
        perms, pos = resolve_user_access(db, user)
        return Principal(user, session, venue, is_trial=is_demo_guest(user, venue), permissions=perms, position=pos)

    def require_roles(*roles: str) -> Callable:
        def dependency(principal: Annotated[Principal, Depends(current_principal)]) -> Principal:
            if principal.user.role not in roles:
                raise HTTPException(403, "Bạn không có quyền thực hiện thao tác này.")
            if principal.user.must_change_password:
                raise HTTPException(403, "Cần đổi mật khẩu trước khi tiếp tục.")
            return principal
        return dependency

    def venue_scope(venue_id: int, principal: Annotated[Principal, Depends(require_roles("platform_admin", "owner", "staff", "customer"))]) -> Principal:
        """Cô lập quán: người dùng thuộc quán chỉ truy cập đúng quán của mình. Admin được xem mọi quán."""
        if principal.user.role != "platform_admin" and principal.user.venue_id != venue_id:
            # 404 thay vì 403 để không lộ quán khác có tồn tại hay không.
            raise HTTPException(404, "Không tìm thấy quán.")
        return principal

    def issue_session(db: Session, user: User, venue: Venue | None, response: Response, naive_now: datetime):
        hours = GUEST_SESSION_HOURS if is_guest(user) else SESSION_HOURS
        token, csrf = new_token(), new_token()
        db.add(AuthSession(token_hash=token_digest(token), csrf_token=csrf, user_id=user.id, created_at=naive_now,
                           last_seen_at=naive_now, expires_at=naive_now + timedelta(hours=hours)))
        db.commit()
        response.set_cookie(COOKIE, token, max_age=hours * 3600, httponly=True, samesite="lax",
                            secure=cookie_secure, path="/")
        perms, pos = resolve_user_access(db, user)
        return public_user(user, venue, csrf, is_trial=is_demo_guest(user, venue), permissions=perms, position=pos,
                           today=today_local(clock()))

    def require_venue_roles(*roles: str) -> Callable:
        """Vai trò trong ĐÚNG quán của URL. Quản trị nền tảng không vận hành quán nên không nằm trong các vai trò này."""
        def dependency(venue_id: int, principal: Annotated[Principal, Depends(require_roles(*roles))]) -> Principal:
            if principal.user.venue_id != venue_id:
                raise HTTPException(404, "Không tìm thấy quán.")
            return principal
        return dependency

    def require_venue_permission(permission: str, *, require_clock_in: bool = False) -> Callable:
        """Kiểm tra quyền chi tiết theo nhân viên trong đúng quán. Chủ quán luôn có toàn quyền."""
        def dependency(
            venue_id: int,
            principal: Annotated[Principal, Depends(require_venue_roles("owner", "staff"))],
            db: Annotated[Session, Depends(get_db)],
        ) -> Principal:
            if principal.user.role == "owner":
                return principal
            if not principal.permissions.get(permission, False):
                raise HTTPException(403, "Bạn không có quyền thực hiện thao tác này.")
            if require_clock_in:
                cfg = db.get(VenueStaffSettings, venue_id)
                if cfg is not None and cfg.require_clock_in_to_operate:
                    open_att = db.scalar(
                        select(AttendanceLog.id)
                        .where(
                            AttendanceLog.venue_id == venue_id,
                            AttendanceLog.user_id == principal.user.id,
                            AttendanceLog.status == "OPEN",
                        )
                        .limit(1)
                    )
                    if open_att is None:
                        raise HTTPException(403, "Cần chấm công vào ca trước khi thao tác bàn.")
            return principal
        return dependency

    @public_router.get("/guest")
    def public_guest(db: Annotated[Session, Depends(get_db)]):
        venue = active_guest_venue(db)
        if venue is None:
            return {"enabled": False, "venue_name": None}
        return {"enabled": True, "venue_name": venue.name}

    @auth_router.post("/guest", status_code=201)
    def join_guest(body: GuestJoinBody, response: Response, db: Annotated[Session, Depends(get_db)]):
        if body.venue_slug and body.venue_slug.strip():
            venue = db.scalar(select(Venue).where(Venue.slug == body.venue_slug.strip().lower()))
            if not venue_allows_guest(db, venue):
                raise HTTPException(404, "Chế độ chơi thử đang tắt.")
        else:
            venue = active_guest_venue(db)
            if venue is None:
                raise HTTPException(404, "Chế độ chơi thử đang tắt.")
        nickname = clean_nickname(body.nickname)
        now = clock()
        naive_now = utc_naive(now)
        guest_filter = (User.role == "customer", User.login.startswith(GUEST_PREFIX))
        hour_count = db.scalar(
            select(func.count()).select_from(User).where(*guest_filter, User.created_at > naive_now - timedelta(hours=1))
        )
        if hour_count >= guest_max_per_hour:
            raise HTTPException(429, "Lượt chơi thử trong giờ này đã đầy. Hãy thử lại sau.")
        day_count = db.scalar(
            select(func.count()).select_from(User).where(*guest_filter, User.created_at > naive_now - timedelta(hours=24))
        )
        if day_count >= guest_max_per_day:
            raise HTTPException(429, "Lượt chơi thử hôm nay đã đầy. Hãy thử lại sau.")
        user = None
        for _ in range(3):
            login_id = f"{GUEST_PREFIX}{secrets.token_hex(6)}"
            candidate = User(role="customer", login=login_id, display_name=nickname,
                             password_hash=GUEST_PASSWORD_HASH, venue_id=venue.id, created_at=naive_now)
            db.add(candidate)
            try:
                db.flush()
                user = candidate
                break
            except IntegrityError:
                db.rollback()
        if user is None:
            raise HTTPException(503, "Không thể tạo tài khoản chơi thử lúc này. Hãy thử lại.")
        audit(db, now, "guest_joined", actor=user, venue_id=venue.id, target=user.login)
        return issue_session(db, user, venue, response, naive_now)

    @auth_router.post("/login")
    def login(body: LoginBody, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
        throttle(request)
        now = clock()
        naive_now = utc_naive(now)
        login_id = body.login.strip().lower()
        query = select(User).where(User.login == login_id)
        venue = None
        if body.venue_slug:
            venue = db.scalar(select(Venue).where(Venue.slug == body.venue_slug))
            query = query.where(User.role == "customer", User.venue_id == (venue.id if venue else -1))
        else:
            query = query.where(User.role != "customer")
        user = db.scalar(query)

        if user is None:
            verify_password(body.password, DUMMY_HASH)
            audit(db, now, "login_failed", target=login_id, detail={"reason": "unknown"})
            db.commit()
            raise HTTPException(401, GENERIC_LOGIN_ERROR)
        if user.locked_until and user.locked_until > naive_now:
            audit(db, now, "login_blocked_locked", actor=user)
            db.commit()
            raise HTTPException(423, "Tài khoản tạm khoá do nhập sai nhiều lần. Thử lại sau ít phút.")
        if not verify_password(body.password, user.password_hash):
            user.failed_attempts += 1
            if user.failed_attempts >= MAX_FAILED:
                user.locked_until = naive_now + timedelta(minutes=LOCK_MINUTES)
                user.failed_attempts = 0
                audit(db, now, "account_locked", actor=user)
            audit(db, now, "login_failed", actor=user, detail={"reason": "bad_password"})
            db.commit()
            raise HTTPException(401, GENERIC_LOGIN_ERROR)
        user_venue = db.get(Venue, user.venue_id) if user.venue_id else None
        if user.status != "ACTIVE" or (user_venue is not None and user_venue.status != "ACTIVE"):
            audit(db, now, "login_blocked_disabled", actor=user)
            db.commit()
            raise HTTPException(401, GENERIC_LOGIN_ERROR)

        user.failed_attempts = 0
        user.locked_until = None
        audit(db, now, "login_ok", actor=user)
        return issue_session(db, user, user_venue, response, naive_now)

    @auth_router.post("/register", status_code=201)
    def register(body: RegisterBody, request: Request, response: Response, db: Annotated[Session, Depends(get_db)]):
        """Khách tự đăng ký tài khoản ở MỘT quán (theo địa chỉ quán). Mỗi quán có tài khoản riêng."""
        throttle(request)
        now = clock()
        venue = db.scalar(select(Venue).where(Venue.slug == body.venue_slug.strip().lower()))
        if venue is None or venue.status != "ACTIVE":
            raise HTTPException(404, "Không tìm thấy quán.")
        phone = normalize_phone(body.phone)
        if not PHONE_RE.fullmatch(phone):
            raise HTTPException(400, "Số điện thoại cần đủ 10 chữ số, bắt đầu bằng 0.")
        problem = password_problem(body.password)
        if problem:
            raise HTTPException(400, problem)
        if db.scalar(select(User.id).where(User.venue_id == venue.id, User.role == "customer", User.login == phone)):
            raise HTTPException(409, "Số điện thoại này đã có tài khoản ở quán. Hãy đăng nhập.")
        user = User(role="customer", login=phone, display_name=body.display_name.strip(), password_hash=hash_password(body.password),
                    venue_id=venue.id, created_at=utc_naive(now))
        db.add(user)
        try:
            db.flush()
        except IntegrityError:
            db.rollback()
            raise HTTPException(409, "Số điện thoại này đã có tài khoản ở quán. Hãy đăng nhập.")
        audit(db, now, "customer_registered", actor=user, venue_id=venue.id, target=phone)
        return issue_session(db, user, venue, response, utc_naive(now))

    @auth_router.get("/me")
    def me(principal: Annotated[Principal, Depends(current_principal)]):
        return public_user(
            principal.user,
            principal.venue,
            principal.session.csrf_token,
            is_trial=principal.is_trial,
            permissions=principal.permissions,
            position=principal.position,
            today=today_local(clock()),
        )

    @auth_router.post("/logout")
    def logout(response: Response, principal: Annotated[Principal, Depends(current_principal)],
               db: Annotated[Session, Depends(get_db)]):
        db.delete(db.get(AuthSession, principal.session.id))
        audit(db, clock(), "logout", actor=principal.user)
        db.commit()
        response.delete_cookie(COOKIE, path="/")
        return {"ok": True}

    @auth_router.post("/change-password")
    def change_password(body: ChangePasswordBody, principal: Annotated[Principal, Depends(current_principal)],
                        db: Annotated[Session, Depends(get_db)]):
        user = principal.user
        if is_guest(user):
            raise HTTPException(403, "Bản chơi thử không đổi mật khẩu.")
        # Mật khẩu tạm: người dùng vừa đăng nhập bằng nó nên không hỏi lại.
        if not user.must_change_password and not verify_password(body.current_password, user.password_hash):
            raise HTTPException(400, "Mật khẩu hiện tại không đúng.")
        problem = password_problem(body.new_password)
        if problem:
            raise HTTPException(400, problem)
        if verify_password(body.new_password, user.password_hash):
            raise HTTPException(400, "Mật khẩu mới phải khác mật khẩu hiện tại.")
        user.password_hash = hash_password(body.new_password)
        user.must_change_password = False
        # Đăng xuất mọi thiết bị khác.
        for other in db.scalars(select(AuthSession).where(AuthSession.user_id == user.id, AuthSession.id != principal.session.id)):
            db.delete(other)
        audit(db, clock(), "password_changed", actor=user)
        db.commit()
        return {"ok": True}

    router.include_router(auth_router)
    router.include_router(public_router)
    return router, current_principal, require_roles, venue_scope, require_venue_roles, require_venue_permission
