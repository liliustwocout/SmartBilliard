"""Kiểm thử Cloud Telegram Alert API: cấu hình quán, liên kết 1 chạm/sync/webhook, thủ công, Edge relay & hook vận hành."""
import base64
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
import json
import secrets
import threading

from fastapi.testclient import TestClient

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from scripts.manage_create_admin import create_admin


class FakeClock:
    def __init__(self, initial: datetime | None = None):
        self.now = initial or datetime(2026, 12, 8, 9, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs) -> None:
        self.now += timedelta(**kwargs)


def csrf(body: dict) -> dict:
    return {"X-CSRF-Token": body["csrf_token"]}


def _register_customer(client: TestClient, venue_slug: str, display_name: str, phone: str, password: str) -> dict:
    return client.post(
        "/api/auth/register",
        json={"venue_slug": venue_slug, "display_name": display_name, "phone": phone, "password": password},
    ).json()


class _TelegramMockState:
    def __init__(self):
        self.sent: list[dict] = []
        self.updates: list[dict] = []


def _start_telegram_server():
    state = _TelegramMockState()

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self):
            resp = json.dumps({"ok": True, "result": list(state.updates)}).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def do_POST(self):
            length = int(self.headers.get("Content-Length", "0"))
            raw = self.rfile.read(length)
            ct = self.headers.get("Content-Type", "")
            self.send_response(200)
            state.sent.append({"path": self.path, "content_type": ct, "raw": raw})
            resp = json.dumps({"ok": True, "result": {"message_id": len(state.sent)}}).encode("utf-8")
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(resp)))
            self.end_headers()
            self.wfile.write(resp)

        def log_message(self, format, *args):
            return

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server, state


def _setup_env(tmp_path, clock: FakeClock, api_base: str, webhook_secret: str):
    db_url = f"sqlite:///{(tmp_path / 'alerts_cloud.db').as_posix()}"
    admin_pw = secrets.token_urlsafe(12)
    owner_pw = secrets.token_urlsafe(12)
    customer_password = secrets.token_urlsafe(12)
    create_admin(db_url, "admin@al.test", "Admin", admin_pw)

    app = create_app(
        ManageSettings(
            database_url=db_url,
            telegram_bot_token="cloud-bot-test-token",
            telegram_bot_username="SmartBilliardDemoBot",
            telegram_webhook_secret=webhook_secret,
            telegram_api_base=api_base,
        ),
        clock=clock,
    )
    return app, admin_pw, owner_pw, customer_password


