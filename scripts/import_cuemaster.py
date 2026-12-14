"""Nhập khách của ứng dụng tích điểm cũ (Bi-a-Manage, tệp JSON từ legacy_export_cuemaster.sh) vào một quán.

Mặc định chỉ chạy thử: tính toàn bộ trong một giao dịch rồi huỷ, in báo cáo. Thêm --apply để ghi
(sao lưu cơ sở dữ liệu trước). Chạy lại không nhân đôi: mỗi dòng mang mã của bản ghi cũ.

  python scripts/import_cuemaster.py --json export.json --venue-slug bi-a-chu-quyet [--apply]
"""
import argparse
import base64
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from sqlalchemy import create_engine, select  # noqa: E402
from sqlalchemy.engine import make_url  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from apps.manage_api.auth import audit  # noqa: E402
from apps.manage_api.config import ManageSettings  # noqa: E402
from apps.manage_api.models import Checkin, CustomerGame, PointLedger, User, Venue, VenueNetwork  # noqa: E402
from apps.manage_api.netutil import normalize_cidr  # noqa: E402
from apps.manage_api.textutil import PHONE_RE, normalize_phone  # noqa: E402

# Tham số mặc định của crypto.scrypt trong Node (ứng dụng cũ không truyền tham số).
NODE_SCRYPT = (16384, 8, 1)
LEDGER_REASON = {
    "CHECK_IN": "legacy_checkin",
    "SPIN_REWARD": "legacy_wheel",
    "SPIN_PURCHASE": "legacy_spin_buy",
    "ADMIN_ADJUSTMENT": "legacy_adjust",
}


def _b64url(text: str) -> bytes:
    return base64.urlsafe_b64decode(text + "=" * (-len(text) % 4))


def convert_node_hash(stored: str) -> str:
    """'scrypt$<salt b64url>$<khoá b64url>' (Node) -> định dạng của security.hash_password."""
    parts = stored.split("$")
    if len(parts) != 3 or parts[0] != "scrypt" or not parts[1] or not parts[2]:
        raise ValueError("Mật khẩu cũ không đúng định dạng scrypt của Node.")
    salt, key = _b64url(parts[1]), _b64url(parts[2])
    n, r, p = NODE_SCRYPT
    return "scrypt${}${}${}${}${}".format(n, r, p, base64.b64encode(salt).decode(), base64.b64encode(key).decode())


def _when(text: str) -> datetime:
    return datetime.fromisoformat(text.rstrip("Z")).replace(tzinfo=None)


def _check_balances(data: dict) -> None:
    sums: dict[str, int] = {}
    for row in data["ledger"]:
        sums[row["account_id"]] = sums.get(row["account_id"], 0) + int(row["delta"])
    wrong = [c["id"] for c in data["customers"] if sums.get(c["id"], 0) != int(c["points"])]
    if wrong:
        raise ValueError(f"Sổ điểm cũ không khớp số dư của {len(wrong)} khách; dừng, không ghi gì.")


