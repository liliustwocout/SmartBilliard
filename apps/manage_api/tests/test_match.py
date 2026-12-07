"""Kiểm thử QR Matching & xếp hạng Elo (Đợt 1)."""
import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.rating import (
    INITIAL_ELO,
    calculate_elo_update,
    discipline_for_game,
    elo_tier,
    k_factor,
    win_rate_pct,
)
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


def test_guest_isolated_race_join_daily_cap_and_tenant_isolation(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock, guest_slug="clb-co-thu")
    vid = env["vid"]
    t1, t2 = env["tables"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    c_guest = TestClient(env["app"], base_url="http://127.0.0.1")
    guest = c_guest.post("/api/auth/guest", json={"nickname": "Khách Thử"}).json()

    # Trận của khách chơi thử là mô phỏng: người thật không thấy, không vào được, và bàn thật không bị chiếm.
    trial = c_guest.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
        headers=csrf(c_guest, guest),
    ).json()
    assert c_p1.post(f"/api/venues/{vid}/matches/{trial['id']}/join", headers=csrf(c_p1, p1)).status_code == 404
    real = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
        headers=csrf(c_p1, p1),
    )
    assert real.status_code == 201
    assert c_guest.post(f"/api/venues/{vid}/matches/{real.json()['id']}/cancel", headers=csrf(c_guest, guest)).status_code == 404
    c_p1.post(f"/api/venues/{vid}/matches/{real.json()['id']}/cancel", headers=csrf(c_p1, p1))

    # Giới hạn tối đa 3 trận ranked tính Elo/ngày giữa cùng 1 cặp
    for idx in range(4):
        m = c_p1.post(
            f"/api/venues/{vid}/matches",
            json={"table_id": t2["id"], "game_type": "carom", "mode": "ranked", "race_to": 3},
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


def test_match_game_type_restricted_by_table_type(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t_pool, t_carom = env["tables"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]

    t_snooker = c_owner.post(
        f"/api/venues/{vid}/tables",
        json={"name": "Bàn 03", "table_type": "snooker", "hourly_rate": 80000},
        headers=csrf(c_owner, owner),
    ).json()
    t_other = c_owner.post(
        f"/api/venues/{vid}/tables",
        json={"name": "Bàn 04", "table_type": "other", "hourly_rate": 50000},
        headers=csrf(c_owner, owner),
    ).json()

    expected_allowed = {
        t_pool["id"]: ["pool_8", "pool_9", "pool_10"],
        t_carom["id"]: ["carom"],
        t_snooker["id"]: ["snooker"],
        t_other["id"]: ["pool_8", "pool_9", "pool_10", "carom", "snooker"],
    }
    for tbl in (t_pool, t_carom, t_snooker, t_other):
        qr = c_owner.get(f"/api/venues/{vid}/tables/{tbl['id']}/qr").json()
        by_code = c_p1.get(f"/api/venues/{vid}/tables/by-code/{qr['code']}").json()
        assert by_code["table"]["allowed_game_types"] == expected_allowed[tbl["id"]]

    def assert_rejected(table_id: int, game_type: str):
        res = c_p1.post(
            f"/api/venues/{vid}/matches",
            json={"table_id": table_id, "game_type": game_type, "mode": "ranked", "race_to": 5},
            headers=csrf(c_p1, p1),
        )
        assert res.status_code == 400

    def assert_created_and_cancel(table_id: int, game_type: str):
        res = c_p1.post(
            f"/api/venues/{vid}/matches",
            json={"table_id": table_id, "game_type": game_type, "mode": "ranked", "race_to": 5},
            headers=csrf(c_p1, p1),
        )
        assert res.status_code == 201
        match_id = res.json()["id"]
        assert res.json()["game_type"] == game_type
        assert c_p1.post(f"/api/venues/{vid}/matches/{match_id}/cancel", headers=csrf(c_p1, p1)).status_code == 200

    # Pool: chỉ cho pool_8, pool_9, pool_10
    for bad in ("carom", "snooker"):
        assert_rejected(t_pool["id"], bad)
    for ok in ("pool_8", "pool_9", "pool_10"):
        assert_created_and_cancel(t_pool["id"], ok)

    # Carom: chỉ cho carom
    for bad in ("pool_8", "pool_9", "pool_10", "snooker"):
        assert_rejected(t_carom["id"], bad)
    assert_created_and_cancel(t_carom["id"], "carom")

    # Snooker: chỉ cho snooker
    for bad in ("pool_8", "carom"):
        assert_rejected(t_snooker["id"], bad)
    assert_created_and_cancel(t_snooker["id"], "snooker")

    # Other: cho tất cả
    for ok in ("pool_8", "carom", "snooker"):
        assert_created_and_cancel(t_other["id"], ok)


def test_elo_tiers_discipline_and_win_rate():
    assert discipline_for_game("pool_8") == "pool"
    assert discipline_for_game("pool_9") == "pool"
    assert discipline_for_game("pool_10") == "pool"
    assert discipline_for_game("carom") == "carom"
    assert discipline_for_game("snooker") == "snooker"

    t_low = elo_tier(900)
    assert t_low["code"] == "beginner" and t_low["name"] == "Tân thủ" and t_low["next_elo"] == 950
    t_mid = elo_tier(1000)
    assert t_mid["code"] == "amateur" and t_mid["name"] == "Phong trào" and t_mid["next_elo"] == 1050
    t_top = elo_tier(1600)
    assert t_top["code"] == "grandmaster" and t_top["next_elo"] is None

    assert win_rate_pct(0, 0) == 0
    assert win_rate_pct(2, 3) == 67


def test_venue_match_settings_and_qr_guest_flow(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t1 = env["tables"][0]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]

    qr = c_owner.get(f"/api/venues/{vid}/tables/{t1['id']}/qr").json()
    pub_client = TestClient(env["app"], base_url="http://127.0.0.1")

    # Mặc định: allow_friendly=True, allow_guest_qr=False -> public guest_enabled=False
    cfg0 = c_owner.get(f"/api/venues/{vid}/match-settings").json()
    assert cfg0["allow_friendly"] is True and cfg0["allow_guest_qr"] is False
    pub0 = pub_client.get(f"/api/public/tables/{qr['code']}").json()
    assert pub0["allow_friendly"] is True and pub0["guest_enabled"] is False

    # Không thể bật allow_guest_qr khi tắt allow_friendly
    bad_cfg = c_owner.put(
        f"/api/venues/{vid}/match-settings",
        json={"allow_friendly": False, "allow_guest_qr": True},
        headers=csrf(c_owner, owner),
    )
    assert bad_cfg.status_code == 400

    # Bật allow_guest_qr -> public guest_enabled=True & khách vào chơi nhanh theo venue_slug
    cfg1 = c_owner.put(
        f"/api/venues/{vid}/match-settings",
        json={"allow_friendly": True, "allow_guest_qr": True},
        headers=csrf(c_owner, owner),
    ).json()
    assert cfg1["allow_guest_qr"] is True and cfg1["effective_guest_qr"] is True
    assert pub_client.get(f"/api/public/tables/{qr['code']}").json()["guest_enabled"] is True

    c_qr_guest = TestClient(env["app"], base_url="http://127.0.0.1")
    g_res = c_qr_guest.post("/api/auth/guest", json={"nickname": "Vãng Lai", "venue_slug": "clb-co-thu"})
    assert g_res.status_code == 201
    qr_guest = g_res.json()
    assert qr_guest["is_guest"] is True

    # Khách QR-only không được check-in hoặc nhận hint check-in của quán
    assert c_qr_guest.post(f"/api/venues/{vid}/my/checkin", json={}, headers=csrf(c_qr_guest, qr_guest)).status_code == 403
    assert c_qr_guest.get(f"/api/venues/{vid}/my/game").json()["checkin_mode"] == "off"
    hint_kinds = [h["kind"] for h in c_qr_guest.get("/api/hints").json()["hints"]]
    assert "checkin_today" not in hint_kinds

    # Khách QR-only không tạo được ranked, nhưng lập & chơi xong trận friendly bình thường
    assert c_qr_guest.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 3},
        headers=csrf(c_qr_guest, qr_guest),
    ).status_code == 400
    m = c_qr_guest.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "friendly", "race_to": 3},
        headers=csrf(c_qr_guest, qr_guest),
    ).json()
    c_p1.post(f"/api/venues/{vid}/matches/{m['id']}/join", headers=csrf(c_p1, p1))
    c_qr_guest.post(f"/api/venues/{vid}/matches/{m['id']}/submit", json={"score1": 3, "score2": 1}, headers=csrf(c_qr_guest, qr_guest))
    done = c_p1.post(f"/api/venues/{vid}/matches/{m['id']}/confirm", headers=csrf(c_p1, p1)).json()
    assert done["status"] == "COMPLETED" and done["rating_status"] == "friendly"

    # Tắt allow_guest_qr -> phiên của khách QR-only bị thu hồi ngay
    c_owner.put(
        f"/api/venues/{vid}/match-settings",
        json={"allow_friendly": True, "allow_guest_qr": False},
        headers=csrf(c_owner, owner),
    )
    assert c_qr_guest.get("/api/auth/me").status_code == 401
    assert pub_client.get(f"/api/public/tables/{qr['code']}").json()["guest_enabled"] is False

    # Tắt allow_friendly -> khách thường cũng không tạo được trận friendly
    c_owner.put(
        f"/api/venues/{vid}/match-settings",
        json={"allow_friendly": False, "allow_guest_qr": False},
        headers=csrf(c_owner, owner),
    )
    assert c_p1.get(f"/api/venues/{vid}/tables/by-code/{qr['code']}").json()["allow_friendly"] is False
    assert c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t1["id"], "game_type": "pool_8", "mode": "friendly", "race_to": 3},
        headers=csrf(c_p1, p1),
    ).status_code == 400


