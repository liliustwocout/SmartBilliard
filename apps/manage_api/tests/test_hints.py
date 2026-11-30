import secrets
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.booking_api import DEFAULT_BOOKING_SETTINGS
from apps.manage_api.config import ManageSettings
from apps.manage_api.hints_api import Hint, rank
from apps.manage_api.main import create_app
from apps.manage_api.models import (
    BilliardTable,
    Booking,
    CustomerGame,
    GameSettings,
    SpinTicket,
    User,
    Venue,
    VenueBookingSettings,
    Voucher,
    WheelPrize,
)
from apps.manage_api.security import hash_password

PASSWORD = "T" + secrets.token_urlsafe(16)
CUSTOMER_PASSWORD = "K" + secrets.token_urlsafe(16)
WIFI_IP = "203.0.113.7"
START = datetime(2026, 11, 22, 3, 0, tzinfo=timezone.utc)  # 10:00 giờ Việt Nam


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now

    def advance(self, **kwargs):
        self.now += timedelta(**kwargs)


def web(app, ip="127.0.0.1", headers=None):
    return TestClient(app, base_url="http://127.0.0.1", client=(ip, 50000), headers=headers or {})


def sign_in(app, login, password=PASSWORD, slug=None, ip="127.0.0.1"):
    c = web(app, ip)
    response = c.post("/api/auth/login", json={"login": login, "password": password, "venue_slug": slug})
    assert response.status_code == 200, response.text
    c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c


def register(app, slug, phone, ip=WIFI_IP):
    c = web(app, ip)
    response = c.post(
        "/api/auth/register",
        json={"venue_slug": slug, "display_name": f"Khách {phone[-4:]}", "phone": phone, "password": CUSTOMER_PASSWORD},
    )
    assert response.status_code == 201, response.text
    c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c


SETTINGS = {
    "checkin_mode": "wifi",
    "checkin_points": 10,
    "streak_milestones": [{"days": 3, "bonus": 20}, {"days": 7, "bonus": 50}],
    "wheel_enabled": True,
    "min_daily_prizes": 1,
    "max_daily_prizes": 2,
    "expected_daily_checkins": 20,
    "spin_expiry_days": 1,
    "code_rotation_seconds": 300,
}
WHEEL = [
    {"name": "+20 điểm", "kind": "points", "value": 20, "weight_bp": 4000},
    {"name": "Giảm 10.000₫", "kind": "discount_vnd", "value": 10000, "weight_bp": 1000, "stock": 5},
    {"name": "Chúc may mắn", "kind": "nothing", "weight_bp": 5000},
]


@pytest.fixture
def p(tmp_path):
    clock = Clock()
    app = create_app(ManageSettings(database_url=f"sqlite:///{tmp_path / 'm.db'}"), clock)
    with TestClient(app, base_url="http://127.0.0.1"):
        naive = START.replace(tzinfo=None)
        with Session(app.state.engine) as db:
            a, b = Venue(name="Quán A", slug="quan-a", created_at=naive), Venue(name="Quán B", slug="quan-b", created_at=naive)
            db.add_all([a, b])
            db.flush()
            for role, name, venue in [
                ("owner", "owner-a", a),
                ("staff", "staff-a", a),
                ("owner", "owner-b", b),
                ("staff", "staff-b", b),
            ]:
                db.add(User(role=role, login=name, display_name=name, password_hash=hash_password(PASSWORD), venue_id=venue.id, created_at=naive))
            db.commit()
            ids = (a.id, b.id)
        env = {
            "app": app,
            "clock": clock,
            "a": ids[0],
            "b": ids[1],
            "owner": sign_in(app, "owner-a"),
            "staff": sign_in(app, "staff-a"),
            "owner_b": sign_in(app, "owner-b"),
            "staff_b": sign_in(app, "staff-b"),
        }
        assert env["owner"].put(f"/api/venues/{ids[0]}/game-settings", json=SETTINGS).status_code == 200
        assert env["owner"].put(f"/api/venues/{ids[0]}/networks", json={"networks": [{"cidr": "203.0.113.0/24", "label": "Wifi quán"}]}).status_code == 200
        assert env["owner"].put(f"/api/venues/{ids[0]}/wheel", json={"prizes": WHEEL}).status_code == 200
        env["table"] = env["owner"].post(f"/api/venues/{ids[0]}/tables", json={"name": "Bàn 1", "hourly_rate": 60000}).json()
        env["cust"] = register(app, "quan-a", "0901111111")
        yield env


