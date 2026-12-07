"""Cấu hình phòng quản lý. Hoàn toàn tách khỏi phòng demo: biến môi trường tiền tố MANAGE_,
cơ sở dữ liệu riêng, cổng riêng."""
import os
from dataclasses import dataclass, field
from pathlib import Path
from zoneinfo import ZoneInfo

ROOT = Path(__file__).resolve().parents[2]
DEMO_DB_NAME = "smartbilliard.db"


def env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, str(default)).lower()
    if raw not in {"true", "false"}:
        raise ValueError(f"{name} must be true or false")
    return raw == "true"


@dataclass(frozen=True)
class ManageSettings:
    database_url: str = "sqlite:///./data/manage.db"
    timezone: str = "Asia/Ho_Chi_Minh"
    api_port: int = 8100
    web_port: int = 5174
    cookie_secure: bool = False
    allowed_hosts: tuple[str, ...] = ("127.0.0.1", "localhost")
    extra_origins: tuple[str, ...] = field(default_factory=tuple)
    payment_provider: str = "mock"
    trusted_proxies: tuple[str, ...] = field(default_factory=tuple)
    ip_max_attempts: int = 30
    guest_venue_slug: str | None = None
    guest_max_per_hour: int = 300
    guest_max_per_day: int = 2000
    highlight_storage_dir: str = str(ROOT / "data/manage_highlights")
    highlight_ttl_days: int = 7
    highlight_max_clip_mb: int = 15
    highlight_max_venue_mb: int = 500
    telegram_bot_token: str = ""
    telegram_bot_username: str = ""
    telegram_webhook_secret: str = ""
    telegram_api_base: str = "https://api.telegram.org"

    def __post_init__(self):
        if not self.database_url.startswith("sqlite:"):
            raise ValueError("Phòng quản lý hiện chỉ hỗ trợ SQLite")
        if DEMO_DB_NAME in self.database_url:
            raise ValueError("MANAGE_DATABASE_URL không được trỏ tới cơ sở dữ liệu của phòng demo")
        if not (1 <= self.api_port <= 65535 and 1 <= self.web_port <= 65535):
            raise ValueError("Cổng không hợp lệ")
        if self.payment_provider != "mock":
            raise ValueError("MANAGE_PAYMENT_PROVIDER hiện chỉ hỗ trợ 'mock' (cọc giả lập, không thu tiền thật)")
        if self.ip_max_attempts < 1:
            raise ValueError("MANAGE_IP_MAX_ATTEMPTS phải lớn hơn hoặc bằng 1")
        if self.guest_max_per_hour < 1:
            raise ValueError("MANAGE_GUEST_MAX_PER_HOUR phải lớn hơn hoặc bằng 1")
        if self.guest_max_per_day < 1:
            raise ValueError("MANAGE_GUEST_MAX_PER_DAY phải lớn hơn hoặc bằng 1")
        if not 1 <= self.highlight_ttl_days <= 90:
            raise ValueError("MANAGE_HIGHLIGHT_TTL_DAYS phải trong khoảng 1..90")
        if not 1 <= self.highlight_max_clip_mb <= 100:
            raise ValueError("MANAGE_HIGHLIGHT_MAX_CLIP_MB phải trong khoảng 1..100")
        if self.highlight_max_venue_mb < self.highlight_max_clip_mb:
            raise ValueError("MANAGE_HIGHLIGHT_MAX_VENUE_MB phải >= MANAGE_HIGHLIGHT_MAX_CLIP_MB")
        if self.guest_venue_slug is not None:
            cleaned = self.guest_venue_slug.strip().lower()
            object.__setattr__(self, "guest_venue_slug", cleaned or None)
        object.__setattr__(self, "telegram_bot_token", self.telegram_bot_token.strip())
        object.__setattr__(self, "telegram_bot_username", self.telegram_bot_username.strip().lstrip("@"))
        object.__setattr__(self, "telegram_webhook_secret", self.telegram_webhook_secret.strip())
        api_base = self.telegram_api_base.strip().rstrip("/") or "https://api.telegram.org"
        object.__setattr__(self, "telegram_api_base", api_base)
        ZoneInfo(self.timezone)

    @property
    def allowed_origins(self) -> frozenset[str]:
        hosts = ("127.0.0.1", "localhost")
        base = {f"http://{h}:{p}" for h in hosts for p in (self.api_port, self.web_port)}
        return frozenset(base | set(self.extra_origins))

    @classmethod
    def from_env(cls) -> "ManageSettings":
        def csv(name: str) -> tuple[str, ...]:
            return tuple(x.strip() for x in os.environ.get(name, "").split(",") if x.strip())

        return cls(
            database_url=os.environ.get("MANAGE_DATABASE_URL", cls.database_url),
            timezone=os.environ.get("MANAGE_TIMEZONE", cls.timezone),
            api_port=int(os.environ.get("MANAGE_API_PORT", cls.api_port)),
            web_port=int(os.environ.get("MANAGE_WEB_PORT", cls.web_port)),
            cookie_secure=env_bool("MANAGE_COOKIE_SECURE", False),
            allowed_hosts=csv("MANAGE_ALLOWED_HOSTS") or cls.allowed_hosts,
            extra_origins=csv("MANAGE_EXTRA_ORIGINS"),
            payment_provider=os.environ.get("MANAGE_PAYMENT_PROVIDER", cls.payment_provider),
            trusted_proxies=csv("MANAGE_TRUSTED_PROXIES"),
            ip_max_attempts=int(os.environ.get("MANAGE_IP_MAX_ATTEMPTS", cls.ip_max_attempts)),
            guest_venue_slug=os.environ.get("MANAGE_GUEST_VENUE_SLUG", "").strip().lower() or None,
            guest_max_per_hour=int(os.environ.get("MANAGE_GUEST_MAX_PER_HOUR", cls.guest_max_per_hour)),
            guest_max_per_day=int(os.environ.get("MANAGE_GUEST_MAX_PER_DAY", cls.guest_max_per_day)),
            highlight_storage_dir=os.environ.get("MANAGE_HIGHLIGHT_STORAGE_DIR", cls.highlight_storage_dir),
            highlight_ttl_days=int(os.environ.get("MANAGE_HIGHLIGHT_TTL_DAYS", cls.highlight_ttl_days)),
            highlight_max_clip_mb=int(os.environ.get("MANAGE_HIGHLIGHT_MAX_CLIP_MB", cls.highlight_max_clip_mb)),
            highlight_max_venue_mb=int(os.environ.get("MANAGE_HIGHLIGHT_MAX_VENUE_MB", cls.highlight_max_venue_mb)),
            telegram_bot_token=os.environ.get("MANAGE_TELEGRAM_BOT_TOKEN", cls.telegram_bot_token),
            telegram_bot_username=os.environ.get("MANAGE_TELEGRAM_BOT_USERNAME", cls.telegram_bot_username),
            telegram_webhook_secret=os.environ.get("MANAGE_TELEGRAM_WEBHOOK_SECRET", cls.telegram_webhook_secret),
            telegram_api_base=os.environ.get("MANAGE_TELEGRAM_API_BASE", cls.telegram_api_base),
        )
