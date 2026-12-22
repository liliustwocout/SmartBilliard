from contextlib import asynccontextmanager
from datetime import datetime, timedelta, timezone
from pathlib import Path
import re
from typing import Callable

from typing import Annotated

from fastapi import Depends, FastAPI, HTTPException
from sqlalchemy import create_engine, event, func, or_, select, text
from sqlalchemy.orm import Session
from sqlalchemy.engine import make_url
from sqlalchemy.pool import StaticPool
from starlette.middleware.trustedhost import TrustedHostMiddleware
from starlette.responses import JSONResponse

from apps.manage_api.config import ManageSettings
from apps.manage_api.admin import build_admin
from apps.manage_api.alert_api import CloudAlertService, build_alert_api
from apps.manage_api.booking_api import build_booking_api
from apps.manage_api.clip_storage import LocalDiskClipStorage
from apps.manage_api.game_api import build_game_api
from apps.manage_api.highlight_api import build_highlight_api
from apps.manage_api.hints_api import build_hints_api
from apps.manage_api.match_api import build_match_api
from apps.manage_api.report_api import build_report_api
from apps.manage_api.payments import provider_for
from apps.manage_api.payroll_api import build_payroll_api
from apps.manage_api.shop_api import build_shop_api
from apps.manage_api.staff_api import build_staff_api
from apps.manage_api.tax_api import build_tax_api
from apps.manage_api.telegram_client import TelegramClient
from apps.manage_api.trial import GuestTrial, build_trial_api
from apps.manage_api.venue_api import build_venue_api
from apps.manage_api.auth import GUEST_PREFIX, Principal, build_auth
from apps.manage_api.textutil import fold
from apps.manage_api.models import AuditLog, Base, User, Venue
from apps.manage_api.schema_upgrade import upgrade_schema
from apps.manage_api.plans import feature_for_path, has_feature, plan_required_body, today_local, venue_plan_view


