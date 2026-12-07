"""Kiểm thử QR Matching & xếp hạng Elo (Đợt 1)."""
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.rating import INITIAL_ELO, calculate_elo_update, k_factor
from scripts.manage_create_admin import create_admin


class FakeClock:
    def __init__(self, initial: datetime | None = None):
        self.now = initial or datetime(2026, 12, 7, 10, 0, tzinfo=timezone.utc)

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs) -> None:
        self.now += timedelta(**kwargs)


def make_client(tmp_path, clock: FakeClock, *, guest_slug: str | None = None):
    db_url = f"sqlite:///{(tmp_path / 'm.db').as_posix()}"
    admin_pw = secrets.token_urlsafe(12)
    create_admin(db_url, "admin@match.test", "Admin", admin_pw)
    app = create_app(
        ManageSettings(database_url=db_url, guest_venue_slug=guest_slug),
        clock=clock,
    )
    return app, admin_pw


def csrf(client: TestClient, body: dict) -> dict:
    return {"X-CSRF-Token": body["csrf_token"]}


def setup_venue_and_players(tmp_path, clock: FakeClock, *, guest_slug: str | None = None):
    app, admin_pw = make_client(tmp_path, clock, guest_slug=guest_slug)
    owner_pw = secrets.token_urlsafe(12)
    cust_pw = secrets.token_urlsafe(12)

    c_admin = TestClient(app, base_url="http://127.0.0.1")
    c_p1 = TestClient(app, base_url="http://127.0.0.1")
    c_p2 = TestClient(app, base_url="http://127.0.0.1")

    admin = c_admin.post("/api/auth/login", json={"login": "admin@match.test", "password": admin_pw}).json()
    created = c_admin.post(
        "/api/admin/venues",
        json={"name": "CLB Cơ Thủ", "slug": "clb-co-thu", "owner": {"login": "owner_clb", "display_name": "Chủ CLB"}},
        headers=csrf(c_admin, admin),
    ).json()
    vid = created["venue"]["id"]
    temp_pw = created["owner_temp_password"]

    c_owner = TestClient(app, base_url="http://127.0.0.1")
    owner = c_owner.post("/api/auth/login", json={"login": "owner_clb", "password": temp_pw}).json()
    c_owner.post(
        "/api/auth/change-password",
        json={"current_password": temp_pw, "new_password": owner_pw},
        headers=csrf(c_owner, owner),
    )
    owner = c_owner.post("/api/auth/login", json={"login": "owner_clb", "password": owner_pw}).json()

    t1 = c_owner.post(
        f"/api/venues/{vid}/tables",
        json={"name": "Bàn 01", "table_type": "pool", "hourly_rate": 60000},
        headers=csrf(c_owner, owner),
    ).json()
    t2 = c_owner.post(
        f"/api/venues/{vid}/tables",
        json={"name": "Bàn 02", "table_type": "carom", "hourly_rate": 70000},
        headers=csrf(c_owner, owner),
    ).json()

    p1 = c_p1.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ An", "phone": "0901111111", "password": cust_pw},
    ).json()
    p2 = c_p2.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ Bình", "phone": "0902222222", "password": cust_pw},
    ).json()

    return {
        "app": app,
        "vid": vid,
        "tables": (t1, t2),
        "owner": (c_owner, owner),
        "p1": (c_p1, p1),
        "p2": (c_p2, p2),
        "cust_pw": cust_pw,
    }


def test_pure_elo_calculation():
    assert k_factor(0) == 32
    assert k_factor(15) == 24
    assert k_factor(30) == 16
    new_a, d_a, new_b, d_b = calculate_elo_update(1000, 0, 1000, 0, "a")
    assert d_a == 16 and d_b == -16
    assert new_a == 1016 and new_b == 984

    # Sàn tối thiểu 100
    floor_a, _, floor_b, _ = calculate_elo_update(1600, 40, 100, 40, "a")
    assert floor_a >= 1600
    assert floor_b == 100


