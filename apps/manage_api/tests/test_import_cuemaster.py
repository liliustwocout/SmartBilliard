"""Nhập dữ liệu khách từ ứng dụng tích điểm cũ (cuemaster) vào một quán. Dữ liệu ở đây hoàn toàn giả."""
import base64
import hashlib
import json
from datetime import datetime, timezone

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.models import AuditLog, Checkin, CustomerGame, PointLedger, User, Venue, VenueNetwork
from apps.manage_api.security import hash_password
from scripts.import_cuemaster import convert_node_hash, import_cuemaster

NOW = datetime(2026, 12, 14, 10, 0, 0)
OLD_PASSWORD = "matkhau-cu-123"
NEW_PASSWORD = "matkhau-moi-456"


def node_hash(password: str, salt: bytes = b"0123456789abcdef") -> str:
    """Giống hashPassword của ứng dụng cũ: scrypt N=16384 r=8 p=1, khoá 64 byte, base64url không đệm."""
    key = hashlib.scrypt(password.encode(), salt=salt, n=16384, r=8, p=1, dklen=64)
    enc = lambda b: base64.urlsafe_b64encode(b).decode().rstrip("=")  # noqa: E731
    return f"scrypt${enc(salt)}${enc(key)}"


def export(**override) -> dict:
    data = {
        "source": "cuemaster",
        "customers": [
            {"id": "a1", "phone": "+84901000001", "name": "Khách Một", "password_hash": node_hash(OLD_PASSWORD),
             "status": "ACTIVE", "created_at": "2026-08-05T11:00:00", "points": 70, "streak": 2, "best_streak": 5},
            {"id": "a2", "phone": "+84901000002", "name": "Khách Hai", "password_hash": node_hash("khac-han-789"),
             "status": "ACTIVE", "created_at": "2026-08-06T11:00:00", "points": 10, "streak": 1, "best_streak": 1},
        ],
        "checkins": [
            {"id": "c1", "account_id": "a1", "day": "2026-11-08", "ip": "203.0.113.5", "created_at": "2026-11-08T02:00:00"},
            {"id": "c2", "account_id": "a1", "day": "2026-11-09", "ip": "203.0.113.5", "created_at": "2026-11-09T02:00:00"},
            {"id": "c3", "account_id": "a2", "day": "2026-11-01", "ip": None, "created_at": "2026-11-01T02:00:00"},
        ],
        "ledger": [
            {"id": "l1", "account_id": "a1", "type": "CHECK_IN", "delta": 20, "created_at": "2026-11-08T02:00:00"},
            {"id": "l2", "account_id": "a1", "type": "SPIN_REWARD", "delta": 100, "created_at": "2026-11-08T02:01:00"},
            {"id": "l3", "account_id": "a1", "type": "SPIN_PURCHASE", "delta": -50, "created_at": "2026-11-09T02:01:00"},
            {"id": "l4", "account_id": "a2", "type": "CHECK_IN", "delta": 10, "created_at": "2026-11-01T02:00:00"},
        ],
        "networks": [{"cidr": "203.0.113.0/24", "label": "Wifi quán"}, {"cidr": "10.0.0.0/8", "label": "quá rộng"}],
        "rewards": [{"name": "Nước suối", "type": "PRODUCT", "points": 0, "spins": 0, "active": True}],
        "unused_spins": 3,
        "unredeemed_rewards": 1,
    }
    data.update(override)
    return data


@pytest.fixture
def env(tmp_path):
    path = tmp_path / "manage.db"
    app = create_app(ManageSettings(database_url=f"sqlite:///{path}"), clock=lambda: NOW.replace(tzinfo=timezone.utc))
    with TestClient(app, base_url="http://127.0.0.1"):
        with Session(app.state.engine) as db:
            venue = Venue(name="Quán Thử", slug="quan-thu", created_at=NOW)
            other = Venue(name="Quán Khác", slug="quan-khac", created_at=NOW)
            db.add_all([venue, other])
            db.flush()
            # Khách đã đăng ký ở SmartBilliard trùng số với khách cũ a2.
            db.add(User(role="customer", login="0901000002", display_name="Hai Mới", password_hash=hash_password(NEW_PASSWORD),
                        venue_id=venue.id, created_at=NOW))
            db.commit()
        yield app, path


def write(tmp_path, data) -> str:
    target = tmp_path / "export.json"
    target.write_text(json.dumps(data), encoding="utf-8")
    return str(target)


def run(app, path, tmp_path, data=None, apply=True):
    return import_cuemaster(f"sqlite:///{path}", write(tmp_path, data or export()), "quan-thu", apply=apply, now=NOW,
                            backup_dir=tmp_path / "backups")


def login(app, phone, password):
    c = TestClient(app, base_url="http://127.0.0.1")
    return c, c.post("/api/auth/login", json={"login": phone, "password": password, "venue_slug": "quan-thu"})


def test_node_hash_is_converted_to_the_local_format():
    from apps.manage_api.security import verify_password
    stored = convert_node_hash(node_hash(OLD_PASSWORD))
    assert stored.startswith("scrypt$16384$8$1$")
    assert verify_password(OLD_PASSWORD, stored) and not verify_password("sai", stored)
    with pytest.raises(ValueError):
        convert_node_hash("bcrypt$abc")


