"""Kiểm thử Cloud Highlight API: Edge auth, claim atomic, upload MP4 stream, quyền & TTL 7 ngày."""
import secrets
from datetime import datetime, timedelta, timezone

from fastapi.testclient import TestClient

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from scripts.manage_create_admin import create_admin


class FakeClock:
    def __init__(self, initial: datetime | None = None):
        self.now = initial or datetime(2026, 12, 7, 10, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs) -> None:
        self.now += timedelta(**kwargs)


def csrf(body: dict) -> dict:
    return {"X-CSRF-Token": body["csrf_token"]}


def fake_mp4(payload: bytes = b"demo-h264-stream") -> bytes:
    # Header MP4 hợp lệ (có box ftyp ở byte 4..8)
    return b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isom" + payload


def setup_env(tmp_path, clock: FakeClock):
    db_url = f"sqlite:///{(tmp_path / 'cloud.db').as_posix()}"
    admin_pw = secrets.token_urlsafe(12)
    owner_pw = secrets.token_urlsafe(12)
    cust_pw = secrets.token_urlsafe(12)
    create_admin(db_url, "admin@hl.test", "Admin", admin_pw)

    storage_dir = tmp_path / "clips"
    app = create_app(
        ManageSettings(
            database_url=db_url,
            highlight_storage_dir=str(storage_dir),
            highlight_ttl_days=7,
            highlight_max_clip_mb=1,
            highlight_max_venue_mb=2,
        ),
        clock=clock,
    )

    c_admin = TestClient(app, base_url="http://127.0.0.1")
    c_owner = TestClient(app, base_url="http://127.0.0.1")
    c_p1 = TestClient(app, base_url="http://127.0.0.1")
    c_p2 = TestClient(app, base_url="http://127.0.0.1")
    c_outsider = TestClient(app, base_url="http://127.0.0.1")

    admin = c_admin.post("/api/auth/login", json={"login": "admin@hl.test", "password": admin_pw}).json()
    created = c_admin.post(
        "/api/admin/venues",
        json={"name": "CLB Highlight", "slug": "clb-hl", "owner": {"login": "owner_hl", "display_name": "Chủ HL"}},
        headers=csrf(admin),
    ).json()
    vid = created["venue"]["id"]
    temp_pw = created["owner_temp_password"]

    owner = c_owner.post("/api/auth/login", json={"login": "owner_hl", "password": temp_pw}).json()
    c_owner.post(
        "/api/auth/change-password",
        json={"current_password": temp_pw, "new_password": owner_pw},
        headers=csrf(owner),
    )
    owner = c_owner.post("/api/auth/login", json={"login": "owner_hl", "password": owner_pw}).json()

    t1 = c_owner.post(
        f"/api/venues/{vid}/tables",
        json={"name": "Bàn 01", "table_type": "pool", "hourly_rate": 60000},
        headers=csrf(owner),
    ).json()

    p1 = c_p1.post(
        "/api/auth/register",
        json={"venue_slug": "clb-hl", "display_name": "An", "phone": "0901111111", "password": cust_pw},
    ).json()
    p2 = c_p2.post(
        "/api/auth/register",
        json={"venue_slug": "clb-hl", "display_name": "Bình", "phone": "0902222222", "password": cust_pw},
    ).json()
    outsider = c_outsider.post(
        "/api/auth/register",
        json={"venue_slug": "clb-hl", "display_name": "Khách ngoài", "phone": "0903333333", "password": cust_pw},
    ).json()

    return {
        "app": app,
        "vid": vid,
        "t1": t1,
        "owner": (c_owner, owner),
        "p1": (c_p1, p1),
        "p2": (c_p2, p2),
        "outsider": (c_outsider, outsider),
        "owner_pw": owner_pw,
        "cust_pw": cust_pw,
    }