def test_qr_matching_full_flow_direct_final_score_and_idempotent_confirm(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t1 = env["tables"][0]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    # Chủ quán lấy mã QR bàn
    qr = c_owner.get(f"/api/venues/{vid}/tables/{t1['id']}/qr").json()
    assert qr["table_id"] == t1["id"]
    assert len(qr["code"]) >= 8

    # Public endpoint cho người chưa đăng nhập quét QR
    pub = TestClient(env["app"], base_url="http://127.0.0.1").get(f"/api/public/tables/{qr['code']}").json()
    assert pub["venue_slug"] == "clb-co-thu"
    assert pub["table_id"] == t1["id"]

    # P1 tra cứu bàn theo mã QR và tạo trận ranked
    by_code = c_p1.get(f"/api/venues/{vid}/tables/by-code/{qr['code']}").json()
    assert by_code["active_match"] is None
    match = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5, "open_challenge": True},
        headers=csrf(c_p1, p1),
    ).json()
    assert match["status"] == "WAITING"

    # Không thể mở trận thứ 2 trên cùng bàn (409)
    dup_table = c_p2.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_9", "mode": "ranked", "race_to": 5},
        headers=csrf(c_p2, p2),
    )
    assert dup_table.status_code == 409

    # Không thể tự đấu với chính mình
    self_join = c_p1.post(f"/api/venues/{vid}/matches/{match['id']}/join", headers=csrf(c_p1, p1))
    assert self_join.status_code == 400

    # P2 vào trận bằng QR hoặc join_code
    joined = c_p2.post(f"/api/venues/{vid}/matches/{match['id']}/join", headers=csrf(c_p2, p2)).json()
    assert joined["status"] == "IN_PROGRESS"
    assert joined["player2"]["id"] == p2["id"]

    # Nhập thẳng tỷ số cuối cùng mà không cần bấm +1 từng ván (chặn tỷ số hoà)
    tie = c_p1.post(
        f"/api/venues/{vid}/matches/{match['id']}/submit",
        json={"score1": 3, "score2": 3},
        headers=csrf(c_p1, p1),
    )
    assert tie.status_code == 400

    submitted = c_p1.post(
        f"/api/venues/{vid}/matches/{match['id']}/submit",
        json={"score1": 5, "score2": 2},
        headers=csrf(c_p1, p1),
    ).json()
    assert submitted["status"] == "PENDING_CONFIRM"
    assert submitted["confirm_remaining_seconds"] == 300

    # Người gửi không thể tự xác nhận
    self_confirm = c_p1.post(f"/api/venues/{vid}/matches/{match['id']}/confirm", headers=csrf(c_p1, p1))
    assert self_confirm.status_code == 403

    # P2 xác nhận -> COMPLETED + cập nhật Elo; xác nhận lặp lại là idempotent
    confirmed = c_p2.post(f"/api/venues/{vid}/matches/{match['id']}/confirm", headers=csrf(c_p2, p2)).json()
    assert confirmed["status"] == "COMPLETED"
    assert confirmed["duplicate"] is False
    assert confirmed["player1"]["elo"] == INITIAL_ELO + 16
    assert confirmed["player2"]["elo"] == INITIAL_ELO - 16

    replay = c_p2.post(f"/api/venues/{vid}/matches/{match['id']}/confirm", headers=csrf(c_p2, p2)).json()
    assert replay["duplicate"] is True
    assert replay["player1"]["elo"] == INITIAL_ELO + 16

    # Bảng xếp hạng phản ánh đúng thứ tự
    lb = c_p1.get(f"/api/venues/{vid}/leaderboard").json()
    assert [row["customer_id"] for row in lb["items"]] == [p1["id"], p2["id"]]
    assert lb["me"]["rank"] == 1 and lb["me"]["elo"] == 1016


def test_auto_confirm_after_5_minutes_and_dispute_flow(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t1, t2 = env["tables"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    # Trận 1: P1 gửi tỷ số cuối cùng, P2 không phản hồi trong 5 phút -> tự chốt + cộng Elo
    m1 = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5},
        headers=csrf(c_p1, p1),
    ).json()
    c_p2.post(
        f"/api/venues/{vid}/matches/join-by-code",
        json={"join_code": m1["join_code"]},
        headers=csrf(c_p2, p2),
    )
    c_p1.post(
        f"/api/venues/{vid}/matches/{m1['id']}/submit",
        json={"score1": 5, "score2": 4},
        headers=csrf(c_p1, p1),
    )

    clock.advance(minutes=4, seconds=59)
    still_pending = c_p1.get(f"/api/venues/{vid}/matches/{m1['id']}").json()
    assert still_pending["status"] == "PENDING_CONFIRM"
    assert still_pending["confirm_remaining_seconds"] == 1

    clock.advance(seconds=2)
    auto_done = c_p1.get(f"/api/venues/{vid}/matches/{m1['id']}").json()
    assert auto_done["status"] == "COMPLETED"
    assert auto_done["confirm_method"] == "auto_timeout"
    assert auto_done["player1"]["elo"] == 1016

    # Trận 2: P2 báo sai tỷ số -> DISPUTED không tự chốt sau 5 phút, quầy phân xử
    m2 = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t2["id"], "game_type": "carom", "mode": "ranked", "race_to": 15},
        headers=csrf(c_p1, p1),
    ).json()
    c_p2.post(f"/api/venues/{vid}/matches/{m2['id']}/join", headers=csrf(c_p2, p2))
    c_p1.post(
        f"/api/venues/{vid}/matches/{m2['id']}/submit",
        json={"score1": 15, "score2": 10},
        headers=csrf(c_p1, p1),
    )
    disputed = c_p2.post(
        f"/api/venues/{vid}/matches/{m2['id']}/dispute",
        json={"reason": "Tỷ số đúng là 14-15"},
        headers=csrf(c_p2, p2),
    ).json()
    assert disputed["status"] == "DISPUTED"

    clock.advance(minutes=10)
    still_disputed = c_p2.get(f"/api/venues/{vid}/matches/{m2['id']}").json()
    assert still_disputed["status"] == "DISPUTED"

    resolved = c_owner.post(
        f"/api/venues/{vid}/matches/{m2['id']}/resolve",
        json={"action": "complete", "score1": 14, "score2": 15, "reason": "Quầy kiểm tra"},
        headers=csrf(c_owner, owner),
    ).json()
    assert resolved["status"] == "COMPLETED"
    assert resolved["confirm_method"] == "staff"
    assert resolved["winner_id"] == p2["id"]


