"""Chơi thử đầy đủ: mọi tính năng phía khách chạy được bằng biệt danh, và không lẫn vào dữ liệu thật."""
from datetime import timedelta

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.models import (Booking, Checkin, Deposit, Match, MatchRatingLedger, PlayerRating, PlaySession,
                                    VenueHighlightClip, Voucher)
from apps.manage_api.tests.test_guest import SETTINGS, START, WHEEL, guest_env, join_guest  # noqa: F401

REAL_TABLES_UNTOUCHED = (Booking, Deposit, Match, MatchRatingLedger, PlayerRating, PlaySession, VenueHighlightClip)


def assert_no_real_rows(app):
    with Session(app.state.engine) as db:
        for model in REAL_TABLES_UNTOUCHED:
            assert db.scalar(select(func.count()).select_from(model)) == 0, model.__tablename__


def setup(guest_env, name="Khách Thử"):
    v = f"/api/venues/{guest_env['demo']}"
    guest, res = join_guest(guest_env["app"], name)
    assert res.status_code == 201, res.text
    return v, guest, res.json()


def ok(response, status=200):
    assert response.status_code == status, response.text
    return response.json()


def test_booking_lifecycle_is_simulated_and_hidden_from_the_shop(guest_env):
    app, owner, cust = guest_env["app"], guest_env["owner"], guest_env["cust"]
    v, guest, _ = setup(guest_env)
    table = ok(owner.post(f"{v}/tables", json={"name": "Bàn 1", "hourly_rate": 60000}), 201)

    day = START.date().isoformat()
    availability = ok(guest.get(f"{v}/availability?date={day}"))
    assert availability["closed_today"] is False and availability["tables"][0]["id"] == table["id"]
    assert availability["settings"]["payment_is_mock"] is True and availability["settings"]["deposit_amount"] > 0

    # 03:00 sáng giờ quán, ngoài giờ mở cửa và đã qua: bản chơi thử vẫn cho đặt.
    start = (START - timedelta(hours=7)).isoformat()
    booking = ok(guest.post(f"{v}/my/bookings", json={"table_id": table["id"], "start_at": start, "duration_minutes": 60}), 201)
    assert booking["status"] == "PENDING" and booking["deposit"]["is_mock"] is True
    paid = ok(guest.post(f"{v}/my/bookings/{booking['id']}/deposit/mock-pay"))
    assert paid["status"] == "CONFIRMED" and paid["deposit"]["status"] == "PAID"

    arrived = ok(guest.post(f"{v}/my/trial/bookings/{booking['id']}/check-in"))
    assert arrived["status"] == "CHECKED_IN" and arrived["session_id"] is None
    done = ok(guest.post(f"{v}/my/trial/bookings/{booking['id']}/checkout"))
    assert done["session_id"]
    again = ok(guest.post(f"{v}/my/trial/bookings/{booking['id']}/checkout"))
    assert again["session_id"] == done["session_id"]  # bấm lặp không tạo thêm lượt chơi

    history = ok(guest.get(f"{v}/my/sessions"))
    assert history["total"] == 1
    item = history["items"][0]
    assert item["billable_minutes"] == 60 and item["total"] == 60000 and item["deposit_applied"] == 50000

    assert ok(owner.get(f"{v}/bookings?scope=all")) == []
    assert ok(cust.get(f"{v}/availability?date={day}"))["tables"][0]["busy"] == []
    assert_no_real_rows(app)


def test_booking_cancel_and_free_play_without_any_table(guest_env):
    v, guest, _ = setup(guest_env)
    availability = ok(guest.get(f"{v}/availability?date={START.date().isoformat()}"))
    table = availability["tables"][0]
    assert table["id"] < 0 and "thử" in table["name"]
    booking = ok(guest.post(f"{v}/my/bookings", json={"table_id": table["id"], "start_at": START.isoformat(), "duration_minutes": 30}), 201)
    cancelled = ok(guest.post(f"{v}/my/bookings/{booking['id']}/cancel"))
    assert cancelled["status"] == "CANCELLED"
    ok(guest.post(f"{v}/my/trial/sessions"), 201)
    assert ok(guest.get(f"{v}/my/sessions"))["total"] == 1


def test_trial_checkout_uses_the_guest_voucher(guest_env):
    app, owner = guest_env["app"], guest_env["owner"]
    v, guest, _ = setup(guest_env)
    ok(owner.post(f"{v}/tables", json={"name": "Bàn 1", "hourly_rate": 60000}), 201)
    wheel = [{"name": "Giảm 10k", "kind": "discount_vnd", "value": 10000, "weight_bp": 10000},
             {"name": "Chúc may mắn", "kind": "nothing", "weight_bp": 0}]
    ok(owner.put(f"{v}/wheel", json={"prizes": wheel}))
    ticket = ok(guest.post(f"{v}/my/checkin", json={}))["ticket_id"]
    ok(guest.post(f"{v}/my/spins/{ticket}/spin"))

    ok(guest.post(f"{v}/my/trial/sessions"), 201)
    assert ok(guest.get(f"{v}/my/sessions"))["items"][0]["total"] == 50000
    with Session(app.state.engine) as db:
        assert db.scalar(select(Voucher.status)) == "USED"


