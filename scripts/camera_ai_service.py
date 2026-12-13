"""Local background entrypoint for the Camera AI service used by the management web."""
from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import socket
import sys

from dotenv import dotenv_values

ROOT = Path(__file__).resolve().parents[1]
HOST = "127.0.0.1"
PORT = 8000
DEFAULT_WEB_ORIGINS = (
    "https://smartbilliard-manage.vercel.app,"
    "http://127.0.0.1:5174,"
    "http://localhost:5174"
)


def alert_env(env_file: Path) -> dict[str, str]:
    """Return non-empty ALERT_* values from env_file without reading other keys."""
    if not env_file.is_file():
        return {}
    raw = dotenv_values(env_file)
    env: dict[str, str] = {}
    for key, value in raw.items():
        if not key or not key.startswith("ALERT_") or value is None:
            continue
        cleaned = value.strip()
        if cleaned:
            env[key] = cleaned
    if (
        "ALERT_TELEGRAM_BOT_TOKEN" in env
        and "ALERT_TELEGRAM_CHAT_ID" in env
        and "ALERT_ENABLED" not in env
    ):
        env["ALERT_ENABLED"] = "true"
    return env


def service_env(base: Mapping[str, str]) -> dict[str, str]:
    """Return environment variables for the standalone local Camera AI service."""
    env = dict(base)
    env.setdefault("DATABASE_URL", f"sqlite:///{(ROOT / 'data' / 'camera_ai.db').as_posix()}")
    env.setdefault("CAMERA_SOURCE", "0")
    env.setdefault("TABLE_COUNT", "8")
    env.setdefault("CAMERA_AI_WEB_ORIGINS", DEFAULT_WEB_ORIGINS)
    env["AUTO_OPEN_ENABLED"] = "false"
    env["CAMERA_ENABLED"] = "false"
    return env


def _is_port_listening(host: str, port: int, timeout: float = 0.5) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(timeout)
        return sock.connect_ex((host, port)) == 0


def main() -> int:
    if _is_port_listening(HOST, PORT):
        return 0

    os.chdir(ROOT)
    if str(ROOT) not in sys.path:
        sys.path.insert(0, str(ROOT))

    # Must configure environment before uvicorn imports apps.api.main:app.
    for key, value in alert_env(ROOT / ".env").items():
        os.environ.setdefault(key, value)
    os.environ.update(service_env(os.environ))

    log_file = None
    if sys.stdout is None or sys.stderr is None:
        log_path = ROOT / "data" / "camera_ai.log"
        log_path.parent.mkdir(parents=True, exist_ok=True)
        log_file = log_path.open("w", encoding="utf-8", buffering=1)
        if sys.stdout is None:
            sys.stdout = log_file
        if sys.stderr is None:
            sys.stderr = log_file

    try:
        import uvicorn

        uvicorn.run("apps.api.main:app", host=HOST, port=PORT)
    finally:
        if log_file is not None:
            log_file.close()
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