def _apply(db: Session, venue: Venue, data: dict, now: datetime) -> dict:
    report = {"customers_created": 0, "customers_merged": 0, "customers_skipped": 0, "ledger_rows": 0,
              "points_added": 0, "checkins_added": 0, "checkins_duplicate": 0, "networks_added": 0,
              "networks_skipped": []}
    users: dict[str, User] = {}
    for c in data["customers"]:
        phone = normalize_phone(c.get("phone") or "")
        if not PHONE_RE.fullmatch(phone):
            report["customers_skipped"] += 1
            continue
        user = db.scalar(select(User).where(User.venue_id == venue.id, User.role == "customer", User.login == phone))
        if user is None:
            user = User(role="customer", login=phone, display_name=(c.get("name") or phone).strip()[:120] or phone,
                        password_hash=convert_node_hash(c["password_hash"]), venue_id=venue.id,
                        created_at=_when(c["created_at"]))
            db.add(user)
            db.flush()
            report["customers_created"] += 1
        else:
            report["customers_merged"] += 1
        users[c["id"]] = user

    games: dict[int, CustomerGame] = {}

    def game_of(user: User) -> CustomerGame:
        if user.id not in games:
            row = db.get(CustomerGame, (venue.id, user.id))
            if row is None:
                row = CustomerGame(venue_id=venue.id, customer_id=user.id, points=0, streak=0, best_streak=0)
                db.add(row)
            games[user.id] = row
        return games[user.id]

    for row in data["ledger"]:
        user = users.get(row["account_id"])
        delta = int(row["delta"])
        if user is None or delta == 0:
            continue
        reason, ref = LEDGER_REASON.get(row["type"], "legacy"), f"cm:{row['id']}"[:60]
        if db.scalar(select(PointLedger.id).where(PointLedger.venue_id == venue.id, PointLedger.customer_id == user.id,
                                                  PointLedger.reason == reason, PointLedger.ref == ref)):
            continue
        db.add(PointLedger(venue_id=venue.id, customer_id=user.id, delta=delta, reason=reason, ref=ref,
                           created_at=_when(row["created_at"])))
        game_of(user).points += delta
        report["ledger_rows"] += 1
        report["points_added"] += delta

    last_day: dict[str, str] = {}
    for row in data["checkins"]:
        user = users.get(row["account_id"])
        if user is None:
            continue
        last_day[row["account_id"]] = max(last_day.get(row["account_id"], ""), row["day"])
        if db.scalar(select(Checkin.id).where(Checkin.venue_id == venue.id, Checkin.customer_id == user.id,
                                              Checkin.day == row["day"])):
            report["checkins_duplicate"] += 1
            continue
        db.add(Checkin(venue_id=venue.id, customer_id=user.id, day=row["day"], method="legacy",
                       ip=(row.get("ip") or "")[:45], created_at=_when(row["created_at"])))
        report["checkins_added"] += 1

    for c in data["customers"]:
        user = users.get(c["id"])
        if user is None:
            continue
        game = game_of(user)
        game.best_streak = max(game.best_streak or 0, int(c.get("best_streak") or 0))
        day = last_day.get(c["id"])
        if day and day > (game.last_checkin_day or ""):
            game.last_checkin_day = day
            game.streak = int(c.get("streak") or 0)
            game.best_streak = max(game.best_streak, game.streak)

    existing = set(db.scalars(select(VenueNetwork.cidr).where(VenueNetwork.venue_id == venue.id)))
    for net in data.get("networks", []):
        try:
            cidr = normalize_cidr(net["cidr"])
        except ValueError:
            report["networks_skipped"].append(net["cidr"])
            continue
        if cidr in existing:
            continue
        db.add(VenueNetwork(venue_id=venue.id, cidr=cidr, label=(net.get("label") or "")[:60] or None))
        existing.add(cidr)
        report["networks_added"] += 1

    report["not_migrated"] = {
        "unused_spins": int(data.get("unused_spins") or 0),
        "unredeemed_rewards": int(data.get("unredeemed_rewards") or 0),
        "rewards": [r["name"] for r in data.get("rewards", [])],
    }
    audit(db, now, "legacy_import", venue_id=venue.id, target="cuemaster",
          detail={k: v for k, v in report.items() if isinstance(v, int)})
    return report


def import_cuemaster(database_url: str, json_path: str, venue_slug: str, *, apply: bool = False,
                     now: datetime | None = None, backup_dir: Path | None = None) -> dict:
    data = json.loads(Path(json_path).read_text(encoding="utf-8"))
    if data.get("source") != "cuemaster":
        raise ValueError("Tệp không phải bản xuất cuemaster.")
    _check_balances(data)
    now = now or datetime.now(timezone.utc).replace(tzinfo=None)
    engine = create_engine(database_url)
    try:
        with Session(engine) as db:
            venue = db.scalar(select(Venue).where(Venue.slug == venue_slug.strip().lower()))
            if venue is None:
                raise ValueError(f"Không tìm thấy quán '{venue_slug}'.")
            if apply:
                from scripts.manage_backup import backup_database
                db_path = Path(make_url(database_url).database)
                backup_database(db_path, backup_dir or db_path.parent / "backups")
            report = _apply(db, venue, data, now)
            if apply:
                db.commit()
            else:
                db.rollback()
            report["applied"] = apply
            report["venue"] = venue.slug
            return report
    finally:
        engine.dispose()


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--json", required=True, help="Tệp JSON do legacy_export_cuemaster.sh tạo")
    parser.add_argument("--venue-slug", required=True, help="Địa chỉ quán nhận dữ liệu, ví dụ bi-a-chu-quyet")
    parser.add_argument("--apply", action="store_true", help="Ghi thật (mặc định chỉ chạy thử)")
    parser.add_argument("--db-url", help="Mặc định lấy từ MANAGE_DATABASE_URL")
    args = parser.parse_args()
    url = args.db_url or ManageSettings.from_env().database_url
    try:
        report = import_cuemaster(url, args.json, args.venue_slug, apply=args.apply)
    except ValueError as exc:
        print(f"Lỗi: {exc}", file=sys.stderr)
        sys.exit(1)
    print(json.dumps(report, ensure_ascii=False, indent=2))
    if not args.apply:
        print("Chạy thử: chưa ghi gì. Thêm --apply để ghi.")


if __name__ == "__main__":
    main()
