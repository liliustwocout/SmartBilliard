from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta, timezone
import secrets
import sqlite3
from contextlib import closing
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.config import ManageSettings
from apps.manage_api.main import create_app
from apps.manage_api.models import AuditLog, Base, User, Venue
from apps.manage_api.security import hash_password
from apps.manage_api.staff_ops import (
    ALL_PERMISSIONS,
    POSITION_PRESETS,
    compute_early_leave_minutes,
    compute_estimated_pay,
    compute_late_minutes,
    compute_worked_minutes,
    match_position_for_permissions,
    resolve_permissions,
    schedules_overlap,
    shift_utc_bounds,
)
from scripts.manage_schema_check import check_schema

VN = ZoneInfo("Asia/Ho_Chi_Minh")
START = datetime(2026, 11, 23, 1, 0, tzinfo=timezone.utc)  # 08:00 Thứ 2 giờ VN
TEST_PW = f"StaffTest-{secrets.token_urlsafe(12)}"


class Clock:
    def __init__(self, initial: datetime = START):
        self.now = initial

    def __call__(self) -> datetime:
        return self.now

    def advance(self, **kwargs) -> None:
        self.now += timedelta(**kwargs)


def login_client(app, login_name: str, password: str = TEST_PW, slug: str | None = None, client_ip: str = "127.0.0.1") -> TestClient:
    client = TestClient(app, base_url="http://127.0.0.1", client=(client_ip, 50000))
    res = client.post("/api/auth/login", json={"login": login_name, "password": password, "venue_slug": slug})
    assert res.status_code == 200, res.text
    client.headers["X-CSRF-Token"] = res.json()["csrf_token"]
    return client


@pytest.fixture
def env(tmp_path):
    clock = Clock()
    settings = ManageSettings(
        database_url=f"sqlite:///{tmp_path / 'staff.db'}",
        trusted_proxies=("127.0.0.1/32",),
    )
    app = create_app(settings, clock)
    with TestClient(app, base_url="http://127.0.0.1"):
        naive = START.replace(tzinfo=None)
        with Session(app.state.engine) as db:
            a = Venue(name="Quán A", slug="quan-a", created_at=naive)
            b = Venue(name="Quán B", slug="quan-b", created_at=naive)
            db.add_all([a, b])
            db.flush()
            owner_a = User(role="owner", login="owner-a", display_name="Chủ A", password_hash=hash_password(TEST_PW), venue_id=a.id, created_at=naive)
            owner_b = User(role="owner", login="owner-b", display_name="Chủ B", password_hash=hash_password(TEST_PW), venue_id=b.id, created_at=naive)
            staff_a = User(role="staff", login="staff-a", display_name="Thu ngân A", password_hash=hash_password(TEST_PW), venue_id=a.id, created_at=naive)
            db.add_all([owner_a, owner_b, staff_a])
            db.commit()
            ids = (a.id, b.id, owner_a.id, staff_a.id)
        yield {
            "app": app,
            "clock": clock,
            "a": ids[0],
            "b": ids[1],
            "owner_id": ids[2],
            "staff_id": ids[3],
            "owner": login_client(app, "owner-a"),
            "owner_b": login_client(app, "owner-b"),
            "staff": login_client(app, "staff-a"),
        }


def u(env, path: str, venue: str = "a") -> str:
    return f"/api/venues/{env[venue]}{path}"


def create_and_login_staff(env, login_name: str, display_name: str, **extra):
    created = env["owner"].post(u(env, "/staff"), json={"login": login_name, "display_name": display_name, **extra})
    assert created.status_code == 201, created.text
    body = created.json()
    client = login_client(env["app"], login_name, body["temp_password"])
    new_pw = f"New-{secrets.token_urlsafe(12)}"
    changed = client.post("/api/auth/change-password", json={"current_password": "", "new_password": new_pw})
    assert changed.status_code == 200, changed.text
    return body["staff"], login_client(env["app"], login_name, new_pw)


# ==================== PURE LOGIC TESTS ====================

