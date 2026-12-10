"""Tạo CSDL mẫu cho quay video giới thiệu (chỉ phòng quản lý: luồng chủ quán + khách hàng).

Dữ liệu được sinh bằng cách gọi chính API của phòng quản lý với đồng hồ giả lập, nên giờ chơi,
tiền, điểm, vòng quay và Elo đều do backend tính như thật. Tên quán, tên khách và số điện thoại
đều là dữ liệu bịa, không lấy từ hồ sơ thật.

Ghi vào tệp riêng (mặc định data/video_demo.db), không đụng data/manage.db.

Chạy:
    .venv/Scripts/python scripts/seed_video_demo.py            # tạo mới (báo lỗi nếu tệp đã có)
    .venv/Scripts/python scripts/seed_video_demo.py --force    # xoá và tạo lại đúng tệp video_demo.db
Rồi chạy API với MANAGE_DATABASE_URL=sqlite:///./data/video_demo.db
"""
from __future__ import annotations

import argparse
import random
import sys
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from pathlib import Path
from zoneinfo import ZoneInfo

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402
from sqlalchemy.orm import Session  # noqa: E402

from apps.manage_api.config import ManageSettings  # noqa: E402
from apps.manage_api.main import create_app  # noqa: E402
from apps.manage_api.models import User, Venue  # noqa: E402
from apps.manage_api.security import hash_password  # noqa: E402

TZ = ZoneInfo("Asia/Ho_Chi_Minh")
# Mật khẩu thử nghiệm cho CSDL quay video cục bộ, không dùng cho môi trường thật.
STAFF_PASSWORD = "SaoMai-Video-2026"
CUSTOMER_PASSWORD = "Khach-Video-2026"
WIFI_IP = "203.0.113.20"
VENUE = {"name": "CLB Bi-a Sao Mai", "slug": "sao-mai"}
OWNER = ("chuquan", "Anh Tuấn (chủ quán)")
STAFFS = [("thungan.lan", "Chị Lan"), ("phucvu.khoa", "Khoa")]

