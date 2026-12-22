"""Gói theo quán: lưu gói, hết hạn về Cơ bản, máy chủ chặn tính năng ngoài gói."""
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import create_engine, select
from sqlalchemy.orm import Session

from apps.manage_api.models import AuditLog, PlaySession, User, Venue
from apps.manage_api.plans import effective_plan, feature_for_path, features_for, today_local
from apps.manage_api.schema_upgrade import _add_missing_columns
from apps.manage_api.tests.test_admin import create_venue, env  # noqa: F401  (fixture dùng chung)
from apps.manage_api.tests.test_booking import START, p, v  # noqa: F401  (fixture dùng chung)

TODAY = today_local(START)  # 22/11/2026 giờ Việt Nam


def set_plan(p, plan, expires=None, venue="a"):
    with Session(p["app"].state.engine) as db:
        row = db.get(Venue, p[venue])
        row.plan, row.plan_expires_at = plan, expires
        db.commit()


@pytest.mark.parametrize("rest, feature", [
    ("tables", None), ("tables/3/open", None), ("sessions/abc/checkout", None), ("products", None),
    ("staff", None), ("staff/4/reset-password", None), ("reports/revenue", None), ("sessions", None),
    ("my/sessions", None), ("revenue/today", None),
    ("shifts/templates", "staff_ops"), ("my/attendance/clock-in", "staff_ops"), ("attendance/manual", "staff_ops"),
    ("reports/timesheet.csv", "staff_ops"), ("payroll/2027-01", "staff_ops"), ("my/payslips", "staff_ops"),
    ("handovers/current", "staff_ops"), ("staff-settings", "staff_ops"),
    ("tax/2027", "tax"), ("tax/profile", "tax"), ("tax/2027/export.xlsx", "tax"),
    ("reports/export.csv", "report_export"),
    ("my/game", "loyalty"), ("my/spins/5/spin", "loyalty"), ("wheel", "loyalty"), ("checkin-code", "loyalty"),
    ("bookings", "booking"), ("my/bookings/3/cancel", "booking"), ("availability", "booking"), ("opening-hours", "booking"),
    ("matches", "matches"), ("matches/9/score", "matches"), ("leaderboard", "matches"), ("tables/2/qr", "matches"),
    ("tables/by-code/ABC", "matches"),
    ("matches/9/highlights", "camera_ai"), ("highlights", "camera_ai"), ("my/highlights", "camera_ai"),
    ("edge-agents", "camera_ai"), ("alert-settings", "camera_ai"), ("alerts/channels", "camera_ai"),
])
def test_feature_for_path(rest, feature):
    assert feature_for_path(rest) == feature


def test_plans_include_lower_plans_and_expiry_falls_back_to_basic():
    assert features_for("BASIC") == []
    assert set(features_for("STANDARD")) == {"staff_ops", "report_export", "loyalty", "booking", "matches", "tax"}
    assert set(features_for("PREMIUM")) == set(features_for("STANDARD")) | {"camera_ai"}
    venue = Venue(name="x", slug="x", plan="PREMIUM", plan_expires_at=TODAY)
    assert effective_plan(venue, TODAY) == "PREMIUM"  # còn hết ngày hôm nay
    assert effective_plan(venue, TODAY + timedelta(days=1)) == "BASIC"
    venue.plan_expires_at = None
    assert effective_plan(venue, TODAY + timedelta(days=999)) == "PREMIUM"


def test_basic_venue_is_blocked_from_paid_features_but_keeps_the_counter(p):
    set_plan(p, "BASIC")
    for path in ["/shifts/templates", "/game-settings", "/bookings", "/matches", "/alert-settings", "/highlights",
                 "/reports/export.csv"]:
        response = p["owner"].get(v(p, path))
        assert response.status_code == 403, path
        assert response.json()["code"] == "plan_required", path
    body = p["owner"].get(v(p, "/alert-settings")).json()
    assert body["feature"] == "camera_ai" and body["required_plan"] == "PREMIUM" and "Cao cấp" in body["detail"]
    assert p["owner"].get(v(p, "/tables")).status_code == 200
    assert p["owner"].get(v(p, "/staff")).status_code == 200
    assert p["owner"].get(v(p, "/reports/revenue")).status_code == 200
    # Quán khác (Cao cấp) không bị ảnh hưởng.
    assert p["owner_b"].get(v(p, "/alert-settings", venue="b")).status_code == 200


