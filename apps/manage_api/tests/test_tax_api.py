"""API thuế: gom doanh thu, nhóm thuế của món, khoản nhập tay, quyền xem."""
import uuid
from datetime import date, datetime, timedelta, timezone

import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.models import (
    AuditLog, PayrollEntry, PayrollRun, PlaySession, Product, SessionItem, User, Venue, Voucher,
)
from apps.manage_api.security import hash_password
from apps.manage_api.tests.test_reports import PASSWORD, p, play, relogin, sign_in, v  # noqa: F401

NOW = datetime(2027, 6, 30, 5, 0, tzinfo=timezone.utc)  # 12:00 ngày 30/06/2027 giờ VN
MILLION = 1_000_000


@pytest.fixture
def t(p):  # noqa: F811
    """Quán A ngày 30/06/2027: một bàn 60.000 đ/giờ, nước chưa phân nhóm, phấn thuộc nhóm bán hàng hoá."""
    p["clock"].now = NOW
    relogin(p)
    p["table"] = p["owner"].post(v(p, "/tables"), json={"name": "Bàn 1", "hourly_rate": 60_000}).json()["id"]
    p["water"] = p["owner"].post(v(p, "/products"), json={"name": "Nước", "price": 10_000}).json()["id"]
    p["chalk"] = p["owner"].post(v(p, "/products"), json={"name": "Phấn", "price": 20_000, "tax_group": "GOODS"}).json()["id"]
    return p


def paid(t, table_amount, ended="2027-06-15T05:00", items=(), voucher=None, discount=0, venue="a"):
    """Ghi thẳng một phiên đã thu tiền; `items` gồm (mã món, tiền, nhóm chụp lúc gọi). `ended` là giờ UTC."""
    end = datetime.fromisoformat(ended)
    with Session(t["app"].state.engine) as db:
        voucher_id = None
        if voucher:
            row = Voucher(venue_id=t[venue], customer_id=1, code=uuid.uuid4().hex[:10], kind=voucher, value=1, label="x",
                          status="USED", expires_at=end, created_at=end)
            db.add(row)
            db.flush()
            voucher_id = row.id
        amount = sum(i[1] for i in items)
        session = PlaySession(
            id=str(uuid.uuid4()), venue_id=t[venue], table_id=t["table"], started_at=end - timedelta(hours=1), ended_at=end,
            status="PAID", rate_snapshot=60_000, table_amount=table_amount, items_amount=amount,
            total_amount=table_amount + amount - discount, voucher_id=voucher_id, voucher_discount=discount,
            billable_minutes=60, opened_by=1, closed_by=1)
        db.add(session)
        db.flush()
        for product_id, value, group in items:
            db.add(SessionItem(session_id=session.id, venue_id=t[venue], product_id=product_id, name_snapshot="món",
                               unit_price=value, quantity=1, created_by=1, created_at=end, tax_group_snapshot=group))
        db.commit()
        return session.id


def tax(t, year=2027, client="owner", venue="a"):
    res = t[client].get(v(t, f"/tax/{year}", venue))
    assert res.status_code == 200, res.text
    return res.json()


def add(t, kind, **body):
    return t["owner"].post(v(t, f"/tax/{kind}"), json=body)


def group(t, product, value):
    res = t["owner"].patch(v(t, f"/products/{t[product]}"), json={"tax_group": value})
    assert res.status_code == 200, res.text
    return res.json()


# ==================== DOANH THU ====================