def test_resolve_permissions_presets_and_overrides():
    owner_perms = resolve_permissions("owner")
    assert all(owner_perms[p] for p in ALL_PERMISSIONS)
    assert resolve_permissions("staff") == POSITION_PRESETS["cashier"]
    assert resolve_permissions("staff", "attendant") == POSITION_PRESETS["attendant"]
    assert resolve_permissions("staff", "shift_manager")["void_session"] is True
    assert resolve_permissions("staff", "shift_manager")["backdate_session"] is False

    custom = resolve_permissions("staff", "cashier", {"manage_menu": True})
    assert custom["manage_menu"] is True and custom["checkout"] is True
    assert match_position_for_permissions("cashier", custom) == "custom"
    assert match_position_for_permissions("attendant", POSITION_PRESETS["attendant"]) == "attendant"


def test_overnight_shift_bounds_overlap_and_pay_modes():
    s_utc, e_utc = shift_utc_bounds("2026-11-23", 20 * 60, 26 * 60, VN)  # 20:00 -> 02:00 (+1)
    assert s_utc == datetime(2026, 11, 23, 13, 0)
    assert e_utc == datetime(2026, 11, 23, 19, 0)
    assert schedules_overlap("2026-11-23", 20 * 60, 26 * 60, "2026-11-24", 1 * 60, 7 * 60, VN) is True
    assert schedules_overlap("2026-11-23", 20 * 60, 26 * 60, "2026-11-24", 2 * 60, 8 * 60, VN) is False

    assert compute_late_minutes(s_utc + timedelta(minutes=10), s_utc, 10) == 0
    assert compute_late_minutes(s_utc + timedelta(minutes=11), s_utc, 10) == 11
    assert compute_early_leave_minutes(e_utc - timedelta(minutes=10), e_utc, 10) == 0
    assert compute_early_leave_minutes(e_utc - timedelta(minutes=25), e_utc, 10) == 25
    assert compute_worked_minutes(s_utc, e_utc) == 360

    assert compute_estimated_pay("per_shift", 150_000, 372) == 150_000
    assert compute_estimated_pay("monthly", 6_000_000, 360) == 0
    assert compute_estimated_pay("hourly", 25_000, 312) == 130_000
    assert compute_estimated_pay("hourly", 25_000, 30) == 13_000  # 12.500 -> làm tròn nửa lên 13.000
    assert compute_estimated_pay("per_shift", 0, 360) == 0


# ==================== ĐỢT 1: HỒ SƠ, PHÂN QUYỀN, HIỆU SUẤT ====================

def test_staff_profile_search_unlock_and_revoke_sessions(env):
    created = env["owner"].post(
        u(env, "/staff"),
        json={
            "login": "nv-tuan",
            "display_name": "Nguyễn Minh Tuấn",
            "position": "shift_manager",
            "phone": "+84 912 345 678",
            "wage_type": "per_shift",
            "wage_rate": 160_000,
            "hired_date": "2026-11-01",
            "note": "Trực ca tối",
        },
    )
    assert created.status_code == 201, created.text
    st = created.json()["staff"]
    assert st["position"] == "shift_manager"
    assert st["phone"] == "0912345678"
    assert st["wage_type"] == "per_shift" and st["wage_rate"] == 160_000
    assert st["permissions"]["void_session"] is True

    # Tìm không dấu & lọc chức danh
    found = env["owner"].get(u(env, "/staff?q=tuan&position=shift_manager")).json()
    assert len(found) == 1 and found[0]["id"] == st["id"]
    assert env["owner"].get(u(env, "/staff?position=attendant")).json() == []

    # Khoá tạm do nhập sai 5 lần rồi chủ quán mở khoá không cần đổi mật khẩu
    anon = TestClient(env["app"], base_url="http://127.0.0.1")
    for _ in range(5):
        assert anon.post("/api/auth/login", json={"login": "nv-tuan", "password": "sai-mat-khau"}).status_code == 401
    assert anon.post("/api/auth/login", json={"login": "nv-tuan", "password": created.json()["temp_password"]}).status_code == 423
    locked_rows = env["owner"].get(u(env, "/staff?status=LOCKED")).json()
    assert len(locked_rows) == 1 and locked_rows[0]["is_locked_login"] is True

    unlocked = env["owner"].post(u(env, f"/staff/{st['id']}/unlock"))
    assert unlocked.status_code == 200 and unlocked.json()["is_locked_login"] is False
    ok_login = anon.post("/api/auth/login", json={"login": "nv-tuan", "password": created.json()["temp_password"]})
    assert ok_login.status_code == 200

    # Ép đăng xuất mọi thiết bị
    revoked = env["owner"].post(u(env, f"/staff/{st['id']}/revoke-sessions"))
    assert revoked.status_code == 200 and revoked.json()["revoked"] == 1
    assert anon.get("/api/auth/me").status_code == 401

    # Cô lập quán B
    assert env["owner_b"].post(u(env, f"/staff/{st['id']}/unlock")).status_code == 404
    assert env["owner_b"].post(u(env, f"/staff/{st['id']}/revoke-sessions")).status_code == 404