def v(p, path, venue="a"):
    return f"/api/venues/{p[venue]}{path}"


def relogin(p, phone="0901111111", slug="quan-a", ip=WIFI_IP):
    return sign_in(p["app"], phone, CUSTOMER_PASSWORD, slug, ip)


def at(minutes: float) -> str:
    return (START + timedelta(minutes=minutes)).isoformat().replace("+00:00", "Z")


def test_requires_login(p):
    assert web(p["app"]).get("/api/hints").status_code == 401


def test_customer_gets_checkin_and_greeting(p):
    res = p["cust"].get("/api/hints")
    assert res.status_code == 200
    body = res.json()
    assert body["server_time"] == "2026-11-22T03:00:00Z"
    hints = body["hints"]
    assert [h["kind"] for h in hints] == ["checkin_today", "greeting"]
    assert hints[0]["action"]["href"] == "#/"
    assert hints[1]["mood"] == "wave" and hints[1]["action"] is None
    assert all("sort_at" not in h for h in hints)


def test_streak_at_risk_mentions_days_and_milestone_bonus(p):
    assert p["cust"].post(v(p, "/my/checkin"), json={}).status_code == 200
    p["clock"].advance(days=1)
    assert relogin(p).post(v(p, "/my/checkin"), json={}).status_code == 200

    p["clock"].now = datetime(2026, 11, 24, 10, 59, tzinfo=timezone.utc)  # 17:59 giờ VN
    client = relogin(p)
    hints = client.get("/api/hints").json()["hints"]
    by_kind = {h["kind"]: h for h in hints}
    assert "streak_at_risk" in by_kind and "checkin_today" not in by_kind
    assert by_kind["streak_at_risk"]["mood"] == "remind"
    assert "2" in by_kind["streak_at_risk"]["message"] and "20" in by_kind["streak_at_risk"]["message"]

    p["clock"].now = datetime(2026, 11, 24, 11, 0, tzinfo=timezone.utc)  # 18:00 giờ VN
    hints_evening = client.get("/api/hints").json()["hints"]
    streak_hint = next(h for h in hints_evening if h["kind"] == "streak_at_risk")
    assert streak_hint["mood"] == "plead"


def test_spin_ticket_hint_and_expiry(p):
    checked = p["cust"].post(v(p, "/my/checkin"), json={})
    assert checked.status_code == 200 and checked.json()["ticket_id"] is not None
    hints = p["cust"].get("/api/hints").json()["hints"]
    spin = next((h for h in hints if h["kind"] == "spin_ticket"), None)
    assert spin is not None and spin["action"]["href"] == "#/my/spin"

    assert p["owner"].put(v(p, "/game-settings"), json={**SETTINGS, "wheel_enabled": False}).status_code == 200
    hints_disabled = p["cust"].get("/api/hints").json()["hints"]
    assert all(h["kind"] != "spin_ticket" for h in hints_disabled)

    assert p["owner"].put(v(p, "/game-settings"), json={**SETTINGS, "wheel_enabled": True}).status_code == 200
    p["clock"].advance(hours=15)  # qua nửa đêm giờ VN: vé hết hạn
    hints_expired = relogin(p).get("/api/hints").json()["hints"]
    assert all(h["kind"] != "spin_ticket" for h in hints_expired)


def test_spin_expiring_at_midnight_says_end_of_today(p):
    checked = p["cust"].post(v(p, "/my/checkin"), json={})
    assert checked.status_code == 200 and checked.json()["ticket_id"] is not None
    hints = p["cust"].get("/api/hints").json()["hints"]
    spin = next(h for h in hints if h["kind"] == "spin_ticket")
    assert "hết hôm nay" in spin["message"]
    assert "00:00" not in spin["message"]
    assert spin["message"] == "Bạn có 1 lượt quay may mắn, dùng trước khi hết hôm nay nhé!"