def test_total_equals_revenue_report(t):
    play(t, t["table"], 60, items=[(t["water"], 2), (t["chalk"], 1)])
    play(t, t["table"], 15, void=True)
    paid(t, 60_000, items=[(t["chalk"], 40_000, "GOODS")], voucher="discount_vnd", discount=33_333)
    paid(t, 60_000, "2027-02-01T05:00", items=[(t["chalk"], 40_000, "GOODS")], voucher="free_minutes", discount=30_000)
    data = tax(t)
    report = t["owner"].get(v(t, "/reports/revenue?date_from=2027-01-01&date_to=2027-12-31")).json()
    assert data["total_vnd"] == report["totals"]["revenue"] == 100_000 + 66_667 + 70_000
    months = {m["month"]: m for m in data["months"]}
    assert months["2027-02"]["groups"] == {"SERVICE": 30_000, "GOODS": 40_000}
    assert list(months) == [f"2027-{m:02d}" for m in range(1, 7)]
    assert sum(sum(m["groups"].values()) for m in data["months"]) == data["total_vnd"]


def test_selling_records_the_current_group(t):
    group(t, "water", "FOOD_SERVICE")
    play(t, t["table"], 60, items=[(t["water"], 3)])
    assert tax(t)["months"][-1]["groups"] == {"SERVICE": 60_000, "FOOD_SERVICE": 30_000}


def test_changing_group_keeps_history(t):
    play(t, t["table"], 60, items=[(t["chalk"], 1)])
    paid(t, 0, items=[(t["chalk"], 7_000, None)])  # dòng có từ trước khi có nhóm thuế
    group(t, "chalk", "FOOD_SERVICE")
    assert tax(t)["months"][-1]["groups"] == {"SERVICE": 60_000, "GOODS": 20_000, "FOOD_SERVICE": 7_000}


def test_changing_group_during_a_session_splits_the_line(t):
    session = t["staff"].post(v(t, f"/tables/{t['table']}/open"), json={}).json()["id"]
    order = lambda: t["staff"].post(v(t, f"/sessions/{session}/items"), json={"product_id": t["chalk"], "quantity": 1}).json()["items"]
    assert [i["quantity"] for i in order()] == [1] and [i["quantity"] for i in order()] == [2]
    group(t, "chalk", "FOOD_SERVICE")
    assert [i["quantity"] for i in order()] == [2, 1]


def test_unclassified_blocks_estimate(t):
    paid(t, 1_200 * MILLION, items=[(t["water"], 50_000, None)])
    data = tax(t)
    assert (data["estimate"], data["due"], data["projected_estimate"]) == (None, None, None)
    assert data["unclassified"] == {"amount_vnd": 50_000, "products": [{"id": t["water"], "name": "Nước", "amount_vnd": 50_000}]}
    assert data["total_vnd"] == 1_200_050_000 and data["progress_bp"] == 12_000
    group(t, "water", "FOOD_SERVICE")
    data = tax(t)
    assert data["unclassified"] == {"amount_vnd": 0, "products": []}
    assert data["estimate"]["vat"] == {"SERVICE": 60 * MILLION, "FOOD_SERVICE": 1_500}


def test_product_group_can_be_cleared_and_is_validated(t):
    assert group(t, "chalk", None)["tax_group"] is None
    assert t["owner"].patch(v(t, f"/products/{t['chalk']}"), json={"price": 1_000}).json()["tax_group"] is None
    group(t, "chalk", "GOODS")
    assert t["owner"].patch(v(t, f"/products/{t['chalk']}"), json={"price": 2_000}).json()["tax_group"] == "GOODS"
    assert t["owner"].patch(v(t, f"/products/{t['chalk']}"), json={"tax_group": "RUOU"}).status_code == 422
    assert t["owner"].get(v(t, "/products")).json()[1]["tax_group"] == "GOODS"


def test_year_boundary_uses_venue_time(t):
    paid(t, 5_000, "2026-12-31T17:30")  # 00:30 ngày 01/01/2027 giờ VN
    paid(t, 3_000, "2026-12-31T16:30")
    assert (tax(t)["total_vnd"], tax(t, 2026)["total_vnd"]) == (5_000, 3_000)
    assert tax(t)["months"][0]["app_vnd"] == 5_000