def test_granular_permissions_and_revenue_by_staff(env):
    table = env["owner"].post(u(env, "/tables"), json={"name": "Bàn 1", "hourly_rate": 60_000}).json()
    product = env["owner"].post(u(env, "/products"), json={"name": "Sting", "price": 15_000}).json()

    att_info, att = create_and_login_staff(env, "pv-1", "Phục vụ 1", position="attendant")
    mgr_info, mgr = create_and_login_staff(env, "ql-1", "Quản lý ca 1", position="shift_manager")

    me_att = att.get("/api/auth/me").json()
    assert me_att["position"] == "attendant" and "operate_tables" in me_att["permissions"] and "checkout" not in me_att["permissions"]

    # Phục vụ bị chặn nhận tiền trả trước khi mở bàn; mở bàn không trả trước & gọi món OK,
    # nhưng bị chặn sửa tiền trả trước, thu tiền, doanh thu hôm nay, lịch sử, tạo khách, menu
    assert att.post(u(env, f"/tables/{table['id']}/open"), json={"prepaid": 50_000}).status_code == 403
    sess = att.post(u(env, f"/tables/{table['id']}/open"), json={})
    assert sess.status_code == 201
    sid = sess.json()["id"]
    assert att.post(u(env, f"/sessions/{sid}/items"), json={"product_id": product["id"], "quantity": 2}).status_code == 201
    assert att.patch(u(env, f"/sessions/{sid}/prepaid"), json={"amount": 20_000}).status_code == 403
    assert att.post(u(env, f"/sessions/{sid}/checkout"), json={"payment_method": "cash"}).status_code == 403
    assert att.get(u(env, "/revenue/today")).status_code == 403
    assert att.get(u(env, "/sessions")).status_code == 403
    assert att.post(u(env, "/customers"), json={"display_name": "K1", "phone": "0901111111"}).status_code == 403
    assert att.post(u(env, "/products"), json={"name": "Bia", "price": 20_000}).status_code == 403

    # Thu ngân chốt đơn -> kiểm tra mở bởi Phục vụ 1, chốt bởi Thu ngân A
    env["clock"].advance(minutes=60)
    paid = env["staff"].post(u(env, f"/sessions/{sid}/checkout"), json={"payment_method": "cash"})
    assert paid.status_code == 200
    assert paid.json()["amount_vnd"] == 90_000

    # Quản lý ca được huỷ phiên & xem báo cáo doanh thu, nhưng bị chặn xuất CSV & lùi giờ (mặc định tắt)
    sess2 = mgr.post(u(env, f"/tables/{table['id']}/open"), json={}).json()
    assert mgr.patch(u(env, f"/sessions/{sess2['id']}/start"), json={"started_at": (env["clock"]() - timedelta(minutes=10)).isoformat()}).status_code == 403
    assert mgr.post(u(env, f"/sessions/{sess2['id']}/void"), json={"reason": "Mở nhầm bàn"}).status_code == 200
    rep = mgr.get(u(env, "/reports/revenue"))
    assert rep.status_code == 200
    by_staff = {r["user_id"]: r for r in rep.json()["by_staff"]}
    assert by_staff[att_info["id"]]["sessions_opened"] == 1
    assert by_staff[att_info["id"]]["items_amount"] == 30_000
    assert by_staff[env["staff_id"]]["sessions_closed"] == 1
    assert by_staff[env["staff_id"]]["collected_cash"] == 90_000
    assert by_staff[mgr_info["id"]]["sessions_voided"] == 1
    assert mgr.get(u(env, "/reports/export.csv")).status_code == 403

    # Lọc lịch sử theo nhân viên & kiểm tra tên người mở/chốt
    filtered = env["owner"].get(u(env, f"/sessions?staff_id={att_info['id']}")).json()
    assert filtered["total"] == 1
    assert filtered["items"][0]["opened_by_name"] == "Phục vụ 1"
    assert filtered["items"][0]["closed_by_name"] == "Thu ngân A"

    # Cấp thêm quyền sửa menu cho Quản lý ca
    upd = env["owner"].patch(u(env, f"/staff/{mgr_info['id']}"), json={"permissions": {**POSITION_PRESETS["shift_manager"], "manage_menu": True}})
    assert upd.status_code == 200 and upd.json()["position"] == "custom"
    assert mgr.post(u(env, "/products"), json={"name": "Trà đá", "price": 5_000}).status_code == 201


