"""Kiểm thử tích hợp cảnh báo Telegram trong apps/api."""
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import threading
from uuid import uuid4

from fastapi.testclient import TestClient

from apps.api.config import Settings
from apps.api.main import create_app
from services.alerts.config import AlertConfig
from services.vision.decision import DecisionConfig


class _Clock:
    def __init__(self):
        self.now = datetime(2026, 12, 8, 9, 0, tzinfo=timezone.utc)

    def __call__(self):
        return self.now

    def advance(self, seconds: float):
        self.now += timedelta(seconds=seconds)


def _start_telegram_mock():
    messages: list[dict] = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            messages.append({"path": self.path, "body": json.loads(raw.decode("utf-8"))})
            resp = json.dumps({"ok": True, "result": {"message_id": len(messages)}}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, messages


def test_local_alerts_disabled_by_default_and_test_endpoint():
    clock = _Clock()
    settings = Settings(database_url="sqlite:///:memory:", table_count=2)
    with TestClient(create_app(settings, clock=clock), base_url="http://127.0.0.1") as client:
        st = client.get("/api/alerts/status")
        assert st.status_code == 200
        assert st.json()["enabled"] is False
        assert st.json()["telegram_configured"] is False

        # Chưa cấu hình kênh -> trả 409 rõ ràng
        res = client.post("/api/alerts/test", json={})
        assert res.status_code == 409

        toggled = client.post("/api/alerts/toggle", json={"enabled": True, "include_snapshot": True}).json()
        assert toggled["enabled"] is True
        assert toggled["include_snapshot"] is True


def test_unbilled_play_triggers_telegram_with_cooldown_and_reset_on_open():
    server, sent_messages = _start_telegram_mock()
    try:
        clock = _Clock()
        decision = DecisionConfig(presence_seconds=4.0, unbilled_alert_seconds=10.0)
        alerts = AlertConfig(
            enabled=True,
            unbilled_repeat_seconds=600,
            max_retries=1,
            telegram_bot_token="local-demo-token",
            telegram_chat_id="555000111",
            telegram_api_base=f"http://127.0.0.1:{server.server_port}",
        )
        settings = Settings(database_url="sqlite:///:memory:", table_count=2, decision=decision, alerts=alerts)

        with TestClient(create_app(settings, clock=clock), base_url="http://127.0.0.1") as client:
            # 1. Nút test gửi được thật tới mock server và ẩn token
            test_res = client.post("/api/alerts/test", json={"message": "Xin chào từ bàn 01"})
            assert test_res.status_code == 200
            assert test_res.json()["ok"] is True
            assert "local-demo-token" not in json.dumps(client.get("/api/alerts/status").json())

            # 2. Mô phỏng chơi quá ngưỡng unbilled_alert_seconds -> chỉ gửi 1 cảnh báo [MÔ PHỎNG]
            def obs(table_id=1):
                return client.post(
                    "/api/simulations/observations",
                    json={
                        "event_id": str(uuid4()),
                        "table_id": table_id,
                        "present": True,
                        "confidence": 0.92,
                        "ambiguous": False,
                        "activity_state": "PLAYING",
                        "felt_motion": True,
                    },
                ).json()

            def play_for(seconds: int, step: int = 2):
                res = obs()
                elapsed = 0
                while elapsed < seconds:
                    clock.advance(step)
                    elapsed += step
                    res = obs()
                return res

            r1 = play_for(12)  # >= 10s unbilled_alert_seconds, luôn trong max_observation_gap_seconds (3s)
            assert r1["unbilled_alert"] is True
            client.app.state.alert_dispatcher.wait_idle()
            unbilled_msgs = [m for m in sent_messages if "[MÔ PHỎNG]" in m["body"]["text"]]
            assert len(unbilled_msgs) == 1

            # Gửi thêm observation trong cooldown -> không spam
            clock.advance(2)
            obs()
            client.app.state.alert_dispatcher.wait_idle()
            unbilled_msgs = [m for m in sent_messages if "[MÔ PHỎNG]" in m["body"]["text"]]
            assert len(unbilled_msgs) == 1

            # Mở bàn rồi thanh toán xong -> cooldown được reset -> vi phạm mới sẽ báo lại ngay
            opened = client.post("/api/tables/1/open").json()
            assert opened["status"] == "ACTIVE"
            client.post(f"/api/sessions/{opened['id']}/checkout").raise_for_status()
            clock.advance(20)  # qua decision cooldown_seconds (15s)

            r2 = play_for(12)
            assert r2["unbilled_alert"] is True
            client.app.state.alert_dispatcher.wait_idle()
            unbilled_msgs = [m for m in sent_messages if "[MÔ PHỎNG]" in m["body"]["text"]]
            assert len(unbilled_msgs) == 2

            logs = client.get("/api/alerts/logs").json()["items"]
            assert any(item["event_type"] == "UNBILLED_PLAY_ALERT" and item["status"] == "SENT" for item in logs)
    finally:
        server.shutdown()
        server.server_close()
