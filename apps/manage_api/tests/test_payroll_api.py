"""API kỳ lương: bản nháp, duyệt tăng ca, khoản cộng trừ, chốt kỳ, phiếu lương của nhân viên."""
from concurrent.futures import ThreadPoolExecutor
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.models import AuditLog, PayrollEntry, PayrollRun, User, Venue
from apps.manage_api.security import hash_password
from apps.manage_api.tests.test_staff_ops import TEST_PW, VN, Clock, create_and_login_staff, env, login_client, u  # noqa: F401

NOW = datetime(2027, 2, 5, 3, 0, tzinfo=timezone.utc)  # 10:00 ngày 05/02/2027 giờ VN


@pytest.fixture
def pay(env):  # noqa: F811
    """Quán A vào ngày 05/02/2027, một nhân viên theo giờ 30.000 đ và một nhân viên lương tháng."""
    env["clock"].now = NOW
    for who, login in (("owner", "owner-a"), ("owner_b", "owner-b"), ("staff", "staff-a")):
        env[who] = login_client(env["app"], login)
    env["hourly"], env["hourly_client"] = create_and_login_staff(env, "gio-1", "Lan Theo Giờ", wage_type="hourly", wage_rate=30_000)
    env["monthly"], env["monthly_client"] = create_and_login_staff(env, "thang-1", "Minh Lương Tháng", wage_type="monthly", wage_rate=7_800_000)
    return env


def add_shift(env, user, start: str, end: str, **extra):  # noqa: F811
    """`start`, `end` dạng '2027-01-04T08:00' theo giờ quán."""
    to_utc = lambda text: datetime.fromisoformat(text).replace(tzinfo=VN).astimezone(timezone.utc).isoformat()
    res = env["owner"].post(u(env, "/attendance/manual"), json={
        "user_id": user["id"], "clock_in_at": to_utc(start), "clock_out_at": to_utc(end), "adjust_reason": "Bổ sung công", **extra})
    assert res.status_code == 201, res.text
    return res.json()


def month(env, name="2027-01", client="owner"):  # noqa: F811
    res = env[client].get(u(env, f"/payroll/{name}"))
    assert res.status_code == 200, res.text
    return res.json()


def row(data, user):
    return next(i for i in data["items"] if i["user_id"] == user["id"])


def patch_entry(env, user, name="2027-01", **body):  # noqa: F811
    return env["owner"].patch(u(env, f"/payroll/{name}/entries/{user['id']}"), json=body)


def seen_warnings(env, name="2027-01"):  # noqa: F811
    return [i["id"] for i in month(env, name)["issues"] if i["level"] == "warn"]


def finalize(env, name="2027-01", ack=True):  # noqa: F811
    seen = seen_warnings(env, name) if ack else []
    return env["owner"].post(u(env, f"/payroll/{name}/finalize"), json={"acknowledged": seen})


# ==================== KỲ NHÁP ====================

