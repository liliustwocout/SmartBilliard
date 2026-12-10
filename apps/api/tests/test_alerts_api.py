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
from services.vision.mapper import TableObservationSummary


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


class _FakeDispatcher:
    def __init__(self, config: AlertConfig):
        self.config = config
        self.emitted: list = []
        self.resets: list[tuple[int | None, str]] = []

    def emit_async(self, event) -> bool:
        self.emitted.append(event)
        return True

    def reset_cooldown(self, table_id: int | None, event_type: str) -> None:
        self.resets.append((table_id, event_type))


def test_billed_tables_pauses_ai_resets_memory_and_blocks_alerts():
    clock = _Clock()
    decision = DecisionConfig(presence_seconds=4.0, unbilled_alert_seconds=10.0, cooldown_seconds=20.0)
    alerts = AlertConfig(enabled=True)
    settings = Settings(database_url="sqlite:///:memory:", table_count=2, decision=decision, alerts=alerts)

    with TestClient(create_app(settings, clock=clock), base_url="http://127.0.0.1") as client:
        fake = _FakeDispatcher(alerts)
        client.app.state.alert_dispatcher = fake
        runner = client.app.state.runner
        paused_calls: list[set[int]] = []
        orig_set_paused = runner.set_paused_tables

        def spy_set_paused(table_ids):
            paused_calls.append(set(table_ids))
            orig_set_paused(table_ids)

        runner.set_paused_tables = spy_set_paused

        # Kiểm tra validate 1..table_count và extra forbid
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [0]}).status_code == 422
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [3]}).status_code == 422
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [True]}).status_code == 422
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [1], "extra": 1}).status_code == 422

        def obs(table_id: int):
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

        # Tạo trạng thái đang chơi chưa mở bàn ở bàn 1 và cooldown sau checkout ở bàn 2
        r1 = obs(1)
        elapsed = 0
        while elapsed < 12:
            clock.advance(2)
            elapsed += 2
            r1 = obs(1)
        assert r1["state"] == "NEEDS_CONFIRMATION"
        assert r1["unbilled_alert"] is True

        s2 = client.post("/api/tables/2/open").json()
        assert client.post(f"/api/sessions/{s2['id']}/checkout").status_code == 200
        assert {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}[2]["cooldown_remaining"] > 0

        # Đưa bàn 1 vào tập đang tính tiền -> tạm dừng AI, xóa memory đang chơi và reset cooldown cảnh báo
        fake.resets.clear()
        fake.emitted.clear()
        paused_calls.clear()
        res = client.post("/api/alerts/billed-tables", json={"table_ids": [1]})
        assert res.status_code == 200
        assert res.json() == {"table_ids": [1]}
        assert paused_calls == [{1}]
        assert runner.paused_tables == frozenset({1})
        assert fake.resets == [(1, "UNBILLED_PLAY_ALERT")]

        dash_tables = {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}
        assert dash_tables[1]["ai_paused"] is True
        assert dash_tables[1]["playing_since"] is None
        assert dash_tables[1]["unbilled_alert"] is False
        assert dash_tables[1]["ai_activity"] == "NOT_PLAYING"
        assert dash_tables[1]["status"] == "EMPTY"

        # Gửi lại cùng tập không reset cooldown trùng nhưng vẫn đồng bộ set_paused_tables
        fake.resets.clear()
        paused_calls.clear()
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [1]}).status_code == 200
        assert fake.resets == []
        assert paused_calls == [{1}]

        # Thêm bàn 2 vào tập -> chỉ reset bàn 2 và giữ nguyên cooldown_until của bàn 2
        fake.resets.clear()
        paused_calls.clear()
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [1, 2]}).status_code == 200
        assert fake.resets == [(2, "UNBILLED_PLAY_ALERT")]
        assert paused_calls == [{1, 2}]
        assert {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}[2]["cooldown_remaining"] > 0

        # Bàn 2 rời tập -> reset cooldown cảnh báo và giữ nguyên cooldown_until
        fake.resets.clear()
        paused_calls.clear()
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [1]}).status_code == 200
        assert fake.resets == [(2, "UNBILLED_PLAY_ALERT")]
        assert paused_calls == [{1}]
        assert {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}[2]["cooldown_remaining"] > 0

        # Qua cooldown bàn 2; gửi observation đến muộn cho bàn 1 (cả API và callback camera) + bình thường cho bàn 2
        clock.advance(25)
        fake.emitted.clear()
        late_summary = TableObservationSummary(
            table_id=1,
            present=True,
            confidence=0.95,
            activity_state="PLAYING",
            felt_motion=True,
        )
        r1_late = obs(1)
        r2 = obs(2)
        runner.on_observation(1, late_summary, "CAMERA")
        elapsed = 0
        while elapsed < 12:
            clock.advance(2)
            elapsed += 2
            r1_late = obs(1)
            r2 = obs(2)
            runner.on_observation(1, late_summary, "CAMERA")

        assert r1_late["reason"] == "AI_PAUSED"
        assert r1_late["unbilled_alert"] is False
        assert r1_late["activity_state"] == "NOT_PLAYING"
        assert r1_late["session_id"] is None
        assert r2["unbilled_alert"] is True

        dash_tables = {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}
        assert dash_tables[1]["ai_paused"] is True
        assert dash_tables[1]["playing_since"] is None
        assert dash_tables[1]["unbilled_alert"] is False
        assert dash_tables[1]["ai_activity"] == "NOT_PLAYING"
        assert dash_tables[1]["status"] == "EMPTY"

        unbilled_table_ids = [
            e.table_id for e in fake.emitted if e.event_type == "UNBILLED_PLAY_ALERT"
        ]
        assert 1 not in unbilled_table_ids
        assert 2 in unbilled_table_ids

        # Khi bàn 1 rời tập billed -> bỏ tạm dừng, đặt lại memory/cooldown; chỉ cảnh báo lại sau khi đủ thời gian mới
        fake.resets.clear()
        fake.emitted.clear()
        paused_calls.clear()
        assert client.post("/api/alerts/billed-tables", json={"table_ids": []}).status_code == 200
        assert fake.resets == [(1, "UNBILLED_PLAY_ALERT")]
        assert paused_calls == [set()]
        assert runner.paused_tables == frozenset()
        dash_after_leave = {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}
        assert dash_after_leave[1]["ai_paused"] is False
        assert dash_after_leave[1]["playing_since"] is None

        clock.advance(2)
        r1_first = obs(1)
        assert r1_first["state"] == "CANDIDATE"
        assert r1_first["unbilled_alert"] is False
        elapsed = 0
        while elapsed < 12:
            clock.advance(2)
            elapsed += 2
            r1_first = obs(1)
        assert r1_first["unbilled_alert"] is True
        assert any(
            e.event_type == "UNBILLED_PLAY_ALERT" and e.table_id == 1
            for e in fake.emitted
        )


