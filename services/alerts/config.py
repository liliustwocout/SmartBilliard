"""Cấu hình cảnh báo cục bộ (Telegram Bot API & Cloud Relay), validate bằng Pydantic khi khởi động."""
from __future__ import annotations

import os
from pathlib import Path
import tomllib
from typing import Mapping
from urllib.parse import urlparse

from pydantic import BaseModel, ConfigDict, Field


def _parse_bool_env(name: str, raw: str) -> bool:
    cleaned = raw.strip().lower()
    if cleaned not in {"true", "false"}:
        raise ValueError(f"{name} must be true or false")
    return cleaned == "true"


class AlertConfig(BaseModel):
    model_config = ConfigDict(frozen=True, extra="forbid")

    enabled: bool = False
    unbilled_repeat_seconds: int = Field(default=600, ge=30, le=86400)
    camera_offline_grace_seconds: int = Field(default=60, ge=5, le=3600)
    include_snapshot: bool = False
    blur_faces: bool = True
    request_timeout_seconds: float = Field(default=6.0, ge=1.0, le=30.0)
    max_retries: int = Field(default=3, ge=1, le=5)
    notify_unbilled: bool = True
    notify_camera_offline: bool = True
    telegram_bot_token: str = ""
    telegram_chat_id: str = ""
    telegram_api_base: str = "https://api.telegram.org"
    cloud_url: str = ""
    edge_key: str = ""


def load_alert_config(toml_path: Path | None = None, env: Mapping[str, str] | None = None) -> AlertConfig:
    """Đọc cấu hình từ TOML và ghi đè bằng biến môi trường ALERT_* (không ghi secrets vào repo)."""
    data: dict = {}
    if toml_path is not None and toml_path.exists():
        with toml_path.open("rb") as file:
            data = dict(tomllib.load(file))

    environ = os.environ if env is None else env

    bool_map = {
        "ALERT_ENABLED": "enabled",
        "ALERT_INCLUDE_SNAPSHOT": "include_snapshot",
        "ALERT_BLUR_FACES": "blur_faces",
        "ALERT_NOTIFY_UNBILLED": "notify_unbilled",
        "ALERT_NOTIFY_CAMERA_OFFLINE": "notify_camera_offline",
    }
    for env_key, field_name in bool_map.items():
        if env_key in environ and environ[env_key].strip() != "":
            data[field_name] = _parse_bool_env(env_key, environ[env_key])

    if environ.get("ALERT_UNBILLED_REPEAT_SECONDS", "").strip():
        data["unbilled_repeat_seconds"] = int(environ["ALERT_UNBILLED_REPEAT_SECONDS"])
    if environ.get("ALERT_CAMERA_OFFLINE_GRACE_SECONDS", "").strip():
        data["camera_offline_grace_seconds"] = int(environ["ALERT_CAMERA_OFFLINE_GRACE_SECONDS"])
    if environ.get("ALERT_REQUEST_TIMEOUT_SECONDS", "").strip():
        data["request_timeout_seconds"] = float(environ["ALERT_REQUEST_TIMEOUT_SECONDS"])
    if environ.get("ALERT_MAX_RETRIES", "").strip():
        data["max_retries"] = int(environ["ALERT_MAX_RETRIES"])

    str_map = {
        "ALERT_TELEGRAM_BOT_TOKEN": "telegram_bot_token",
        "ALERT_TELEGRAM_CHAT_ID": "telegram_chat_id",
        "ALERT_TELEGRAM_API_BASE": "telegram_api_base",
    }
    for env_key, field_name in str_map.items():
        if env_key in environ and environ[env_key].strip() != "":
            data[field_name] = environ[env_key].strip()

    cloud_url = environ.get("ALERT_CLOUD_URL") or environ.get("HIGHLIGHT_CLOUD_URL") or ""
    if cloud_url.strip():
        data["cloud_url"] = cloud_url.strip()

    edge_key = environ.get("ALERT_EDGE_KEY") or environ.get("EDGE_KEY") or ""
    if edge_key.strip():
        data["edge_key"] = edge_key.strip()

    return AlertConfig.model_validate(data)


def masked_status_dict(cfg: AlertConfig) -> dict:
    """Trả trạng thái cấu hình an toàn để hiển thị UI — không bao giờ lộ bot token hay edge key."""
    chat_id = cfg.telegram_chat_id.strip()
    if not chat_id:
        chat_hint = ""
    elif len(chat_id) > 4:
        chat_hint = f"***{chat_id[-4:]}"
    else:
        chat_hint = "***"

    cloud_hint = ""
    if cfg.cloud_url.strip():
        parsed = urlparse(cfg.cloud_url.strip())
        cloud_hint = f"{parsed.scheme}://{parsed.netloc}" if parsed.netloc else cfg.cloud_url.strip()

    return {
        "enabled": cfg.enabled,
        "include_snapshot": cfg.include_snapshot,
        "blur_faces": cfg.blur_faces,
        "unbilled_repeat_seconds": cfg.unbilled_repeat_seconds,
        "camera_offline_grace_seconds": cfg.camera_offline_grace_seconds,
        "notify_unbilled": cfg.notify_unbilled,
        "notify_camera_offline": cfg.notify_camera_offline,
        "telegram_configured": bool(cfg.telegram_bot_token.strip() and chat_id),
        "telegram_chat_id_hint": chat_hint,
        "cloud_relay_configured": bool(cfg.cloud_url.strip() and cfg.edge_key.strip()),
        "cloud_url_hint": cloud_hint,
    }