def test_voucher_expiring_within_24h(p):
    naive = START.replace(tzinfo=None)
    with Session(p["app"].state.engine) as db:
        cid = db.scalar(select(User.id).where(User.login == "0901111111", User.venue_id == p["a"]))
        soon = Voucher(
            venue_id=p["a"],
            customer_id=cid,
            code="SOON23HR",
            kind="discount_vnd",
            value=10000,
            label="Giảm 10k sắp hết",
            status="UNUSED",
            expires_at=naive + timedelta(hours=23),
            created_at=naive,
        )
        later = Voucher(
            venue_id=p["a"],
            customer_id=cid,
            code="LATE25HR",
            kind="discount_vnd",
            value=10000,
            label="Giảm 10k còn lâu",
            status="UNUSED",
            expires_at=naive + timedelta(hours=25),
            created_at=naive,
        )
        db.add_all([soon, later])
        db.commit()
        soon_id = soon.id

    hints = p["cust"].get("/api/hints").json()["hints"]
    vouchers = [h for h in hints if h["kind"] == "voucher_expiring"]
    assert len(vouchers) == 1
    assert vouchers[0]["id"] == f"voucher:{soon_id}"
    assert "Giảm 10k sắp hết" in vouchers[0]["message"]
    assert vouchers[0]["action"]["href"] == "#/my/wallet"


def test_booking_hints(p):
    created = p["cust"].post(
        v(p, "/my/bookings"),
        json={"table_id": p["table"]["id"], "start_at": at(120), "duration_minutes": 60},
    )
    assert created.status_code == 201
    booking = created.json()

    hints = p["cust"].get("/api/hints").json()["hints"]
    assert hints[0]["kind"] == "booking_pending_deposit"
    assert hints[0]["severity"] == "warn"
    assert hints[0]["id"] == f"deposit:{booking['id']}"
    assert p["table"]["name"] in hints[0]["message"]

    paid = p["cust"].post(v(p, f"/my/bookings/{booking['id']}/deposit/mock-pay"))
    assert paid.status_code == 200 and paid.json()["status"] == "CONFIRMED"

    p["clock"].advance(minutes=59)  # còn 61 phút trước giờ chơi
    hints_61 = p["cust"].get("/api/hints").json()["hints"]
    assert all(h["kind"] not in ("booking_pending_deposit", "booking_soon") for h in hints_61)

    p["clock"].advance(minutes=2)  # còn 59 phút trước giờ chơi
    hints_59 = p["cust"].get("/api/hints").json()["hints"]
    soon = [h for h in hints_59 if h["kind"] == "booking_soon"]
    assert len(soon) == 1
    assert soon[0]["id"] == f"booking:{booking['id']}"
    assert p["table"]["name"] in soon[0]["message"]


def test_expired_but_unswept_rows_are_not_hinted_and_stay_untouched(p):
    ticket_id = p["cust"].post(v(p, "/my/checkin"), json={}).json()["ticket_id"]
    assert ticket_id is not None
    booking_id = p["cust"].post(
        v(p, "/my/bookings"),
        json={"table_id": p["table"]["id"], "start_at": at(120), "duration_minutes": 60},
    ).json()["id"]

    past = START.replace(tzinfo=None) - timedelta(minutes=5)
    with Session(p["app"].state.engine) as db:
        cid = db.scalar(select(User.id).where(User.login == "0901111111", User.venue_id == p["a"]))
        db.get(SpinTicket, ticket_id).expires_at = past
        db.get(Booking, booking_id).expires_at = past
        voucher = Voucher(
            venue_id=p["a"],
            customer_id=cid,
            code="EXPIRED1",
            kind="discount_vnd",
            value=10000,
            label="Voucher quá hạn",
            status="UNUSED",
            expires_at=past,
            created_at=past - timedelta(days=1),
        )
        db.add(voucher)
        db.commit()
        voucher_id = voucher.id

    hints = p["cust"].get("/api/hints").json()["hints"]
    assert all(h["kind"] not in ("spin_ticket", "voucher_expiring", "booking_pending_deposit") for h in hints)

    with Session(p["app"].state.engine) as db:
        assert db.get(SpinTicket, ticket_id).status == "UNUSED"
        assert db.get(Voucher, voucher_id).status == "UNUSED"
        assert db.get(Booking, booking_id).status == "PENDING"