def test_draft_matches_attendance(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    add_shift(pay, pay["hourly"], "2027-01-05T20:00", "2027-01-06T02:00")
    add_shift(pay, pay["monthly"], "2027-01-04T08:00", "2027-01-04T16:00")
    data = month(pay)
    lan, minh = row(data, pay["hourly"]), row(data, pay["monthly"])
    assert (data["month"], data["status"], data["rules_verified"]) == ("2027-01", "DRAFT", False)
    # 14 giờ × 30.000 + 4 giờ đêm × 30.000 × 30%
    assert (lan["shifts_count"], lan["base_vnd"], lan["night_vnd"], lan["net_vnd"]) == (2, 420_000, 36_000, 456_000)
    assert minh["net_vnd"] == 300_000
    assert data["totals"]["net_vnd"] == 756_000
    assert [s["work_date"] for s in lan["shifts"]] == ["2027-01-04", "2027-01-05"]


def test_shift_crossing_month_end_counts_once(pay):
    add_shift(pay, pay["hourly"], "2027-01-31T20:00", "2027-02-01T02:00")
    assert row(month(pay), pay["hourly"])["shifts_count"] == 1
    assert row(month(pay, "2027-02"), pay["hourly"])["shifts_count"] == 0


def test_week_crossing_month_counts_previous_days(pay):
    for i in range(7):  # 28/12/2026 là thứ Hai
        d = date(2026, 12, 28) + timedelta(i)
        add_shift(pay, pay["hourly"], f"{d}T08:00", f"{d}T16:00")
    lines = row(month(pay), pay["hourly"])["overtime"]
    assert [(o["work_date"], o["minutes"]) for o in lines] == [("2027-01-03", 480)]
    assert row(month(pay, "2026-12"), pay["hourly"])["overtime"] == []


def test_editing_attendance_drops_overtime_approval(pay):
    log = add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T18:00")
    line = row(month(pay), pay["hourly"])["overtime"][0]
    assert line["approved"] is False
    res = patch_entry(pay, pay["hourly"], approve=[line["key"]])
    assert res.status_code == 200 and row(res.json(), pay["hourly"])["overtime_vnd"] == 30_000
    edited = pay["owner"].patch(u(pay, f"/attendance/{log['id']}"),
                                json={"clock_out_at": "2027-01-04T12:00:00Z", "adjust_reason": "Ra trễ hơn"})
    assert edited.status_code == 200
    after = row(month(pay), pay["hourly"])
    assert after["overtime"][0]["minutes"] == 180
    assert (after["overtime"][0]["approved"], after["overtime_vnd"]) == (False, 0)


def test_rest_dates_and_paid_leave(pay):
    add_shift(pay, pay["monthly"], "2027-01-03T08:00", "2027-01-03T16:00")
    data = patch_entry(pay, pay["monthly"], paid_leave_days=2, add_rest_dates=["2027-01-03"]).json()
    line = row(data, pay["monthly"])["overtime"][0]
    assert (line["kind"], row(data, pay["monthly"])["base_vnd"]) == ("rest_day", 900_000)
    done = patch_entry(pay, pay["monthly"], paid_leave_days=2, add_rest_dates=["2027-01-03"], approve=[line["key"]]).json()
    # 2 ngày phép = 600.000; ngày nghỉ làm 8 giờ × 37.500 × 200% = 600.000
    assert (row(done, pay["monthly"])["base_vnd"], row(done, pay["monthly"])["overtime_vnd"]) == (600_000, 600_000)
    assert (row(done, pay["monthly"])["paid_leave_days"], row(done, pay["monthly"])["rest_dates"]) == (2, ["2027-01-03"])


def test_paid_leave_for_a_whole_month_uses_current_rate(pay):
    assert row(patch_entry(pay, pay["monthly"], paid_leave_days=26).json(), pay["monthly"])["base_vnd"] == 7_800_000


def test_settings_change_region_and_holidays(pay):
    assert pay["owner"].get(u(pay, "/payroll/settings")).json() == {"region": "1", "holidays": []}
    add_shift(pay, pay["hourly"], "2027-01-01T08:00", "2027-01-01T16:00")
    saved = pay["owner"].put(u(pay, "/payroll/settings"), json={"region": "3", "holidays": ["2027-01-01"]})
    assert saved.status_code == 200 and saved.json() == {"region": "3", "holidays": ["2027-01-01"]}
    assert row(month(pay), pay["hourly"])["overtime"][0]["kind"] == "holiday"
    assert pay["owner"].put(u(pay, "/payroll/settings"), json={"region": "5", "holidays": []}).status_code == 422
    dup = pay["owner"].put(u(pay, "/payroll/settings"), json={"region": "1", "holidays": ["2027-01-01", "2027-01-01"]})
    assert dup.status_code == 422


def test_terms_drive_insurance_and_tax(pay):
    path = u(pay, f"/payroll/staff/{pay['monthly']['id']}")
    default = pay["owner"].get(path).json()
    assert (default["contract"], default["standard_days"], default["insured"]) == ("none", 26, False)
    body = {**default, "contract": "ge3m", "full_time": True, "insured": True, "insurance_salary": 2_529_999}
    assert pay["owner"].put(path, json=body).status_code == 400
    assert pay["owner"].put(path, json={**body, "insurance_salary": 7_800_000}).status_code == 200
    add_shift(pay, pay["monthly"], "2027-01-04T08:00", "2027-01-04T16:00")
    minh = row(month(pay), pay["monthly"])
    assert (minh["insurance_employee_vnd"], minh["pit_method"], minh["contract"]) == (819_000, "progressive", "ge3m")
    assert pay["owner"].get(path).json()["insurance_salary"] == 7_800_000


def test_adjustments_add_and_remove(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    url = u(pay, "/payroll/2027-01/adjustments")
    added = pay["owner"].post(url, json={"user_id": pay["hourly"]["id"], "kind": "BONUS", "amount": 50_000, "note": ""})
    assert added.status_code == 201
    lan = row(added.json(), pay["hourly"])
    assert (lan["bonus_vnd"], lan["net_vnd"]) == (50_000, 290_000)
    removed = pay["owner"].delete(f"{url}/{lan['adjustments'][0]['id']}")
    assert removed.status_code == 200 and row(removed.json(), pay["hourly"])["net_vnd"] == 240_000
    assert pay["owner"].delete(f"{url}/{lan['adjustments'][0]['id']}").status_code == 404


def test_disabled_staff_with_shifts_still_listed(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    for who in ("hourly", "monthly"):
        assert pay["owner"].patch(u(pay, f"/staff/{pay[who]['id']}"), json={"status": "DISABLED"}).status_code == 200
    ids = {i["user_id"] for i in month(pay)["items"]}
    assert pay["hourly"]["id"] in ids and pay["monthly"]["id"] not in ids


def test_get_draft_writes_nothing(pay):
    month(pay)
    with Session(pay["app"].state.engine) as db:
        assert db.scalar(select(func.count()).select_from(PayrollRun)) == 0


def test_access(pay):
    hourly_id = pay["hourly"]["id"]
    assert pay["owner_b"].get(u(pay, "/payroll/2027-01")).status_code == 404
    assert pay["owner_b"].put(u(pay, f"/payroll/staff/{hourly_id}", "b"), json={}).status_code == 404
    other = pay["owner_b"].patch(u(pay, f"/payroll/2027-01/entries/{hourly_id}", "b"), json={"paid_leave_days": 0})
    assert other.status_code == 404
    manager, manager_client = create_and_login_staff(pay, "ql-1", "Quản lý ca", position="shift_manager")
    for client in (pay["hourly_client"], manager_client):
        for path in ("/payroll/2027-01", "/payroll/settings", f"/payroll/staff/{hourly_id}"):
            assert client.get(u(pay, path)).status_code == 403
    with Session(pay["app"].state.engine) as db:
        db.add(User(role="platform_admin", login="root", display_name="Admin", password_hash=hash_password(TEST_PW),
                    venue_id=None, created_at=NOW.replace(tzinfo=None)))
        db.commit()
    assert login_client(pay["app"], "root").get(u(pay, "/payroll/2027-01")).status_code == 403
    with Session(pay["app"].state.engine) as db:
        db.get(Venue, pay["a"]).plan = "BASIC"
        db.commit()
    blocked = pay["owner"].get(u(pay, "/payroll/2027-01"))
    assert (blocked.status_code, blocked.json()["code"]) == (403, "plan_required")


def test_validation(pay):
    get = lambda name: pay["owner"].get(u(pay, f"/payroll/{name}")).status_code
    assert [get(m) for m in ("2027-13", "abc", "2026-06", "2027-03", "2026-07", "2027-02")] == [422, 422, 400, 400, 200, 200]
    url = u(pay, "/payroll/2027-01/adjustments")
    post = lambda **kw: pay["owner"].post(url, json={"user_id": pay["hourly"]["id"], "kind": "BONUS", "amount": 1000, "note": "ghi chú", **kw}).status_code
    assert post(kind="PENALTY") == 422 and post(amount=-1) == 422 and post(amount=0) == 422
    assert post(kind="CORRECTION", amount=-1000) == 201
    assert post(kind="DAMAGE", note=" ") == 422 and post(user_id=99_999) == 404
    assert patch_entry(pay, pay["hourly"], add_rest_dates=["2027-02-01"]).status_code == 400
    assert patch_entry(pay, pay["hourly"], paid_leave_days=32).status_code == 422


# ==================== CHỐT KỲ ====================

def test_finalized_numbers_never_move(pay):
    log = add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    assert log["payroll_locked"] is False
    assert finalize(pay).status_code == 200
    before = month(pay)
    assert (before["status"], row(before, pay["hourly"])["net_vnd"]) == ("FINALIZED", 240_000)
    edited = pay["owner"].patch(u(pay, f"/attendance/{log['id']}"),
                                json={"clock_out_at": "2027-01-04T05:00:00Z", "adjust_reason": "Sửa sau chốt"})
    assert edited.status_code == 200 and edited.json()["payroll_locked"] is True
    pay["owner"].patch(u(pay, f"/staff/{pay['hourly']['id']}"), json={"wage_rate": 99_000, "display_name": "Tên khác"})
    pay["owner"].put(u(pay, "/payroll/settings"), json={"region": "4", "holidays": ["2027-01-04"]})
    assert add_shift(pay, pay["hourly"], "2027-01-05T08:00", "2027-01-05T16:00")["payroll_locked"] is True
    assert month(pay) == before


def test_finalized_month_rejects_changes(pay):
    assert finalize(pay).status_code == 200
    assert patch_entry(pay, pay["hourly"]).status_code == 409
    body = {"user_id": pay["hourly"]["id"], "kind": "BONUS", "amount": 1000, "note": "x"}
    assert pay["owner"].post(u(pay, "/payroll/2027-01/adjustments"), json=body).status_code == 409
    assert finalize(pay).status_code == 409


def test_concurrent_finalize_creates_one_run(pay):
    second = login_client(pay["app"], "owner-a")
    clients, seen = [pay["owner"], second], seen_warnings(pay)
    with ThreadPoolExecutor(2) as pool:
        codes = list(pool.map(
            lambda c: c.post(u(pay, "/payroll/2027-01/finalize"), json={"acknowledged": seen}).status_code, clients))
    assert sorted(codes) == [200, 409]
    with Session(pay["app"].state.engine) as db:
        assert db.scalar(select(func.count()).select_from(PayrollRun)) == 1


def test_blocked_and_warning_flow(pay):
    assert pay["hourly_client"].post(u(pay, "/my/attendance/clock-in"), json={}).status_code == 201
    blocked = finalize(pay, "2027-02")
    assert (blocked.status_code, blocked.json()["code"]) == (409, "payroll_blocked")
    assert blocked.json()["issues"][0]["display_name"] == "Lan Theo Giờ"
    assert {i["level"] for i in blocked.json()["issues"]} == {"block"}
    pay["clock"].advance(hours=4)
    assert pay["hourly_client"].post(u(pay, "/my/attendance/clock-out"), json={}).status_code == 200
    warned = finalize(pay, "2027-02", ack=False)
    assert (warned.status_code, warned.json()["code"]) == (409, "payroll_warnings")
    assert "month_not_over" in {i["code"] for i in warned.json()["issues"]}
    assert month(pay, "2027-02")["status"] == "DRAFT"
    assert finalize(pay, "2027-02").status_code == 200


def test_reopen_and_paid_rules(pay):
    post = lambda action, body=None: pay["owner"].post(u(pay, f"/payroll/2027-01/{action}"), json=body or {})
    assert post("mark-paid").status_code == 409 and post("reopen", {"reason": "Sai công"}).status_code == 409
    finalize(pay)
    assert post("reopen", {"reason": " "}).status_code == 422
    reopened = post("reopen", {"reason": "Sai công"})
    assert reopened.status_code == 200 and reopened.json()["status"] == "DRAFT"
    with Session(pay["app"].state.engine) as db:
        assert all(e.snapshot is None for e in db.scalars(select(PayrollEntry)))
    finalize(pay)
    paid = post("mark-paid")
    assert paid.status_code == 200 and paid.json()["status"] == "PAID"
    assert post("reopen", {"reason": "Sai công"}).status_code == 409


def test_reopen_keeps_approvals_and_leave(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T18:00")
    key = row(month(pay), pay["hourly"])["overtime"][0]["key"]
    patch_entry(pay, pay["hourly"], approve=[key])
    finalize(pay)
    data = pay["owner"].post(u(pay, "/payroll/2027-01/reopen"), json={"reason": "Kiểm lại"}).json()
    assert row(data, pay["hourly"])["overtime_vnd"] == 30_000


def test_year_overtime_includes_other_months(pay):
    from apps.manage_api.payroll_api import approved_minutes_before
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T18:00")
    patch_entry(pay, pay["hourly"], approve=[row(month(pay), pay["hourly"])["overtime"][0]["key"]])
    with Session(pay["app"].state.engine) as db:
        assert approved_minutes_before(db, pay["a"], "2027-02") == {pay["hourly"]["id"]: 120}
        assert approved_minutes_before(db, pay["a"], "2027-01") == {}
    finalize(pay)
    with Session(pay["app"].state.engine) as db:
        assert approved_minutes_before(db, pay["a"], "2027-02") == {pay["hourly"]["id"]: 120}


def test_my_payslips_only_mine_and_only_finalized(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    add_shift(pay, pay["monthly"], "2027-01-04T08:00", "2027-01-04T16:00")
    mine = lambda who: pay[who].get(u(pay, "/my/payslips"))
    assert mine("hourly_client").json()["items"] == []
    finalize(pay)
    items = mine("hourly_client").json()["items"]
    assert [(i["month"], i["status"], i["net_vnd"]) for i in items] == [("2027-01", "FINALIZED", 240_000)]
    assert "insurance_employer_vnd" not in items[0] and "issues" not in items[0]
    assert "Minh" not in mine("hourly_client").text
    assert mine("monthly_client").json()["items"][0]["net_vnd"] == 300_000
    assert mine("owner").status_code == 403


def test_audit_has_no_amounts(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    pay["owner"].post(u(pay, "/payroll/2027-01/adjustments"),
                      json={"user_id": pay["hourly"]["id"], "kind": "BONUS", "amount": 77_000, "note": "77000"})
    finalize(pay)
    pay["owner"].post(u(pay, "/payroll/2027-01/reopen"), json={"reason": "Kiểm lại"})
    finalize(pay)
    pay["owner"].post(u(pay, "/payroll/2027-01/mark-paid"), json={})
    with Session(pay["app"].state.engine) as db:
        logs = db.scalars(select(AuditLog).where(AuditLog.action.like("payroll%"))).all()
    assert {"payroll_adjusted", "payroll_finalized", "payroll_reopened", "payroll_paid"} <= {l.action for l in logs}
    for text in (str(l.detail) for l in logs):
        assert "vnd" not in text and "77" not in text and "317" not in text


def test_estimates_outside_payroll_use_worked_days(pay):
    """Bảng công và phần 'tạm tính' của nhân viên không còn trả đủ lương tháng khi mới làm 1 ca."""
    add_shift(pay, pay["monthly"], "2027-01-04T08:00", "2027-01-04T16:00")
    add_shift(pay, pay["monthly"], "2027-02-01T08:00", "2027-02-01T16:00")
    status = pay["monthly_client"].get(u(pay, "/my/attendance/status")).json()
    assert status["month_summary"]["estimated_pay_vnd"] == 300_000
    sheet = pay["owner"].get(u(pay, "/reports/timesheet?date_from=2027-01-01&date_to=2027-02-28")).json()
    assert row(sheet, pay["monthly"])["total_estimated_vnd"] == 600_000
    pay["owner"].put(u(pay, f"/payroll/staff/{pay['monthly']['id']}"), json={"standard_days": 20})
    assert pay["monthly_client"].get(u(pay, "/my/attendance/status")).json()["month_summary"]["estimated_pay_vnd"] == 390_000


def test_timesheet_caps_monthly_salary_per_month(pay):
    pay["owner"].put(u(pay, f"/payroll/staff/{pay['monthly']['id']}"), json={"standard_days": 1})
    for day in ("2027-01-04", "2027-01-05", "2027-02-01", "2027-02-02"):
        add_shift(pay, pay["monthly"], f"{day}T08:00", f"{day}T16:00")
    sheet = pay["owner"].get(u(pay, "/reports/timesheet?date_from=2027-01-01&date_to=2027-02-28")).json()
    assert row(sheet, pay["monthly"])["total_estimated_vnd"] == 15_600_000


# ==================== SAU REVIEW ====================

def test_staff_hired_after_the_month_are_not_listed(pay):
    late, _ = create_and_login_staff(pay, "moi-1", "Người Mới", wage_type="hourly", wage_rate=30_000)
    assert late["id"] not in [i["user_id"] for i in month(pay)["items"]]
    assert late["id"] in [i["user_id"] for i in month(pay, "2027-02")["items"]]
    add_shift(pay, late, "2027-01-20T08:00", "2027-01-20T12:00")  # thử việc trước khi có tài khoản
    assert late["id"] in [i["user_id"] for i in month(pay)["items"]]


def test_rest_day_of_previous_month_does_not_count_towards_48_hours(pay):
    for i in range(7):
        d = date(2026, 12, 28) + timedelta(i)
        add_shift(pay, pay["hourly"], f"{d}T08:00", f"{d}T16:00")
    assert patch_entry(pay, pay["hourly"], "2026-12", add_rest_dates=["2026-12-28"]).status_code == 200
    data = row(month(pay), pay["hourly"])
    assert data["overtime"] == [] and data["rest_dates"] == []


# ==================== LỖI NHỎ SAU REVIEW ====================

def test_two_devices_can_approve_different_lines(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T18:00")
    add_shift(pay, pay["hourly"], "2027-01-05T08:00", "2027-01-05T18:00")
    first, second = [o["key"] for o in row(month(pay), pay["hourly"])["overtime"]]
    patch_entry(pay, pay["hourly"], approve=[first])
    patch_entry(pay, pay["hourly"], paid_leave_days=1)
    lan = row(patch_entry(pay, pay["hourly"], approve=[second]).json(), pay["hourly"])
    assert [o["approved"] for o in lan["overtime"]] == [True, True] and lan["paid_leave_days"] == 1
    lan = row(patch_entry(pay, pay["hourly"], unapprove=[first]).json(), pay["hourly"])
    assert [o["approved"] for o in lan["overtime"]] == [False, True]


def test_rest_dates_add_and_remove_one_by_one(pay):
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T16:00")
    patch_entry(pay, pay["hourly"], add_rest_dates=["2027-01-10"])
    lan = row(patch_entry(pay, pay["hourly"], add_rest_dates=["2027-01-03"]).json(), pay["hourly"])
    assert lan["rest_dates"] == ["2027-01-03", "2027-01-10"]
    lan = row(patch_entry(pay, pay["hourly"], remove_rest_dates=["2027-01-10"]).json(), pay["hourly"])
    assert lan["rest_dates"] == ["2027-01-03"]


def test_finalize_rejects_warnings_the_owner_has_not_seen(pay):
    seen = seen_warnings(pay)
    add_shift(pay, pay["hourly"], "2027-01-04T08:00", "2027-01-04T18:00")  # phát sinh tăng ca sau khi mở trang
    post = lambda ids: pay["owner"].post(u(pay, "/payroll/2027-01/finalize"), json={"acknowledged": ids})
    stale = post(seen)
    assert (stale.status_code, stale.json()["code"]) == (409, "payroll_warnings")
    new = [i["id"] for i in stale.json()["issues"]]
    assert f"overtime_pending:{pay['hourly']['id']}" in new
    assert post(new).status_code == 200


def test_month_in_progress_cannot_be_marked_paid(pay):
    assert finalize(pay, "2027-02").status_code == 200
    url = u(pay, "/payroll/2027-02/mark-paid")
    early = pay["owner"].post(url, json={})
    assert early.status_code == 409 and "chưa hết tháng" in early.json()["detail"].lower()
    pay["clock"].now = datetime(2027, 2, 28, 18, 0, tzinfo=timezone.utc)  # 01:00 ngày 01/03 giờ VN
    pay["owner"] = login_client(pay["app"], "owner-a")
    assert pay["owner"].post(url, json={}).status_code == 200