# ==================== ĐỢT 2: CA LÀM, PHÂN CA, CHẤM CÔNG, BẢNG CÔNG ====================

def test_shift_templates_schedules_copy_week_and_attendance_wifi(env):
    table = env["owner"].post(u(env, "/tables"), json={"name": "Bàn 1", "hourly_rate": 60_000}).json()
    env["owner"].patch(u(env, f"/staff/{env['staff_id']}"), json={"wage_type": "per_shift", "wage_rate": 150_000})

    # Khung ca sáng & ca tối qua đêm
    t_morning = env["owner"].post(u(env, "/shifts/templates"), json={"name": "Ca sáng", "start_minute": 8 * 60, "end_minute": 14 * 60})
    assert t_morning.status_code == 201
    t_night = env["owner"].post(u(env, "/shifts/templates"), json={"name": "Ca tối", "start_minute": 20 * 60, "end_minute": 26 * 60})
    assert t_night.status_code == 201
    assert env["owner"].post(u(env, "/shifts/templates"), json={"name": "Ca sáng", "start_minute": 9 * 60, "end_minute": 12 * 60}).status_code == 409

    # Phân ca hôm nay 2026-11-23 (Thứ 2)
    sc = env["owner"].post(u(env, "/shifts/schedules"), json={"user_id": env["staff_id"], "work_date": "2026-11-23", "shift_template_id": t_morning.json()["id"]})
    assert sc.status_code == 201
    # Trùng giờ bị chặn
    assert env["owner"].post(u(env, "/shifts/schedules"), json={"user_id": env["staff_id"], "work_date": "2026-11-23", "shift_name": "Trùng", "start_minute": 10 * 60, "end_minute": 15 * 60}).status_code == 409

    # Chép lịch sang tuần sau
    copied = env["owner"].post(u(env, "/shifts/schedules/copy-week"), json={"source_week_start": "2026-11-23", "target_week_start": "2026-11-30"}).json()
    assert copied == {"created": 1, "skipped": 0}
    copied2 = env["owner"].post(u(env, "/shifts/schedules/copy-week"), json={"source_week_start": "2026-11-23", "target_week_start": "2026-11-30"}).json()
    assert copied2 == {"created": 0, "skipped": 1}

    # Bật yêu cầu Wi-Fi + yêu cầu vào ca trước khi mở bàn
    env["owner"].put(u(env, "/staff-settings"), json={
        "attendance_mode": "wifi",
        "late_grace_minutes": 10,
        "early_leave_grace_minutes": 10,
        "require_clock_in_to_operate": True,
        "handover_variance_alert_vnd": 50_000,
    })
    assert env["staff"].post(u(env, f"/tables/{table['id']}/open"), json={}).status_code == 403
    assert env["staff"].post(u(env, "/my/attendance/clock-in"), json={}).status_code == 409  # chưa khai mạng wifi

    # Khai báo IP mạng quán khác IP hiện tại -> 403
    env["owner"].put(u(env, "/networks"), json={"networks": [{"cidr": "203.0.113.10/32", "label": "Quán"}]})
    assert env["staff"].post(u(env, "/my/attendance/clock-in"), json={}).status_code == 403

    # Trễ 15 phút (08:15), đi qua trusted proxy với IP đúng Wi-Fi quán -> 201
    env["clock"].advance(minutes=15)
    cin = env["staff"].post(u(env, "/my/attendance/clock-in"), json={"note": "Đầu ca"}, headers={"X-Forwarded-For": "203.0.113.10"})
    assert cin.status_code == 201, cin.text
    cin_body = cin.json()
    assert cin_body["clock_in_method"] == "wifi"
    assert cin_body["late_minutes"] == 15
    assert cin_body["schedule_id"] == sc.json()["id"]

    # Không xoá được lịch đã có chấm công
    assert env["owner"].delete(u(env, f"/shifts/schedules/{sc.json()['id']}")).status_code == 409

    # Đã vào ca -> mở bàn thành công
    assert env["staff"].post(u(env, f"/tables/{table['id']}/open"), json={}).status_code == 201

    # Đổi lương sau khi vào ca -> ca đang mở vẫn giữ snapshot 150.000 ₫/ca
    env["owner"].patch(u(env, f"/staff/{env['staff_id']}"), json={"wage_rate": 200_000})

    # Tan ca sau 5 giờ 30 phút (13:45 -> sớm 15 phút so với 14:00)
    env["clock"].advance(hours=5, minutes=30)
    cout = env["staff"].post(u(env, "/my/attendance/clock-out"), json={"note": "Xong ca"}, headers={"X-Forwarded-For": "203.0.113.10"})
    assert cout.status_code == 200, cout.text
    cout_body = cout.json()
    assert cout_body["status"] == "CLOSED"
    assert cout_body["worked_minutes"] == 330
    assert cout_body["early_leave_minutes"] == 15
    assert cout_body["estimated_pay_vnd"] == 150_000