def test_customer_not_told_to_check_in_when_it_cannot_succeed(p):
    assert p["cust"].post(v(p, "/my/checkin"), json={}).status_code == 200
    p["clock"].advance(days=1)
    assert relogin(p).post(v(p, "/my/checkin"), json={}).status_code == 200

    p["clock"].advance(days=1)
    owner = sign_in(p["app"], "owner-a")
    assert owner.put(v(p, "/networks"), json={"networks": []}).status_code == 200

    kinds_streak = [h["kind"] for h in relogin(p).get("/api/hints").json()["hints"]]
    assert "checkin_today" not in kinds_streak and "streak_at_risk" not in kinds_streak

    fresh = register(p["app"], "quan-a", "0902222222")
    kinds_fresh = [h["kind"] for h in fresh.get("/api/hints").json()["hints"]]
    assert "checkin_today" not in kinds_fresh and "streak_at_risk" not in kinds_fresh


def test_missing_settings_rows_use_defaults_without_writing(p):
    cust_b = register(p["app"], "quan-b", "0903333333")

    def counts():
        with Session(p["app"].state.engine) as db:
            return (
                db.scalar(select(func.count()).select_from(GameSettings)),
                db.scalar(select(func.count()).select_from(CustomerGame)),
                db.scalar(select(func.count()).select_from(VenueBookingSettings)),
            )

    before = counts()
    res = cust_b.get("/api/hints")
    assert res.status_code == 200
    assert counts() == before


def test_today_follows_venue_timezone(p):
    p["clock"].now = datetime(2026, 11, 30, 16, 30, tzinfo=timezone.utc)  # 23:30 giờ VN (30/11)
    client = relogin(p)
    assert client.post(v(p, "/my/checkin"), json={}).status_code == 200

    p["clock"].now = datetime(2026, 11, 30, 17, 30, tzinfo=timezone.utc)  # 00:30 giờ VN (01/12)
    hints = client.get("/api/hints").json()["hints"]
    assert any(h["id"] == "checkin:2026-12-01" for h in hints)


def test_temp_password_user_gets_no_hints(p):
    with Session(p["app"].state.engine) as db:
        db.add(
            User(
                role="staff",
                login="temp-staff",
                display_name="Nhân viên mới",
                password_hash=hash_password(PASSWORD),
                venue_id=p["a"],
                must_change_password=True,
                created_at=START.replace(tzinfo=None),
            )
        )
        db.commit()
    temp = sign_in(p["app"], "temp-staff")
    res = temp.get("/api/hints")
    assert res.status_code == 200 and res.json()["hints"] == []


def test_rank_orders_by_severity_then_time_and_limits_to_five():
    t0 = datetime(2026, 11, 22, 10, 0)
    items = [
        Hint(id="i1", kind="greeting", severity="info", mood="wave", message="info", sort_at=None),
        Hint(id="r_none", kind="checkin_today", severity="remind", mood="remind", message="r none", sort_at=None),
        Hint(id="r_late", kind="voucher_expiring", severity="remind", mood="plead", message="r late", sort_at=t0 + timedelta(hours=5)),
        Hint(id="w_late", kind="booking_pending_deposit", severity="warn", mood="warn", message="w late", sort_at=t0 + timedelta(minutes=20)),
        Hint(id="w_none", kind="booking_pending_deposit", severity="warn", mood="warn", message="w none", sort_at=None),
        Hint(id="w_early", kind="booking_pending_deposit", severity="warn", mood="warn", message="w early", sort_at=t0 + timedelta(minutes=5)),
        Hint(id="r_early", kind="spin_ticket", severity="remind", mood="happy", message="r early", sort_at=t0 + timedelta(hours=1)),
    ]
    ranked = rank(items)
    assert len(ranked) == 5
    assert [h.id for h in ranked] == ["w_early", "w_late", "w_none", "r_early", "r_late"]
    assert [h.id for h in rank(items, limit=7)] == ["w_early", "w_late", "w_none", "r_early", "r_late", "r_none", "i1"]