def test_guest_friendly_only_race_join_daily_cap_and_tenant_isolation(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock, guest_slug="clb-co-thu")
    vid = env["vid"]
    t1, t2 = env["tables"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    c_guest = TestClient(env["app"], base_url="http://127.0.0.1")
    guest = c_guest.post("/api/auth/guest", json={"nickname": "Khách Thử"}).json()

    # Guest không tạo được trận ranked, nhưng tạo được friendly
    assert c_guest.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
        headers=csrf(c_guest, guest),
    ).status_code == 400

    friendly = c_guest.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "friendly", "race_to": 3},
        headers=csrf(c_guest, guest),
    ).json()
    assert friendly["mode"] == "friendly"

    # P1 vào đánh friendly với guest -> chốt không cộng Elo
    c_p1.post(f"/api/venues/{vid}/matches/{friendly['id']}/join", headers=csrf(c_p1, p1))
    c_guest.post(
        f"/api/venues/{vid}/matches/{friendly['id']}/submit",
        json={"score1": 3, "score2": 1},
        headers=csrf(c_guest, guest),
    )
    done_f = c_p1.post(f"/api/venues/{vid}/matches/{friendly['id']}/confirm", headers=csrf(c_p1, p1)).json()
    assert done_f["status"] == "COMPLETED"
    assert done_f["player1"]["elo_delta"] is None
    assert done_f["player2"]["elo"] == INITIAL_ELO

    # Giới hạn tối đa 3 trận ranked tính Elo/ngày giữa cùng 1 cặp
    for idx in range(4):
        m = c_p1.post(
            f"/api/venues/{vid}/matches",
            json={"table_id": t2["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
            headers=csrf(c_p1, p1),
        ).json()
        c_p2.post(f"/api/venues/{vid}/matches/{m['id']}/join", headers=csrf(c_p2, p2))
        c_p1.post(
            f"/api/venues/{vid}/matches/{m['id']}/submit",
            json={"score1": 3, "score2": 0},
            headers=csrf(c_p1, p1),
        )
        res = c_p2.post(f"/api/venues/{vid}/matches/{m['id']}/confirm", headers=csrf(c_p2, p2)).json()
        if idx < 3:
            assert res["player1"]["elo_delta"] is not None
        else:
            assert res["player1"]["elo_delta"] is None

    # Xoay mã QR bàn làm mã cũ trả 404
    old_qr = c_owner.get(f"/api/venues/{vid}/tables/{t1['id']}/qr").json()
    new_qr = c_owner.post(f"/api/venues/{vid}/tables/{t1['id']}/qr/rotate", headers=csrf(c_owner, owner)).json()
    assert old_qr["code"] != new_qr["code"]
    assert TestClient(env["app"], base_url="http://127.0.0.1").get(f"/api/public/tables/{old_qr['code']}").status_code == 404
    assert TestClient(env["app"], base_url="http://127.0.0.1").get(f"/api/public/tables/{new_qr['code']}").status_code == 200

    # Cô lập theo quán (404 khi gọi nhầm venue_id)
    assert c_p1.get(f"/api/venues/{vid + 99}/leaderboard").status_code == 404
    # Race join: người thứ 3 vào trận đã đủ người nhận 409
    c_p3 = TestClient(env["app"], base_url="http://127.0.0.1")
    p3 = c_p3.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ Cường", "phone": "0903333333", "password": env["cust_pw"]},
    ).json()
    m_wait = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
        headers=csrf(c_p1, p1),
    ).json()
    assert c_p2.post(f"/api/venues/{vid}/matches/{m_wait['id']}/join", headers=csrf(c_p2, p2)).status_code == 200
    assert c_p3.post(f"/api/venues/{vid}/matches/{m_wait['id']}/join", headers=csrf(c_p3, p3)).status_code == 409