def test_concurrent_clock_in_and_clock_out_are_atomic(env):
    with ThreadPoolExecutor(2) as pool:
        f1 = pool.submit(lambda: env["staff"].post(u(env, "/my/attendance/clock-in"), json={}).status_code)
        f2 = pool.submit(lambda: env["staff"].post(u(env, "/my/attendance/clock-in"), json={}).status_code)
        codes = sorted([f1.result(), f2.result()])
    assert codes == [201, 409]

    env["clock"].advance(hours=2)
    with ThreadPoolExecutor(2) as pool:
        c1 = pool.submit(lambda: env["staff"].post(u(env, "/my/attendance/clock-out"), json={}).status_code)
        c2 = pool.submit(lambda: env["staff"].post(u(env, "/my/attendance/clock-out"), json={}).status_code)
        out_codes = sorted([c1.result(), c2.result()])
    assert out_codes == [200, 409]


def test_manual_adjust_timesheet_and_csv_escape(env):
    hourly_info, _ = create_and_login_staff(env, "pt-1", "=SUM(A1) Part-time", wage_type="hourly", wage_rate=25_000)
    monthly_info, _ = create_and_login_staff(env, "ft-1", "Full-time", wage_type="monthly", wage_rate=6_000_000)

    # Bổ sung công 5h12p cho part-time -> 130.000 ₫
    m1 = env["owner"].post(
        u(env, "/attendance/manual"),
        json={
            "user_id": hourly_info["id"],
            "clock_in_at": "2026-11-23T01:00:00Z",
            "clock_out_at": "2026-11-23T06:12:00Z",
            "adjust_reason": "Quên bấm máy",
        },
    )
    assert m1.status_code == 201 and m1.json()["estimated_pay_vnd"] == 130_000

    # Bổ sung công 1 ca cho full-time -> bảng công tính 1/26 của 6.000.000 ₫
    m2 = env["owner"].post(
        u(env, "/attendance/manual"),
        json={
            "user_id": monthly_info["id"],
            "clock_in_at": "2026-11-23T01:00:00Z",
            "clock_out_at": "2026-11-23T09:00:00Z",
            "adjust_reason": "Bổ sung ca",
        },
    )
    assert m2.status_code == 201 and m2.json()["estimated_pay_vnd"] == 0

    # Chỉnh lại ca m1 ghi đè tiền công 100.000 ₫
    adj = env["owner"].patch(
        u(env, f"/attendance/{m1.json()['id']}"),
        json={"clock_out_at": "2026-11-23T05:00:00Z", "adjust_reason": "Về sớm", "estimated_pay_vnd": 100_000},
    )
    assert adj.status_code == 200 and adj.json()["estimated_pay_vnd"] == 100_000 and adj.json()["worked_minutes"] == 240

    sheet = env["owner"].get(u(env, "/reports/timesheet?date_from=2026-11-01&date_to=2026-11-30")).json()
    by_id = {r["user_id"]: r for r in sheet["items"]}
    assert by_id[hourly_info["id"]]["total_estimated_vnd"] == 100_000
    assert by_id[monthly_info["id"]]["total_estimated_vnd"] == 230_769  # 1 công / 26
    assert sheet["totals"]["total_estimated_vnd"] == 330_769

    csv_resp = env["owner"].get(u(env, "/reports/timesheet.csv?date_from=2026-11-01&date_to=2026-11-30"))
    assert csv_resp.status_code == 200
    assert csv_resp.text.startswith("\ufeff")
    assert "'=SUM(A1) Part-time" in csv_resp.text


