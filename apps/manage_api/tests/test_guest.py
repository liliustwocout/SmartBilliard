import secrets
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api import security
from apps.manage_api.auth import COOKIE, GUEST_PASSWORD_HASH, GUEST_PREFIX, GUEST_SESSION_HOURS, is_guest
from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.models import AuditLog, Checkin, User, Venue

OWNER_PASSWORD = "O" + secrets.token_urlsafe(16)
CUSTOMER_PASSWORD = "C" + secrets.token_urlsafe(16)
OUTSIDE_IP = "198.51.100.9"
START = datetime(2026, 11, 22, 3, 0, tzinfo=timezone.utc)  # 10:00 giờ Việt Nam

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
    {"name": "+20 điểm", "kind": "points", "value": 20, "weight_bp": 5000},
    {"name": "Chúc may mắn", "kind": "nothing", "weight_bp": 5000},
]


class Clock:
    def __init__(self):
        self.now = START

    def __call__(self):
        return self.now

    def advance(self, **kwargs):
        self.now += timedelta(**kwargs)


def web(app, ip="127.0.0.1", headers=None):
    return TestClient(app, base_url="http://127.0.0.1", client=(ip, 50000), headers=headers or {})


def sign_in(app, login, password=OWNER_PASSWORD, slug=None, ip="127.0.0.1"):
    c = web(app, ip)
    response = c.post("/api/auth/login", json={"login": login, "password": password, "venue_slug": slug})
    assert response.status_code == 200, response.text
    c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c


def register_customer(app, slug, phone, ip="127.0.0.1"):
    c = web(app, ip)
    response = c.post(
        "/api/auth/register",
        json={"venue_slug": slug, "display_name": f"Khách {phone[-4:]}", "phone": phone, "password": CUSTOMER_PASSWORD},
    )
    assert response.status_code == 201, response.text
    c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c


def join_guest(app, nickname="Minh Anh", ip=OUTSIDE_IP):
    c = web(app, ip)
    response = c.post("/api/auth/guest", json={"nickname": nickname})
    if response.status_code == 201:
        c.headers["X-CSRF-Token"] = response.json()["csrf_token"]
    return c, response


def seed_venues(app, naive):
    with Session(app.state.engine) as db:
        demo = Venue(name="Quán Demo", slug="quan-demo", created_at=naive)
        other = Venue(name="Quán Khác", slug="quan-khac", created_at=naive)
        db.add_all([demo, other])
        db.flush()
        db.add(
            User(
                role="owner",
                login="owner-demo",
                display_name="Chủ Demo",
                password_hash=security.hash_password(OWNER_PASSWORD),
                venue_id=demo.id,
                created_at=naive,
            )
        )
        db.commit()
        return demo.id, other.id


@pytest.fixture
def guest_env(tmp_path):
    clock = Clock()
    db_url = f"sqlite:///{tmp_path / 'guest.db'}"
    app = create_app(ManageSettings(database_url=db_url, guest_venue_slug="quan-demo"), clock)
    with TestClient(app, base_url="http://127.0.0.1"):
        demo_id, other_id = seed_venues(app, START.replace(tzinfo=None))
        owner = sign_in(app, "owner-demo")
        cust = register_customer(app, "quan-demo", "0901111111")
        yield {
            "app": app,
            "clock": clock,
            "db_url": db_url,
            "demo": demo_id,
            "other": other_id,
            "owner": owner,
            "cust": cust,
        }


# ---------- Task 1: cấu hình, giới hạn IP sau proxy, giới hạn băm đồng thời ----------


def test_settings_validation_for_rate_limit_and_guest(monkeypatch):
    with pytest.raises(ValueError):
        ManageSettings(ip_max_attempts=0)
    with pytest.raises(ValueError):
        ManageSettings(guest_max_per_hour=0)
    with pytest.raises(ValueError):
        ManageSettings(guest_max_per_day=0)
    assert ManageSettings(guest_venue_slug="   ").guest_venue_slug is None
    assert ManageSettings(guest_venue_slug=" Quan-Demo ").guest_venue_slug == "quan-demo"

    monkeypatch.setenv("MANAGE_IP_MAX_ATTEMPTS", "12")
    monkeypatch.setenv("MANAGE_GUEST_VENUE_SLUG", "  ")
    monkeypatch.setenv("MANAGE_GUEST_MAX_PER_HOUR", "50")
    monkeypatch.setenv("MANAGE_GUEST_MAX_PER_DAY", "400")
    loaded = ManageSettings.from_env()
    assert loaded.ip_max_attempts == 12
    assert loaded.guest_venue_slug is None
    assert loaded.guest_max_per_hour == 50
    assert loaded.guest_max_per_day == 400


