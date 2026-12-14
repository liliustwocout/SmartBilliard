"""Cloud Alert API: cài đặt cảnh báo quán, liên kết Telegram 1 chạm/thủ công, webhook và Edge relay."""
import base64
from concurrent.futures import Future, ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import hmac
import logging
import secrets
import threading
import time
from typing import Annotated, Callable, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from pydantic import BaseModel, Field
from sqlalchemy import Engine, select
from sqlalchemy.orm import Session

from apps.manage_api.plans import ensure_feature, today_local
from apps.manage_api.auth import Principal, audit, utc_naive
from apps.manage_api.models import (
    AlertDelivery,
    Venue,
    VenueAlertChannel,
    VenueAlertSettings,
    VenueEdgeAgent,
)
from apps.manage_api.security import token_digest
from apps.manage_api.telegram_client import TelegramClient, TelegramResult

logger = logging.getLogger("smartbilliard.manage.alerts")

LINK_TTL_MINUTES = 10
MAX_EDGE_PHOTO_BYTES = 400 * 1024

EVENT_SETTING_FIELD = {
    "UNBILLED_PLAY_ALERT": "notify_unbilled",
    "CAMERA_OFFLINE": "notify_camera_offline",
    "CAMERA_RECOVERED": "notify_camera_offline",
    "SESSION_VOIDED": "notify_session_void",
    "SESSION_START_BACKDATED": "notify_start_backdate",
    "MATCH_DISPUTED": "notify_match_dispute",
}


class AlertSettingsBody(BaseModel):
    enabled: bool = False
    notify_unbilled: bool = True
    notify_camera_offline: bool = True
    notify_session_void: bool = True
    notify_start_backdate: bool = True
    notify_match_dispute: bool = True
    include_snapshot: bool = False
    cooldown_seconds: int = Field(default=600, ge=30, le=86400)


class TelegramLinkBody(BaseModel):
    label: str = Field(default="Telegram Chủ quán", min_length=1, max_length=80)


class TelegramManualBody(BaseModel):
    chat_id: str = Field(pattern=r"^-?\d{4,20}$")
    label: str = Field(default="Telegram Chủ quán", min_length=1, max_length=80)


class ChannelPatchBody(BaseModel):
    label: str | None = Field(default=None, min_length=1, max_length=80)
    status: Literal["ACTIVE", "DISABLED"] | None = None


class AlertTestBody(BaseModel):
    message: str | None = Field(default=None, max_length=300)


class EdgeAlertBody(BaseModel):
    event_type: Literal["UNBILLED_PLAY_ALERT", "CAMERA_OFFLINE", "CAMERA_RECOVERED"]
    table_id: int | None = None
    source: Literal["CAMERA", "VIDEO", "SIMULATED", "SYSTEM"] = "CAMERA"
    title: str = Field(min_length=1, max_length=160)
    body: str = Field(min_length=1, max_length=1000)
    dedupe_key: str | None = Field(default=None, max_length=120)
    photo_base64: str | None = None


def iso(value: datetime | None) -> str | None:
    return value.isoformat() + "Z" if value else None


def _prefix_title(title: str, source: str | None) -> str:
    clean = title.strip()
    if source == "SIMULATED" and not clean.startswith("[MÔ PHỎNG]"):
        return f"[MÔ PHỎNG] {clean}"
    if source == "VIDEO" and not clean.startswith("[VIDEO DEMO]"):
        return f"[VIDEO DEMO] {clean}"
    return clean