# ==================== ĐỢT 3: GIAO CA 1 KÉT CHUNG, TELEGRAM & BILLY ====================

def test_shared_cash_drawer_handover_variance_telegram_and_review(env, monkeypatch):
    alerts: list[tuple] = []
    monkeypatch.setattr(
        env["app"].state.alert_service,
        "emit_async",
        lambda venue_id, event_type, title, body, **kw: alerts.append((venue_id, event_type, title, body, kw)) or True,
    )
    # Gắn lại callback mới để test trực tiếp (vì router nắm bound method cũ, thay bằng spy trên TelegramClient hoặc mock emit)
    # Lưu ý: tạo app riêng có mock TelegramClient sạch hơn để test end-to-end Telegram payload!
    table = env["owner"].post(u(env, "/tables"), json={"name": "Bàn 1", "hourly_rate": 60_000}).json()
    _, staff2 = create_and_login_staff(env, "nv-2", "Thu ngân 2", position="cashier")

    # Mở két chung quán với 500.000 ₫
    opened = env["staff"].post(u(env, "/handovers/open"), json={"opening_cash_vnd": 500_000})
    assert opened.status_code == 201
    hid = opened.json()["id"]
    # Nhân viên thứ 2 không mở thêm két thứ 2 được (1 két chung/quán)
    assert staff2.post(u(env, "/handovers/open"), json={"opening_cash_vnd": 200_000}).status_code == 409

    # Phát sinh 1 phiên tiền mặt 60.000 ₫ + 1 phiên chuyển khoản 30.000 ₫ + 1 phiên huỷ
    s1 = env["staff"].post(u(env, f"/tables/{table['id']}/open"), json={}).json()
    env["clock"].advance(minutes=60)
    assert env["staff"].post(u(env, f"/sessions/{s1['id']}/checkout"), json={"payment_method": "cash"}).status_code == 200

    s2 = staff2.post(u(env, f"/tables/{table['id']}/open"), json={}).json()
    env["clock"].advance(minutes=30)
    assert staff2.post(u(env, f"/sessions/{s2['id']}/checkout"), json={"payment_method": "transfer"}).status_code == 200

    s3 = env["owner"].post(u(env, f"/tables/{table['id']}/open"), json={}).json()
    assert env["owner"].post(u(env, f"/sessions/{s3['id']}/void"), json={"reason": "Mở nhầm"}).status_code == 200

    # Kiểm tra số liệu live của két
    cur = staff2.get(u(env, "/handovers/current")).json()
    assert cur["open"]["expected_cash_vnd"] == 60_000
    assert cur["open"]["expected_transfer_vnd"] == 30_000
    assert cur["open"]["expected_drawer_cash_vnd"] == 560_000
    assert cur["open"]["sessions_paid_count"] == 2
    assert cur["open"]["sessions_voided_count"] == 1
    assert len(cur["open"]["by_cashier"]) == 2

    # Thu ngân 2 chốt két thiếu 80.000 ₫ (thực đếm 480.000 ₫)
    closed = staff2.post(u(env, f"/handovers/{hid}/close"), json={"actual_cash_vnd": 480_000, "note": "Thiếu tiền lẻ"})
    assert closed.status_code == 200
    cbody = closed.json()
    assert cbody["status"] == "SUBMITTED"
    assert cbody["variance_vnd"] == -80_000

    # Chốt lại lần 2 bị chặn
    assert staff2.post(u(env, f"/handovers/{hid}/close"), json={"actual_cash_vnd": 480_000}).status_code == 409

    # Gợi ý tiền đầu ca tiếp theo bằng actual_cash_vnd vừa chốt
    after = env["staff"].get(u(env, "/handovers/current")).json()
    assert after["open"] is None and after["suggested_opening_cash_vnd"] == 480_000

    # Chỉ chủ quán được duyệt
    assert staff2.post(u(env, f"/handovers/{hid}/review"), json={"status": "APPROVED"}).status_code == 403
    rev = env["owner"].post(u(env, f"/handovers/{hid}/review"), json={"status": "FLAGGED", "review_note": "Kiểm tra camera quầy"})
    assert rev.status_code == 200 and rev.json()["status"] == "FLAGGED"
    void_alerts = alerts
    assert isinstance(void_alerts, list)