def test_ranked_match_with_simulated_opponent(guest_env):
    app, cust = guest_env["app"], guest_env["cust"]
    v, guest, me = setup(guest_env)

    # Không có QR thật: mã bất kỳ đều mở được một bàn thử.
    entry = ok(guest.get(f"{v}/tables/by-code/choi-thu"))
    assert entry["active_match"] is None
    challenge = ok(guest.get(f"{v}/matches/open"))["items"]
    assert len(challenge) == 1 and challenge[0]["player1"]["id"] != me["id"]

    match = ok(guest.post(f"{v}/matches", json={"table_id": entry["table"]["id"], "mode": "ranked"}), 201)
    assert match["status"] == "WAITING" and match["player1"]["elo"] == 1000
    mine = f"{v}/matches/{match['id']}"
    joined = ok(guest.post(f"{v}/my/trial/matches/{match['id']}/opponent-join"))
    assert joined["status"] == "IN_PROGRESS" and joined["player2"]["name"]
    assert ok(guest.patch(f"{mine}/score", json={"score1": 2, "score2": 1}))["score1"] == 2
    assert ok(guest.post(f"{mine}/submit", json={"score1": 5, "score2": 3}))["status"] == "PENDING_CONFIRM"
    assert guest.post(f"{mine}/confirm").status_code == 403  # người gửi không tự xác nhận, như bản thật
    done = ok(guest.post(f"{v}/my/trial/matches/{match['id']}/opponent-confirm"))
    assert done["status"] == "COMPLETED" and done["winner_id"] == me["id"] and done["player1"]["elo_delta"] > 0

    board = ok(guest.get(f"{v}/leaderboard"))
    assert board["sample"] is True and board["me"]["rank"] and board["me"]["elo"] > 1000
    assert me["display_name"] in [row["name"] for row in board["items"]]
    history = ok(guest.get(f"{v}/my/matches"))
    assert history["rating"]["wins"] == 1 and history["items"][0]["id"] == match["id"] and history["active_match"] is None

    real = ok(cust.get(f"{v}/leaderboard"))
    assert real["items"] == [] and "sample" not in real
    assert ok(guest_env["owner"].get(f"{v}/matches"))["items"] == []
    assert_no_real_rows(app)


def test_opponent_submits_dispute_and_staff_resolve(guest_env):
    v, guest, me = setup(guest_env)
    keo = ok(guest.get(f"{v}/matches/open"))["items"][0]
    match = ok(guest.post(f"{v}/matches/{keo['id']}/join"))
    assert match["status"] == "IN_PROGRESS" and match["player2"]["id"] == me["id"]
    sent = ok(guest.post(f"{v}/my/trial/matches/{match['id']}/opponent-submit"))
    assert sent["status"] == "PENDING_CONFIRM" and sent["submitted_by"] != me["id"]
    disputed = ok(guest.post(f"{v}/matches/{match['id']}/dispute", json={"reason": "Sai tỷ số"}))
    assert disputed["status"] == "DISPUTED"
    resolved = ok(guest.post(f"{v}/my/trial/matches/{match['id']}/staff-resolve"))
    assert resolved["status"] == "COMPLETED" and resolved["confirm_method"] == "staff"


def test_join_code_new_match_and_auto_confirm(guest_env):
    clock = guest_env["clock"]
    v, guest, _ = setup(guest_env)
    first = ok(guest.post(f"{v}/matches/join-by-code", json={"join_code": "BATKY1"}))
    assert first["status"] == "IN_PROGRESS"
    # Lập trận mới khi còn trận dở: bản thử tự huỷ trận cũ thay vì chặn.
    table_id = ok(guest.get(f"{v}/tables/by-code/choi-thu"))["table"]["id"]
    second = ok(guest.post(f"{v}/matches", json={"table_id": table_id, "mode": "friendly"}), 201)
    assert ok(guest.get(f"{v}/matches/{first['id']}"))["status"] == "CANCELLED"
    own = ok(guest.post(f"{v}/matches/join-by-code", json={"join_code": second["join_code"]}))
    assert own["id"] == second["id"] and own["status"] == "IN_PROGRESS"
    ok(guest.post(f"{v}/matches/{second['id']}/submit", json={"score1": 1, "score2": 0}))
    clock.advance(minutes=6)
    assert ok(guest.get(f"{v}/matches/{second['id']}"))["confirm_method"] == "auto_timeout"
    assert ok(guest.post(f"{v}/matches/{second['id']}/confirm"))["duplicate"] is True