class CloudAlertService:
    def __init__(
        self,
        engine: Engine,
        telegram_client: TelegramClient,
        now_fn: Callable[[], datetime],
        timezone_name: str,
        *,
        max_retries: int = 3,
        retry_backoff_seconds: float = 1.0,
    ) -> None:
        self.engine = engine
        self.telegram_client = telegram_client
        self.now_fn = now_fn
        self.timezone_name = timezone_name
        self.max_retries = max_retries
        self.retry_backoff_seconds = retry_backoff_seconds
        self._lock = threading.RLock()
        self._executor = ThreadPoolExecutor(max_workers=1, thread_name_prefix="manage-alerts")
        self._futures: set[Future] = set()
        self._shutdown = False
        self._last_update_id: int | None = None

    def format_local_time(self, dt: datetime | None = None) -> str:
        val = dt or self.now_fn()
        if val.tzinfo is None:
            val = val.replace(tzinfo=timezone.utc)
        return val.astimezone(ZoneInfo(self.timezone_name)).strftime("%H:%M:%S %d/%m")

    def _load_or_default_settings(self, db: Session, venue_id: int) -> VenueAlertSettings:
        row = db.get(VenueAlertSettings, venue_id)
        if row is not None:
            return row
        return VenueAlertSettings(
            venue_id=venue_id,
            enabled=False,
            notify_unbilled=True,
            notify_camera_offline=True,
            notify_session_void=True,
            notify_start_backdate=True,
            notify_match_dispute=True,
            include_snapshot=False,
            cooldown_seconds=600,
        )

    def _send_with_retry(self, chat_id: str, title: str, body: str, photo_jpeg: bytes | None) -> tuple[TelegramResult, int]:
        attempts = 0
        last = TelegramResult(ok=False, error="Chưa gửi")
        while attempts < self.max_retries:
            attempts += 1
            if photo_jpeg:
                last = self.telegram_client.send_photo(chat_id, title, body, photo_jpeg)
            else:
                last = self.telegram_client.send_message(chat_id, title, body)
            if last.ok or not last.retryable or attempts >= self.max_retries:
                return last, attempts
            if self.retry_backoff_seconds > 0:
                time.sleep(self.retry_backoff_seconds * attempts)
        return last, attempts

    def _deliver_batch(
        self,
        venue_id: int,
        channel_pairs: list[tuple[int, str]],
        event_type: str,
        title: str,
        body: str,
        dedupe_key: str | None,
        photo_jpeg: bytes | None,
    ) -> list[dict]:
        now = self.now_fn()
        naive_now = utc_naive(now)
        results: list[dict] = []
        with Session(self.engine) as db:
            for channel_id, chat_id in channel_pairs:
                res, attempts = self._send_with_retry(chat_id, title, body, photo_jpeg)
                sent_at = utc_naive(self.now_fn()) if res.ok else None
                status = "SENT" if res.ok else "FAILED"
                row = AlertDelivery(
                    venue_id=venue_id,
                    channel_id=channel_id,
                    event_type=event_type,
                    dedupe_key=dedupe_key,
                    title=title[:160],
                    body=body[:1000],
                    has_photo=bool(photo_jpeg),
                    status=status,
                    attempts=attempts,
                    error_message=res.error[:250] if res.error else None,
                    created_at=naive_now,
                    sent_at=sent_at,
                )
                db.add(row)
                results.append(
                    {
                        "channel_id": channel_id,
                        "status": status,
                        "attempts": attempts,
                        "error_message": row.error_message,
                    }
                )
            db.commit()
        return results

    def emit_async(
        self,
        venue_id: int,
        event_type: str,
        title: str,
        body: str,
        *,
        dedupe_key: str | None = None,
        photo_jpeg: bytes | None = None,
        source: str | None = None,
    ) -> bool:
        with self._lock:
            if self._shutdown or not self.telegram_client.is_configured:
                return False

        now = self.now_fn()
        naive_now = utc_naive(now)
        with Session(self.engine) as db:
            cfg = self._load_or_default_settings(db, venue_id)
            if not cfg.enabled:
                return False
            setting_attr = EVENT_SETTING_FIELD.get(event_type)
            if setting_attr and not getattr(cfg, setting_attr, True):
                return False

            if dedupe_key:
                cutoff = naive_now - timedelta(seconds=cfg.cooldown_seconds)
                recent = db.scalar(
                    select(AlertDelivery.id).where(
                        AlertDelivery.venue_id == venue_id,
                        AlertDelivery.dedupe_key == dedupe_key,
                        AlertDelivery.status == "SENT",
                        AlertDelivery.created_at > cutoff,
                    ).limit(1)
                )
                if recent is not None:
                    return False

            channels = db.scalars(
                select(VenueAlertChannel).where(
                    VenueAlertChannel.venue_id == venue_id,
                    VenueAlertChannel.channel_type == "telegram",
                    VenueAlertChannel.status == "ACTIVE",
                    VenueAlertChannel.recipient_id.is_not(None),
                )
            ).all()
            if not channels:
                return False
            pairs = [(ch.id, str(ch.recipient_id)) for ch in channels]
            effective_photo = photo_jpeg if cfg.include_snapshot else None

        titled = _prefix_title(title, source)[:160]
        with self._lock:
            if self._shutdown:
                return False
            fut = self._executor.submit(
                self._deliver_batch,
                venue_id,
                pairs,
                event_type,
                titled,
                body[:1000],
                dedupe_key,
                effective_photo,
            )
            self._futures.add(fut)
            fut.add_done_callback(self._discard_future)
            return True

    def _discard_future(self, fut: Future) -> None:
        with self._lock:
            self._futures.discard(fut)

    def send_test_sync(self, venue_id: int, title: str, body: str) -> list[dict]:
        with Session(self.engine) as db:
            channels = db.scalars(
                select(VenueAlertChannel).where(
                    VenueAlertChannel.venue_id == venue_id,
                    VenueAlertChannel.channel_type == "telegram",
                    VenueAlertChannel.status == "ACTIVE",
                    VenueAlertChannel.recipient_id.is_not(None),
                )
            ).all()
            pairs = [(ch.id, str(ch.recipient_id)) for ch in channels]
        if not pairs:
            return []
        return self._deliver_batch(venue_id, pairs, "TEST_ALERT", title, body, None, None)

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


