"""Kiểm thử gói services/alerts: cấu hình, làm mờ mặt, Telegram Bot API, Cloud Relay & chống spam."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
from pathlib import Path
import threading

import cv2
import numpy as np
import pytest

from services.alerts.channels import AlertChannel, SendResult, TelegramBotChannel
from services.alerts.config import AlertConfig, load_alert_config, masked_status_dict
from services.alerts.dispatcher import AlertDispatcher, AlertEvent, prefix_title_for_source
from services.alerts.privacy import prepare_alert_snapshot
from services.vision.contracts import Detection
from services.vision.calibration import TableZone


class _MockTelegramState:
    def __init__(self):
        self.requests: list[dict] = []
        self.status_sequence: list[tuple[int, dict]] = []


def _start_mock_server():
    state = _MockTelegramState()

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            state.requests.append(
                {
                    "path": self.path,
                    "content_type": self.headers.get("Content-Type", ""),
                    "body": raw,
                }
            )
            if state.status_sequence:
                code, resp = state.status_sequence.pop(0)
            else:
                code, resp = 200, {"ok": True, "result": {"message_id": len(state.requests)}}
            encoded = json.dumps(resp).encode("utf-8")
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(encoded)))
            self.end_headers()
            self.wfile.write(encoded)

        def log_message(self, format, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, state


def test_load_alert_config_and_masking(tmp_path: Path):
    toml_file = tmp_path / "alerts.toml"
    toml_file.write_text("enabled = false\nunbilled_repeat_seconds = 120\n", encoding="utf-8")
    cfg = load_alert_config(
        toml_file,
        env={
            "ALERT_ENABLED": "true",
            "ALERT_TELEGRAM_BOT_TOKEN": "unit-secret-token-xyz",
            "ALERT_TELEGRAM_CHAT_ID": "987654321",
            "ALERT_CLOUD_URL": "https://manage.example.com/path",
            "ALERT_EDGE_KEY": "sb_edge_secret_key",
        },
    )
    assert cfg.enabled is True
    assert cfg.unbilled_repeat_seconds == 120
    masked = masked_status_dict(cfg)
    assert masked["telegram_configured"] is True
    assert masked["telegram_chat_id_hint"] == "***4321"
    assert masked["cloud_relay_configured"] is True
    assert masked["cloud_url_hint"] == "https://manage.example.com"
    dumped = json.dumps(masked)
    assert "unit-secret-token-xyz" not in dumped
    assert "sb_edge_secret_key" not in dumped


def test_prepare_alert_snapshot_blurs_head_and_crops_roi():
    frame = np.full((240, 320, 3), 180, dtype=np.uint8)
    # Vẽ chi tiết tương phản mạnh vùng đầu người (y=20..70, x=110..150)
    frame[25:65:4, 112:148:4] = 10
    frame[27:67:4, 114:150:4] = 250

    # 5 keypoints đầu COCO chuẩn hoá
    kps = (
        (130 / 320, 45 / 240, 0.95),
        (124 / 320, 40 / 240, 0.92),
        (136 / 320, 40 / 240, 0.92),
        (118 / 320, 44 / 240, 0.88),
        (142 / 320, 44 / 240, 0.88),
    )
    det = Detection(
        camera_id="cam-01",
        timestamp=1.0,
        kind="person",
        bbox=(105 / 320, 20 / 240, 155 / 320, 210 / 240),
        confidence=0.9,
        keypoints=kps,
    )
    raw_jpg = prepare_alert_snapshot(frame, [det], blur_faces=False, jpeg_quality=95)
    blurred_jpg = prepare_alert_snapshot(frame, [det], blur_faces=True, jpeg_quality=95)
    assert raw_jpg is not None and raw_jpg.startswith(b"\xff\xd8\xff")
    assert blurred_jpg is not None and blurred_jpg.startswith(b"\xff\xd8\xff")

    raw_img = cv2.imdecode(np.frombuffer(raw_jpg, np.uint8), cv2.IMREAD_COLOR)
    blur_img = cv2.imdecode(np.frombuffer(blurred_jpg, np.uint8), cv2.IMREAD_COLOR)
    assert float(blur_img[25:65, 112:148].std()) < float(raw_img[25:65, 112:148].std()) * 0.4

    # Fallback top 25% bbox khi không có keypoints + ROI crop
    det_no_kp = Detection(
        camera_id="cam-01",
        timestamp=1.0,
        kind="person",
        bbox=(105 / 320, 20 / 240, 155 / 320, 210 / 240),
        confidence=0.9,
    )
    zone = TableZone(
        table_id=1,
        enabled=True,
        play_polygon=[(0.25, 0.2), (0.75, 0.2), (0.75, 0.8), (0.25, 0.8)],
        standing_polygon=[(0.2, 0.05), (0.8, 0.05), (0.8, 0.9), (0.2, 0.9)],
    )
    cropped_jpg = prepare_alert_snapshot(frame, [det_no_kp], zone, blur_faces=True)
    assert cropped_jpg is not None
    cropped_img = cv2.imdecode(np.frombuffer(cropped_jpg, np.uint8), cv2.IMREAD_COLOR)
    assert cropped_img.shape[1] < 320


def test_telegram_channel_send_message_photo_and_token_redaction():
    server, state = _start_mock_server()
    try:
        base = f"http://127.0.0.1:{server.server_port}"
        token = "my-bot-secret-token"
        ch = TelegramBotChannel(token, "100200300", api_base=base, timeout=2.0)

        res = ch.send("Bàn 01 <Cảnh báo>", "Chơi chưa mở & quá giờ")
        assert res.ok is True
        assert state.requests[-1]["path"] == f"/bot{token}/sendMessage"
        payload = json.loads(state.requests[-1]["body"].decode("utf-8"))
        assert "<b>Bàn 01 &lt;Cảnh báo&gt;</b>" in payload["text"]
        assert "&amp; quá giờ" in payload["text"]

        # Gửi kèm ảnh multipart
        res_photo = ch.send("Có ảnh", "Chi tiết", photo_jpeg=b"\xff\xd8\xff\xe0demo")
        assert res_photo.ok is True
        assert state.requests[-1]["path"] == f"/bot{token}/sendPhoto"
        assert b"multipart/form-data; boundary=sb-" in state.requests[-1]["content_type"].encode("ascii")
        assert b"\xff\xd8\xff\xe0demo" in state.requests[-1]["body"]

        # Lỗi HTTP phải xoá token khỏi thông báo lỗi
        state.status_sequence.append((401, {"ok": False, "description": f"Bad token {token}"}))
        err_res = ch.send("Test", "Body")
        assert err_res.ok is False
        assert err_res.retryable is False
        assert token not in (err_res.error or "")
        assert "[REDACTED]" in (err_res.error or "")
    finally:
        server.shutdown()
        server.server_close()


class _FakeFlakyChannel:
    name = "telegram"

    def __init__(self):
        self.calls: list[dict] = []
        self.fail_first = 0

    def is_configured(self) -> bool:
        return True

    def send(self, title, body, photo_jpeg=None, **kwargs) -> SendResult:
        self.calls.append({"title": title, "body": body, **kwargs})
        if len(self.calls) <= self.fail_first:
            return SendResult(ok=False, channel=self.name, error="HTTP 502", status_code=502, retryable=True)
        return SendResult(ok=True, channel=self.name, status_code=200)


def test_dispatcher_source_prefix_cooldown_reset_and_retry():
    assert prefix_title_for_source("Bàn 01", "SIMULATED") == "[MÔ PHỎNG] Bàn 01"
    assert prefix_title_for_source("Bàn 01", "VIDEO") == "[VIDEO DEMO] Bàn 01"
    assert prefix_title_for_source("Bàn 01", "CAMERA") == "Bàn 01"

    now = [datetime(2026, 12, 8, 10, 0, tzinfo=timezone.utc)]
    ch = _FakeFlakyChannel()
    ch.fail_first = 1  # Thất bại 1 lần rồi thành công ở lần thử 2
    delivered: list[dict] = []

    cfg = AlertConfig(enabled=True, unbilled_repeat_seconds=300, max_retries=3)
    disp = AlertDispatcher(
        cfg,
        clock=lambda: now[0],
        on_delivery=delivered.append,
        channels=[ch],
        retry_backoff_seconds=0.0,
    )
    try:
        ev = AlertEvent(event_type="UNBILLED_PLAY_ALERT", table_id=1, source="SIMULATED", title="Bàn 01 quên mở", body="6 phút")
        assert disp.emit_async(ev) is True
        disp.wait_idle()
        assert len(delivered) == 1
        assert delivered[0]["status"] == "SENT"
        assert delivered[0]["attempts"] == 2
        assert ch.calls[-1]["title"].startswith("[MÔ PHỎNG]")

        # Trong thời gian cooldown phải bị chặn
        now[0] += timedelta(seconds=60)
        assert disp.emit_async(ev) is False

        # Sau reset_cooldown gửi được ngay
        disp.reset_cooldown(1, "UNBILLED_PLAY_ALERT")
        assert disp.emit_async(ev) is True
        disp.wait_idle()
        assert len(delivered) == 2
    finally:
        disp.shutdown()