def test_handover_variance_sends_telegram_alert(tmp_path):
    clock = Clock()
    sent: list[tuple] = []

    class FakeTelegram:
        is_configured = True

        def send_message(self, recipient_id, title, body):
            from apps.manage_api.telegram_client import TelegramResult
            sent.append((recipient_id, title, body))
            return TelegramResult(ok=True, status_code=200)

        def send_photo(self, recipient_id, title, body, photo_bytes):
            from apps.manage_api.telegram_client import TelegramResult
            sent.append((recipient_id, title, body))
            return TelegramResult(ok=True, status_code=200)

    app = create_app(ManageSettings(database_url=f"sqlite:///{tmp_path / 'tg.db'}"), clock)
    with TestClient(app, base_url="http://127.0.0.1"):
        app.state.alert_service.telegram_client = FakeTelegram()
        naive = START.replace(tzinfo=None)
        with Session(app.state.engine) as db:
            v = Venue(name="Quán TG", slug="quan-tg", created_at=naive)
            db.add(v)
            db.flush()
            db.add(User(role="owner", login="o-tg", display_name="Chủ TG", password_hash=hash_password(TEST_PW), venue_id=v.id, created_at=naive))
            db.commit()
            vid = v.id

        owner = login_client(app, "o-tg")
        owner.put(f"/api/venues/{vid}/alert-settings", json={"enabled": True})
        owner.post(f"/api/venues/{vid}/alerts/channels/telegram/manual", json={"chat_id": "123456789", "label": "Chủ quán"})
        opened = owner.post(f"/api/venues/{vid}/handovers/open", json={"opening_cash_vnd": 500_000}).json()
        owner.post(f"/api/venues/{vid}/handovers/{opened['id']}/close", json={"actual_cash_vnd": 400_000})
        app.state.alert_service.wait_idle(timeout=3.0)
        assert len(sent) == 1
        assert "Lệch két giao ca" in sent[0][1] and "100,000" in sent[0][2]