TABLES = [
    ("Bàn 01", "pool", 60000), ("Bàn 02", "pool", 60000), ("Bàn 03", "pool", 60000), ("Bàn 04", "pool", 70000),
    ("Bàn 05", "pool", 70000), ("Bàn 06 VIP", "pool", 90000), ("Bàn 07", "carom", 55000), ("Bàn 08", "carom", 55000),
]
PRODUCTS = [
    ("Trà đá", 5000, 18), ("Nước suối Aquafina", 10000, 14), ("Sting dâu", 15000, 12), ("Red Bull", 18000, 8),
    ("Coca-Cola lon", 15000, 10), ("Pepsi lon", 15000, 7), ("Bia Tiger lon", 25000, 12), ("Bia Sài Gòn chai", 20000, 9),
    ("Cà phê sữa đá", 20000, 9), ("Bạc xỉu", 25000, 4), ("Trà chanh", 15000, 7), ("Hướng dương", 15000, 6),
    ("Khô gà lá chanh", 35000, 3), ("Mì xào bò", 45000, 3), ("Thuốc lá 555", 35000, 2), ("Thuê cơ cá nhân", 20000, 1),
]
# Tên bịa, phổ biến ở Việt Nam. Trọng số = mức độ ghé quán (khách ruột ghé nhiều).
CUSTOMERS = [
    ("Nguyễn Minh Quân", 9), ("Trần Đức Huy", 8), ("Lê Hoàng Nam", 8), ("Phạm Gia Bảo", 7), ("Võ Thành Đạt", 7),
    ("Đỗ Quốc Khánh", 6), ("Bùi Anh Tú", 6), ("Hoàng Văn Long", 5), ("Đặng Tiến Phát", 5), ("Ngô Thanh Sơn", 5),
    ("Huỳnh Nhật Minh", 4), ("Phan Hữu Lộc", 4), ("Vũ Đình Trọng", 4), ("Trương Công Danh", 3), ("Lý Kiến Văn", 3),
    ("Dương Thùy Linh", 3), ("Mai Phương Thảo", 2), ("Châu Minh Khôi", 3), ("Tạ Quang Vinh", 3), ("Lâm Chí Thiện", 2),
    ("Hồ Ngọc Hải", 2), ("Kiều Văn Tâm", 2), ("Cao Bá Hưng", 2), ("Tôn Thất Phúc", 2), ("Triệu Gia Hân", 1),
    ("La Thanh Tùng", 1), ("Quách Tuấn Kiệt", 1), ("Mạc Đăng Khoa", 1), ("Lưu Hải Đăng", 1), ("Đinh Công Thắng", 1),
]
GAME_SETTINGS = {
    "checkin_mode": "wifi", "checkin_points": 10, "streak_milestones": [{"days": 3, "bonus": 20}, {"days": 7, "bonus": 60}],
    "wheel_enabled": True, "min_daily_prizes": 1, "max_daily_prizes": 4, "expected_daily_checkins": 12, "spin_expiry_days": 1,
    "code_rotation_seconds": 300,
}
WHEEL = [
    {"name": "+20 điểm", "kind": "points", "value": 20, "weight_bp": 2600},
    {"name": "+50 điểm", "kind": "points", "value": 50, "weight_bp": 900},
    {"name": "Giảm 10.000₫", "kind": "discount_vnd", "value": 10000, "weight_bp": 1200, "stock": 60, "voucher_valid_days": 14},
    {"name": "Giảm 20.000₫", "kind": "discount_vnd", "value": 20000, "weight_bp": 500, "stock": 25, "voucher_valid_days": 14},
    {"name": "Tặng 30 phút chơi", "kind": "free_minutes", "value": 30, "weight_bp": 400, "stock": 15, "voucher_valid_days": 14},
    {"name": "Chúc may mắn lần sau", "kind": "nothing", "weight_bp": 4400},
]


class Clock:
    def __init__(self, start: datetime):
        self.now = start

    def __call__(self) -> datetime:
        return self.now


@dataclass
class Customer:
    name: str
    phone: str
    weight: int
    skill: float
    id: int = 0
    client: TestClient | None = None
    login_day: object = None


@dataclass
class Event:
    at: datetime
    order: int
    kind: str
    data: dict = field(default_factory=dict)


class Seeder:
    def __init__(self, app, clock: Clock, rng: random.Random, venue_id: int):
        self.app, self.clock, self.rng, self.vid = app, clock, rng, venue_id
        self.staff_day = None
        self.owner = self.staff = None
        self.stats: dict[str, int] = {}
        self.errors: list[str] = []

    # ---------- tiện ích ----------
    def bump(self, key: str, n: int = 1) -> None:
        self.stats[key] = self.stats.get(key, 0) + n

    def web(self, ip: str = "127.0.0.1") -> TestClient:
        return TestClient(self.app, base_url="http://127.0.0.1", client=(ip, 50000))

    def login(self, login: str, password: str, slug: str | None = None, ip: str = "127.0.0.1") -> TestClient:
        c = self.web(ip)
        r = c.post("/api/auth/login", json={"login": login, "password": password, "venue_slug": slug})
        assert r.status_code == 200, r.text
        c.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        return c

    def v(self, path: str) -> str:
        return f"/api/venues/{self.vid}{path}"

    def call(self, client: TestClient, method: str, path: str, ok=(200, 201), **kw):
        r = client.request(method, self.v(path), **kw)
        if r.status_code not in ok:
            self.errors.append(f"{self.clock.now:%m-%d %H:%M} {method} {path} -> {r.status_code} {r.text[:160]}")
            return None
        return r.json() if r.content else {}

    def ensure_staff(self) -> None:
        # Phiên đăng nhập hết hạn sau 12 giờ: đăng nhập lại sau mỗi 6 giờ giả lập.
        day = self.clock.now
        if self.staff_day is None or day - self.staff_day > timedelta(hours=6):
            self.owner = self.login(OWNER[0], STAFF_PASSWORD)
            self.staff = self.login(STAFFS[0][0], STAFF_PASSWORD)
            self.staff_day = day

    def customer_client(self, cust: Customer) -> TestClient:
        day = self.clock.now
        if cust.client is None or day - cust.login_day > timedelta(hours=6):
            cust.client = self.login(cust.phone, CUSTOMER_PASSWORD, VENUE["slug"], WIFI_IP)
            cust.login_day = day
        return cust.client


