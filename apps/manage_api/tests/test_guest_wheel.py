"""Admin chỉnh quà chơi thử, xem trước công khai, và khách chơi thử không bị giới hạn quà theo ngày."""
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api import security
from apps.manage_api.models import User, WheelDailyPlan
from apps.manage_api.tests.test_guest import (OWNER_PASSWORD, SETTINGS, START, guest_env, join_guest, sign_in, web)  # noqa: F401

ALL_WIN = [
    {"name": "+5 điểm", "kind": "points", "value": 5, "weight_bp": 10000},
    {"name": "Chúc may mắn", "kind": "nothing", "weight_bp": 0},
]


def admin_client(app):
    with Session(app.state.engine) as db:
        db.add(User(role="platform_admin", login="root-admin", display_name="Admin",
                    password_hash=security.hash_password(OWNER_PASSWORD), created_at=START.replace(tzinfo=None)))
        db.commit()
    return sign_in(app, "root-admin")


def test_admin_edits_guest_wheel_and_public_sees_prizes_without_odds(guest_env):
    app = guest_env["app"]
    admin = admin_client(app)
    before = admin.get("/api/admin/guest-wheel")
    assert before.status_code == 200 and before.json()["enabled"] is True and before.json()["prizes"] == []

    saved = admin.put("/api/admin/guest-wheel", json={"wheel_enabled": True, "prizes": ALL_WIN})
    assert saved.status_code == 200, saved.text
    assert [p["percent"] for p in saved.json()["prizes"]] == [100, 0]

    public = web(app).get("/api/public/guest/wheel").json()["prizes"]
    assert [p["name"] for p in public] == ["+5 điểm", "Chúc may mắn"]
    assert all("weight_bp" not in p and "stock" not in p for p in public)

    admin.put("/api/admin/guest-wheel", json={"wheel_enabled": False, "prizes": ALL_WIN})
    assert web(app).get("/api/public/guest/wheel").json()["prizes"] == []


def test_admin_wheel_rules_and_permissions(guest_env):
    app = guest_env["app"]
    admin = admin_client(app)
    bad = [dict(ALL_WIN[0], weight_bp=5000), ALL_WIN[1]]
    assert admin.put("/api/admin/guest-wheel", json={"wheel_enabled": True, "prizes": bad}).status_code == 400
    assert guest_env["owner"].get("/api/admin/guest-wheel").status_code == 403
    assert guest_env["cust"].put("/api/admin/guest-wheel", json={"wheel_enabled": True, "prizes": ALL_WIN}).status_code == 403


def test_guests_are_not_capped_by_daily_prize_limit(guest_env):
    app, demo = guest_env["app"], guest_env["demo"]
    owner = guest_env["owner"]
    capped = dict(SETTINGS, min_daily_prizes=0, max_daily_prizes=0)
    assert owner.put(f"/api/venues/{demo}/game-settings", json=capped).status_code == 200
    assert owner.put(f"/api/venues/{demo}/wheel", json={"prizes": ALL_WIN}).status_code == 200

    for index in range(3):
        guest, _ = join_guest(app, f"Khách {index}")
        ticket = guest.post(f"/api/venues/{demo}/my/checkin", json={}).json()["ticket_id"]
        assert guest.get(f"/api/venues/{demo}/my/game").json()["wheel"]["daily_guarantee"] is False
        result = guest.post(f"/api/venues/{demo}/my/spins/{ticket}/spin")
        assert result.json()["prize"]["kind"] == "points", result.text
    with Session(app.state.engine) as db:
        assert db.scalar(select(WheelDailyPlan)) is None