def test_dry_run_reports_without_writing(env, tmp_path):
    app, path = env
    report = run(app, path, tmp_path, apply=False)
    assert report["applied"] is False
    assert report["customers_created"] == 1 and report["customers_merged"] == 1
    assert report["checkins_added"] == 3 and report["ledger_rows"] == 4 and report["points_added"] == 80
    assert report["networks_added"] == 1 and report["networks_skipped"] == ["10.0.0.0/8"]
    assert report["not_migrated"] == {"unused_spins": 3, "unredeemed_rewards": 1, "rewards": ["Nước suối"]}
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.count()).select_from(User).where(User.role == "customer")) == 1
        assert db.scalar(select(func.count()).select_from(PointLedger)) == 0
    assert not (tmp_path / "backups").exists()


def test_apply_imports_customers_points_checkins_and_networks(env, tmp_path):
    app, path = env
    report = run(app, path, tmp_path)
    assert report["applied"] is True and list((tmp_path / "backups").glob("*.db"))
    with Session(app.state.engine) as db:
        venue = db.scalar(select(Venue).where(Venue.slug == "quan-thu"))
        one = db.scalar(select(User).where(User.login == "0901000001"))
        assert one.venue_id == venue.id and one.display_name == "Khách Một" and one.created_at == datetime(2026, 8, 5, 11)
        game = db.get(CustomerGame, (venue.id, one.id))
        assert (game.points, game.streak, game.best_streak, game.last_checkin_day) == (70, 2, 5, "2026-11-09")
        reasons = db.scalars(select(PointLedger.reason).where(PointLedger.customer_id == one.id).order_by(PointLedger.id)).all()
        assert reasons == ["legacy_checkin", "legacy_wheel", "legacy_spin_buy"]
        days = db.scalars(select(Checkin.day).where(Checkin.customer_id == one.id).order_by(Checkin.day)).all()
        assert days == ["2026-11-08", "2026-11-09"]
        assert db.scalars(select(VenueNetwork.cidr).where(VenueNetwork.venue_id == venue.id)).all() == ["203.0.113.0/24"]
        entry = db.scalar(select(AuditLog).where(AuditLog.action == "legacy_import"))
        assert entry.venue_id == venue.id and "0901000001" not in json.dumps(entry.detail)
    c, r = login(app, "0901000001", OLD_PASSWORD)
    assert r.status_code == 200
    me = c.get(f"/api/venues/{r.json()['venue']['id']}/my/game")
    assert me.status_code == 200 and me.json()["points"] == 70


def test_existing_customer_keeps_password_and_gains_old_points(env, tmp_path):
    app, path = env
    run(app, path, tmp_path)
    assert login(app, "0901000002", NEW_PASSWORD)[1].status_code == 200
    assert login(app, "0901000002", "khac-han-789")[1].status_code == 401
    with Session(app.state.engine) as db:
        two = db.scalar(select(User).where(User.login == "0901000002"))
        assert two.display_name == "Hai Mới"
        game = db.scalar(select(CustomerGame).where(CustomerGame.customer_id == two.id))
        assert game.points == 10


def test_running_twice_changes_nothing(env, tmp_path):
    app, path = env
    run(app, path, tmp_path)
    again = run(app, path, tmp_path)
    assert again["customers_created"] == 0 and again["ledger_rows"] == 0 and again["checkins_added"] == 0
    assert again["points_added"] == 0 and again["networks_added"] == 0
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.sum(CustomerGame.points))) == 80


def test_ledger_that_does_not_match_balance_stops_everything(env, tmp_path):
    app, path = env
    data = export()
    data["customers"][0]["points"] = 999
    with pytest.raises(ValueError, match="không khớp"):
        run(app, path, tmp_path, data)
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.count()).select_from(PointLedger)) == 0


def test_invalid_phone_is_skipped_and_reported(env, tmp_path):
    app, path = env
    data = export()
    data["customers"][1]["phone"] = "+1555000111"
    report = run(app, path, tmp_path, data)
    assert report["customers_skipped"] == 1 and report["customers_created"] == 1
    with Session(app.state.engine) as db:
        assert db.scalar(select(func.count()).select_from(Checkin)) == 2


def test_checkin_on_a_day_already_recorded_is_not_duplicated(env, tmp_path):
    app, path = env
    with Session(app.state.engine) as db:
        venue = db.scalar(select(Venue).where(Venue.slug == "quan-thu"))
        two = db.scalar(select(User).where(User.login == "0901000002"))
        db.add(Checkin(venue_id=venue.id, customer_id=two.id, day="2026-11-01", method="wifi", ip="1.1.1.1", created_at=NOW))
        db.commit()
    report = run(app, path, tmp_path)
    assert report["checkins_added"] == 2 and report["checkins_duplicate"] == 1


def test_unknown_venue_is_rejected(env, tmp_path):
    app, path = env
    with pytest.raises(ValueError, match="quán"):
        import_cuemaster(f"sqlite:///{path}", write(tmp_path, export()), "khong-co", apply=False, now=NOW)