def build_venue(app, start: datetime) -> int:
    naive = start.astimezone(timezone.utc).replace(tzinfo=None)
    with Session(app.state.engine) as db:
        venue = Venue(name=VENUE["name"], slug=VENUE["slug"], created_at=naive)
        db.add(venue)
        db.flush()
        pw = hash_password(STAFF_PASSWORD)
        db.add(User(role="owner", login=OWNER[0], display_name=OWNER[1], password_hash=pw, venue_id=venue.id, created_at=naive))
        db.commit()
        return venue.id


def setup_shop(s: Seeder, customers: list[Customer]) -> tuple[list[dict], list[dict]]:
    o = s.login(OWNER[0], STAFF_PASSWORD)
    for login, name in STAFFS:
        created = s.call(o, "POST", "/staff", json={"login": login, "display_name": name})
        # Đặt mật khẩu nhân viên trực tiếp (tài khoản thử nghiệm cục bộ).
        with Session(s.app.state.engine) as db:
            user = db.get(User, created["staff"]["id"])
            user.password_hash = hash_password(STAFF_PASSWORD)
            user.must_change_password = False
            db.commit()
    s.staff_day = None
    s.ensure_staff()
    o = s.owner
    tables = [s.call(o, "POST", "/tables", json={"name": n, "table_type": t, "hourly_rate": r}) for n, t, r in TABLES]
    products = []
    for name, price, weight in PRODUCTS:
        p = s.call(o, "POST", "/products", json={"name": name, "price": price})
        p["weight"] = weight
        products.append(p)
    days = [{"weekday": d, "closed": False, "open_minute": 9 * 60, "close_minute": 24 * 60 + 30} for d in range(7)]
    s.call(o, "PUT", "/opening-hours", json={"days": days})
    s.call(o, "PUT", "/booking-settings", json={"deposit_amount": 50000, "hold_minutes": 15, "refund_before_minutes": 60, "noshow_grace_minutes": 30})
    s.call(o, "PUT", "/game-settings", json=GAME_SETTINGS)
    s.call(o, "PUT", "/networks", json={"networks": [{"cidr": "203.0.113.0/24", "label": "Wifi SaoMai_5G"}]})
    s.call(o, "PUT", "/wheel", json={"prizes": WHEEL})
    # Khách tự đăng ký bằng số điện thoại trên điện thoại của mình.
    for cust in customers:
        c = s.web(WIFI_IP)
        r = c.post("/api/auth/register", json={"venue_slug": VENUE["slug"], "display_name": cust.name, "phone": cust.phone,
                                                "password": CUSTOMER_PASSWORD})
        assert r.status_code == 201, r.text
        c.headers["X-CSRF-Token"] = r.json()["csrf_token"]
        cust.id = r.json()["id"]
        cust.client, cust.login_day = c, s.clock.now
        s.bump("customers")
    return tables, products


def busy_level(local: datetime) -> float:
    """Xác suất bàn có khách theo giờ: vắng buổi sáng, đông từ 19h, cuối tuần đông hơn."""
    h = local.hour + local.minute / 60
    base = 0.12 if h < 11 else 0.22 if h < 14 else 0.3 if h < 17 else 0.55 if h < 19 else 0.85 if h < 22.5 else 0.45
    if local.weekday() >= 5:
        base = min(0.95, base * 1.3 + 0.08)
    return base