def test_manual_revenue_counts_to_threshold(t):
    paid(t, 600 * MILLION)
    assert tax(t)["estimate"]["over_threshold"] is False
    res = add(t, "revenue-entries", month="2027-01", tax_group="GOODS", amount=500 * MILLION, note="Cơ sở 2")
    assert res.status_code == 201
    data = res.json()
    january = data["months"][0]
    assert (january["app_vnd"], january["manual_vnd"], data["total_vnd"]) == (0, 500 * MILLION, 1_100 * MILLION)
    assert data["estimate"]["over_threshold"] and data["due"] == {"vat_vnd": 35 * MILLION, "pit_vnd": 1_318_182}
    assert next(d for d in data["deadlines"] if d["code"] == "einvoice")["due"] == "2027-07-30"  # vượt mốc trong quý 2
    entry = data["entries"][0]
    assert (entry["month"], entry["amount"], entry["note"]) == ("2027-01", 500 * MILLION, "Cơ sở 2")
    after = t["owner"].delete(v(t, f"/tax/revenue-entries/{entry['id']}")).json()
    assert after["total_vnd"] == 600 * MILLION and after["entries"] == []
    assert t["owner"].delete(v(t, f"/tax/revenue-entries/{entry['id']}")).status_code == 404


# ==================== SỐ THUẾ ====================

def test_forecast_and_projected_estimate(t):
    paid(t, 700 * MILLION, "2027-02-10T05:00")
    paid(t, 180 * MILLION, "2027-06-15T05:00")
    data = tax(t)
    assert (data["forecast"]["daily_vnd"], data["forecast"]["cross_date"]) == (3 * MILLION, "2027-08-10")
    assert data["projected_estimate"]["total_vnd"] == 880 * MILLION + 3 * MILLION * 184
    assert data["projected_estimate"]["over_threshold"] and data["estimate"]["vat_vnd"] == 0


def test_forecast_of_a_new_venue_uses_the_days_it_has(t):
    paid(t, 60 * MILLION, "2027-06-11T05:00")  # mới dùng app 20 ngày
    assert tax(t)["forecast"]["daily_vnd"] == 3 * MILLION


def test_costs_payroll_and_payments(t):
    paid(t, 1_500 * MILLION)
    with Session(t["app"].state.engine) as db:
        for month, status in (("2027-01", "FINALIZED"), ("2027-02", "PAID"), ("2027-03", "DRAFT"), ("2026-12", "PAID")):
            run = PayrollRun(venue_id=t["a"], month=month, status=status)
            db.add(run)
            db.flush()
            db.add(PayrollEntry(run_id=run.id, user_id=2, paid_leave_days=0, rest_dates=[], approved_overtime=[],
                                snapshot={"gross_vnd": 100 * MILLION, "insurance_employer_vnd": 20 * MILLION}))
        db.commit()
    add(t, "cost-entries", month="2027-03", category="RENT", amount=900 * MILLION, has_invoice=True, note="")
    data = add(t, "cost-entries", month="2027-03", category="OTHER", amount=5 * MILLION, has_invoice=False, note="").json()
    assert data["costs"] == {"invoiced_vnd": 900 * MILLION, "uninvoiced_vnd": 5 * MILLION, "payroll_vnd": 240 * MILLION}
    assert data["estimate"]["pit_income"]["profit_vnd"] == 360 * MILLION
    data = add(t, "payments", year=2027, quarter=1, tax="VAT", amount=80 * MILLION, paid_on="2027-04-20", note="").json()
    assert data["due"] == {"vat_vnd": -5 * MILLION, "pit_vnd": 10 * MILLION}
    body = {"taxpayer_name": " Nguyễn Văn A ", "tax_code": "0123456789", "business_address": "Hà Nội",
            "pit_method": "INCOME", "reduction_confirmed": True}
    saved = t["owner"].put(v(t, "/tax/profile"), json=body)
    assert saved.status_code == 200 and saved.json()["taxpayer_name"] == "Nguyễn Văn A"
    assert t["owner"].get(v(t, "/tax/profile")).json() == saved.json()
    data = tax(t)
    assert data["due"]["pit_vnd"] == 360 * MILLION * 15 // 100 * 7 // 10 and data["profile"]["pit_method"] == "INCOME"