def test_standard_venue_gets_standard_features_only(p):
    set_plan(p, "STANDARD")
    assert p["owner"].get(v(p, "/bookings")).status_code == 200
    assert p["owner"].get(v(p, "/game-settings")).status_code == 200
    assert p["owner"].get(v(p, "/alert-settings")).status_code == 403
    assert p["owner"].get(v(p, f"/matches/1/highlights")).status_code == 403


def test_expired_plan_runs_as_basic(p):
    set_plan(p, "PREMIUM", TODAY - timedelta(days=1))
    assert p["owner"].get(v(p, "/bookings")).status_code == 403
    me = p["owner"].get("/api/auth/me").json()
    assert me["venue"]["plan"] == "PREMIUM" and me["venue"]["effective_plan"] == "BASIC" and me["venue"]["features"] == []


def test_downgrade_never_blocks_closing_an_active_session(p):
    opened = p["staff"].post(v(p, f"/tables/{p['table']['id']}/open"), json={})
    assert opened.status_code == 201
    set_plan(p, "BASIC")
    p["clock"].advance(minutes=30)
    paid = p["staff"].post(v(p, f"/sessions/{opened.json()['id']}/checkout"), json={"payment_method": "cash"})
    assert paid.status_code == 200, paid.text


def test_me_and_public_venue_show_features(p):
    set_plan(p, "STANDARD", date(2026, 12, 31))
    me = p["owner"].get("/api/auth/me").json()["venue"]
    assert me["plan"] == "STANDARD" and me["plan_expires_at"] == "2026-12-31" and "booking" in me["features"]
    assert "camera_ai" not in me["features"]
    public = p["owner"].get("/api/public/venues/quan-a").json()
    assert "booking" in public["features"] and "camera_ai" not in public["features"]


def test_admin_sets_plan_on_create_and_change_is_audited(env):
    admin, app = env
    default = create_venue(admin).json()["venue"]
    assert default["plan"] == "PREMIUM" and default["plan_expires_at"] is None and "camera_ai" in default["features"]
    body = {"name": "Quán Gói", "owner": {"login": "chu-goi", "display_name": "Chủ"}, "plan": "BASIC",
            "plan_expires_at": "2027-01-31"}
    created = admin.post("/api/admin/venues", json=body).json()["venue"]
    assert created["plan"] == "BASIC" and created["plan_expires_at"] == "2027-01-31" and created["features"] == []

    vid = created["id"]
    changed = admin.patch(f"/api/admin/venues/{vid}", json={"plan": "STANDARD"}).json()
    assert changed["plan"] == "STANDARD" and changed["plan_expires_at"] == "2027-01-31"  # không gửi hạn thì giữ hạn
    cleared = admin.patch(f"/api/admin/venues/{vid}", json={"plan_expires_at": None}).json()
    assert cleared["plan_expires_at"] is None
    assert admin.patch(f"/api/admin/venues/{vid}", json={"plan": "GOLD"}).status_code == 422
    assert admin.patch(f"/api/admin/venues/{vid}", json={"plan_expires_at": "31/01/2027"}).status_code == 422
    with Session(app.state.engine) as db:
        details = list(db.scalars(select(AuditLog.detail).where(AuditLog.action == "venue_plan_changed")))
    assert details == [{"plan": ["BASIC", "STANDARD"]}, {"plan_expires_at": ["2027-01-31", None]}]


