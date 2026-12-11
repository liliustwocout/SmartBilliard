import os
from dataclasses import dataclass
from pathlib import Path
import tomllib
from zoneinfo import ZoneInfo

from services.vision.decision import DecisionConfig
from services.vision.auto_roi_config import AutoRoiConfig
from services.vision.performance import VisionPerformanceConfig
from services.highlight.config import HighlightConfig
from services.alerts.config import AlertConfig, load_alert_config

ROOT = Path(__file__).resolve().parents[2]


def env_bool(name: str, default: bool) -> bool:
    raw = os.environ.get(name, str(default)).lower()
    if raw not in {"true", "false"}:
        raise ValueError(f"{name} must be true or false")
    return raw == "true"


def parse_web_origins(raw: str) -> tuple[str, ...]:
    origins: list[str] = []
    for item in raw.split(","):
        origin = item.strip().rstrip("/")
        if not origin:
            continue
        if origin == "*":
            raise ValueError("CAMERA_AI_WEB_ORIGINS must not contain '*'")
        if origin not in origins:
            origins.append(origin)
    return tuple(origins)


@dataclass(frozen=True)
class Settings:
    database_url: str = "sqlite:///./data/smartbilliard.db"
    table_count: int = 4
    hourly_rate: int = 60000
    auto_open: bool = False
    simulation_enabled: bool = True
    timezone: str = "Asia/Ho_Chi_Minh"
    decision: DecisionConfig = DecisionConfig()
    camera_id: str = "cam-01"
    camera_source: str = "0"
    zones_config: str = str(ROOT / "configs/zones.json")
    camera_enabled: bool = False
    auto_roi: AutoRoiConfig = AutoRoiConfig()
    vision: VisionPerformanceConfig = VisionPerformanceConfig()
    highlight: HighlightConfig = HighlightConfig()
    alerts: AlertConfig = AlertConfig()
    web_origins: tuple[str, ...] = ()

    def __post_init__(self):
        if not 1 <= self.table_count <= 8:
            raise ValueError("TABLE_COUNT must be 1..8")
        if not 0 <= self.hourly_rate <= 10000000:
            raise ValueError("HOURLY_RATE_VND must be 0..10000000")
        if not self.database_url.startswith("sqlite:"):
            raise ValueError("Phase 2 supports SQLite only")
        if 1 / self.vision.observation_fps > self.decision.max_observation_gap_seconds:
            raise ValueError("vision observation interval exceeds decision max_observation_gap_seconds")
        for origin in self.web_origins:
            if origin.strip().rstrip("/") == "*":
                raise ValueError("CAMERA_AI_WEB_ORIGINS must not contain '*'")
        ZoneInfo(self.timezone)

    @classmethod
    def from_env(cls):
        path = Path(os.environ.get("DECISION_CONFIG", str(ROOT / "configs/decision.toml")))
        with path.open("rb") as file:
            decision = DecisionConfig.model_validate(tomllib.load(file))
        roi_path = Path(os.environ.get("AUTO_ROI_CONFIG", str(ROOT / "configs/auto_roi.toml")))
        with roi_path.open("rb") as file:
            auto_roi = AutoRoiConfig.model_validate(tomllib.load(file))
        vision_path = Path(os.environ.get("VISION_CONFIG", str(ROOT / "configs/vision.toml")))
        with vision_path.open("rb") as file:
            vision = VisionPerformanceConfig.model_validate(tomllib.load(file))
        hl_path = Path(os.environ.get("HIGHLIGHT_CONFIG", str(ROOT / "configs/highlight.toml")))
        if hl_path.exists():
            with hl_path.open("rb") as file:
                hl_raw = tomllib.load(file)
        else:
            hl_raw = {}
        if "HIGHLIGHT_ENABLED" in os.environ:
            hl_raw["enabled"] = env_bool("HIGHLIGHT_ENABLED", False)
        highlight = HighlightConfig.model_validate(hl_raw)
        alerts = load_alert_config(Path(os.environ.get("ALERTS_CONFIG", str(ROOT / "configs/alerts.toml"))))
        return cls(
            database_url=os.environ.get("DATABASE_URL", cls.database_url),
            table_count=int(os.environ.get("TABLE_COUNT", "4")),
            hourly_rate=int(os.environ.get("HOURLY_RATE_VND", "60000")),
            auto_open=env_bool("AUTO_OPEN_ENABLED", False),
            simulation_enabled=env_bool("SIMULATION_ENABLED", True),
            timezone=os.environ.get("DISPLAY_TIMEZONE", cls.timezone),
            decision=decision,
            auto_roi=auto_roi,
            vision=vision,
            highlight=highlight,
            alerts=alerts,
            camera_id=os.environ.get("CAMERA_ID", cls.camera_id),
            camera_source=os.environ.get("CAMERA_SOURCE", cls.camera_source),
            zones_config=os.environ.get("ZONES_CONFIG", str(ROOT / "configs/zones.json")),
            camera_enabled=env_bool("CAMERA_ENABLED", False),
            web_origins=parse_web_origins(os.environ.get("CAMERA_AI_WEB_ORIGINS", "")),
        )
