"""Smoke test HTTP thật cho phòng quản lý: chạy uvicorn trên cổng tự chọn với DB tạm, đi qua luồng chính của
admin → chủ quán → nhân viên → khách (đặt bàn, cọc giả lập, check-in, vòng quay) → báo cáo. Chạy sau khi đổi luồng tích hợp.

Ví dụ:  .venv/Scripts/python scripts/manage_smoke.py
Thoát mã khác 0 nếu bất kỳ bước nào sai. Không đụng vào data/manage.db.
"""
import http.cookiejar
import json
import os
import secrets
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from scripts.manage_create_admin import create_admin  # noqa: E402

ADMIN_PASSWORD = "Smoke-Admin-2026!"
STEPS = []


class Client:
    def __init__(self, base: str):
        self.base = base
        self.jar = http.cookiejar.CookieJar()
        self.opener = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(self.jar))
        self.csrf = ""

    def call(self, method: str, path: str, body=None, expect: int | tuple = (200, 201)):
        data = json.dumps(body).encode() if body is not None else None
        headers = {"Content-Type": "application/json"} if data is not None else {}
        if method != "GET" and self.csrf:
            headers["X-CSRF-Token"] = self.csrf
        request = urllib.request.Request(self.base + path, data=data, method=method, headers=headers)
        try:
            with self.opener.open(request, timeout=20) as response:
                status, raw = response.status, response.read()
        except urllib.error.HTTPError as err:
            status, raw = err.code, err.read()
        allowed = (expect,) if isinstance(expect, int) else expect
        if status not in allowed:
            raise AssertionError(f"{method} {path} -> {status}, mong đợi {allowed}: {raw[:300]!r}")
        try:
            return json.loads(raw) if raw else None
        except ValueError:
            return raw.decode("utf-8", "replace")

    def login(self, login: str, password: str, slug: str | None = None):
        user = self.call("POST", "/api/auth/login", {"login": login, "password": password, "venue_slug": slug})
        self.csrf = user["csrf_token"]
        return user


def step(name: str):
    STEPS.append(name)
    print(f"  ✓ {name}")