def test_throttle_uses_trusted_proxy_xff_with_separate_quotas(tmp_path):
    clock = Clock()
    app = create_app(
        ManageSettings(
            database_url=f"sqlite:///{tmp_path / 'proxy.db'}",
            trusted_proxies=("10.0.0.0/8",),
            ip_max_attempts=3,
        ),
        clock,
    )
    with TestClient(app, base_url="http://127.0.0.1"):
        first = web(app, "10.0.0.5", {"X-Forwarded-For": "203.0.113.10"})
        second = web(app, "10.0.0.5", {"X-Forwarded-For": "203.0.113.11"})
        wrong = secrets.token_urlsafe(12)

        for _ in range(3):
            assert first.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 401
        assert first.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 429

        # IP thứ hai sau cùng proxy có hạn mức độc lập.
        for _ in range(3):
            assert second.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 401
        assert second.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 429


def test_throttle_ignores_spoofed_xff_without_trusted_proxy(tmp_path):
    clock = Clock()
    wrong = secrets.token_urlsafe(12)

    app_untrusted = create_app(
        ManageSettings(database_url=f"sqlite:///{tmp_path / 'no_proxy.db'}", ip_max_attempts=3),
        clock,
    )
    with TestClient(app_untrusted, base_url="http://127.0.0.1"):
        for idx in range(3):
            client = web(app_untrusted, OUTSIDE_IP, {"X-Forwarded-For": f"203.0.113.{idx + 1}"})
            assert client.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 401
        spoofed = web(app_untrusted, OUTSIDE_IP, {"X-Forwarded-For": "203.0.113.99"})
        assert spoofed.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 429

    # Kể cả khi có khai proxy tin cậy, XFF giả từ nguồn không phải proxy vẫn bị bỏ qua.
    app_with_proxy = create_app(
        ManageSettings(
            database_url=f"sqlite:///{tmp_path / 'wrong_peer.db'}",
            trusted_proxies=("10.0.0.0/8",),
            ip_max_attempts=3,
        ),
        clock,
    )
    with TestClient(app_with_proxy, base_url="http://127.0.0.1"):
        for idx in range(3):
            client = web(app_with_proxy, OUTSIDE_IP, {"X-Forwarded-For": f"203.0.113.{idx + 10}"})
            assert client.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 401
        spoofed = web(app_with_proxy, OUTSIDE_IP, {"X-Forwarded-For": "203.0.113.199"})
        assert spoofed.post("/api/auth/login", json={"login": "nobody", "password": wrong}).status_code == 429


def test_hash_password_limits_concurrent_scrypt_calls(monkeypatch):
    lock = threading.Lock()
    active = 0
    peak = 0

    def fake_scrypt(password, *, salt, n, r, p, dklen=32):
        nonlocal active, peak
        with lock:
            active += 1
            peak = max(peak, active)
        time.sleep(0.02)
        with lock:
            active -= 1
        return b"\x01" * dklen

    monkeypatch.setattr(security.hashlib, "scrypt", fake_scrypt)
    passwords = [secrets.token_urlsafe(12) for _ in range(12)]
    with ThreadPoolExecutor(max_workers=12) as pool:
        hashes = list(pool.map(security.hash_password, passwords))
    assert len(hashes) == 12
    assert 1 <= peak <= security.MAX_CONCURRENT_HASHES

    peak = 0
    with ThreadPoolExecutor(max_workers=12) as pool:
        results = list(pool.map(lambda pair: security.verify_password(pair[0], pair[1]), zip(passwords, hashes)))
    assert all(results)
    assert 1 <= peak <= security.MAX_CONCURRENT_HASHES