def book_and_pay(p, start_minutes: float = 120, duration_minutes: int = 60) -> dict:
    created = p["cust"].post(
        v(p, "/my/bookings"),
        json={"table_id": p["table"]["id"], "start_at": at(start_minutes), "duration_minutes": duration_minutes},
    )
    assert created.status_code == 201, created.text
    booking = created.json()
    paid = p["cust"].post(v(p, f"/my/bookings/{booking['id']}/deposit/mock-pay"))
    assert paid.status_code == 200 and paid.json()["status"] == "CONFIRMED"
    return paid.json()


def test_booking_due_then_noshow_for_staff(p):
    booking = book_and_pay(p, start_minutes=120)
    grace = DEFAULT_BOOKING_SETTINGS["noshow_grace_minutes"]

    p["clock"].advance(minutes=104)  # start - 16 min
    hints_early = p["staff"].get("/api/hints").json()["hints"]
    assert all(h["kind"] != "booking_due" for h in hints_early)

    p["clock"].advance(minutes=1)  # start - 15 min
    hints_due = p["staff"].get("/api/hints").json()["hints"]
    due = [h for h in hints_due if h["kind"] == "booking_due"]
    assert len(due) == 1
    assert due[0]["id"] == f"due:{booking['id']}"
    assert due[0]["severity"] == "remind" and due[0]["mood"] == "remind"
    assert due[0]["action"] == {"label": "Nhận bàn", "href": "#/bookings"}
    assert p["table"]["name"] in due[0]["message"]
    assert "Khách 1111" in due[0]["message"]
    assert "0901111111" not in due[0]["message"]

    p["clock"].advance(minutes=20)  # start + 5 min
    hints_late = p["staff"].get("/api/hints").json()["hints"]
    due_late = [h for h in hints_late if h["kind"] == "booking_due"]
    assert len(due_late) == 1
    assert "trễ 5 phút" in due_late[0]["message"]
    assert "0901111111" not in due_late[0]["message"]

    p["clock"].advance(minutes=grace - 5)  # start + grace
    hints_noshow = p["staff"].get("/api/hints").json()["hints"]
    noshow = [h for h in hints_noshow if h["kind"] == "booking_noshow_ready"]
    assert len(noshow) == 1
    assert noshow[0]["id"] == f"noshow:{booking['id']}"
    assert noshow[0]["severity"] == "warn" and noshow[0]["mood"] == "warn"
    assert noshow[0]["action"] == {"label": "Xử lý", "href": "#/bookings"}
    assert p["table"]["name"] in noshow[0]["message"]
    assert "Khách 1111" in noshow[0]["message"]
    assert "0901111111" not in noshow[0]["message"]
    assert all(h["kind"] != "booking_due" for h in hints_noshow)


def test_table_busy_before_booking(p):
    booking = book_and_pay(p, start_minutes=120)
    opened = p["staff"].post(v(p, f"/tables/{p['table']['id']}/open"), json={})
    assert opened.status_code == 201, opened.text

    p["clock"].advance(minutes=95)  # 25 min before start
    hints = p["staff"].get("/api/hints").json()["hints"]
    assert len(hints) >= 1
    assert hints[0]["kind"] == "booking_table_busy"
    assert hints[0]["id"] == f"busy:{booking['id']}"
    assert hints[0]["severity"] == "warn" and hints[0]["mood"] == "warn"
    assert hints[0]["action"] == {"label": "Xem đặt bàn", "href": "#/bookings"}
    assert p["table"]["name"] in hints[0]["message"]
    assert "Khách 1111" in hints[0]["message"]
    assert "0901111111" not in hints[0]["message"]