def test_old_database_gets_plan_columns_as_premium(tmp_path):
    engine = create_engine(f"sqlite:///{tmp_path / 'old.db'}")
    with engine.begin() as conn:
        conn.exec_driver_sql("CREATE TABLE venues (id INTEGER PRIMARY KEY, name VARCHAR(120))")
        conn.exec_driver_sql("INSERT INTO venues VALUES (1, 'Quán cũ')")
    with engine.connect() as conn:
        _add_missing_columns(conn)
        _add_missing_columns(conn)
        assert conn.exec_driver_sql("SELECT id, plan, plan_expires_at FROM venues").all() == [(1, "PREMIUM", None)]


def test_admin_analytics_counts_without_venue_money(env):
    admin, app = env
    basic = admin.post("/api/admin/venues", json={"name": "Quán Một", "owner": {"login": "chu-1", "display_name": "A"},
                                                  "plan": "BASIC"}).json()["venue"]
    std = admin.post("/api/admin/venues", json={"name": "Quán Hai", "owner": {"login": "chu-2", "display_name": "B"},
                                                "plan": "STANDARD", "plan_expires_at": "2026-11-30"}).json()["venue"]
    prem = create_venue(admin, name="Quán Ba", owner="chu-3").json()["venue"]
    off = admin.post("/api/admin/venues", json={"name": "Quán Bốn", "owner": {"login": "chu-4", "display_name": "D"},
                                                "plan": "PREMIUM"}).json()["venue"]
    admin.patch(f"/api/admin/venues/{off['id']}", json={"status": "SUSPENDED"})
    old = admin.post("/api/admin/venues", json={"name": "Quán Năm", "owner": {"login": "chu-5", "display_name": "E"},
                                                "plan": "STANDARD", "plan_expires_at": "2026-11-01"}).json()["venue"]
    now = datetime(2026, 11, 22, 3, 0)
    with Session(app.state.engine) as db:
        from apps.manage_api.models import BilliardTable
        table = BilliardTable(venue_id=prem["id"], name="B1", hourly_rate=60000, created_at=now)
        db.add(table)
        db.flush()
        owner_id = db.scalar(select(User.id).where(User.venue_id == prem["id"], User.role == "owner"))
        for i, hours_ago in enumerate([1, 2, 30]):
            db.add(PlaySession(id=f"s{i}", venue_id=prem["id"], table_id=table.id, started_at=now - timedelta(hours=hours_ago),
                               rate_snapshot=60000, status="PAID", total_amount=50000, opened_by=owner_id))
        db.commit()

    body = admin.get("/api/admin/analytics?days=7").json()
    assert body["venues_by_plan"] == {"BASIC": 2, "STANDARD": 1, "PREMIUM": 1}  # Quán Năm hết hạn → Cơ bản
    assert body["suspended"] == 1
    assert body["mrr"] == 100000 * 2 + 200000 + 500000
    assert [r["id"] for r in body["expiring_soon"]] == [std["id"]]
    assert [r["id"] for r in body["expired"]] == [old["id"]]
    assert {r["id"] for r in body["inactive"]} == {basic["id"], std["id"], old["id"]}
    assert len(body["series"]) == 7 and body["series"][-1]["date"] == "2026-11-22"
    assert sum(d["sessions"] for d in body["series"]) == 3
    assert body["series"][-1]["new_venues"] == 5
    row = next(r for r in body["venues"] if r["id"] == prem["id"])
    assert row["sessions_30d"] == 3 and row["last_activity"].startswith("2026-11-22T02:00")
    assert "amount" not in str(body) and "revenue" not in str(body)
    assert admin.get("/api/admin/analytics?days=12").status_code == 422


def test_analytics_is_admin_only(env):
    admin, app = env
    from apps.manage_api.tests.test_admin import new_client, sign_in
    venue = create_venue(admin).json()
    owner = new_client(app)
    sign_in(owner, "chu-dai-nam", venue["owner_temp_password"])
    assert owner.get("/api/admin/analytics").status_code == 403
    assert new_client(app).get("/api/admin/analytics").status_code == 401