def test_2026_shows_total_only(t):
    paid(t, 1_200 * MILLION, "2026-11-10T05:00")
    data = tax(t, 2026)
    assert (data["computed"], data["total_vnd"]) == (False, 1_200 * MILLION)
    assert [data[k] for k in ("estimate", "projected_estimate", "forecast", "due", "deadlines")] == [None, None, None, None, []]


def test_past_year_has_no_forecast_but_keeps_the_estimate(t):
    paid(t, 1_200 * MILLION)
    t["clock"].now = datetime(2028, 2, 1, 5, 0, tzinfo=timezone.utc)
    relogin(t)
    data = tax(t)
    assert data["forecast"] is None and data["estimate"]["over_threshold"] and len(data["months"]) == 12
    assert tax(t, 2028)["total_vnd"] == 0


# ==================== KIỂM DỮ LIỆU VÀ QUYỀN ====================

def test_validation(t):
    status = lambda year: t["owner"].get(v(t, f"/tax/{year}")).status_code
    assert [status(y) for y in (2025, 2026, 2027, 2028)] == [400, 200, 200, 400]
    entry = lambda **kw: add(t, "revenue-entries", **{"month": "2027-01", "tax_group": "GOODS", "amount": 0, "note": "", **kw}).status_code
    assert [entry(), entry(month="2027-07"), entry(month="2025-12"), entry(amount=-1), entry(tax_group="X"), entry(month="2027-13")] == [
        201, 400, 400, 422, 422, 422]
    cost = {"month": "2027-01", "category": "RENT", "amount": 1, "has_invoice": True, "note": ""}
    assert add(t, "cost-entries", **{**cost, "amount": 0}).status_code == 422
    assert add(t, "cost-entries", **{**cost, "category": "PHAT"}).status_code == 422
    pay = {"year": 2027, "quarter": 1, "tax": "VAT", "amount": 1, "paid_on": "2027-04-20", "note": ""}
    assert add(t, "payments", **{**pay, "quarter": 5}).status_code == 422
    assert add(t, "payments", **{**pay, "paid_on": "2027-07-01"}).status_code == 400
    assert add(t, "payments", **{**pay, "year": 2028}).status_code == 400
    bad = {"taxpayer_name": "", "tax_code": "12ab", "business_address": "", "pit_method": "REVENUE", "reduction_confirmed": False}
    assert t["owner"].put(v(t, "/tax/profile"), json=bad).status_code == 422
    assert t["owner"].put(v(t, "/tax/profile"), json={**bad, "tax_code": ""}).status_code == 200


def test_access(t):
    created = add(t, "revenue-entries", month="2027-01", tax_group="GOODS", amount=1, note="").json()["entries"][0]["id"]
    assert t["owner_b"].get(v(t, "/tax/2027")).status_code == 404
    assert t["owner_b"].delete(v(t, f"/tax/revenue-entries/{created}", "b")).status_code == 404
    assert tax(t, client="owner_b", venue="b")["total_vnd"] == 0
    assert t["staff"].get(v(t, "/tax/2027")).status_code == 403 and t["staff"].get(v(t, "/tax/profile")).status_code == 403
    with Session(t["app"].state.engine) as db:
        db.add(User(role="platform_admin", login="root", display_name="Admin", password_hash=hash_password(PASSWORD),
                    venue_id=None, created_at=NOW.replace(tzinfo=None)))
        db.commit()
    assert sign_in(t["app"], "root").get(v(t, "/tax/2027")).status_code == 403
    with Session(t["app"].state.engine) as db:
        db.get(Venue, t["a"]).plan = "BASIC"
        db.commit()
    blocked = t["owner"].get(v(t, "/tax/2027"))
    assert (blocked.status_code, blocked.json()["code"], blocked.json()["feature"]) == (403, "plan_required", "tax")