def build_alert_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    service: CloudAlertService,
    *,
    bot_username: str = "",
    webhook_secret: str = "",
) -> tuple[APIRouter, APIRouter, APIRouter]:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["alerts"])
    edge_router = APIRouter(prefix="/api/edge", tags=["edge-alerts"])
    webhook_router = APIRouter(prefix="/api/webhooks", tags=["webhooks"])

    Db = Annotated[Session, Depends(get_db)]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]

    def channel_view(ch: VenueAlertChannel, *, include_code: bool = False) -> dict:
        return {
            "id": ch.id,
            "venue_id": ch.venue_id,
            "channel_type": ch.channel_type,
            "label": ch.label,
            "recipient_id": ch.recipient_id,
            "status": ch.status,
            "link_code": ch.link_code if include_code else None,
            "link_expires_at": iso(ch.link_expires_at),
            "created_at": iso(ch.created_at),
        }

    def settings_view(cfg: VenueAlertSettings) -> dict:
        return {
            "venue_id": cfg.venue_id,
            "enabled": cfg.enabled,
            "notify_unbilled": cfg.notify_unbilled,
            "notify_camera_offline": cfg.notify_camera_offline,
            "notify_session_void": cfg.notify_session_void,
            "notify_start_backdate": cfg.notify_start_backdate,
            "notify_match_dispute": cfg.notify_match_dispute,
            "include_snapshot": cfg.include_snapshot,
            "cooldown_seconds": cfg.cooldown_seconds,
            "bot_configured": service.telegram_client.is_configured,
            "bot_username": bot_username,
            "webhook_configured": bool(webhook_secret),
        }

    def edge_agent_dep(
        db: Db,
        authorization: Annotated[str | None, Header()] = None,
    ) -> VenueEdgeAgent:
        if not authorization or not authorization.startswith("Bearer "):
            raise HTTPException(401, "Thiếu khoá xác thực Edge.")
        raw_key = authorization[7:].strip()
        if not raw_key:
            raise HTTPException(401, "Khoá Edge không hợp lệ.")
        agent = db.scalar(
            select(VenueEdgeAgent).where(
                VenueEdgeAgent.key_hash == token_digest(raw_key),
                VenueEdgeAgent.status == "ACTIVE",
            )
        )
        if agent is None:
            raise HTTPException(401, "Khoá Edge không hợp lệ hoặc đã bị thu hồi.")
        venue = db.get(Venue, agent.venue_id)
        if venue is None or venue.status != "ACTIVE":
            raise HTTPException(403, "Quán đang tạm ngưng.")
        ensure_feature(venue, "camera_ai", today_local(now_fn()))  # gói thấp hơn Cao cấp: Edge không gửi được
        agent.last_seen_at = utc_naive(now_fn())
        db.commit()
        return agent

    EdgeAgent = Annotated[VenueEdgeAgent, Depends(edge_agent_dep)]

    # ---------------- Cấu hình & Kênh Telegram (Chủ quán) ----------------
    @router.get("/alert-settings")
    def get_alert_settings(venue_id: int, _: OwnerOnly, db: Db):
        cfg = db.get(VenueAlertSettings, venue_id)
        if cfg is None:
            cfg = service._load_or_default_settings(db, venue_id)
        return settings_view(cfg)

    @router.put("/alert-settings")
    def update_alert_settings(venue_id: int, body: AlertSettingsBody, principal: OwnerOnly, db: Db):
        cfg = db.get(VenueAlertSettings, venue_id)
        if cfg is None:
            cfg = VenueAlertSettings(venue_id=venue_id)
            db.add(cfg)
        cfg.enabled = body.enabled
        cfg.notify_unbilled = body.notify_unbilled
        cfg.notify_camera_offline = body.notify_camera_offline
        cfg.notify_session_void = body.notify_session_void
        cfg.notify_start_backdate = body.notify_start_backdate
        cfg.notify_match_dispute = body.notify_match_dispute
        cfg.include_snapshot = body.include_snapshot
        cfg.cooldown_seconds = body.cooldown_seconds
        audit(
            db,
            now_fn(),
            "alert_settings_updated",
            actor=principal.user,
            venue_id=venue_id,
            detail={"enabled": cfg.enabled, "cooldown_seconds": cfg.cooldown_seconds},
        )
        db.commit()
        db.refresh(cfg)
        return settings_view(cfg)

    @router.get("/alerts/channels")
    def list_alert_channels(venue_id: int, _: OwnerOnly, db: Db):
        rows = db.scalars(
            select(VenueAlertChannel)
            .where(VenueAlertChannel.venue_id == venue_id)
            .order_by(VenueAlertChannel.id.desc())
        ).all()
        return {"items": [channel_view(r) for r in rows]}

    @router.post("/alerts/channels/telegram/link", status_code=201)
    def create_telegram_link(venue_id: int, body: TelegramLinkBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        naive_now = utc_naive(now)
        code = "sb_" + secrets.token_urlsafe(9).replace("-", "").replace("_", "")[:12]
        ch = VenueAlertChannel(
            venue_id=venue_id,
            channel_type="telegram",
            label=body.label.strip(),
            recipient_id=None,
            status="PENDING",
            link_code=code,
            link_expires_at=naive_now + timedelta(minutes=LINK_TTL_MINUTES),
            created_at=naive_now,
        )
        db.add(ch)
        db.flush()
        audit(db, now, "alert_channel_link_created", actor=principal.user, venue_id=venue_id, target=ch.label)
        db.commit()
        db.refresh(ch)
        deep_link = f"https://t.me/{bot_username}?start={code}" if bot_username else None
        return {
            "channel": channel_view(ch, include_code=True),
            "link_code": code,
            "deep_link": deep_link,
            "command": f"/start {code}",
            "expires_at": iso(ch.link_expires_at),
        }

    @router.post("/alerts/channels/telegram/sync")
    def sync_telegram_links(venue_id: int, principal: OwnerOnly, db: Db):
        """Kiểm tra getUpdates một lần để kích hoạt kênh PENDING trên localhost (không cần HTTPS webhook)."""
        if not service.telegram_client.is_configured:
            raise HTTPException(503, "Máy chủ chưa cấu hình MANAGE_TELEGRAM_BOT_TOKEN.")

        now = now_fn()
        naive_now = utc_naive(now)
        pending = db.scalars(
            select(VenueAlertChannel).where(
                VenueAlertChannel.venue_id == venue_id,
                VenueAlertChannel.channel_type == "telegram",
                VenueAlertChannel.status == "PENDING",
                VenueAlertChannel.link_code.is_not(None),
                VenueAlertChannel.link_expires_at > naive_now,
            )
        ).all()
        if not pending:
            rows = db.scalars(
                select(VenueAlertChannel)
                .where(VenueAlertChannel.venue_id == venue_id)
                .order_by(VenueAlertChannel.id.desc())
            ).all()
            return {"matched": 0, "channels": [channel_view(r) for r in rows]}

        offset = (service._last_update_id + 1) if service._last_update_id is not None else None
        res = service.telegram_client.get_updates(offset=offset)
        if not res.ok:
            if res.status_code == 409:
                raise HTTPException(409, "Bot đang bật webhook nên không dùng getUpdates; hãy bấm Start để webhook kích hoạt.")
            raise HTTPException(502, res.error or "Không kết nối được Telegram Bot API.")

        by_code = {ch.link_code: ch for ch in pending if ch.link_code}
        updates = (res.payload or {}).get("result") or []
        matched = 0
        activated_chats: list[tuple[str, str]] = []
        max_uid = service._last_update_id

        for upd in updates:
            uid = upd.get("update_id")
            if isinstance(uid, int) and (max_uid is None or uid > max_uid):
                max_uid = uid
            msg = upd.get("message") or upd.get("edited_message") or {}
            text = str(msg.get("text") or "").strip()
            chat = msg.get("chat") or {}
            chat_id = chat.get("id")
            if not text.startswith("/start") or chat_id is None:
                continue
            parts = text.split(maxsplit=1)
            if len(parts) < 2:
                continue
            token = parts[1].strip()
            ch = by_code.get(token)
            if ch is not None and ch.status == "PENDING":
                ch.status = "ACTIVE"
                ch.recipient_id = str(chat_id)
                ch.link_code = None
                ch.link_expires_at = None
                matched += 1
                activated_chats.append((str(chat_id), ch.label))
                audit(
                    db,
                    now,
                    "alert_channel_linked",
                    actor=principal.user,
                    venue_id=venue_id,
                    target=ch.label,
                    detail={"chat_id": str(chat_id)},
                )

        if max_uid is not None:
            service._last_update_id = max_uid
        if matched:
            db.commit()
            venue = db.get(Venue, venue_id)
            vname = venue.name if venue else f"Quán #{venue_id}"
            for chat_id, label in activated_chats:
                service.telegram_client.send_message(
                    chat_id,
                    f"Liên kết thành công · {vname}",
                    f"Kênh '{label}' đã sẵn sàng nhận cảnh báo vận hành từ SmartBilliard.",
                )

        rows = db.scalars(
            select(VenueAlertChannel)
            .where(VenueAlertChannel.venue_id == venue_id)
            .order_by(VenueAlertChannel.id.desc())
        ).all()
        return {"matched": matched, "channels": [channel_view(r) for r in rows]}

    @router.post("/alerts/channels/telegram/manual", status_code=201)
    def add_telegram_manual(venue_id: int, body: TelegramManualBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        ch = VenueAlertChannel(
            venue_id=venue_id,
            channel_type="telegram",
            label=body.label.strip(),
            recipient_id=body.chat_id.strip(),
            status="ACTIVE",
            link_code=None,
            link_expires_at=None,
            created_at=utc_naive(now),
        )
        db.add(ch)
        db.flush()
        audit(
            db,
            now,
            "alert_channel_added",
            actor=principal.user,
            venue_id=venue_id,
            target=ch.label,
            detail={"chat_id": ch.recipient_id},
        )
        db.commit()
        db.refresh(ch)
        return channel_view(ch)

    @router.patch("/alerts/channels/{channel_id}")
    def patch_alert_channel(venue_id: int, channel_id: int, body: ChannelPatchBody, principal: OwnerOnly, db: Db):
        ch = db.get(VenueAlertChannel, channel_id)
        if ch is None or ch.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy kênh cảnh báo.")
        if body.status == "ACTIVE" and not ch.recipient_id:
            raise HTTPException(409, "Kênh chưa hoàn tất liên kết Telegram nên chưa thể kích hoạt.")
        if body.label is not None:
            ch.label = body.label.strip()
        if body.status is not None:
            ch.status = body.status
        audit(db, now_fn(), "alert_channel_updated", actor=principal.user, venue_id=venue_id, target=ch.label)
        db.commit()
        db.refresh(ch)
        return channel_view(ch)

    @router.delete("/alerts/channels/{channel_id}")
    def delete_alert_channel(venue_id: int, channel_id: int, principal: OwnerOnly, db: Db):
        ch = db.get(VenueAlertChannel, channel_id)
        if ch is None or ch.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy kênh cảnh báo.")
        label = ch.label
        db.delete(ch)
        audit(db, now_fn(), "alert_channel_deleted", actor=principal.user, venue_id=venue_id, target=label)
        db.commit()
        return {"deleted": True, "id": channel_id}

    @router.post("/alerts/test")
    def send_test_alert(venue_id: int, principal: OwnerOnly, db: Db, body: AlertTestBody | None = None):
        if not service.telegram_client.is_configured:
            raise HTTPException(503, "Máy chủ chưa cấu hình MANAGE_TELEGRAM_BOT_TOKEN.")
        active_count = len(
            db.scalars(
                select(VenueAlertChannel.id).where(
                    VenueAlertChannel.venue_id == venue_id,
                    VenueAlertChannel.status == "ACTIVE",
                    VenueAlertChannel.recipient_id.is_not(None),
                )
            ).all()
        )
        if active_count == 0:
            raise HTTPException(409, "Quán chưa có kênh Telegram nào đang hoạt động.")

        venue = db.get(Venue, venue_id)
        vname = venue.name if venue else f"Quán #{venue_id}"
        msg = (body.message if body and body.message else "").strip() or (
            f"Tin kiểm tra kết nối từ {vname} lúc {service.format_local_time()}."
        )
        results = service.send_test_sync(venue_id, f"SmartBilliard · Kiểm tra ({vname})", msg)
        ok = any(r["status"] == "SENT" for r in results)
        return {"ok": ok, "results": results}

    @router.get("/alerts/deliveries")
    def list_alert_deliveries(venue_id: int, _: OwnerOnly, db: Db, limit: int = 40):
        rows = db.scalars(
            select(AlertDelivery)
            .where(AlertDelivery.venue_id == venue_id)
            .order_by(AlertDelivery.created_at.desc(), AlertDelivery.id.desc())
            .limit(max(1, min(limit, 100)))
        ).all()
        return {
            "items": [
                {
                    "id": r.id,
                    "venue_id": r.venue_id,
                    "channel_id": r.channel_id,
                    "event_type": r.event_type,
                    "title": r.title,
                    "body": r.body,
                    "has_photo": r.has_photo,
                    "status": r.status,
                    "attempts": r.attempts,
                    "error_message": r.error_message,
                    "created_at": iso(r.created_at),
                    "sent_at": iso(r.sent_at),
                }
                for r in rows
            ]
        }

    # ---------------- Telegram Webhook ----------------
    @webhook_router.post("/telegram")
    async def telegram_webhook(
        request: Request,
        db: Db,
        x_telegram_bot_api_secret_token: Annotated[str | None, Header()] = None,
    ):
        if not webhook_secret:
            raise HTTPException(503, "Webhook Telegram chưa được cấu hình bí mật.")
        if not x_telegram_bot_api_secret_token or not hmac.compare_digest(
            x_telegram_bot_api_secret_token, webhook_secret
        ):
            raise HTTPException(403, "Secret token webhook không hợp lệ.")

        update_payload = await request.json()
        msg = (update_payload or {}).get("message") or (update_payload or {}).get("edited_message") or {}
        text = str(msg.get("text") or "").strip()
        chat_id = (msg.get("chat") or {}).get("id")
        if text.startswith("/start") and chat_id is not None:
            parts = text.split(maxsplit=1)
            if len(parts) == 2:
                code = parts[1].strip()
                now = now_fn()
                ch = db.scalar(
                    select(VenueAlertChannel).where(
                        VenueAlertChannel.link_code == code,
                        VenueAlertChannel.status == "PENDING",
                        VenueAlertChannel.link_expires_at > utc_naive(now),
                    )
                )
                if ch is not None:
                    ch.status = "ACTIVE"
                    ch.recipient_id = str(chat_id)
                    ch.link_code = None
                    ch.link_expires_at = None
                    db.commit()
                    venue = db.get(Venue, ch.venue_id)
                    vname = venue.name if venue else f"Quán #{ch.venue_id}"
                    service.telegram_client.send_message(
                        str(chat_id),
                        f"Liên kết thành công · {vname}",
                        f"Kênh '{ch.label}' đã bật nhận cảnh báo vận hành từ SmartBilliard.",
                    )
        return {"ok": True}

    # ---------------- Edge Alert Relay ----------------
    @edge_router.post("/alerts", status_code=202)
    def receive_edge_alert(body: EdgeAlertBody, agent: EdgeAgent):
        photo_bytes: bytes | None = None
        if body.photo_base64:
            try:
                raw = base64.b64decode(body.photo_base64.encode("ascii"), validate=True)
            except Exception as err:
                raise HTTPException(400, "Dữ liệu ảnh base64 không hợp lệ.") from err
            if len(raw) > MAX_EDGE_PHOTO_BYTES:
                raise HTTPException(413, "Ảnh cảnh báo vượt quá 400 KB.")
            if not raw.startswith(b"\xff\xd8\xff"):
                raise HTTPException(400, "Ảnh cảnh báo phải là định dạng JPEG hợp lệ.")
            photo_bytes = raw

        accepted = service.emit_async(
            agent.venue_id,
            body.event_type,
            body.title,
            body.body,
            dedupe_key=body.dedupe_key or f"edge:{body.event_type}:{body.table_id or 0}",
            photo_jpeg=photo_bytes,
            source=body.source,
        )
        return {"accepted": accepted}

    return router, edge_router, webhook_router