def test_long_session_after_five_hours(p):
    opened = p["owner"].post(v(p, f"/tables/{p['table']['id']}/open"), json={})
    assert opened.status_code == 201, opened.text
    session_id = opened.json()["id"]

    p["clock"].advance(minutes=300)
    owner = sign_in(p["app"], "owner-a")
    hints_300 = owner.get("/api/hints").json()["hints"]
    assert all(h["kind"] != "long_session" for h in hints_300)

    p["clock"].advance(minutes=1)
    hints_301 = owner.get("/api/hints").json()["hints"]
    longs = [h for h in hints_301 if h["kind"] == "long_session"]
    assert len(longs) == 1
    assert longs[0]["id"] == f"long:{session_id}"
    assert longs[0]["severity"] == "remind" and longs[0]["mood"] == "remind"
    assert longs[0]["action"] == {"label": "Xem bàn", "href": "#/"}
    assert p["table"]["name"] in longs[0]["message"]
    assert "5 giờ" in longs[0]["message"]


def test_owner_setup_hints_and_staff_does_not_get_them(p):
    owner_b_hints = p["owner_b"].get("/api/hints").json()["hints"]
    owner_b_by_kind = {h["kind"]: h for h in owner_b_hints}
    assert "setup_tables" in owner_b_by_kind
    assert "setup_menu" not in owner_b_by_kind
    assert owner_b_by_kind["setup_tables"]["id"] == "setup:tables"
    assert owner_b_by_kind["setup_tables"]["severity"] == "info"
    assert owner_b_by_kind["setup_tables"]["mood"] == "guide"
    assert owner_b_by_kind["setup_tables"]["action"] == {"label": "Thêm bàn", "href": "#/tables"}

    staff_b_hints = p["staff_b"].get("/api/hints").json()["hints"]
    assert all(not h["kind"].startswith("setup_") for h in staff_b_hints)

    created_table = p["owner_b"].post(v(p, "/tables", "b"), json={"name": "Bàn B1", "hourly_rate": 50000})
    assert created_table.status_code == 201, created_table.text

    after_table = {h["kind"]: h for h in p["owner_b"].get("/api/hints").json()["hints"]}
    assert "setup_menu" in after_table
    assert "setup_tables" not in after_table
    assert after_table["setup_menu"]["id"] == "setup:menu"
    assert after_table["setup_menu"]["severity"] == "info"
    assert after_table["setup_menu"]["mood"] == "guide"
    assert after_table["setup_menu"]["action"] == {"label": "Thêm món", "href": "#/menu"}

    res = p["owner_b"].put(
        v(p, "/game-settings", "b"),
        json={**SETTINGS, "checkin_mode": "wifi", "wheel_enabled": True},
    )
    assert res.status_code == 200, res.text
    after_settings = {h["kind"]: h for h in p["owner_b"].get("/api/hints").json()["hints"]}
    assert "setup_checkin_wifi" in after_settings
    assert after_settings["setup_checkin_wifi"]["id"] == "setup:checkin-wifi"
    assert after_settings["setup_checkin_wifi"]["severity"] == "warn"
    assert after_settings["setup_checkin_wifi"]["mood"] == "warn"
    assert after_settings["setup_checkin_wifi"]["action"] == {"label": "Cài check-in", "href": "#/game"}
    assert "setup_wheel" in after_settings
    assert after_settings["setup_wheel"]["id"] == "setup:wheel"
    assert after_settings["setup_wheel"]["severity"] == "warn"
    assert after_settings["setup_wheel"]["mood"] == "warn"
    assert after_settings["setup_wheel"]["action"] == {"label": "Sửa vòng quay", "href": "#/game"}

    with Session(p["app"].state.engine) as db:
        db.add(WheelPrize(venue_id=p["b"], name="Một ô duy nhất", kind="points", value=10, weight_bp=10000, status="ACTIVE"))
        db.commit()
    after_single_prize = {h["kind"] for h in p["owner_b"].get("/api/hints").json()["hints"]}
    assert "setup_wheel" in after_single_prize

    staff_b_after = p["staff_b"].get("/api/hints").json()["hints"]
    assert all(not h["kind"].startswith("setup_") for h in staff_b_after)