# ---------- Task 2: API khách mời ----------


def test_guest_disabled_by_default(tmp_path):
    clock = Clock()
    app = create_app(ManageSettings(database_url=f"sqlite:///{tmp_path / 'default.db'}"), clock)
    with TestClient(app, base_url="http://127.0.0.1") as client:
        seed_venues(app, START.replace(tzinfo=None))
        pub = client.get("/api/public/guest")
        assert pub.status_code == 200 and pub.json() == {"enabled": False, "venue_name": None}
        res = client.post("/api/auth/guest", json={"nickname": "Minh Anh"})
        assert res.status_code == 404


def test_guest_join_properties_isolation_and_audit(guest_env):
    app, demo_id, other_id = guest_env["app"], guest_env["demo"], guest_env["other"]
    pub = web(app).get("/api/public/guest")
    assert pub.status_code == 200 and pub.json() == {"enabled": True, "venue_name": "Quán Demo"}

    guest, res = join_guest(app, "  Minh   Anh  ")
    assert res.status_code == 201, res.text
    body = res.json()
    assert body["role"] == "customer"
    assert body["is_guest"] is True
    assert body["display_name"] == "Minh Anh"
    assert body["venue"]["slug"] == "quan-demo" and body["venue"]["id"] == demo_id
    assert body["login"].startswith(GUEST_PREFIX) and len(body["login"]) == len(GUEST_PREFIX) + 12
    assert body["csrf_token"]
    cookie = res.headers["set-cookie"].lower()
    assert "httponly" in cookie and "samesite=lax" in cookie and f"max-age={GUEST_SESSION_HOURS * 3600}" in cookie

    assert guest.get("/api/auth/me").json()["is_guest"] is True
    assert guest_env["owner"].get("/api/auth/me").json()["is_guest"] is False
    assert guest_env["cust"].get("/api/auth/me").json()["is_guest"] is False

    # Cô lập quán và vai trò như luật cũ.
    assert guest.get(f"/api/venues/{demo_id}").status_code == 200
    assert guest.get(f"/api/venues/{other_id}").status_code == 404
    assert guest.get(f"/api/venues/{other_id}/my/game").status_code == 404
    assert guest.get(f"/api/venues/{demo_id}/tables").status_code == 403

    with Session(app.state.engine) as db:
        row = db.scalar(select(User).where(User.login == body["login"]))
        assert row is not None and row.password_hash == GUEST_PASSWORD_HASH and is_guest(row)
        owner_row = db.scalar(select(User).where(User.login == "owner-demo"))
        cust_row = db.scalar(select(User).where(User.login == "0901111111"))
        assert not is_guest(owner_row) and not is_guest(cust_row)
        actions = [a.action for a in db.scalars(select(AuditLog))]
        assert "guest_joined" in actions


def test_guest_cannot_login_with_password_or_change_password(guest_env):
    app = guest_env["app"]
    guest, res = join_guest(app, "Người Chơi")
    login_id = res.json()["login"]

    anon = web(app)
    for attempt in (secrets.token_urlsafe(12), GUEST_PASSWORD_HASH):
        r = anon.post("/api/auth/login", json={"login": login_id, "password": attempt, "venue_slug": "quan-demo"})
        assert r.status_code == 401
    assert anon.post("/api/auth/login", json={"login": login_id, "password": GUEST_PASSWORD_HASH}).status_code == 401

    new_pwd = "N" + secrets.token_urlsafe(16)
    change = guest.post("/api/auth/change-password", json={"current_password": GUEST_PASSWORD_HASH, "new_password": new_pwd})
    assert change.status_code == 403


def test_guest_disabled_when_venue_suspended(guest_env):
    app, demo_id = guest_env["app"], guest_env["demo"]
    guest, res = join_guest(app, "Khách Tạm")
    assert res.status_code == 201

    with Session(app.state.engine) as db:
        db.get(Venue, demo_id).status = "SUSPENDED"
        db.commit()

    assert web(app).get("/api/public/guest").json() == {"enabled": False, "venue_name": None}
    assert web(app).post("/api/auth/guest", json={"nickname": "Khách Mới"}).status_code == 404
    assert guest.get("/api/auth/me").status_code == 401