def test_audit_has_no_amounts(t):
    entry = add(t, "revenue-entries", month="2027-01", tax_group="GOODS", amount=77_000, note="bí mật 77000").json()["entries"][0]
    t["owner"].delete(v(t, f"/tax/revenue-entries/{entry['id']}"))
    add(t, "cost-entries", month="2027-01", category="RENT", amount=77_000, has_invoice=True, note="77000")
    add(t, "payments", year=2027, quarter=1, tax="PIT", amount=77_000, paid_on="2027-04-20", note="77000")
    t["owner"].put(v(t, "/tax/profile"), json={"taxpayer_name": "Tên 77", "tax_code": "0777777777", "business_address": "77",
                                              "pit_method": "REVENUE", "reduction_confirmed": False})
    with Session(t["app"].state.engine) as db:
        logs = db.scalars(select(AuditLog).where(AuditLog.action.like("tax%"))).all()
    assert {"tax_entry_changed", "tax_profile_updated"} == {a.action for a in logs} and len(logs) == 5
    assert all("77" not in f"{a.detail}{a.target}" for a in logs)


def test_reading_writes_nothing(t):
    tax(t)
    t["owner"].get(v(t, "/tax/profile"))
    with Session(t["app"].state.engine) as db:
        assert db.scalar(select(Product.tax_group).where(Product.id == t["chalk"])) == "GOODS"
        from apps.manage_api.models import VenueTaxProfile
        assert db.scalars(select(VenueTaxProfile)).all() == []


# ==================== GỢI Ý CỦA BILLY ====================

@pytest.mark.parametrize("amount, expected", [
    (699_999_999, None), (700 * MILLION, ("70", "info")), (900 * MILLION, ("90", "remind")), (1_000 * MILLION, ("100", "warn")),
])
def test_threshold_hint(t, amount, expected):
    t["owner"].post(v(t, "/tax/revenue-entries"), json={"month": "2027-01", "tax_group": "GOODS", "amount": 100 * MILLION, "note": ""})
    paid(t, amount - 100 * MILLION)
    hints = [h for h in t["owner"].get("/api/hints").json()["hints"] if h["kind"] == "tax_threshold"]
    assert [(h["id"], h["severity"], h["action"]["href"]) for h in hints] == (
        [(f"tax-threshold-2027-{expected[0]}", expected[1], "#/tax")] if expected else [])
    with Session(t["app"].state.engine) as db:
        db.get(Venue, t["a"]).plan = "BASIC"
        db.commit()
    assert not [h for h in t["owner"].get("/api/hints").json()["hints"] if h["kind"] == "tax_threshold"]


# ==================== HẠN NỘP ====================

def test_january_keeps_the_open_deadlines_of_last_year(t):
    paid(t, 1_500 * MILLION, "2027-11-15T05:00")
    t["clock"].now = datetime(2028, 1, 10, 5, 0, tzinfo=timezone.utc)
    relogin(t)
    codes = lambda: [(d["code"], d["due"]) for d in tax(t, 2028)["deadlines"]]
    assert codes() == [("einvoice", "2028-01-30"), ("quarter_4", "2028-01-31"), ("revenue_notice", "2029-01-31")]
    t["clock"].now = datetime(2028, 1, 31, 5, 0, tzinfo=timezone.utc)
    relogin(t)
    assert codes()[0] == ("quarter_4", "2028-01-31")
    t["clock"].now = datetime(2028, 2, 1, 5, 0, tzinfo=timezone.utc)
    relogin(t)
    assert codes() == [("revenue_notice", "2029-01-31")]


def test_forecast_crossing_brings_its_deadlines(t):
    paid(t, 900 * MILLION, "2027-06-29T05:00")
    data = tax(t)
    assert data["forecast"]["cross_date"] == "2027-07-02"
    assert [(d["code"], d["due"]) for d in data["forecast"]["deadlines"]] == [("einvoice", "2027-10-30"), ("quarter_3", "2027-10-31")]
    paid(t, 200 * MILLION, "2027-06-29T06:00")
    assert tax(t)["forecast"]["deadlines"] == []