def test_all_clear_when_nothing_to_do(p):
    res = p["owner"].post(v(p, "/products"), json={"name": "Nước suối", "price": 10000})
    assert res.status_code == 201, res.text

    hints = p["owner"].get("/api/hints").json()["hints"]
    assert len(hints) == 1
    assert hints[0]["kind"] == "all_clear"
    assert hints[0]["id"] == "all-clear:2026-11-22"
    assert hints[0]["severity"] == "info"
    assert hints[0]["mood"] == "happy"
    assert hints[0]["action"] is None


def test_hints_are_scoped_to_the_signed_in_user_and_venue(p):
    opened = p["owner"].post(v(p, f"/tables/{p['table']['id']}/open"), json={})
    assert opened.status_code == 201, opened.text
    session_id = opened.json()["id"]
    booking = book_and_pay(p, start_minutes=305)
    booking_id = booking["id"]

    p["clock"].advance(minutes=305)  # booking due now, session > 300 min

    staff_a_ids = {h["id"] for h in p["staff"].get("/api/hints").json()["hints"]}
    assert f"due:{booking_id}" in staff_a_ids
    assert f"long:{session_id}" in staff_a_ids

    owner_b_hints = p["owner_b"].get("/api/hints").json()["hints"]
    for hint in owner_b_hints:
        assert booking_id not in hint["id"]
        assert session_id not in hint["id"]
        assert booking_id not in hint["message"]
        assert session_id not in hint["message"]
        assert p["table"]["name"] not in hint["message"]

    cust1_ids = {h["id"] for h in p["cust"].get("/api/hints").json()["hints"]}
    assert f"booking:{booking_id}" in cust1_ids

    cust2 = register(p["app"], "quan-a", "0902222222")
    cust2_hints = cust2.get("/api/hints").json()["hints"]
    assert all(booking_id not in h["id"] for h in cust2_hints)


def test_operator_never_gets_plead_mood(p):
    opened = p["owner"].post(v(p, f"/tables/{p['table']['id']}/open"), json={})
    assert opened.status_code == 201, opened.text
    book_and_pay(p, start_minutes=120)

    seen_kinds: set[str] = set()
    collected: list[dict] = []
    for offset in (0, 95, 125, 155, 305, 500):
        p["clock"].now = START + timedelta(minutes=offset)
        for client in (p["owner"], p["staff"]):
            res = client.get("/api/hints")
            assert res.status_code == 200, res.text
            hints = res.json()["hints"]
            collected.extend(hints)
            seen_kinds.update(h["kind"] for h in hints)

    assert {"booking_due", "booking_noshow_ready", "long_session"}.issubset(seen_kinds)
    assert all(h["mood"] != "plead" for h in collected)


def sign_in_admin(p):
    with Session(p["app"].state.engine) as db:
        db.add(
            User(
                role="platform_admin",
                login="admin@test.local",
                display_name="Quản trị hệ thống",
                password_hash=hash_password(PASSWORD),
                venue_id=None,
                created_at=START.replace(tzinfo=None),
            )
        )
        db.commit()
    return sign_in(p["app"], "admin@test.local")


def test_admin_hints_single_and_grouped(p):
    admin = sign_in_admin(p)
    b = p["b"]

    hints = admin.get("/api/hints").json()["hints"]
    no_tables = [h for h in hints if h["kind"] == "venue_no_tables"]
    assert len(no_tables) == 1
    assert no_tables[0]["id"] == f"venue_no_tables:{b}"
    assert no_tables[0]["severity"] == "info" and no_tables[0]["mood"] == "guide"
    assert "Quán B" in no_tables[0]["message"]
    assert no_tables[0]["action"] == {"label": "Xem quán", "href": f"#/venues/{b}"}

    naive = START.replace(tzinfo=None)
    with Session(p["app"].state.engine) as db:
        c = Venue(name="Quán C", slug="quan-c", status="ACTIVE", created_at=naive)
        d = Venue(name="Quán D", slug="quan-d", status="ACTIVE", created_at=naive)
        db.add_all([c, d])
        db.flush()
        db.add_all(
            [
                User(
                    role="owner",
                    login="owner-c",
                    display_name="Chủ C",
                    password_hash=hash_password(PASSWORD),
                    venue_id=c.id,
                    created_at=naive,
                ),
                User(
                    role="owner",
                    login="owner-d",
                    display_name="Chủ D",
                    password_hash=hash_password(PASSWORD),
                    venue_id=d.id,
                    created_at=naive,
                ),
            ]
        )
        db.commit()

    grouped = admin.get("/api/hints").json()["hints"]
    no_tables_many = [h for h in grouped if h["kind"] == "venue_no_tables"]
    assert len(no_tables_many) == 1
    assert no_tables_many[0]["id"] == "venue_no_tables:many"
    assert "3" in no_tables_many[0]["message"]
    assert no_tables_many[0]["action"] == {"label": "Xem danh sách quán", "href": "#/venues"}
    assert all(h["mood"] != "plead" for h in grouped)


