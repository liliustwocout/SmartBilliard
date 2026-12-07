"""Bộ điều phối cảnh báo bất đồng bộ: chống spam (cooldown), gắn nhãn nguồn trung thực và retry."""
from __future__ import annotations

from concurrent.futures import Future, ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
import logging
import threading
import time
from typing import Callable

from services.alerts.channels import AlertChannel, CloudRelayChannel, SendResult, TelegramBotChannel
from services.alerts.config import AlertConfig, masked_status_dict

logger = logging.getLogger("smartbilliard.alerts")


def prefix_title_for_source(title: str, source: str) -> str:
    """Tuân thủ AGENTS.md: luôn phân biệt rõ nguồn mô phỏng / video demo khỏi camera thật."""
    clean = title.strip()
    if source == "SIMULATED" and not clean.startswith("[MÔ PHỎNG]"):
        return f"[MÔ PHỎNG] {clean}"
    if source == "VIDEO" and not clean.startswith("[VIDEO DEMO]"):
        return f"[VIDEO DEMO] {clean}"
    return clean


@dataclass(frozen=True)
class AlertEvent:
    event_type: str
    title: str
    body: str
    table_id: int | None = None
    source: str = "SYSTEM"
    dedupe_key: str | None = None
    photo_jpeg: bytes | None = None
    force: bool = False


class AlertDispatcher:
    def __init__(
        self,
        config: AlertConfig,
        *,
        clock: Callable[[], datetime] | None = None,
        on_delivery: Callable[[dict], None] | None = None,
        channels: list[AlertChannel] | None = None,
        retry_backoff_seconds: float = 1.0,
    ) -> None:
        self._config = config
        self._clock = clock or (lambda: datetime.now(timezone.utc))
        self._on_delivery = on_delivery
        self._custom_channels = channels
        self._retry_backoff = retry_backoff_seconds
        self._lock = threading.RLock()
        self._last_sent: dict[tuple[int | None, str], float] = {}
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="smartbilliard-alerts")
        self._futures: set[Future] = set()
        self._shutdown = False

    @property
    def config(self) -> AlertConfig:
        with self._lock:
            return self._config

    def set_enabled(self, enabled: bool) -> dict:
        with self._lock:
            self._config = self._config.model_copy(update={"enabled": bool(enabled)})
            return self.status_dict()

    def set_include_snapshot(self, include_snapshot: bool) -> dict:
        with self._lock:
            self._config = self._config.model_copy(update={"include_snapshot": bool(include_snapshot)})
            return self.status_dict()

    def status_dict(self) -> dict:
        with self._lock:
            base = masked_status_dict(self._config)
            if self._custom_channels is not None:
                active_names = [ch.name for ch in self._custom_channels if ch.is_configured()]
                if "telegram" in active_names:
                    base["telegram_configured"] = True
                if "cloud_relay" in active_names:
                    base["cloud_relay_configured"] = True
            return base

    def _active_channels(self, cfg: AlertConfig) -> list[AlertChannel]:
        if self._custom_channels is not None:
            return [ch for ch in self._custom_channels if ch.is_configured()]
        result: list[AlertChannel] = []
        tg = TelegramBotChannel(
            cfg.telegram_bot_token,
            cfg.telegram_chat_id,
            api_base=cfg.telegram_api_base,
            timeout=cfg.request_timeout_seconds,
        )
        if tg.is_configured():
            result.append(tg)
        relay = CloudRelayChannel(
            cfg.cloud_url,
            cfg.edge_key,
            timeout=cfg.request_timeout_seconds,
        )
        if relay.is_configured():
            result.append(relay)
        return result

    def has_configured_channel(self) -> bool:
        with self._lock:
            return len(self._active_channels(self._config)) > 0

    def reset_cooldown(self, table_id: int | None, event_type: str) -> None:
        with self._lock:
            self._last_sent.pop((table_id, event_type), None)

    def _should_accept_async(self, event: AlertEvent) -> bool:
        with self._lock:
            if self._shutdown or not self._config.enabled:
                return False
            if event.event_type == "UNBILLED_PLAY_ALERT" and not self._config.notify_unbilled:
                return False
            if event.event_type in ("CAMERA_OFFLINE", "CAMERA_RECOVERED") and not self._config.notify_camera_offline:
                return False
            if not self._active_channels(self._config):
                return False

            if not event.force and event.event_type == "UNBILLED_PLAY_ALERT":
                key = (event.table_id, event.event_type)
                now_ts = self._clock().timestamp()
                last_ts = self._last_sent.get(key)
                if last_ts is not None and (now_ts - last_ts) < self._config.unbilled_repeat_seconds:
                    return False
                self._last_sent[key] = now_ts
            return True

    def emit_async(self, event: AlertEvent) -> bool:
        if not self._should_accept_async(event):
            return False
        with self._lock:
            if self._shutdown:
                return False
            fut = self._executor.submit(self._deliver_event, event)
            self._futures.add(fut)
            fut.add_done_callback(self._discard_future)
            return True

    def _discard_future(self, fut: Future) -> None:
        with self._lock:
            self._futures.discard(fut)

    def send_sync(self, event: AlertEvent) -> list[dict]:
        return self._deliver_event(event)

    def _deliver_to_channel(
        self,
        channel: AlertChannel,
        title: str,
        event: AlertEvent,
        max_retries: int,
    ) -> SendResult:
        attempts = 0
        last = SendResult(ok=False, channel=channel.name, error="Unknown error")
        while attempts < max_retries:
            attempts += 1
            last = channel.send(
                title,
                event.body,
                event.photo_jpeg,
                event_type=event.event_type,
                table_id=event.table_id,
                source=event.source,
                dedupe_key=event.dedupe_key,
            )
            if last.ok or not last.retryable or attempts >= max_retries:
                return SendResult(
                    ok=last.ok,
                    channel=channel.name,
                    attempts=attempts,
                    error=last.error,
                    status_code=last.status_code,
                    retryable=last.retryable,
                )
            if self._retry_backoff > 0:
                time.sleep(self._retry_backoff * attempts)
        return last

    def _deliver_event(self, event: AlertEvent) -> list[dict]:
        with self._lock:
            cfg = self._config
            channels = self._active_channels(cfg)

        titled = prefix_title_for_source(event.title, event.source)[:160]
        records: list[dict] = []
        now = self._clock().astimezone(timezone.utc)
        for ch in channels:
            res = self._deliver_to_channel(ch, titled, event, cfg.max_retries)
            rec = {
                "table_id": event.table_id,
                "event_type": event.event_type,
                "channel": ch.name,
                "source": event.source,
                "title": titled,
                "body": event.body[:1000],
                "has_photo": bool(event.photo_jpeg),
                "status": "SENT" if res.ok else "FAILED",
                "attempts": res.attempts,
                "error_message": res.error[:250] if res.error else None,
                "created_at": now,
            }
            records.append(rec)
            if self._on_delivery is not None:
                try:
                    self._on_delivery(rec)
                except Exception as err:
                    logger.warning("Lỗi ghi nhận alert log: %s", err)
        return records

    def wait_idle(self, timeout: float = 5.0) -> None:
        deadline = time.monotonic() + timeout
        while True:
            with self._lock:
                pending = list(self._futures)
            if not pending:
                return
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                return
            for fut in pending:
                try:
                    fut.result(timeout=max(0.01, deadline - time.monotonic()))
                except Exception:
                    pass

    def shutdown(self, timeout: float = 5.0) -> None:
        with self._lock:
            self._shutdown = True
        self.wait_idle(timeout=timeout)
        self._executor.shutdown(wait=True)