@pytest.mark.parametrize("bad", ["   ", "A", "a" * 25, "Minh\x07Anh", "Minh\nAnh", "\u200bAn"])
def test_guest_rejects_invalid_nicknames(guest_env, bad):
    _, res = join_guest(guest_env["app"], bad)
    assert res.status_code == 400
    assert res.json().get("detail")


@pytest.mark.parametrize("good", ["An", "a" * 24])
def test_guest_accepts_boundary_nicknames(guest_env, good):
    _, res = join_guest(guest_env["app"], good)
    assert res.status_code == 201
    assert res.json()["display_name"] == good


def test_guest_hourly_and_daily_caps_without_ip_throttle(tmp_path):
    clock = Clock()
    app = create_app(
        ManageSettings(
            database_url=f"sqlite:///{tmp_path / 'caps.db'}",
            ip_max_attempts=1,
            guest_venue_slug="quan-demo",
            guest_max_per_hour=2,
            guest_max_per_day=3,
        ),
        clock,
    )
    with TestClient(app, base_url="http://127.0.0.1"):
        seed_venues(app, START.replace(tzinfo=None))

        # Cùng một IP vượt ip_max_attempts=1 vẫn tạo được 2 khách vì không áp throttle theo IP.
        assert join_guest(app, "Khách 1", ip=OUTSIDE_IP)[1].status_code == 201
        assert join_guest(app, "Khách 2", ip=OUTSIDE_IP)[1].status_code == 201
        assert join_guest(app, "Khách 3", ip=OUTSIDE_IP)[1].status_code == 429  # chạm trần giờ

        clock.advance(minutes=61)
        assert join_guest(app, "Khách 3", ip=OUTSIDE_IP)[1].status_code == 201
        assert join_guest(app, "Khách 4", ip=OUTSIDE_IP)[1].status_code == 429  # chạm trần ngày (3)

        clock.advance(hours=24)
        assert join_guest(app, "Khách 5", ip=OUTSIDE_IP)[1].status_code == 201


def test_guest_session_lasts_seven_days(guest_env):
    app, clock = guest_env["app"], guest_env["clock"]
    guest, res = join_guest(app, "Chơi Lâu")
    assert res.status_code == 201

    clock.advance(hours=13)
    assert guest.get("/api/auth/me").status_code == 200
    assert guest_env["cust"].get("/api/auth/me").status_code == 401  # khách thường hết hạn sau 12 giờ

    clock.advance(hours=GUEST_SESSION_HOURS - 13, minutes=1)
    assert guest.get("/api/auth/me").status_code == 401


def test_disabling_guest_config_invalidates_existing_guest_sessions(tmp_path):
    clock = Clock()
    db_url = f"sqlite:///{tmp_path / 'toggle.db'}"

    app1 = create_app(ManageSettings(database_url=db_url, guest_venue_slug="quan-demo"), clock)
    with TestClient(app1, base_url="http://127.0.0.1"):
        seed_venues(app1, START.replace(tzinfo=None))
        guest, res = join_guest(app1, "Khách Cũ")
        assert res.status_code == 201
        token = guest.cookies.get(COOKIE)
        assert token

    app2 = create_app(ManageSettings(database_url=db_url, guest_venue_slug=None), clock)
    with TestClient(app2, base_url="http://127.0.0.1") as c2:
        c2.cookies.set(COOKIE, token)
        assert c2.get("/api/auth/me").status_code == 401

    app3 = create_app(ManageSettings(database_url=db_url, guest_venue_slug="quan-khac"), clock)
    with TestClient(app3, base_url="http://127.0.0.1") as c3:
        c3.cookies.set(COOKIE, token)
        assert c3.get("/api/auth/me").status_code == 401