def test_edge_highlight_full_cloud_flow_security_and_ttl(tmp_path):
    clock = FakeClock()
    env = setup_env(tmp_path, clock)
    vid = env["vid"]
    t1 = env["t1"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]
    c_out, out = env["outsider"]

    # Lập trận trên bàn 01
    m = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5},
        headers=csrf(p1),
    ).json()
    c_p2.post(f"/api/venues/{vid}/matches/{m['id']}/join", headers=csrf(p2))

    # Chưa bật highlight -> bị chặn 409
    assert c_p1.post(
        f"/api/venues/{vid}/highlights/request",
        json={"table_id": t1["id"], "match_id": m["id"]},
        headers=csrf(p1),
    ).status_code == 409

    # Chủ quán tạo Edge Agent (mặc định highlight_enabled=False) rồi xác nhận bật
    created_agent = c_owner.post(
        f"/api/venues/{vid}/edge-agents",
        json={"name": "MiniPC Quầy"},
        headers=csrf(owner),
    ).json()
    agent_id = created_agent["agent"]["id"]
    edge_key = created_agent["edge_key"]
    assert created_agent["agent"]["highlight_enabled"] is False

    c_owner.patch(
        f"/api/venues/{vid}/edge-agents/{agent_id}",
        json={"highlight_enabled": True},
        headers=csrf(owner),
    )

    # Người ngoài không thuộc trận không được cắt Highlight bàn này (403)
    assert c_out.post(
        f"/api/venues/{vid}/highlights/request",
        json={"table_id": t1["id"]},
        headers=csrf(out),
    ).status_code == 403

    # Cơ thủ trong trận yêu cầu cắt Highlight -> 202 QUEUED
    req_clip = c_p1.post(
        f"/api/venues/{vid}/highlights/request",
        json={"table_id": t1["id"], "match_id": m["id"], "pre_seconds": 20, "post_seconds": 3},
        headers=csrf(p1),
    )
    assert req_clip.status_code == 202
    clip_id = req_clip.json()["id"]

    # Cooldown 15s
    assert c_p2.post(
        f"/api/venues/{vid}/highlights/request",
        json={"table_id": t1["id"], "match_id": m["id"]},
        headers=csrf(p2),
    ).status_code == 429

    # Edge poll atomic: worker 1 nhận được job, worker 2 không nhận trùng
    c_edge = TestClient(env["app"], base_url="http://127.0.0.1")
    edge_headers = {"Authorization": f"Bearer {edge_key}"}
    assert c_edge.get("/api/edge/highlight-jobs").status_code == 401
    polled1 = c_edge.get("/api/edge/highlight-jobs", headers=edge_headers).json()
    polled2 = c_edge.get("/api/edge/highlight-jobs", headers=edge_headers).json()
    assert polled1["job"]["id"] == clip_id
    assert polled2["job"] is None

    # Chặn upload file không phải MP4 (thiếu ftyp)
    bad_up = c_edge.post(
        f"/api/edge/highlight-jobs/{clip_id}/upload",
        content=b"not-an-mp4-payload-at-all",
        headers={**edge_headers, "Content-Type": "video/mp4"},
    )
    assert bad_up.status_code == 400

    # Chặn upload vượt 1 MB
    too_big = c_edge.post(
        f"/api/edge/highlight-jobs/{clip_id}/upload",
        content=fake_mp4(b"x" * (1024 * 1024 + 100)),
        headers={**edge_headers, "Content-Type": "video/mp4"},
    )
    assert too_big.status_code == 413

    # Upload MP4 hợp lệ
    ok_up = c_edge.post(
        f"/api/edge/highlight-jobs/{clip_id}/upload?duration_seconds=21.5",
        content=fake_mp4(b"valid-mp4-body"),
        headers={**edge_headers, "Content-Type": "video/mp4"},
    )
    assert ok_up.status_code == 200 and ok_up.json()["status"] == "READY"

    # P2 (đồng đội/đối thủ trong trận) xem được video với Range 206; outsider bị chặn 403
    vid_p2 = c_p2.get(f"/api/venues/{vid}/highlights/{clip_id}/video", headers={"Range": "bytes=0-15"})
    assert vid_p2.status_code == 206 and vid_p2.content[4:8] == b"ftyp"
    assert c_out.get(f"/api/venues/{vid}/highlights/{clip_id}/video").status_code == 403

    # Tạo link chia sẻ công khai
    shared = c_p1.post(
        f"/api/venues/{vid}/highlights/{clip_id}/share",
        json={"enabled": True},
        headers=csrf(p1),
    ).json()
    token = shared["share_token"]
    pub_client = TestClient(env["app"], base_url="http://127.0.0.1")
    assert pub_client.get(f"/api/public/highlights/{token}").status_code == 200
    assert pub_client.get(f"/api/public/highlights/{token}/video").status_code == 200

    # Hết hạn sau 7 ngày -> đăng nhập lại phiên mới và kiểm tra tự xoá tệp & trả 404
    clock.advance(days=7, seconds=1)
    p1 = c_p1.post(
        "/api/auth/login",
        json={"login": "0901111111", "password": env["cust_pw"], "venue_slug": "clb-hl"},
    ).json()
    owner = c_owner.post(
        "/api/auth/login",
        json={"login": "owner_hl", "password": env["owner_pw"]},
    ).json()
    assert c_p1.get(f"/api/venues/{vid}/highlights/{clip_id}/video").status_code == 404
    assert pub_client.get(f"/api/public/highlights/{token}").status_code == 404

    # Thu hồi key -> Edge gọi bị 401; cô lập quán -> 404
    c_owner.patch(
        f"/api/venues/{vid}/edge-agents/{agent_id}",
        json={"status": "REVOKED"},
        headers=csrf(owner),
    )
    assert c_edge.get("/api/edge/highlight-jobs", headers=edge_headers).status_code == 401
    assert c_p1.get(f"/api/venues/{vid + 99}/my/highlights").status_code == 404