def test_leaderboard_tie_rank_consistency_disciplines_search_pagination_and_rating_status(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t_pool, t_carom = env["tables"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    c_p3 = TestClient(env["app"], base_url="http://127.0.0.1")
    p3 = c_p3.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ Dũng", "phone": "0903333333", "password": env["cust_pw"]},
    ).json()
    c_p4 = TestClient(env["app"], base_url="http://127.0.0.1")
    p4 = c_p4.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ Giang", "phone": "0904444444", "password": env["cust_pw"]},
    ).json()

    def play_ranked(table_id: int, game_type: str, ca, a, cb, b, s1: int, s2: int):
        m = ca.post(
            f"/api/venues/{vid}/matches",
            json={"table_id": table_id, "game_type": game_type, "mode": "ranked", "race_to": 5},
            headers=csrf(ca, a),
        ).json()
        cb.post(f"/api/venues/{vid}/matches/{m['id']}/join", headers=csrf(cb, b))
        ca.post(f"/api/venues/{vid}/matches/{m['id']}/submit", json={"score1": s1, "score2": s2}, headers=csrf(ca, a))
        return cb.post(f"/api/venues/{vid}/matches/{m['id']}/confirm", headers=csrf(cb, b)).json()

    # P1 thắng P2 (pool_8) và P3 thắng P4 (pool_8) -> P1 & P3 cùng Elo=1016, wins=1; P2 & P4 cùng Elo=984, wins=0
    m_a = play_ranked(t_pool["id"], "pool_8", c_p1, p1, c_p2, p2, 5, 2)
    assert m_a["rating_status"] == "applied"
    assert m_a["discipline"] == "pool"
    assert m_a["player1"]["tier"]["code"] == "amateur"
    play_ranked(t_pool["id"], "pool_8", c_p3, p3, c_p4, p4, 5, 1)

    # P1 đánh thêm carom thua P2 -> P1 có 2 môn khác nhau (pool=1016, carom=984), P3 vẫn 1016 ở pool
    play_ranked(t_carom["id"], "carom", c_p1, p1, c_p2, p2, 2, 5)

    # Trận bằng Elo & bằng thắng giữa P2 vs P1 trên tổng hợp (all): xác nhận me.rank == item.rank cho cả 4 người
    for c_player, player in ((c_p1, p1), (c_p2, p2), (c_p3, p3), (c_p4, p4)):
        lb = c_player.get(f"/api/venues/{vid}/leaderboard").json()
        by_id = {row["customer_id"]: row for row in lb["items"]}
        assert lb["me"]["rank"] == by_id[player["id"]]["rank"]

    # BXH tách theo bộ môn: ở pool, P1 & P3 cùng 1016; ở carom, P2 dẫn đầu (1016) và chỉ có P1, P2
    lb_pool = c_p1.get(f"/api/venues/{vid}/leaderboard?discipline=pool").json()
    assert len(lb_pool["items"]) == 4
    lb_carom = c_p1.get(f"/api/venues/{vid}/leaderboard?discipline=carom").json()
    assert [row["customer_id"] for row in lb_carom["items"]] == [p2["id"], p1["id"]]
    assert lb_carom["items"][0]["elo"] == 1016 and lb_carom["items"][0]["win_rate"] == 100

    # Tìm kiếm không dấu vẫn giữ nguyên #rank thật toàn quán
    search_res = c_p1.get(f"/api/venues/{vid}/leaderboard?q=dung").json()
    assert len(search_res["items"]) == 1
    assert search_res["items"][0]["customer_id"] == p3["id"]
    assert search_res["items"][0]["rank"] == 1

    # Phân trang limit/offset
    page1 = c_p1.get(f"/api/venues/{vid}/leaderboard?limit=2&offset=0").json()
    page2 = c_p1.get(f"/api/venues/{vid}/leaderboard?limit=2&offset=2").json()
    assert page1["total"] == 4 and page1["has_more"] is True and len(page1["items"]) == 2
    assert page2["has_more"] is False and len(page2["items"]) == 2
    assert [r["rank"] for r in page1["items"] + page2["items"]] == [1, 2, 3, 4]

    # /my/matches trả về rank, win_rate, tier và by_discipline
    my_m = c_p1.get(f"/api/venues/{vid}/my/matches").json()
    assert my_m["rating"]["rank"] is not None
    assert set(my_m["rating"]["by_discipline"].keys()) == {"pool", "carom"}

    # Trận thứ 4 trong ngày giữa P1 và P2 -> rating_status == daily_pair_cap
    play_ranked(t_pool["id"], "pool_8", c_p1, p1, c_p2, p2, 5, 3)
    m4 = play_ranked(t_pool["id"], "pool_8", c_p1, p1, c_p2, p2, 5, 4)
    assert m4["rating_status"] == "daily_pair_cap"
    assert m4["player1"]["elo_delta"] is None