def create_app(settings: ManageSettings | None = None,
               clock: Callable[[], datetime] | None = None) -> FastAPI:
    settings = settings or ManageSettings.from_env()
    clock = clock or (lambda: datetime.now(timezone.utc))
    url = make_url(settings.database_url)
    in_memory = url.database in (None, "", ":memory:")
    if not in_memory:
        Path(url.database).parent.mkdir(parents=True, exist_ok=True)
    engine = create_engine(settings.database_url, connect_args={"check_same_thread": False},
                           **({"poolclass": StaticPool} if in_memory else {}))

    @event.listens_for(engine, "connect")
    def sqlite_setup(connection, _):
        connection.execute("PRAGMA foreign_keys=ON")
        connection.execute("PRAGMA busy_timeout=5000")
        connection.create_function("fold", 1, fold, deterministic=True)

    telegram_client = TelegramClient(
        settings.telegram_bot_token,
        api_base=settings.telegram_api_base,
    )
    alert_service = CloudAlertService(engine, telegram_client, clock, settings.timezone)

    @asynccontextmanager
    async def lifespan(_app):
        Base.metadata.create_all(engine)
        upgrade_schema(engine)
        yield
        alert_service.shutdown()
        engine.dispose()

    app = FastAPI(title="SmartBilliard · Phòng quản lý", version="0.1.0", lifespan=lifespan)
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=list(settings.allowed_hosts))
    app.state.engine = engine
    app.state.settings = settings
    app.state.alert_service = alert_service

    @app.middleware("http")
    async def same_origin_writes(request, call_next):
        if request.method not in {"GET", "HEAD", "OPTIONS"}:
            origin = request.headers.get("origin")
            if origin is not None and origin not in settings.allowed_origins:
                return JSONResponse({"detail": "Nguồn yêu cầu không được chấp nhận"}, status_code=403)
        return await call_next(request)

    def get_db():
        with Session(engine) as db:
            yield db

    venue_path = re.compile(r"^/api/venues/(\d+)/(.+)$")

    @app.middleware("http")
    async def plan_gate(request, call_next):
        """Chặn tính năng ngoài gói của quán ở máy chủ, không chỉ ẩn trên web."""
        match = venue_path.match(request.url.path)
        feature = feature_for_path(match.group(2)) if match else None
        if feature is not None:
            with Session(engine) as db:
                venue = db.get(Venue, int(match.group(1)))
                if venue is not None and not has_feature(venue, feature, today_local(clock(), settings.timezone)):
                    return JSONResponse(plan_required_body(feature), status_code=403)
        return await call_next(request)

    auth_router, current_principal, require_roles, venue_scope, require_venue_roles, require_venue_permission = build_auth(
        get_db,
        clock,
        settings.cookie_secure,
        trusted_proxies=settings.trusted_proxies,
        ip_max_attempts=settings.ip_max_attempts,
        guest_venue_slug=settings.guest_venue_slug,
        guest_max_per_hour=settings.guest_max_per_hour,
        guest_max_per_day=settings.guest_max_per_day,
    )
    app.include_router(auth_router)
    trial = GuestTrial(clock, settings.timezone)
    app.include_router(build_trial_api(get_db, require_venue_roles, trial))
    app.include_router(build_admin(get_db, require_roles, clock, settings.timezone))
    app.include_router(
        build_venue_api(
            get_db,
            require_venue_roles,
            clock,
            settings.timezone,
            on_alert=alert_service.emit_async,
            require_venue_permission=require_venue_permission,
        )
    )
    app.include_router(build_shop_api(get_db, require_venue_roles, clock, require_venue_permission=require_venue_permission))
    app.include_router(
        build_staff_api(
            get_db,
            require_venue_roles,
            require_venue_permission,
            clock,
            settings.timezone,
            trusted_proxies=settings.trusted_proxies,
            on_alert=alert_service.emit_async,
        )
    )
    app.include_router(build_payroll_api(get_db, require_venue_roles, clock, settings.timezone))
    app.include_router(build_tax_api(get_db, require_venue_roles, clock, settings.timezone))
    booking_router, public_router = build_booking_api(
        get_db,
        require_venue_roles,
        clock,
        settings.timezone,
        provider_for(settings.payment_provider),
        trial,
        require_venue_permission=require_venue_permission,
    )
    app.include_router(booking_router)
    app.include_router(public_router)
    app.include_router(
        build_report_api(
            get_db,
            require_venue_roles,
            clock,
            settings.timezone,
            require_venue_permission=require_venue_permission,
        )
    )
    app.include_router(build_game_api(get_db, require_venue_roles, clock, settings.timezone, settings.trusted_proxies,
                                      require_roles, settings.guest_venue_slug))
    match_router, match_public = build_match_api(
        get_db,
        require_venue_roles,
        clock,
        settings.timezone,
        settings.guest_venue_slug,
        trial,
        on_alert=alert_service.emit_async,
        require_venue_permission=require_venue_permission,
    )
    app.include_router(match_router)
    app.include_router(match_public)
    alert_router, alert_edge_router, alert_webhook_router = build_alert_api(
        get_db,
        require_venue_roles,
        clock,
        alert_service,
        bot_username=settings.telegram_bot_username,
        webhook_secret=settings.telegram_webhook_secret,
    )
    app.include_router(alert_router)
    app.include_router(alert_edge_router)
    app.include_router(alert_webhook_router)
    clip_storage = LocalDiskClipStorage(Path(settings.highlight_storage_dir))
    hl_router, hl_edge_router, hl_public_router = build_highlight_api(
        get_db,
        require_venue_roles,
        clock,
        clip_storage,
        trial,
        ttl_days=settings.highlight_ttl_days,
        max_clip_mb=settings.highlight_max_clip_mb,
        max_venue_mb=settings.highlight_max_venue_mb,
    )
    app.include_router(hl_router)
    app.include_router(hl_edge_router)
    app.include_router(hl_public_router)
    app.include_router(build_hints_api(get_db, current_principal, clock, settings.timezone, guest_venue_slug=settings.guest_venue_slug))
    app.state.clock = clock

    @app.get("/api/venues/{venue_id}")
    def get_venue(venue_id: int, principal: Annotated[Principal, Depends(venue_scope)],
                  db: Annotated[Session, Depends(get_db)]):
        venue = db.get(Venue, venue_id)
        if venue is None:
            raise HTTPException(404, "Không tìm thấy quán.")
        return {"id": venue.id, "name": venue.name, "slug": venue.slug, "status": venue.status,
                **venue_plan_view(venue, today_local(clock(), settings.timezone))}

    def audit_rows(db: Session, query, limit: int, action: str | None, venue_id: int | None, q: str,
                   date_from: str | None, date_to: str | None) -> list[dict]:
        """Lọc nhật ký: loại hành động, quán, từ khoá (đối tượng hoặc tên đăng nhập người làm), ngày theo giờ Việt Nam (UTC+7)."""
        if action:
            query = query.where(AuditLog.action == action)
        if venue_id is not None:
            query = query.where(AuditLog.venue_id == venue_id)
        needle = q.strip().lower()
        if needle:
            like = f"%{needle.replace('%', '').replace('_', '')}%"
            actor_ids = select(User.id).where(func.lower(User.login).like(like))
            query = query.where(or_(func.lower(AuditLog.target).like(like), AuditLog.actor_user_id.in_(actor_ids)))

        def day_start(value: str | None, plus: int = 0) -> datetime | None:
            if not value:
                return None
            try:
                local = datetime.strptime(value, "%Y-%m-%d") + timedelta(days=plus)
            except ValueError:
                raise HTTPException(400, "Ngày cần dạng YYYY-MM-DD.")
            return local - timedelta(hours=7)  # 00:00 giờ VN → UTC không múi giờ

        lower, upper = day_start(date_from), day_start(date_to, 1)
        if lower is not None:
            query = query.where(AuditLog.at >= lower)
        if upper is not None:
            query = query.where(AuditLog.at < upper)
        rows = db.scalars(query.order_by(AuditLog.id.desc()).limit(max(1, min(limit, 500)))).all()
        logins = dict(db.execute(select(User.id, User.login).where(User.id.in_({r.actor_user_id for r in rows if r.actor_user_id}))).all())
        venues = dict(db.execute(select(Venue.id, Venue.name).where(Venue.id.in_({r.venue_id for r in rows if r.venue_id}))).all())
        return [{"id": r.id, "at": r.at.isoformat() + "Z", "actor_user_id": r.actor_user_id,
                 "actor_login": logins.get(r.actor_user_id), "venue_id": r.venue_id, "venue_name": venues.get(r.venue_id),
                 "action": r.action, "target": r.target, "detail": r.detail} for r in rows]

    @app.get("/api/admin/audit")
    def admin_audit(_: Annotated[Principal, Depends(require_roles("platform_admin"))],
                    db: Annotated[Session, Depends(get_db)], limit: int = 100, action: str | None = None,
                    venue_id: int | None = None, q: str = "", date_from: str | None = None, date_to: str | None = None):
        return audit_rows(db, select(AuditLog), limit, action, venue_id, q, date_from, date_to)

    @app.get("/api/venues/{venue_id}/audit")
    def venue_audit(venue_id: int, _: Annotated[Principal, Depends(require_venue_roles("owner"))],
                    db: Annotated[Session, Depends(get_db)], limit: int = 100, action: str | None = None,
                    q: str = "", date_from: str | None = None, date_to: str | None = None):
        """Chủ quán xem nhật ký của đúng quán mình; bỏ hoạt động chơi thử, giấu tên đăng nhập quản trị hệ thống."""
        guests = select(User.id).where(User.login.like(f"{GUEST_PREFIX}%"))
        query = select(AuditLog).where(or_(AuditLog.actor_user_id.is_(None), AuditLog.actor_user_id.not_in(guests)))
        rows = audit_rows(db, query, limit, action, venue_id, q, date_from, date_to)
        admins = set(db.scalars(select(User.id).where(User.role == "platform_admin")))
        return [{**row, "detail": {}, "actor_login": "Quản trị hệ thống" if row["actor_user_id"] in admins else row["actor_login"]}
                for row in rows]

    @app.get("/api/health")
    async def health():
        with engine.connect() as connection:
            connection.execute(text("SELECT 1"))
        return {"status": "ok", "app": "manage", "time": clock().astimezone(timezone.utc).isoformat()}

    return app