def test_guest_checkin_modes_and_regular_customer_unchanged(guest_env):
    app, demo_id, owner, cust = guest_env["app"], guest_env["demo"], guest_env["owner"], guest_env["cust"]
    v = f"/api/venues/{demo_id}"

    # Chế độ wifi, chưa cài mạng wifi nào: khách mời vẫn check-in qua luôn.
    assert owner.put(f"{v}/game-settings", json={**SETTINGS, "checkin_mode": "wifi"}).status_code == 200
    g_wifi, _ = join_guest(app, "Khách Wifi")
    assert g_wifi.get(f"{v}/my/game").json()["needs_code"] is False
    first = g_wifi.post(f"{v}/my/checkin", json={})
    assert first.status_code == 200 and first.json()["already_checked_in"] is False and first.json()["points_added"] == 10
    again = g_wifi.post(f"{v}/my/checkin", json={})
    assert again.status_code == 200 and again.json()["already_checked_in"] is True and again.json()["points_added"] == 0
    with Session(app.state.engine) as db:
        assert db.scalar(select(Checkin.method).order_by(Checkin.id.desc())) == "guest"

    # Chế độ code: khách thường không có mã vẫn 403; khách mời qua luôn và needs_code=False.
    assert owner.put(f"{v}/game-settings", json={**SETTINGS, "checkin_mode": "code"}).status_code == 200
    assert cust.get(f"{v}/my/game").json()["needs_code"] is True
    assert cust.post(f"{v}/my/checkin", json={"code": None}).status_code == 403
    g_code, _ = join_guest(app, "Khách Mã")
    assert g_code.get(f"{v}/my/game").json()["needs_code"] is False
    ok_code = g_code.post(f"{v}/my/checkin", json={})
    assert ok_code.status_code == 200 and ok_code.json()["already_checked_in"] is False
    with Session(app.state.engine) as db:
        assert db.scalar(select(Checkin.method).order_by(Checkin.id.desc())) == "guest"

    # Chế độ off: khách mời vẫn bị 409.
    assert owner.put(f"{v}/game-settings", json={**SETTINGS, "checkin_mode": "off"}).status_code == 200
    g_off, _ = join_guest(app, "Khách Off")
    assert g_off.post(f"{v}/my/checkin", json={}).status_code == 409


def test_guest_cannot_book_table(guest_env):
    app, demo_id, owner = guest_env["app"], guest_env["demo"], guest_env["owner"]
    v = f"/api/venues/{demo_id}"
    table = owner.post(f"{v}/tables", json={"name": "Bàn 1", "hourly_rate": 60000}).json()
    guest, _ = join_guest(app, "Khách Đặt Bàn")
    start = (START + timedelta(hours=2)).isoformat().replace("+00:00", "Z")
    res = guest.post(f"{v}/my/bookings", json={"table_id": table["id"], "start_at": start, "duration_minutes": 60})
    assert res.status_code == 403
    assert res.json()["detail"] == "Bản chơi thử không đặt bàn."


def test_guest_checkin_issues_ticket_and_can_spin(guest_env):
    app, demo_id, owner = guest_env["app"], guest_env["demo"], guest_env["owner"]
    v = f"/api/venues/{demo_id}"
    assert owner.put(f"{v}/game-settings", json=SETTINGS).status_code == 200
    assert owner.put(f"{v}/wheel", json={"prizes": WHEEL}).status_code == 200

    guest, _ = join_guest(app, "Khách Quay")
    checked = guest.post(f"{v}/my/checkin", json={})
    assert checked.status_code == 200
    ticket_id = checked.json()["ticket_id"]
    assert ticket_id is not None

    spun = guest.post(f"{v}/my/spins/{ticket_id}/spin")
    assert spun.status_code == 200
    body = spun.json()
    assert body["duplicate"] is False and body["prize"]["kind"] in ("points", "nothing")

    again = guest.post(f"{v}/my/spins/{ticket_id}/spin")
    assert again.status_code == 200 and again.json()["duplicate"] is True


def test_guest_gets_checkin_hint_even_when_wifi_network_is_missing(guest_env):
    """Chế độ mặc định 'wifi' chưa khai mạng vẫn phải nhắc khách mời, vì họ check-in được."""
    client, _ = join_guest(guest_env["app"])
    kinds = [hint["kind"] for hint in client.get("/api/hints").json()["hints"]]
    assert "checkin_today" in kinds