def plan_days(s: Seeder, tables: list[dict], products: list[dict], customers: list[Customer],
              first_day, days: int, now: datetime) -> list[Event]:
    rng = s.rng
    events: list[Event] = []
    n = 0
    weights = [c.weight for c in customers]
    for d in range(days):
        day = first_day + timedelta(days=d)
        for idx, table in enumerate(tables):
            # Bàn VIP và bàn carom thưa khách hơn.
            factor = 0.7 if "VIP" in table["name"] else 0.8 if table["table_type"] == "carom" else 1.0
            t = datetime(day.year, day.month, day.day, 9, rng.randint(0, 50), tzinfo=TZ)
            close = datetime(day.year, day.month, day.day, 23, 59, tzinfo=TZ) + timedelta(minutes=30)
            while t < close:
                if rng.random() < busy_level(t) * factor:
                    minutes = int(rng.choice([45, 60, 75, 90, 105, 120, 150, 180, 210]) + rng.randint(-12, 12))
                    end = min(t + timedelta(minutes=minutes), close + timedelta(minutes=20))
                    start_utc = t.astimezone(timezone.utc)
                    if start_utc >= now:
                        break
                    linked = rng.random() < 0.55
                    cust = rng.choices(customers, weights)[0] if linked else None
                    opp = None
                    if cust and rng.random() < 0.45:
                        others = [c for c in customers if c is not cust]
                        opp = rng.choices(others, [c.weight for c in others])[0]
                    booked = cust is not None and rng.random() < 0.18 and t.hour >= 17
                    items = []
                    for _ in range(rng.choice([0, 1, 1, 2, 2, 3, 4])):
                        p = rng.choices(products, [p["weight"] for p in products])[0]
                        items.append((p["id"], rng.choice([1, 1, 1, 2, 2, 3, 4])))
                    data = {"table": table, "cust": cust, "opp": opp, "items": items, "end": end.astimezone(timezone.utc),
                            "booked": booked, "minutes": minutes, "void": rng.random() < 0.012,
                            "method": "transfer" if rng.random() < 0.42 else "cash"}
                    if booked:
                        lead = timedelta(hours=rng.choice([3, 5, 8, 20]))
                        events.append(Event(start_utc - lead, n, "book", data)); n += 1
                        events.append(Event(start_utc, n, "booking_checkin", data)); n += 1
                    else:
                        events.append(Event(start_utc, n, "open", data)); n += 1
                    t = end + timedelta(minutes=rng.randint(5, 40))
                else:
                    t += timedelta(minutes=rng.randint(20, 50))
    return sorted(events, key=lambda e: (e.at, e.order))