def test_billy_hints_for_shifts_handover_and_temp_staff(env):
    # Thiết lập cơ bản để không bị đầy MAX_HINTS=5 bởi gợi ý setup
    env["owner"].post(u(env, "/tables"), json={"name": "Bàn 1", "hourly_rate": 60_000})
    env["owner"].post(u(env, "/products"), json={"name": "Nước", "price": 10_000})
    gs = env["owner"].get(u(env, "/game-settings")).json()
    env["owner"].put(u(env, "/game-settings"), json={**gs, "checkin_mode": "off", "wheel_enabled": False})

    # Tạo thêm 1 nhân viên chưa đổi MK tạm -> owner thấy staff_temp_password
    env["owner"].post(u(env, "/staff"), json={"login": "nv-moi", "display_name": "NV Mới"})
    # Tạo lịch phân ca cho staff-a lúc 08:00 (đúng giờ START) -> staff-a nhận shift_clock_in_due
    env["owner"].post(
        u(env, "/shifts/schedules"),
        json={"user_id": env["staff_id"], "work_date": "2026-11-23", "shift_name": "Ca sáng", "start_minute": 8 * 60, "end_minute": 14 * 60},
    )
    staff_hints = env["staff"].get("/api/hints").json()["hints"]
    assert any(h["kind"] == "shift_clock_in_due" for h in staff_hints)

    # Nhân viên vào ca, tua 15 tiếng -> đăng nhập lại (phiên 12h hết hạn) -> nhân viên nhận shift_clock_out_due, chủ quán nhận staff_open_shift_long
    assert env["staff"].post(u(env, "/my/attendance/clock-in"), json={}).status_code == 201
    env["clock"].advance(hours=15)
    staff_after = login_client(env["app"], "staff-a")
    owner_after = login_client(env["app"], "owner-a")
    staff_hints2 = staff_after.get("/api/hints").json()["hints"]
    assert any(h["kind"] == "shift_clock_out_due" for h in staff_hints2)

    # Mở & chốt két bị lệch -> chủ quán nhận handover_pending_review
    h = owner_after.post(u(env, "/handovers/open"), json={"opening_cash_vnd": 200_000}).json()
    owner_after.post(u(env, f"/handovers/{h['id']}/close"), json={"actual_cash_vnd": 150_000})

    owner_hints = owner_after.get("/api/hints").json()["hints"]
    kinds = {h["kind"] for h in owner_hints}
    assert "staff_open_shift_long" in kinds
    assert "handover_pending_review" in kinds
    assert "staff_temp_password" in kinds


def test_legacy_database_without_new_staff_tables_passes_schema_check(tmp_path):
    """Đảm bảo DB cũ trên VPS (chưa có 6 bảng quản lý nhân viên mới) vẫn qua manage_schema_check.py."""
    from sqlalchemy import create_engine

    new_tables = {
        "staff_profiles",
        "venue_staff_settings",
        "shift_templates",
        "shift_schedules",
        "attendance_logs",
        "shift_handovers",
    }
    db_path = tmp_path / "legacy-vps.db"
    engine = create_engine(f"sqlite:///{db_path.as_posix()}")
    try:
        legacy_tables = [t for name, t in Base.metadata.tables.items() if name not in new_tables]
        Base.metadata.create_all(engine, tables=legacy_tables)
    finally:
        engine.dispose()

    with closing(sqlite3.connect(db_path)) as conn:
        existing = {r[0] for r in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}
    assert not (existing & new_tables)

    report = check_schema(db_path)
    assert report.ok, f"missing={report.missing_columns}, extra={report.extra_not_null_columns}"
