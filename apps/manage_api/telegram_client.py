"""Telegram Bot API client thuần thư viện chuẩn cho Manage API (không thêm dependency)."""
from dataclasses import dataclass
import html
import json
from typing import Protocol
import urllib.error
import urllib.parse
import urllib.request
import uuid


@dataclass(frozen=True)
class TelegramResult:
    ok: bool
    status_code: int | None = None
    error: str | None = None
    payload: dict | None = None
    retryable: bool = False


class AlertChannelAdapter(Protocol):
    channel_type: str

    @property
    def is_configured(self) -> bool: ...

    def send_text(self, recipient_id: str, title: str, body: str) -> TelegramResult: ...


def _scrub(text: str, secret: str) -> str:
    if not text or not secret:
        return text
    return text.replace(secret, "[REDACTED]")


def _format_html(title: str, body: str, *, max_len: int) -> str:
    safe_title = html.escape(title.strip())
    safe_body = html.escape(body.strip())
    msg = f"<b>{safe_title}</b>\n{safe_body}" if safe_body else f"<b>{safe_title}</b>"
    if len(msg) > max_len:
        msg = msg[: max_len - 3] + "..."
    return msg


def _build_multipart(
    fields: dict[str, str],
    file_field: str,
    filename: str,
    content_type: str,
    data: bytes,
) -> tuple[bytes, str]:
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


class TelegramClient:
    channel_type = "telegram"

    def __init__(
        self,
        bot_token: str,
        *,
        api_base: str = "https://api.telegram.org",
        timeout: float = 6.0,
    ) -> None:
        self.bot_token = bot_token.strip()
        self.api_base = api_base.rstrip("/") or "https://api.telegram.org"
        self.timeout = timeout

    @property
    def is_configured(self) -> bool:
        return bool(self.bot_token)

    def _request(self, method_path: str, *, data: bytes | None = None, content_type: str | None = None) -> TelegramResult:
        if not self.is_configured:
            return TelegramResult(ok=False, error="Máy chủ chưa cấu hình MANAGE_TELEGRAM_BOT_TOKEN.")

        url = f"{self.api_base}/bot{self.bot_token}/{method_path.lstrip('/')}"
        headers = {}
        if content_type:
            headers["Content-Type"] = content_type
        req = urllib.request.Request(url, data=data, headers=headers, method="POST" if data is not None else "GET")
        try:
            with urllib.request.urlopen(req, timeout=self.timeout) as resp:
                raw = resp.read().decode("utf-8", errors="replace")
                status_code = getattr(resp, "status", 200)
            parsed = json.loads(raw) if raw else {}
            if isinstance(parsed, dict) and parsed.get("ok") is False:
                desc = _scrub(str(parsed.get("description") or "Telegram từ chối yêu cầu"), self.bot_token)
                return TelegramResult(ok=False, status_code=status_code, error=desc[:240], payload=parsed)
            return TelegramResult(ok=True, status_code=status_code, payload=parsed if isinstance(parsed, dict) else None)
        except urllib.error.HTTPError as err:
            status = err.code
            retryable = status == 429 or status >= 500
            detail = f"HTTP {status}"
            try:
                raw = err.read().decode("utf-8", errors="replace")
                parsed = json.loads(raw)
                if isinstance(parsed, dict) and parsed.get("description"):
                    detail = f"HTTP {status}: {parsed['description']}"
            except Exception:
                pass
            return TelegramResult(
                ok=False,
                status_code=status,
                error=_scrub(detail, self.bot_token)[:240],
                retryable=retryable,
            )
        except Exception as err:
            return TelegramResult(
                ok=False,
                error=_scrub(str(err), self.bot_token)[:240],
                retryable=True,
            )

    def send_text(self, recipient_id: str, title: str, body: str) -> TelegramResult:
        return self.send_message(recipient_id, title, body)

    def send_message(self, chat_id: str, title: str, body: str) -> TelegramResult:
        text = _format_html(title, body, max_len=3900)
        payload = json.dumps(
            {
                "chat_id": chat_id,
                "text": text,
                "parse_mode": "HTML",
                "disable_web_page_preview": True,
            }
        ).encode("utf-8")
        return self._request("sendMessage", data=payload, content_type="application/json")

    def send_photo(self, chat_id: str, title: str, body: str, photo_jpeg: bytes) -> TelegramResult:
        caption = _format_html(title, body, max_len=1000)
        payload, content_type = _build_multipart(
            {"chat_id": chat_id, "caption": caption, "parse_mode": "HTML"},
            "photo",
            "alert.jpg",
            "image/jpeg",
            photo_jpeg,
        )
        return self._request("sendPhoto", data=payload, content_type=content_type)

    def get_updates(self, *, offset: int | None = None, limit: int = 50) -> TelegramResult:
        params: dict[str, str] = {"limit": str(max(1, min(limit, 100))), "timeout": "0"}
        if offset is not None:
            params["offset"] = str(offset)
        query = urllib.parse.urlencode(params)
        return self._request(f"getUpdates?{query}")