def test_owner_correct_and_void_completed_match_rebuilds_elo(tmp_path):
    clock = FakeClock()
    env = setup_venue_and_players(tmp_path, clock)
    vid = env["vid"]
    t_pool, _ = env["tables"]
    c_owner, owner = env["owner"]
    c_p1, p1 = env["p1"]
    c_p2, p2 = env["p2"]

    c_p3 = TestClient(env["app"], base_url="http://127.0.0.1")
    p3 = c_p3.post(
        "/api/auth/register",
        json={"venue_slug": "clb-co-thu", "display_name": "Cơ thủ Hải", "phone": "0905555555", "password": env["cust_pw"]},
    ).json()

    staff_res = c_owner.post(
        f"/api/venues/{vid}/staff",
        json={"login": "nv_test", "display_name": "Nhân viên", "role": "staff"},
        headers=csrf(c_owner, owner),
    ).json()
    c_staff = TestClient(env["app"], base_url="http://127.0.0.1")
    st_login = c_staff.post("/api/auth/login", json={"login": "nv_test", "password": staff_res["temp_password"]}).json()
    staff_pw = secrets.token_urlsafe(12)
    c_staff.post(
        "/api/auth/change-password",
        json={"current_password": staff_res["temp_password"], "new_password": staff_pw},
        headers=csrf(c_staff, st_login),
    )
    st_login = c_staff.post("/api/auth/login", json={"login": "nv_test", "password": staff_pw}).json()

    # Trận 1: P1 thắng P2; Trận 2: P1 thắng P3
    m1 = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t_pool["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5},
        headers=csrf(c_p1, p1),
    ).json()
    c_p2.post(f"/api/venues/{vid}/matches/{m1['id']}/join", headers=csrf(c_p2, p2))
    c_p1.post(f"/api/venues/{vid}/matches/{m1['id']}/submit", json={"score1": 5, "score2": 2}, headers=csrf(c_p1, p1))
    c_p2.post(f"/api/venues/{vid}/matches/{m1['id']}/confirm", headers=csrf(c_p2, p2))

    clock.advance(minutes=10)
    m2 = c_p1.post(
        f"/api/venues/{vid}/matches",
        json={"table_id": t_pool["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5},
        headers=csrf(c_p1, p1),
    ).json()
    c_p3.post(f"/api/venues/{vid}/matches/{m2['id']}/join", headers=csrf(c_p3, p3))
    c_p1.post(f"/api/venues/{vid}/matches/{m2['id']}/submit", json={"score1": 5, "score2": 3}, headers=csrf(c_p1, p1))
    c_p3.post(f"/api/venues/{vid}/matches/{m2['id']}/confirm", headers=csrf(c_p3, p3))

    # Staff không có quyền điều chỉnh trận đã kết thúc (403)
    assert c_staff.post(
        f"/api/venues/{vid}/matches/{m1['id']}/correct",
        json={"action": "update_score", "score1": 2, "score2": 5, "reason": "Nhầm tỷ số"},
        headers=csrf(c_staff, st_login),
    ).status_code == 403

    # Chủ quán sửa tỷ số Trận 1 thành P2 thắng P1 (2-5) -> tính lại toàn bộ Elo theo thứ tự thời gian
    corrected = c_owner.post(
        f"/api/venues/{vid}/matches/{m1['id']}/correct",
        json={"action": "update_score", "score1": 2, "score2": 5, "reason": "Khách báo lại tỷ số đúng"},
        headers=csrf(c_owner, owner),
    )
    assert corrected.status_code == 200
    assert corrected.json()["winner_id"] == p2["id"]

    # Elo kỳ vọng sau rebuild: Trận 1 (1000 vs 1000 -> P1=984, P2=1016); Trận 2 (984 vs 1000 -> P1 thắng)
    e1_after_1, _, e2_after_1, _ = calculate_elo_update(1000, 0, 1000, 0, "b")
    e1_after_2, _, e3_after_2, _ = calculate_elo_update(e1_after_1, 1, 1000, 0, "a")
    lb = c_p1.get(f"/api/venues/{vid}/leaderboard?discipline=pool").json()
    elos = {row["customer_id"]: row["elo"] for row in lb["items"]}
    assert elos[p2["id"]] == e2_after_1
    assert elos[p1["id"]] == e1_after_2
    assert elos[p3["id"]] == e3_after_2

    # Chủ quán huỷ cả 2 trận -> hoàn tác toàn bộ Elo, bảng xếp hạng trống
    c_owner.post(
        f"/api/venues/{vid}/matches/{m1['id']}/correct",
        json={"action": "cancel", "reason": "Trận test nhầm bàn"},
        headers=csrf(c_owner, owner),
    )
    c_owner.post(
        f"/api/venues/{vid}/matches/{m2['id']}/correct",
        json={"action": "cancel", "reason": "Trận test nhầm bàn"},
        headers=csrf(c_owner, owner),
    )
    lb_empty = c_p1.get(f"/api/venues/{vid}/leaderboard").json()
    assert lb_empty["items"] == []
    assert lb_empty["me"]["rank"] is None
    assert lb_empty["me"]["elo"] == INITIAL_ELO