def test_highlight_is_simulated_playable_and_shareable(guest_env):
    app, clock, cust = guest_env["app"], guest_env["clock"], guest_env["cust"]
    v, guest, _ = setup(guest_env)
    assert ok(guest.get(f"{v}/highlights/availability"))["enabled"] is True
    assert ok(cust.get(f"{v}/highlights/availability"))["enabled"] is False
    match = ok(guest.post(f"{v}/matches/join-by-code", json={"join_code": "BATKY1"}))
    clip = ok(guest.post(f"{v}/highlights/request", json={"table_id": match["table_id"], "match_id": match["id"]}), 202)
    assert clip["status"] == "QUEUED" and clip["video_url"] is None
    clock.advance(seconds=5)
    ready = ok(guest.get(f"{v}/matches/{match['id']}/highlights"))["items"][0]
    assert ready["status"] == "READY"
    assert ok(guest.get(f"{v}/my/highlights"))["items"][0]["id"] == clip["id"]
    video = guest.get(ready["video_url"])
    assert video.status_code == 200 and video.headers["content-type"] == "video/mp4" and video.content[4:8] == b"ftyp"

    shared = ok(guest.post(f"{v}/highlights/{clip['id']}/share", json={"enabled": True}))
    token = shared["share_token"]
    public = ok(guest.get(f"/api/public/highlights/{token}"))
    assert "chơi thử" in public["venue_name"]
    assert guest.get(public["video_url"]).status_code == 200
    ok(guest.delete(f"{v}/highlights/{clip['id']}"))
    assert guest.get(f"/api/public/highlights/{token}").status_code == 404
    assert_no_real_rows(app)


def test_two_guests_do_not_see_each_other(guest_env):
    v, first, _ = setup(guest_env, "Khách A")
    _, second, _ = setup(guest_env, "Khách B")
    match = ok(first.post(f"{v}/matches/join-by-code", json={"join_code": "BATKY1"}))
    assert second.get(f"{v}/matches/{match['id']}").status_code == 404
    assert ok(second.get(f"{v}/my/matches"))["items"] == []


def test_guest_can_simulate_more_days_but_real_customers_cannot(guest_env):
    app, owner, cust = guest_env["app"], guest_env["owner"], guest_env["cust"]
    ok(owner.put(f"/api/venues/{guest_env['demo']}/game-settings", json={**SETTINGS, "checkin_mode": "off"}))
    ok(owner.put(f"/api/venues/{guest_env['demo']}/wheel", json={"prizes": WHEEL}))
    v, guest, _ = setup(guest_env)

    assert ok(guest.post(f"{v}/my/checkin", json={}))["streak"] == 1  # quán tắt check-in vẫn qua
    assert ok(guest.post(f"{v}/my/checkin", json={}))["already_checked_in"] is True
    ok(guest.post(f"{v}/my/checkin", json={"extra_day": True}))
    third = ok(guest.post(f"{v}/my/checkin", json={"extra_day": True}))
    assert third["streak"] == 3 and third["streak_bonus"] == 20 and third["ticket_id"]
    game = ok(guest.get(f"{v}/my/game"))
    assert game["streak"] == 3 and len(game["tickets"]) == 3 and sum(d["checked"] for d in game["calendar"]) == 3

    ok(owner.put(f"{v}/game-settings", json={**SETTINGS, "checkin_mode": "code"}))
    assert cust.post(f"{v}/my/checkin", json={"extra_day": True}).status_code == 403
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.count()).select_from(Checkin)) == 3


def test_extra_days_have_a_cap(guest_env):
    v, guest, _ = setup(guest_env)
    ok(guest.post(f"{v}/my/checkin", json={}))
    for _ in range(29):
        ok(guest.post(f"{v}/my/checkin", json={"extra_day": True}))
    assert guest.post(f"{v}/my/checkin", json={"extra_day": True}).status_code == 409


def test_shop_statistics_and_customer_list_exclude_guests(guest_env):
    owner, cust = guest_env["owner"], guest_env["cust"]
    ok(owner.put(f"/api/venues/{guest_env['demo']}/wheel", json={"prizes": WHEEL}))
    v, guest, _ = setup(guest_env)
    ticket = ok(guest.post(f"{v}/my/checkin", json={}))["ticket_id"]
    ok(guest.post(f"{v}/my/spins/{ticket}/spin"))

    stats = ok(owner.get(f"{v}/game-stats"))
    assert stats["checkins_today"] == 0 and stats["recent"] == []
    listed = ok(owner.get(f"{v}/customers"))
    assert listed["total"] == 1 and listed["items"][0]["login"] == "0901111111"
    assert cust.post(f"{v}/my/trial/sessions").status_code == 403