def run_events(s: Seeder, events: list[Event], now: datetime) -> None:
    queue = list(events)
    import heapq
    heap = [(e.at, e.order, e) for e in queue]
    heapq.heapify(heap)
    counter = max((e.order for e in queue), default=0) + 1
    rng = s.rng
    while heap:
        at, _, ev = heapq.heappop(heap)
        if at >= now:
            continue  # tương lai: để nguyên (bàn đang chơi, lịch đặt sắp tới)
        s.clock.now = at
        s.ensure_staff()
        d = ev.data

        def later(when: datetime, kind: str, extra: dict | None = None) -> None:
            nonlocal counter
            heapq.heappush(heap, (when, counter, Event(when, counter, kind, {**d, **(extra or {})})))
            counter += 1

        if ev.kind == "book":
            c = s.customer_client(d["cust"])
            start = (at + (d["end"] - at)) - timedelta(minutes=d["minutes"])  # giờ hẹn
            start = d["end"] - timedelta(minutes=d["minutes"])
            duration = 60 if d["minutes"] < 90 else 120
            b = s.call(c, "POST", "/my/bookings", json={"table_id": d["table"]["id"], "start_at": start.isoformat(),
                                                        "duration_minutes": duration})
            if b:
                paid = s.call(c, "POST", f"/my/bookings/{b['id']}/deposit/mock-pay")
                d["booking_id"] = b["id"] if paid else None
                s.bump("bookings")
        elif ev.kind in ("open", "booking_checkin"):
            session = None
            if ev.kind == "booking_checkin" and d.get("booking_id"):
                res = s.call(s.staff, "POST", f"/bookings/{d['booking_id']}/check-in")
                if res and res.get("session_id"):
                    session = {"id": res["session_id"]}
            if session is None or "id" not in session:
                body = {"customer_id": d["cust"].id} if d["cust"] else {}
                session = s.call(s.staff, "POST", f"/tables/{d['table']['id']}/open", json=body)
            if not session:
                continue
            d["session_id"] = session["id"]
            s.bump("sessions")
            # Món gọi rải trong lượt chơi.
            span = (d["end"] - at).total_seconds()
            for product_id, qty in d["items"]:
                later(at + timedelta(seconds=rng.uniform(0.05, 0.85) * span), "item", {"product_id": product_id, "qty": qty})
            if d["cust"]:
                later(at + timedelta(minutes=rng.randint(1, 6)), "checkin")
                if d["opp"] and rng.random() < 0.85:
                    later(at + timedelta(minutes=rng.randint(4, 10)), "match_create")
            later(d["end"], "checkout")
        elif ev.kind == "item":
            if d.get("session_id"):
                if s.call(s.staff, "POST", f"/sessions/{d['session_id']}/items", json={"product_id": d["product_id"], "quantity": d["qty"]}):
                    s.bump("items")
        elif ev.kind == "checkin":
            c = s.customer_client(d["cust"])
            r = c.post(s.v("/my/checkin"), json={"code": None})
            if r.status_code == 200:
                s.bump("checkins")
                ticket = r.json().get("ticket_id")
                if ticket:
                    later(at + timedelta(seconds=rng.randint(20, 120)), "spin", {"ticket": ticket})
        elif ev.kind == "spin":
            c = s.customer_client(d["cust"])
            if c.post(s.v(f"/my/spins/{d['ticket']}/spin")).status_code == 200:
                s.bump("spins")
        elif ev.kind == "match_create":
            p1, p2 = d["cust"], d["opp"]
            game = "carom" if d["table"]["table_type"] == "carom" else rng.choice(["pool_8", "pool_8", "pool_9"])
            race = 15 if game == "carom" else rng.choice([5, 5, 7])
            m = s.call(s.customer_client(p1), "POST", "/matches", json={"table_id": d["table"]["id"], "game_type": game,
                                                                      "mode": "ranked", "race_to": race})
            if m and s.call(s.customer_client(p2), "POST", f"/matches/{m['id']}/join"):
                end = d["end"] - timedelta(minutes=rng.randint(3, 10))
                if end > at:
                    later(end, "match_submit", {"match_id": m["id"], "race": race})
            elif m:
                s.call(s.customer_client(p1), "POST", f"/matches/{m['id']}/cancel")
        elif ev.kind == "match_submit":
            p1, p2 = d["cust"], d["opp"]
            race = d["race"]
            p_win = p1.skill / (p1.skill + p2.skill)
            loser = rng.randint(0, race - 1)
            score = (race, loser) if rng.random() < p_win else (loser, race)
            if s.call(s.customer_client(p1), "POST", f"/matches/{d['match_id']}/submit", json={"score1": score[0], "score2": score[1]}):
                if s.call(s.customer_client(p2), "POST", f"/matches/{d['match_id']}/confirm"):
                    s.bump("matches")
        elif ev.kind == "checkout":
            if not d.get("session_id"):
                continue
            if d["void"]:
                s.call(s.owner, "POST", f"/sessions/{d['session_id']}/void", json={"reason": "Mở nhầm bàn"})
                s.bump("voided")
            elif s.call(s.staff, "POST", f"/sessions/{d['session_id']}/checkout", json={"payment_method": d["method"]}):
                s.bump("checkouts")


