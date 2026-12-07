"""Kênh gửi cảnh báo Telegram Bot API & Edge->Cloud Relay (dùng thư viện chuẩn)."""
from __future__ import annotations

import base64
from dataclasses import dataclass
import html
import json
from typing import Protocol
import urllib.error
import urllib.request
import uuid


@dataclass(frozen=True)
class SendResult:
    ok: bool
    channel: str
    attempts: int = 1
    error: str | None = None
    status_code: int | None = None
    retryable: bool = False


class AlertChannel(Protocol):
    name: str

    def is_configured(self) -> bool: ...

    def send(
        self,
        title: str,
        body: str,
        photo_jpeg: bytes | None = None,
        *,
        event_type: str = "SYSTEM",
        table_id: int | None = None,
        source: str = "SYSTEM",
        dedupe_key: str | None = None,
    ) -> SendResult: ...


def scrub_secret(text: str, secret: str) -> str:
    """Xoá token/key nhạy cảm khỏi thông báo lỗi trước khi lưu DB hoặc log."""
    if not text or not secret:
        return text
    return text.replace(secret, "[REDACTED]")


def build_multipart_form(
    fields: dict[str, str],
    file_field: str,
    filename: str,
    content_type: str,
    data: bytes,
) -> tuple[bytes, str]:
    """Tạo payload multipart/form-data bằng thư viện chuẩn (không cần python-multipart)."""
    boundary = f"sb-{uuid.uuid4().hex}"
    chunks: list[bytes] = []
    for key, val in fields.items():
        chunks.append(
            f"--{boundary}\r\n"
            f'Content-Disposition: form-data; name="{key}"\r\n\r\n'
            f"{val}\r\n".encode("utf-8")
        )
    chunks.append(
        f"--{boundary}\r\n"
        f'Content-Disposition: form-data; name="{file_field}"; filename="{filename}"\r\n'
        f"Content-Type: {content_type}\r\n\r\n".encode("utf-8")
    )
    chunks.append(data)
    chunks.append(f"\r\n--{boundary}--\r\n".encode("utf-8"))
    return b"".join(chunks), f"multipart/form-data; boundary={boundary}"


def _format_html_message(title: str, body: str, *, max_len: int) -> str:
    safe_title = html.escape(title.strip())
    safe_body = html.escape(body.strip())
    msg = f"<b>{safe_title}</b>\n{safe_body}" if safe_body else f"<b>{safe_title}</b>"
    if len(msg) > max_len:
        msg = msg[: max_len - 3] + "..."
    return msg


def _extract_http_error(err: urllib.error.HTTPError, secret: str) -> tuple[str, bool]:
    status = err.code
    retryable = status == 429 or status >= 500
    detail = f"HTTP {status}"
    try:
        raw = err.read().decode("utf-8", errors="replace")
        parsed = json.loads(raw)
        if isinstance(parsed, dict):
            desc = parsed.get("description") or parsed.get("detail")
            if desc:
                detail = f"HTTP {status}: {desc}"
    except Exception:
        pass
    return scrub_secret(detail, secret)[:240], retryable