def test_billed_tables_set_paused_tables_survives_local_session_and_runner_lifecycle(monkeypatch):
    clock = _Clock()
    settings = Settings(database_url="sqlite:///:memory:", table_count=3)

    with TestClient(create_app(settings, clock=clock), base_url="http://127.0.0.1") as client:
        runner = client.app.state.runner
        paused_calls: list[set[int]] = []
        orig_set_paused = runner.set_paused_tables

        def spy_set_paused(table_ids):
            paused_calls.append(set(table_ids))
            orig_set_paused(table_ids)

        runner.set_paused_tables = spy_set_paused

        # Bàn 1 mở từ web quản lý -> set_paused_tables({1})
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [1]}).status_code == 200
        assert paused_calls[-1] == {1}
        assert runner.paused_tables == frozenset({1})

        # Mở phiên cục bộ ở bàn 2 -> hợp {1, 2}, không ghi đè mất bàn 1
        s2 = client.post("/api/tables/2/open").json()
        assert paused_calls[-1] == {1, 2}
        assert runner.paused_tables == frozenset({1, 2})
        assert client.get("/api/camera/status").json()["paused_tables"] == [1, 2]

        # Đóng phiên cục bộ ở bàn 2 -> còn {1}
        assert client.post(f"/api/sessions/{s2['id']}/checkout").status_code == 200
        assert paused_calls[-1] == {1}
        assert runner.paused_tables == frozenset({1})

        # Mở phiên cục bộ ở bàn 1 rồi bỏ bàn 1 khỏi billed-tables và thêm bàn 3 -> vẫn giữ phiên ACTIVE bàn 1 và hợp {1, 3}
        s1 = client.post("/api/tables/1/open").json()
        assert client.post("/api/alerts/billed-tables", json={"table_ids": [3]}).status_code == 200
        assert paused_calls[-1] == {1, 3}
        assert runner.paused_tables == frozenset({1, 3})
        tables = {t["id"]: t for t in client.get("/api/dashboard").json()["tables"]}
        assert tables[1]["status"] == "ACTIVE"
        assert tables[1]["session"]["id"] == s1["id"]
        assert tables[1]["ai_paused"] is True
        assert tables[2]["ai_paused"] is False
        assert tables[3]["ai_paused"] is True

        # Khởi động / đổi nguồn / dừng runner không làm mất tập paused_tables ngoài
        state = {"running": False}

        def fake_start() -> bool:
            state["running"] = True
            return True

        def fake_stop() -> None:
            state["running"] = False

        def fake_switch(new_source) -> bool:
            runner.source_spec = str(new_source)
            state["running"] = True
            return True

        with monkeypatch.context() as patch:
            patch.setattr(type(runner), "is_running", property(lambda _: state["running"]))
            patch.setattr(type(runner), "status", property(lambda _: "CONNECTED" if state["running"] else "STOPPED"))
            patch.setattr(runner, "start", fake_start)
            patch.setattr(runner, "stop", fake_stop)
            patch.setattr(runner, "switch_source", fake_switch)

            assert client.post("/api/camera/start").status_code == 200
            assert runner.paused_tables == frozenset({1, 3})
            assert paused_calls[-1] == {1, 3}

            assert client.post("/api/camera/webcam").status_code == 200
            assert runner.paused_tables == frozenset({1, 3})
            assert paused_calls[-1] == {1, 3}

            assert client.post("/api/camera/stop").status_code == 200
            assert runner.paused_tables == frozenset({1, 3})
            assert paused_calls[-1] == {1, 3}