def test_admin_owner_status_hints(p):
    admin = sign_in_admin(p)
    naive = START.replace(tzinfo=None)
    with Session(p["app"].state.engine) as db:
        owner_a = db.scalar(select(User).where(User.venue_id == p["a"], User.role == "owner").order_by(User.id))
        owner_a.status = "DISABLED"

        temp_venue = Venue(name="Quán Mới", slug="quan-moi", status="ACTIVE", created_at=naive)
        suspended_venue = Venue(name="Quán Ngưng", slug="quan-ngung", status="SUSPENDED", created_at=naive)
        db.add_all([temp_venue, suspended_venue])
        db.flush()
        db.add_all(
            [
                User(
                    role="owner",
                    login="owner-moi",
                    display_name="Chủ Mới",
                    password_hash=hash_password(PASSWORD),
                    venue_id=temp_venue.id,
                    status="ACTIVE",
                    must_change_password=True,
                    created_at=naive,
                ),
                BilliardTable(
                    venue_id=temp_venue.id,
                    name="Bàn M1",
                    hourly_rate=50000,
                    created_at=naive,
                ),
                User(
                    role="owner",
                    login="owner-ngung",
                    display_name="Chủ Ngưng",
                    password_hash=hash_password(PASSWORD),
                    venue_id=suspended_venue.id,
                    status="DISABLED",
                    must_change_password=True,
                    created_at=naive,
                ),
            ]
        )
        db.commit()
        temp_vid, suspended_vid = temp_venue.id, suspended_venue.id

    hints = admin.get("/api/hints").json()["hints"]
    assert hints[0]["kind"] == "venue_owner_disabled"
    assert hints[0]["id"] == f"venue_owner_disabled:{p['a']}"
    assert hints[0]["severity"] == "warn" and hints[0]["mood"] == "warn"
    assert hints[0]["action"] == {"label": "Xem quán", "href": f"#/venues/{p['a']}"}

    by_kind = {h["kind"]: h for h in hints}
    assert "venue_owner_temp_password" in by_kind
    assert by_kind["venue_owner_temp_password"]["id"] == f"venue_owner_temp_password:{temp_vid}"
    assert by_kind["venue_owner_temp_password"]["severity"] == "remind"
    assert by_kind["venue_owner_temp_password"]["mood"] == "remind"
    assert by_kind["venue_owner_temp_password"]["action"] == {"label": "Xem quán", "href": f"#/venues/{temp_vid}"}

    assert by_kind["venue_no_tables"]["id"] == f"venue_no_tables:{p['b']}"
    assert all(str(suspended_vid) not in h["id"] and "Quán Ngưng" not in h["message"] for h in hints)
    assert all(h["mood"] != "plead" for h in hints)


def test_admin_all_clear(p):
    admin = sign_in_admin(p)
    with Session(p["app"].state.engine) as db:
        db.add(
            BilliardTable(
                venue_id=p["b"],
                name="Bàn B1",
                hourly_rate=50000,
                created_at=START.replace(tzinfo=None),
            )
        )
        db.commit()

    hints = admin.get("/api/hints").json()["hints"]
    assert [h["kind"] for h in hints] == ["all_clear"]
    assert hints[0]["id"] == "all-clear:2026-11-22"
    assert hints[0]["severity"] == "info"
    assert hints[0]["mood"] == "happy"
    assert hints[0]["action"] is None