class TelegramBotChannel:
    """Gửi tin nhắn/ảnh trực tiếp qua Telegram Bot API."""

    name = "telegram"

    def __init__(
        self,
        bot_token: str,
        chat_id: str,
        *,
        api_base: str = "https://api.telegram.org",
        timeout: float = 6.0,
    ) -> None:
        self.bot_token = bot_token.strip()
        self.chat_id = chat_id.strip()
        self.api_base = api_base.rstrip("/") or "https://api.telegram.org"
        self.timeout = timeout

    def is_configured(self) -> bool:
        return bool(self.bot_token and self.chat_id)

    def send(
        self,
        title: str,
        body: str,
        photo_jpeg: bytes | None = None,
        *,
        event_type: str = "SYSTEM",
        table_id: int | None = None,
        source: str = "SYSTEM",
        dedupe_key: str | None = None,
    ) -> SendResult:
        if not self.is_configured():
            return SendResult(ok=False, channel=self.name, error="Chưa cấu hình Telegram Bot Token hoặc Chat ID.")

        if photo_jpeg:
            url = f"{self.api_base}/bot{self.bot_token}/sendPhoto"
            caption = _format_html_message(title, body, max_len=1000)
            payload, content_type = build_multipart_form(
                {"chat_id": self.chat_id, "caption": caption, "parse_mode": "HTML"},
                "photo",
                "alert.jpg",
                "image/jpeg",
                photo_jpeg,
            )
        else:
            url = f"{self.api_base}/bot{self.bot_token}/sendMessage"
            text = _format_html_message(title, body, max_len=3900)
            payload = json.dumps(
                {
                    "chat_id": self.chat_id,
                    "text": text,
                    "parse_mode": "HTML",
                    "disable_web_page_preview": True,
                }
            ).encode("utf-8")
            content_type = "application/json"

        req = urllib.request.Request(
            url,
            data=payload,
            headers={"Content-Type": content_type},
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                status_code = getattr(resp, "status", 200)
            parsed = json.loads(raw) if raw else {}
            if isinstance(parsed, dict) and parsed.get("ok") is False:
                desc = scrub_secret(str(parsed.get("description") or "Telegram từ chối yêu cầu"), self.bot_token)
                return SendResult(ok=False, channel=self.name, error=desc[:240], status_code=status_code, retryable=False)
            return SendResult(ok=True, channel=self.name, status_code=status_code)
        except urllib.error.HTTPError as err:
            msg, retryable = _extract_http_error(err, self.bot_token)
            return SendResult(ok=False, channel=self.name, error=msg, status_code=err.code, retryable=retryable)
        except Exception as err:
            msg = scrub_secret(str(err), self.bot_token)
            return SendResult(ok=False, channel=self.name, error=msg[:240], retryable=True)


class CloudRelayChannel:
    """Chuyển tiếp cảnh báo từ máy quán (Edge) lên Manage API để phát qua kênh Telegram của quán."""

    name = "cloud_relay"
    MAX_PHOTO_BYTES = 380 * 1024

    def __init__(self, cloud_url: str, edge_key: str, *, timeout: float = 6.0) -> None:
        self.cloud_url = cloud_url.rstrip("/")
        self.edge_key = edge_key.strip()
        self.timeout = timeout

    def is_configured(self) -> bool:
        return bool(self.cloud_url and self.edge_key)

    def send(
        self,
        title: str,
        body: str,
        photo_jpeg: bytes | None = None,
        *,
        event_type: str = "SYSTEM",
        table_id: int | None = None,
        source: str = "SYSTEM",
        dedupe_key: str | None = None,
    ) -> SendResult:
        if not self.is_configured():
            return SendResult(ok=False, channel=self.name, error="Chưa cấu hình Cloud URL hoặc Edge Key.")

        data_dict: dict = {
            "event_type": event_type,
            "table_id": table_id,
            "source": source,
            "title": title[:160],
            "body": body[:1000],
            "dedupe_key": dedupe_key,
        }
        if photo_jpeg and len(photo_jpeg) <= self.MAX_PHOTO_BYTES:
            data_dict["photo_base64"] = base64.b64encode(photo_jpeg).decode("ascii")

        payload = json.dumps(data_dict).encode("utf-8")
        req = urllib.request.Request(
            f"{self.cloud_url}/api/edge/alerts",
            data=payload,
            headers={
                "Content-Type": "application/json",
                "Authorization": f"Bearer {self.edge_key}",
            },
            method="POST",
        )
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                status_code = getattr(resp, "status", 202)
            return SendResult(ok=True, channel=self.name, status_code=status_code)
        except urllib.error.HTTPError as err:
            msg, retryable = _extract_http_error(err, self.edge_key)
            return SendResult(ok=False, channel=self.name, error=msg, status_code=err.code, retryable=retryable)
        except Exception as err:
            msg = scrub_secret(str(err), self.edge_key)
            return SendResult(ok=False, channel=self.name, error=msg[:240], retryable=True)