def upcoming_bookings(s: Seeder, tables: list[dict], customers: list[Customer], now: datetime) -> None:
    """Vài lịch đặt tối nay và ngày mai để màn đặt lịch có dữ liệu."""
    s.clock.now = now
    s.ensure_staff()
    local = now.astimezone(TZ)
    slots = []
    for day_offset, hour in [(0, 20), (0, 21), (1, 19), (1, 20), (1, 21), (2, 20)]:
        base = (local + timedelta(days=day_offset)).replace(hour=hour, minute=0, second=0, microsecond=0)
        if base > local + timedelta(minutes=45):
            slots.append(base)
    regulars = sorted(customers, key=lambda c: -c.weight)[:8]
    for i, start in enumerate(slots):
        cust = regulars[i % len(regulars)]
        table = tables[(i * 3) % 6]
        c = s.customer_client(cust)
        b = s.call(c, "POST", "/my/bookings", json={"table_id": table["id"], "start_at": start.astimezone(timezone.utc).isoformat(),
                                                    "duration_minutes": 120})
        if b and (i % 4 != 3):  # một lịch để ở trạng thái chờ cọc
            s.call(c, "POST", f"/my/bookings/{b['id']}/deposit/mock-pay")
            s.bump("upcoming_bookings")


def close_stale_bookings(s: Seeder, now: datetime) -> None:
    """Lịch đã qua giờ mà không nhận được bàn (bàn còn khách cũ): quầy đánh dấu không đến như ngoài đời."""
    s.clock.now = now
    s.ensure_staff()
    for b in s.call(s.staff, "GET", "/bookings", params={"scope": "all", "limit": 200}) or []:
        items = b
        if items.get("status") == "CONFIRMED" and datetime.fromisoformat(items["end_at"].replace("Z", "+00:00")) < now:
            if s.call(s.staff, "POST", f"/bookings/{items['id']}/no-show"):
                s.bump("no_show")


def live_tables(s: Seeder, tables: list[dict], products: list[dict], customers: list[Customer], now: datetime, count: int) -> None:
    """Mở sẵn vài bàn đang chơi (bắt đầu 15–95 phút trước) để màn hình chủ quán có bàn đang chạy giờ."""
    rng = s.rng
    if not 9 <= now.astimezone(TZ).hour <= 23:
        print("Ngoài giờ mở cửa (9h–24h): bỏ qua bước mở sẵn bàn đang chơi. Chạy lại script trong giờ mở cửa trước khi quay.")
        return
    regulars = sorted(customers, key=lambda c: -c.weight)
    for i, table in enumerate([t for t in tables if t["table_type"] == "pool"][:count]):
        s.clock.now = now - timedelta(minutes=rng.randint(15, 95))
        s.ensure_staff()
        cust = regulars[i] if i % 2 == 0 else None
        session = s.call(s.staff, "POST", f"/tables/{table['id']}/open", json={"customer_id": cust.id} if cust else {})
        if not session:
            continue
        s.bump("live_tables")
        s.clock.now += timedelta(minutes=8)
        for _ in range(rng.randint(1, 3)):
            p = rng.choices(products, [p["weight"] for p in products])[0]
            s.call(s.staff, "POST", f"/sessions/{session['id']}/items", json={"product_id": p["id"], "quantity": rng.choice([1, 2, 2, 3])})
        if cust and i == 0:
            opp = regulars[1]
            m = s.call(s.customer_client(cust), "POST", "/matches", json={"table_id": table["id"], "game_type": "pool_8",
                                                                        "mode": "ranked", "race_to": 7})
            if m:
                s.call(s.customer_client(opp), "POST", f"/matches/{m['id']}/join")
    s.clock.now = now