def test_telegram_pairing_manual_webhook_operational_hooks_and_edge_relay(tmp_path):
    server, tg = _start_telegram_server()
    clock = FakeClock()
    webhook_secret = secrets.token_urlsafe(16)
    app, admin_pw, owner_pw, customer_password = _setup_env(
        tmp_path, clock, f"http://127.0.0.1:{server.server_port}", webhook_secret
    )

    try:
        with (
            TestClient(app, base_url="http://127.0.0.1") as c_admin,
            TestClient(app, base_url="http://127.0.0.1") as c_owner,
            TestClient(app, base_url="http://127.0.0.1") as c_staff,
            TestClient(app, base_url="http://127.0.0.1") as c_p1,
            TestClient(app, base_url="http://127.0.0.1") as c_p2,
            TestClient(app, base_url="http://127.0.0.1") as c_other_owner,
        ):
            app.state.alert_service.retry_backoff_seconds = 0.0

            admin = c_admin.post("/api/auth/login", json={"login": "admin@al.test", "password": admin_pw}).json()
            v1 = c_admin.post(
                "/api/admin/venues",
                json={"name": "CLB Alert 1", "slug": "clb-al-1", "owner": {"login": "owner1", "display_name": "Chủ 1"}},
                headers=csrf(admin),
            ).json()
            v2 = c_admin.post(
                "/api/admin/venues",
                json={"name": "CLB Alert 2", "slug": "clb-al-2", "owner": {"login": "owner2", "display_name": "Chủ 2"}},
                headers=csrf(admin),
            ).json()
            vid = v1["venue"]["id"]
            vid2 = v2["venue"]["id"]

            o1 = c_owner.post("/api/auth/login", json={"login": "owner1", "password": v1["owner_temp_password"]}).json()
            c_owner.post(
                "/api/auth/change-password",
                json={"current_password": v1["owner_temp_password"], "new_password": owner_pw},
                headers=csrf(o1),
            )
            o1 = c_owner.post("/api/auth/login", json={"login": "owner1", "password": owner_pw}).json()

            o2 = c_other_owner.post("/api/auth/login", json={"login": "owner2", "password": v2["owner_temp_password"]}).json()
            c_other_owner.post(
                "/api/auth/change-password",
                json={"current_password": v2["owner_temp_password"], "new_password": owner_pw},
                headers=csrf(o2),
            )
            o2 = c_other_owner.post("/api/auth/login", json={"login": "owner2", "password": owner_pw}).json()

            # Staff & chủ quán khác bị chặn (403)
            staff_pw = secrets.token_urlsafe(10)
            staff_created = c_owner.post(
                f"/api/venues/{vid}/staff",
                json={"login": "staff1", "display_name": "NV 1"},
                headers=csrf(o1),
            ).json()
            st = c_staff.post("/api/auth/login", json={"login": "staff1", "password": staff_created["temp_password"]}).json()
            c_staff.post(
                "/api/auth/change-password",
                json={"current_password": staff_created["temp_password"], "new_password": staff_pw},
                headers=csrf(st),
            )
            c_staff.post("/api/auth/login", json={"login": "staff1", "password": staff_pw}).raise_for_status()
            assert c_staff.get(f"/api/venues/{vid}/alert-settings").status_code == 403
            assert c_other_owner.get(f"/api/venues/{vid}/alert-settings").status_code == 404

            # Mặc định tắt
            s0 = c_owner.get(f"/api/venues/{vid}/alert-settings").json()
            assert s0["enabled"] is False
            assert s0["bot_configured"] is True
            assert s0["bot_username"] == "SmartBilliardDemoBot"

            # 1. Liên kết 1 chạm + Webhook secret
            link_res = c_owner.post(
                f"/api/venues/{vid}/alerts/channels/telegram/link",
                json={"label": "Máy Chủ 1"},
                headers=csrf(o1),
            )
            assert link_res.status_code == 201
            link_data = link_res.json()
            assert link_data["deep_link"].startswith("https://t.me/SmartBilliardDemoBot?start=sb_")

            # Sai secret webhook -> 403
            assert c_admin.post("/api/webhooks/telegram", json={"message": {"text": link_data["command"]}}).status_code == 403

            # Đúng secret -> kích hoạt kênh & gửi lời chào
            wh_ok = c_admin.post(
                "/api/webhooks/telegram",
                headers={"X-Telegram-Bot-Api-Secret-Token": webhook_secret},
                json={"message": {"text": link_data["command"], "chat": {"id": 777001}}},
            )
            assert wh_ok.status_code == 200
            channels = c_owner.get(f"/api/venues/{vid}/alerts/channels").json()["items"]
            assert channels[0]["status"] == "ACTIVE"
            assert channels[0]["recipient_id"] == "777001"

            # 2. Liên kết 1 chạm bằng nút Kiểm tra kết nối (sync getUpdates cho localhost)
            link2 = c_owner.post(
                f"/api/venues/{vid}/alerts/channels/telegram/link",
                json={"label": "Quản lý ca tối"},
                headers=csrf(o1),
            ).json()
            tg.updates.append(
                {
                    "update_id": 1001,
                    "message": {"text": link2["command"], "chat": {"id": 777002}},
                }
            )
            sync_res = c_owner.post(
                f"/api/venues/{vid}/alerts/channels/telegram/sync",
                json={},
                headers=csrf(o1),
            )
            assert sync_res.status_code == 200
            assert sync_res.json()["matched"] == 1
            assert any(c["recipient_id"] == "777002" and c["status"] == "ACTIVE" for c in sync_res.json()["channels"])

            # Tạm tắt kênh 777002, chỉ giữ 777001 + thêm manual chat_id rồi xoá thử
            manual_ch = c_owner.post(
                f"/api/venues/{vid}/alerts/channels/telegram/manual",
                json={"chat_id": "-100998877", "label": "Nhóm tạm"},
                headers=csrf(o1),
            ).json()
            assert manual_ch["status"] == "ACTIVE"
            assert c_owner.delete(f"/api/venues/{vid}/alerts/channels/{manual_ch['id']}", headers=csrf(o1)).status_code == 200
            assert c_other_owner.delete(f"/api/venues/{vid}/alerts/channels/{channels[0]['id']}", headers=csrf(o2)).status_code == 404

            # Bật cảnh báo cho quán 1
            c_owner.put(
                f"/api/venues/{vid}/alert-settings",
                json={
                    "enabled": True,
                    "notify_unbilled": True,
                    "notify_camera_offline": True,
                    "notify_session_void": True,
                    "notify_start_backdate": True,
                    "notify_match_dispute": True,
                    "include_snapshot": True,
                    "cooldown_seconds": 300,
                },
                headers=csrf(o1),
            ).raise_for_status()

            # Nút gửi tin thử
            test_send = c_owner.post(f"/api/venues/{vid}/alerts/test", json={"message": "Kiểm tra nhanh"}, headers=csrf(o1))
            assert test_send.status_code == 200 and test_send.json()["ok"] is True

            # 3. Hook vận hành: backdate giờ mở bàn + void phiên
            t1 = c_owner.post(
                f"/api/venues/{vid}/tables",
                json={"name": "Bàn 01", "table_type": "pool", "hourly_rate": 60000},
                headers=csrf(o1),
            ).json()
            sess = c_owner.post(f"/api/venues/{vid}/tables/{t1['id']}/open", json={}, headers=csrf(o1)).json()

            back_time = (clock.now - timedelta(minutes=20)).isoformat()
            c_owner.patch(
                f"/api/venues/{vid}/sessions/{sess['id']}/start",
                json={"started_at": back_time},
                headers=csrf(o1),
            ).raise_for_status()
            c_owner.post(
                f"/api/venues/{vid}/sessions/{sess['id']}/void",
                json={"reason": "Khách đổi bàn lúc mới mở"},
                headers=csrf(o1),
            ).raise_for_status()

            # 4. Hook trận đấu QR bị dispute
            p1 = _register_customer(c_p1, "clb-al-1", "An", "0905111222", customer_password)
            p2 = _register_customer(c_p2, "clb-al-1", "Bình", "0905333444", customer_password)
            m = c_p1.post(
                f"/api/venues/{vid}/matches",
                json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5, "open_challenge": True},
                headers=csrf(p1),
            ).json()
            c_p2.post(f"/api/venues/{vid}/matches/{m['id']}/join", json={}, headers=csrf(p2)).raise_for_status()
            c_p1.post(f"/api/venues/{vid}/matches/{m['id']}/submit", json={"score1": 5, "score2": 2}, headers=csrf(p1)).raise_for_status()
            c_p2.post(f"/api/venues/{vid}/matches/{m['id']}/dispute", json={"reason": "Tỷ số đúng là 4-3"}, headers=csrf(p2)).raise_for_status()

            app.state.alert_service.wait_idle()

            # 5. Edge Alert Relay (/api/edge/alerts) + JPEG check + gắn nhãn [MÔ PHỎNG] + cooldown
            edge = c_owner.post(f"/api/venues/{vid}/edge-agents", json={"name": "Edge Quầy"}, headers=csrf(o1)).json()
            edge_key = edge["edge_key"]

            # Sai key -> 401
            assert c_admin.post(
                "/api/edge/alerts",
                headers={"Authorization": "Bearer wrong-key"},
                json={"event_type": "CAMERA_OFFLINE", "title": "Mất cam", "body": "Mất 60s"},
            ).status_code == 401

            # Ảnh không phải JPEG -> 400
            bad_photo = base64.b64encode(b"NOT_JPEG_DATA").decode("ascii")
            assert c_admin.post(
                "/api/edge/alerts",
                headers={"Authorization": f"Bearer {edge_key}"},
                json={"event_type": "UNBILLED_PLAY_ALERT", "table_id": 1, "source": "SIMULATED", "title": "Bàn 01", "body": "Chưa mở", "photo_base64": bad_photo},
            ).status_code == 400

            good_photo = base64.b64encode(b"\xff\xd8\xff\xe0fake-jpeg-bytes").decode("ascii")
            edge_ok = c_admin.post(
                "/api/edge/alerts",
                headers={"Authorization": f"Bearer {edge_key}"},
                json={"event_type": "UNBILLED_PLAY_ALERT", "table_id": 1, "source": "SIMULATED", "title": "Bàn 01 chưa mở", "body": "5 phút", "photo_base64": good_photo},
            )
            assert edge_ok.status_code == 202 and edge_ok.json()["accepted"] is True
            app.state.alert_service.wait_idle()

            # Gửi lại ngay trong cooldown -> bị chặn (accepted=False)
            edge_dup = c_admin.post(
                "/api/edge/alerts",
                headers={"Authorization": f"Bearer {edge_key}"},
                json={"event_type": "UNBILLED_PLAY_ALERT", "table_id": 1, "source": "SIMULATED", "title": "Bàn 01 chưa mở", "body": "5 phút"},
            )
            assert edge_dup.status_code == 202 and edge_dup.json()["accepted"] is False

            deliveries = c_owner.get(f"/api/venues/{vid}/alerts/deliveries").json()["items"]
            events_sent = {d["event_type"] for d in deliveries if d["status"] == "SENT"}
            assert {"TEST_ALERT", "SESSION_START_BACKDATED", "SESSION_VOIDED", "MATCH_DISPUTED", "UNBILLED_PLAY_ALERT"} <= events_sent
            assert any(d["event_type"] == "UNBILLED_PLAY_ALERT" and d["title"].startswith("[MÔ PHỎNG]") and d["has_photo"] for d in deliveries)

            # Kiểm tra sendPhoto đã nhận dữ liệu ảnh JPEG qua mock server
            assert any(m["path"].endswith("/sendPhoto") for m in tg.sent)

            # Quán 2 không bị lộ lịch sử cảnh báo của Quán 1
            assert c_other_owner.get(f"/api/venues/{vid2}/alerts/deliveries").json()["items"] == []
    finally:
        server.shutdown()
        server.server_close()