def stop(server: subprocess.Popen) -> None:
    """Dừng máy chủ và mọi tiến trình con (launcher của venv trên Windows tạo thêm một tiến trình con giữ tệp DB)."""
    if os.name == "nt":
        subprocess.run(["taskkill", "/PID", str(server.pid), "/T", "/F"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    else:
        server.terminate()
    try:
        server.wait(timeout=10)
    except subprocess.TimeoutExpired:
        server.kill()


def free_port() -> int:
    with socket.socket() as s:
        s.bind(("127.0.0.1", 0))
        return s.getsockname()[1]


def start_server(db_url: str, extra_env: dict[str, str] | None = None) -> tuple[subprocess.Popen, str]:
    port = free_port()
    base = f"http://127.0.0.1:{port}"
    env = {
        **os.environ,
        "MANAGE_DATABASE_URL": db_url,
        "MANAGE_API_PORT": str(port),
        "MANAGE_GUEST_VENUE_SLUG": "",
        **(extra_env or {}),
    }
    server = subprocess.Popen([sys.executable, "-m", "uvicorn", "apps.manage_api.main:create_app", "--factory", "--host", "127.0.0.1",
                               "--port", str(port)], cwd=ROOT, env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    try:
        for _ in range(60):
            try:
                urllib.request.urlopen(base + "/api/health", timeout=1).read()
                return server, base
            except OSError:
                time.sleep(0.25)
        raise AssertionError("Máy chủ không khởi động được")
    except BaseException:
        stop(server)
        raise


def main() -> int:
    for stream in (sys.stdout, sys.stderr):
        stream.reconfigure(encoding="utf-8")
    with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as tmp:
        db_url = f"sqlite:///{Path(tmp, 'smoke.db').as_posix()}"
        hl_dir = str(Path(tmp, "highlights"))
        create_admin(db_url, "admin@smoke.test", "Quản trị smoke", ADMIN_PASSWORD)
        server, base = start_server(db_url, {"MANAGE_HIGHLIGHT_STORAGE_DIR": hl_dir})
        try:
            vid, slug = run(base)
        finally:
            stop(server)
        guest_server, guest_base = start_server(db_url, {"MANAGE_GUEST_VENUE_SLUG": slug, "MANAGE_HIGHLIGHT_STORAGE_DIR": hl_dir})
        try:
            run_guest(guest_base, vid)
        finally:
            stop(guest_server)
    print(f"Smoke phòng quản lý: {len(STEPS)} bước đạt.")
    return 0


def run(base: str) -> tuple[int, str]:
    assert Client(base).call("GET", "/api/health")["app"] == "manage"
    assert Client(base).call("GET", "/api/public/guest") == {"enabled": False, "venue_name": None}
    step("health trả đúng ứng dụng quản lý")

    admin = Client(base)
    admin.login("admin@smoke.test", ADMIN_PASSWORD)
    created = admin.call("POST", "/api/admin/venues", {"name": "Bi-a Smoke", "owner": {"login": "chu@smoke.test", "display_name": "Chủ smoke"}})
    vid, slug = created["venue"]["id"], created["venue"]["slug"]
    admin_hints_before = admin.call("GET", "/api/hints", expect=200)["hints"]
    step("admin tạo quán và nhận mật khẩu tạm của chủ quán")

    owner = Client(base)
    user = owner.login("chu@smoke.test", created["owner_temp_password"])
    assert user["must_change_password"] is True
    owner.call("POST", "/api/auth/change-password", {"current_password": created["owner_temp_password"], "new_password": "Chu-Quan-2026-OK"})
    owner.login("chu@smoke.test", "Chu-Quan-2026-OK")
    step("chủ quán đổi mật khẩu tạm bắt buộc")

    v = f"/api/venues/{vid}"
    table = owner.call("POST", f"{v}/tables", {"name": "Bàn 1", "hourly_rate": 60000})
    owner.call("PUT", f"{v}/opening-hours", {"days": [{"weekday": w, "closed": False, "open_minute": 0, "close_minute": 1440} for w in range(7)]})
    product = owner.call("POST", f"{v}/products", {"name": "Nước suối", "price": 10000, "tax_group": "FOOD_SERVICE"})
    owner.call("PUT", f"{v}/networks", {"networks": [{"cidr": "127.0.0.1", "label": "Máy smoke"}]})
    settings = owner.call("GET", f"{v}/game-settings")
    owner.call("PUT", f"{v}/game-settings", {**settings, "min_daily_prizes": 1, "max_daily_prizes": 2})
    owner.call("PUT", f"{v}/wheel", {"prizes": [{"name": "+20 điểm", "kind": "points", "value": 20, "weight_bp": 5000},
                                                 {"name": "Chúc may mắn", "kind": "nothing", "weight_bp": 5000}]})
    staff_created = owner.call(
        "POST",
        f"{v}/staff",
        {"login": "nv@smoke.test", "display_name": "Nhân viên smoke", "position": "cashier", "wage_type": "per_shift", "wage_rate": 150000},
    )
    tpl = owner.call("POST", f"{v}/shifts/templates", {"name": "Ca sáng", "start_minute": 8 * 60, "end_minute": 14 * 60})
    step("chủ quán dựng bàn, menu, mạng wifi, vòng quay, nhân viên và khung ca")

    staff = Client(base)
    staff.login("nv@smoke.test", staff_created["temp_password"])
    staff.call("POST", "/api/auth/change-password", {"current_password": staff_created["temp_password"], "new_password": "Nhan-Vien-2026-OK"})
    staff.login("nv@smoke.test", "Nhan-Vien-2026-OK")
    staff.call("POST", f"{v}/tables", {"name": "X", "hourly_rate": 1}, expect=403)
    att_in = staff.call("POST", f"{v}/my/attendance/clock-in", {"note": "Smoke ca"})
    assert att_in["status"] == "OPEN"
    handover = staff.call("POST", f"{v}/handovers/open", {"opening_cash_vnd": 500000})
    assert handover["status"] == "OPEN"
    step("nhân viên bị chặn đổi bàn/giá, chấm công vào ca và mở két giao ca")

    session = staff.call("POST", f"{v}/tables/{table['id']}/open", {})
    staff.call("POST", f"{v}/tables/{table['id']}/open", {}, expect=409)
    staff.call("POST", f"{v}/sessions/{session['id']}/items", {"product_id": product["id"], "quantity": 2})
    paid = staff.call("POST", f"{v}/sessions/{session['id']}/checkout", {"payment_method": "cash"})
    assert paid["status"] == "PAID" and paid["items_amount"] == 20000 and paid["amount_vnd"] == paid["table_amount"] + 20000
    assert staff.call("POST", f"{v}/sessions/{session['id']}/checkout", {"payment_method": "cash"})["duplicate"] is True
    invoice = staff.call("GET", f"{v}/sessions/{session['id']}/invoice")
    assert invoice["total"] == paid["amount_vnd"]
    closed_ho = staff.call("POST", f"{v}/handovers/{handover['id']}/close", {"actual_cash_vnd": 500000 + paid["amount_vnd"]})
    assert closed_ho["status"] == "SUBMITTED" and closed_ho["variance_vnd"] == 0
    owner.call("POST", f"{v}/handovers/{handover['id']}/review", {"status": "APPROVED"})
    att_out = staff.call("POST", f"{v}/my/attendance/clock-out", {})
    assert att_out["status"] == "CLOSED" and att_out["estimated_pay_vnd"] == 150000
    ts_csv = owner.call("GET", f"{v}/reports/timesheet.csv")
    assert "Nhân viên smoke" in ts_csv and tpl["name"] == "Ca sáng"
    step("mở bàn, gọi món, thu tiền, chốt két giao ca khớp, tan ca và xuất bảng công CSV")

    pay_month = att_out["work_date"][:7]
    draft = owner.call("GET", f"{v}/payroll/{pay_month}")
    assert draft["status"] == "DRAFT" and draft["items"][0]["base_vnd"] == 150000
    assert owner.call("POST", f"{v}/payroll/{pay_month}/finalize", {}, expect=409)["code"] == "payroll_warnings"
    final = owner.call("POST", f"{v}/payroll/{pay_month}/finalize", {"acknowledged": [i["id"] for i in draft["issues"]]})
    assert final["status"] == "FINALIZED" and final["totals"]["net_vnd"] == draft["totals"]["net_vnd"]
    assert owner.call("GET", f"{v}/payroll/{pay_month}/export.xlsx").startswith("PK")
    slips = staff.call("GET", f"{v}/my/payslips")["items"]
    assert [s["net_vnd"] for s in slips] == [final["totals"]["net_vnd"]]
    staff.call("GET", f"{v}/payroll/{pay_month}", expect=403)
    step("chủ quán chốt lương tháng, xuất Excel; nhân viên thấy phiếu lương của mình")

    tax_year = datetime.now(timezone(timedelta(hours=7))).year
    tax = owner.call("GET", f"{v}/tax/{tax_year}")
    assert tax["total_vnd"] == paid["amount_vnd"] and tax["unclassified"]["amount_vnd"] == 0
    assert tax["revenue"]["FOOD_SERVICE"] == 20000 and tax["revenue"]["SERVICE"] == paid["table_amount"]
    assert owner.call("GET", f"{v}/tax/{tax_year}/export.xlsx").startswith("PK")
    staff.call("GET", f"{v}/tax/{tax_year}", expect=403)
    step("trang thuế khớp tiền vừa thu theo nhóm món, xuất Excel, nhân viên không xem được")

    customer = Client(base)
    customer.call("POST", "/api/auth/register", {"venue_slug": slug, "display_name": "Khách smoke", "phone": "0912345678", "password": "Khach-Smoke-2026"})
    me = customer.call("GET", "/api/auth/me")
    customer.csrf = me["csrf_token"]
    customer.call("GET", f"{v}/tables", expect=403)
    step("khách tự đăng ký và không vào được khu vận hành")

    start = (datetime.now(timezone.utc) + timedelta(hours=3)).replace(minute=0, second=0, microsecond=0)
    avail = customer.call("GET", f"{v}/availability?date={start.astimezone().date().isoformat()}")
    assert "open_windows" in avail and len(avail["open_windows"]) >= 1
    booking = customer.call("POST", f"{v}/my/bookings", {"table_id": table["id"], "start_at": start.isoformat().replace("+00:00", "Z"), "duration_minutes": 60})
    assert booking["status"] == "PENDING" and booking["deposit"]["is_mock"] is True
    confirmed = customer.call("POST", f"{v}/my/bookings/{booking['id']}/deposit/mock-pay", {})
    assert confirmed["status"] == "CONFIRMED"
    customer.call("POST", f"{v}/my/bookings", {"table_id": table["id"], "start_at": start.isoformat().replace("+00:00", "Z"), "duration_minutes": 30}, expect=409)
    step("đặt bàn, cọc giả lập xác nhận, đặt trùng giờ bị chặn")

    checkin = customer.call("POST", f"{v}/my/checkin", {"code": None})
    assert checkin["points_added"] == 10 and checkin["ticket_id"]
    assert customer.call("POST", f"{v}/my/checkin", {"code": None})["already_checked_in"] is True
    spin = customer.call("POST", f"{v}/my/spins/{checkin['ticket_id']}/spin", {})
    assert spin["duplicate"] is False and spin["prize"]["kind"] in ("points", "nothing")
    assert customer.call("POST", f"{v}/my/spins/{checkin['ticket_id']}/spin", {})["duplicate"] is True
    step("check-in qua IP quán, quay thưởng một lần cho mỗi vé")

    business_day = datetime.now(timezone(timedelta(hours=7))).date()  # báo cáo tính theo giờ Việt Nam, không theo giờ máy chạy
    today = business_day.isoformat()
    report = owner.call("GET", f"{v}/reports/revenue?date_from={(business_day - timedelta(days=1)).isoformat()}&date_to={today}")
    assert report["totals"]["revenue"] == paid["amount_vnd"] and report["totals"]["sessions"] == 1
    staff.call("GET", f"{v}/reports/revenue", expect=403)
    csv_text = owner.call("GET", f"{v}/reports/export.csv?date_from={today}&date_to={today}")
    assert "Tổng hoá đơn" in csv_text
    assert staff.call("GET", f"{v}/revenue/today")["total_vnd"] == paid["amount_vnd"]
    step("báo cáo khớp hoá đơn, nhân viên chỉ xem doanh thu hôm nay, xuất CSV")

    assert any(h["kind"] == "venue_owner_temp_password" for h in admin_hints_before)
    owner_hints = owner.call("GET", "/api/hints", expect=200)["hints"]
    assert isinstance(owner_hints, list)
    customer_hints = customer.call("GET", "/api/hints", expect=200)["hints"]
    assert any(h["kind"] == "greeting" for h in customer_hints)
    step("Billy: lời nhắc theo vai")

    audit = admin.call("GET", "/api/admin/audit?limit=200")
    actions = {row["action"] for row in audit}
    assert {"venue_created", "session_paid", "checkin", "wheel_spin", "booking_created", "report_exported"} <= actions
    step("nhật ký audit ghi đủ các thao tác chính")

    # QR Matching + Edge Highlight upload
    qr = owner.call("GET", f"{v}/tables/{table['id']}/qr")
    assert Client(base).call("GET", f"/api/public/tables/{qr['code']}")["table_id"] == table["id"]
    p2 = Client(base)
    p2_pw = f"Smk-{secrets.token_urlsafe(12)}"
    p2.call("POST", "/api/auth/register", {"venue_slug": slug, "display_name": "Khách 2", "phone": "0912345679", "password": p2_pw})
    p2_me = p2.call("GET", "/api/auth/me")
    p2.csrf = p2_me["csrf_token"]
    m = customer.call("POST", f"{v}/matches", {"table_id": table["id"], "game_type": "pool_8", "mode": "ranked", "race_to": 5})
    p2.call("POST", f"{v}/matches/{m['id']}/join", {})

    agent_res = owner.call("POST", f"{v}/edge-agents", {"name": "Edge Smoke"})
    edge_key = agent_res["edge_key"]
    owner.call("PATCH", f"{v}/edge-agents/{agent_res['agent']['id']}", {"highlight_enabled": True}, expect=200)
    # PATCH via urllib
    hl_req = customer.call("POST", f"{v}/highlights/request", {"table_id": table["id"], "match_id": m["id"]}, expect=202)

    edge_headers = {"Authorization": f"Bearer {edge_key}"}
    job_req = urllib.request.Request(base + "/api/edge/highlight-jobs", headers=edge_headers, method="GET")
    with urllib.request.urlopen(job_req, timeout=10) as resp:
        job_data = json.loads(resp.read())
    assert job_data["job"]["id"] == hl_req["id"]

    mp4_bytes = b"\x00\x00\x00\x18ftypmp42\x00\x00\x00\x00mp42isomsmoke-clip"
    up_req = urllib.request.Request(
        base + f"/api/edge/highlight-jobs/{hl_req['id']}/upload?duration_seconds=20.0",
        data=mp4_bytes,
        headers={**edge_headers, "Content-Type": "video/mp4"},
        method="POST",
    )
    with urllib.request.urlopen(up_req, timeout=10) as resp:
        assert json.loads(resp.read())["status"] == "READY"

    customer.call("POST", f"{v}/matches/{m['id']}/submit", {"score1": 5, "score2": 2})
    done_m = p2.call("POST", f"{v}/matches/{m['id']}/confirm", {})
    assert done_m["status"] == "COMPLETED" and done_m["player1"]["elo"] == 1016
    step("QR Matching (nhập tỷ số cuối, xác nhận, Elo) + Edge Highlight upload")
    return vid, slug


def run_guest(base: str, vid: int) -> None:
    public = Client(base).call("GET", "/api/public/guest")
    assert public["enabled"] is True and public["venue_name"] == "Bi-a Smoke"
    guest = Client(base)
    joined = guest.call("POST", "/api/auth/guest", {"nickname": "Khách chơi thử"}, expect=201)
    assert joined["is_guest"] is True and joined["venue"]["id"] == vid
    guest.csrf = joined["csrf_token"]
    v = f"/api/venues/{vid}"
    checkin = guest.call("POST", f"{v}/my/checkin", {})
    assert checkin["already_checked_in"] is False and checkin["points_added"] == 10 and checkin["ticket_id"]
    spin = guest.call("POST", f"{v}/my/spins/{checkin['ticket_id']}/spin", {})
    assert spin["duplicate"] is False and spin["prize"]["kind"] in ("points", "nothing")
    keo = guest.call("GET", f"{v}/matches/open")["items"][0]
    match = guest.call("POST", f"{v}/matches/{keo['id']}/join", {})
    guest.call("POST", f"{v}/highlights/request", {"table_id": match["table_id"], "match_id": match["id"]}, expect=202)
    guest.call("POST", f"{v}/matches/{match['id']}/submit", {"score1": 2, "score2": 5})
    done = guest.call("POST", f"{v}/my/trial/matches/{match['id']}/opponent-confirm", {})
    assert done["status"] == "COMPLETED" and done["player2"]["elo_delta"] > 0
    assert guest.call("GET", f"{v}/leaderboard")["sample"] is True
    guest.call("POST", f"{v}/my/trial/sessions", {}, expect=201)
    assert guest.call("GET", f"{v}/my/sessions")["total"] == 1
    step("chơi thử: vào bằng biệt danh, check-in, quay thưởng, trận mô phỏng, highlight, lịch sử")


if __name__ == "__main__":
    sys.exit(main())