def main() -> None:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("--db", default="data/video_demo.db")
    ap.add_argument("--days", type=int, default=35)
    ap.add_argument("--seed", type=int, default=2026)
    ap.add_argument("--now", help="giờ giả lập của quán, ví dụ 2026-12-08T20:15+07:00 (mặc định: giờ thật). "
                    "API chạy bằng scripts/run_video_demo_api.py sẽ tiếp tục đồng hồ từ mốc này.")
    ap.add_argument("--live", type=int, default=4, help="số bàn đang chơi tại thời điểm tạo dữ liệu")
    ap.add_argument("--force", action="store_true", help="xoá tệp --db nếu đã có (chỉ tệp tên video_demo*.db)")
    args = ap.parse_args()

    path = Path(args.db).resolve()
    if path.name == "manage.db" or not path.name.startswith("video_demo"):
        sys.exit("Chỉ ghi vào tệp video_demo*.db để không đè dữ liệu thật.")
    if path.exists():
        if not args.force:
            sys.exit(f"{path} đã có. Thêm --force để tạo lại.")
        for suffix in ("", "-wal", "-shm"):
            Path(str(path) + suffix).unlink(missing_ok=True)
    path.parent.mkdir(parents=True, exist_ok=True)

    rng = random.Random(args.seed)
    real_now = datetime.now(timezone.utc).replace(microsecond=0)
    now = datetime.fromisoformat(args.now).astimezone(timezone.utc) if args.now else real_now
    clock_file = path.with_suffix(".clock.json")
    clock_file.unlink(missing_ok=True)
    first_day = (now.astimezone(TZ) - timedelta(days=args.days - 1)).date()
    start = datetime(first_day.year, first_day.month, first_day.day, 8, 0, tzinfo=TZ).astimezone(timezone.utc) - timedelta(days=1)
    clock = Clock(start)
    app = create_app(ManageSettings(database_url=f"sqlite:///{path.as_posix()}"), clock)

    prefixes = ["090", "091", "093", "094", "097", "098", "086", "088", "035", "038"]
    customers = []
    used = set()
    for name, weight in CUSTOMERS:
        while True:
            phone = rng.choice(prefixes) + "".join(str(rng.randint(0, 9)) for _ in range(7))
            if phone not in used:
                used.add(phone)
                break
        customers.append(Customer(name, phone, weight, skill=rng.uniform(0.6, 1.6) + weight * 0.05))

    with TestClient(app, base_url="http://127.0.0.1"):
        vid = build_venue(app, start)
        s = Seeder(app, clock, rng, vid)
        tables, products = setup_shop(s, customers)
        events = plan_days(s, tables, products, customers, first_day, args.days, now)
        print(f"Đang chạy {len(events)} sự kiện qua API...")
        run_events(s, events, now)
        close_stale_bookings(s, now)
        live_tables(s, tables, products, customers, now, args.live)
        upcoming_bookings(s, tables, customers, now)
    app.state.engine.dispose()
    if args.now:
        import json
        clock_file.write_text(json.dumps({"fake_now": now.isoformat(), "real_at": real_now.isoformat()}), encoding="utf-8")

    print("Xong:", ", ".join(f"{k}={v}" for k, v in sorted(s.stats.items())))
    if s.errors:
        print(f"{len(s.errors)} lời gọi bị từ chối (bình thường với vài trùng lịch). Ví dụ:")
        for line in s.errors[:40]:
            print("  ", line)
    print(f"\nCSDL: {path}")
    print(f"Chủ quán: {OWNER[0]} / {STAFF_PASSWORD}   Thu ngân: {STAFFS[0][0]} / {STAFF_PASSWORD}")
    top = sorted(customers, key=lambda c: -c.weight)[:3]
    print("Khách (đăng nhập ở #/c/sao-mai):", "; ".join(f"{c.name} {c.phone}" for c in top), f"/ {CUSTOMER_PASSWORD}")


if __name__ == "__main__":
    main()
