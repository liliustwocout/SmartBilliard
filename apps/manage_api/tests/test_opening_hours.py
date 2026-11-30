import secrets
from datetime import date, datetime, timedelta, timezone
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.models import AuditLog, Booking, User, Venue
from apps.manage_api.opening_hours import DayHours, windows_for_date
from apps.manage_api.security import hash_password

PASSWORD = "T" + secrets.token_urlsafe(16)
CUSTOMER_PASSWORD = "K" + secrets.token_urlsafe(16)
ZONE = ZoneInfo("Asia/Ho_Chi_Minh")
START = datetime(2026, 11, 22, 3, 0, tzinfo=timezone.utc)  # 10:00 giờ Việt Nam (Chủ nhật)
TODAY = date(2026, 11, 22)
TOMORROW = date(2026, 11, 23)
DAY_AFTER = date(2026, 11, 24)


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now

    def advance(self, **kwargs):
        self.now += timedelta(**kwargs)


def local_iso(day: date, hour: int, minute: int = 0) -> str:
    dt = datetime(day.year, day.month, day.day, hour, minute, tzinfo=ZONE).astimezone(timezone.utc)
    return dt.isoformat().replace("+00:00", "Z")


def client(app) -> TestClient:
    return TestClient(app, base_url="http://127.0.0.1")


def sign_in(app, login, password=PASSWORD, slug=None):
    c = client(app)
    response = c.post("/api/auth/login", json={"login": login, "password": password, "venue_slug": slug})
    assert response.status_code == 200, response.text
    c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c


def register(app, slug, phone, name="Khách", password=CUSTOMER_PASSWORD):
    c = client(app)
    response = c.post("/api/auth/register", json={"venue_slug": slug, "display_name": name, "phone": phone, "password": password})
    if response.status_code == 201:
        c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c, response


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
            for role, name, venue in [("owner", "owner-a", a), ("staff", "staff-a", a), ("owner", "owner-b", b)]:
                db.add(User(role=role, login=name, display_name=name, password_hash=hash_password(PASSWORD), venue_id=venue.id, created_at=naive))
            db.commit()
            ids = (a.id, b.id)
        env = {"app": app, "clock": clock, "a": ids[0], "b": ids[1], "owner": sign_in(app, "owner-a"), "staff": sign_in(app, "staff-a"),
               "owner_b": sign_in(app, "owner-b")}
        env["table"] = env["owner"].post(f"/api/venues/{env['a']}/tables", json={"name": "Bàn 1", "hourly_rate": 60000}).json()
        env["cust"], _ = register(app, "quan-a", "0901111111", "An")
        yield env


def v(p, path, venue="a"):
    return f"/api/venues/{p[venue]}{path}"


def book_at(p, day: date, hour: int, minute: int = 0, duration: int = 60, who: str = "cust"):
    return p[who].post(v(p, "/my/bookings"), json={
        "table_id": p["table"]["id"],
        "start_at": local_iso(day, hour, minute),
        "duration_minutes": duration,
    })


def test_default_hours_are_7_to_22(p):
    res = p["owner"].get(v(p, "/opening-hours"))
    assert res.status_code == 200
    body = res.json()
    assert body["is_default"] is True
    assert body["days"] == [{"weekday": w, "closed": False, "open_minute": 420, "close_minute": 1320} for w in range(7)]
    assert p["staff"].get(v(p, "/opening-hours")).status_code == 200
    assert p["cust"].get(v(p, "/opening-hours")).status_code == 200

    avail = p["cust"].get(v(p, f"/availability?date={TOMORROW.isoformat()}")).json()
    assert avail["open_windows"] == [{"start_at": local_iso(TOMORROW, 7, 0), "end_at": local_iso(TOMORROW, 22, 0)}]
    assert avail["closed_today"] is False
    assert avail["next_open_date"] == TOMORROW.isoformat()
    assert avail["hours_text"] == "07:00–22:00"


def test_booking_must_fit_inside_opening_hours(p):
    late = book_at(p, TOMORROW, 21, 30, duration=60)
    assert late.status_code == 400 and "Ngoài giờ mở cửa" in late.json()["detail"]

    ok = book_at(p, TOMORROW, 21, 0, duration=60)
    assert ok.status_code == 201

    early = book_at(p, TOMORROW, 6, 30, duration=60)
    assert early.status_code == 400 and "Ngoài giờ mở cửa" in early.json()["detail"]


def test_overnight_window_allows_after_midnight(p):
    days = [{"weekday": w, "closed": False, "open_minute": 480, "close_minute": 1560} for w in range(7)]
    saved = p["owner"].put(v(p, "/opening-hours"), json={"days": days})
    assert saved.status_code == 200 and saved.json()["is_default"] is False

    ok = book_at(p, TOMORROW, 1, 0, duration=60)
    assert ok.status_code == 201

    bad = book_at(p, TOMORROW, 1, 30, duration=60)
    assert bad.status_code == 400 and "Ngoài giờ mở cửa" in bad.json()["detail"]


def test_closed_day_rejects_and_reports_next_open_date(p):
    days = [
        {"weekday": w, "closed": w == TOMORROW.weekday(), "open_minute": 420, "close_minute": 1320}
        for w in range(7)
    ]
    assert p["owner"].put(v(p, "/opening-hours"), json={"days": days}).status_code == 200

    res = book_at(p, TOMORROW, 10, 0, duration=60)
    assert res.status_code == 400 and "Quán nghỉ ngày này" in res.json()["detail"]

    avail = p["cust"].get(v(p, f"/availability?date={TOMORROW.isoformat()}")).json()
    assert avail["closed_today"] is True
    assert avail["open_windows"] == []
    assert avail["next_open_date"] == DAY_AFTER.isoformat()
    assert avail["hours_text"] == "Nghỉ"


def test_only_owner_updates_and_validation(p):
    valid = [{"weekday": w, "closed": False, "open_minute": 420, "close_minute": 1320} for w in range(7)]
    assert p["staff"].put(v(p, "/opening-hours"), json={"days": valid}).status_code == 403
    assert p["cust"].put(v(p, "/opening-hours"), json={"days": valid}).status_code == 403
    assert p["owner_b"].put(v(p, "/opening-hours", "a"), json={"days": valid}).status_code == 404

    assert p["owner"].put(v(p, "/opening-hours"), json={"days": valid[:6]}).status_code == 422
    assert p["owner"].put(v(p, "/opening-hours"), json={"days": [{**valid[0], "open_minute": 435}, *valid[1:]]}).status_code == 422
    assert p["owner"].put(v(p, "/opening-hours"), json={"days": [{**valid[0], "close_minute": 1830}, *valid[1:]]}).status_code == 422
    assert p["owner"].put(v(p, "/opening-hours"), json={"days": [{**valid[0], "open_minute": 1320, "close_minute": 1320}, *valid[1:]]}).status_code == 422
    assert p["owner"].put(v(p, "/opening-hours"), json={"days": [{**valid[0], "open_minute": 1320, "close_minute": 420}, *valid[1:]]}).status_code == 422

    saved = p["owner"].put(v(p, "/opening-hours"), json={"days": valid})
    assert saved.status_code == 200 and saved.json()["outside_bookings"] == 0
    with Session(p["app"].state.engine) as db:
        assert any(r.action == "opening_hours_updated" for r in db.scalars(select(AuditLog)))


def test_saving_reports_outside_bookings(p):
    created = book_at(p, TOMORROW, 20, 0, duration=60)
    assert created.status_code == 201
    booking_id = created.json()["id"]
    paid = p["cust"].post(v(p, f"/my/bookings/{booking_id}/deposit/mock-pay"))
    assert paid.status_code == 200 and paid.json()["status"] == "CONFIRMED"

    shorter = [{"weekday": w, "closed": False, "open_minute": 420, "close_minute": 1140} for w in range(7)]
    saved = p["owner"].put(v(p, "/opening-hours"), json={"days": shorter})
    assert saved.status_code == 200 and saved.json()["outside_bookings"] == 1

    with Session(p["app"].state.engine) as db:
        assert db.get(Booking, booking_id).status == "CONFIRMED"


def test_windows_for_date_includes_previous_overnight():
    schedule = {w: DayHours(closed=False, open_minute=480, close_minute=1560) for w in range(7)}
    windows = windows_for_date(schedule, TOMORROW, ZONE)
    assert windows == [
        (datetime(2026, 11, 22, 1, 0), datetime(2026, 11, 22, 19, 0)),
        (datetime(2026, 11, 23, 1, 0), datetime(2026, 11, 23, 19, 0)),
    ]
