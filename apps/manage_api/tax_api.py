"""API thuế hộ kinh doanh: gom doanh thu đã thu tiền theo nhóm thuế, ước tính số thuế và hạn nộp.

Chỉ chủ quán xem được. Nhật ký không ghi số tiền hay thông tin người nộp thuế, vì quản trị nền tảng
đọc được nhật ký nhưng không được xem doanh thu của từng quán."""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Callable, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import BaseModel, Field, field_validator
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, audit, utc_naive
from apps.manage_api.exports import file_response
from apps.manage_api.models import (
    PayrollEntry,
    PayrollRun,
    PlaySession,
    Product,
    SessionItem,
    TaxCostEntry,
    TaxPayment,
    TaxRevenueEntry,
    Venue,
    VenueTaxProfile,
    Voucher,
)
from apps.manage_api.tax import (
    RECENT_DAYS,
    TAX_GROUPS,
    UNCLASSIFIED,
    amount_due,
    deadlines,
    estimate_year,
    forecast,
    forecast_deadlines,
    method_used,
    split_session,
    tax_rules,
)
from apps.manage_api.tax_exports import tax_docx, tax_xlsx

FIRST_YEAR = 2026  # năm 2026 chỉ hiện tổng doanh thu
FIRST_TAX_YEAR = 2027
MIN_RECENT_DAYS = 14  # quán mới dùng app: ít ngày hơn thì tốc độ chưa đáng tin
MAX_AMOUNT = 100_000_000_000

TaxGroup = Literal["SERVICE", "FOOD_SERVICE", "GOODS"]
Month = Annotated[str, Field(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")]
Note = Annotated[str, Field(max_length=200)]


class TaxProfileBody(BaseModel):
    taxpayer_name: str = Field(default="", max_length=120)
    tax_code: str = Field(default="", max_length=20)
    business_address: str = Field(default="", max_length=200)
    pit_method: Literal["REVENUE", "INCOME"] = "REVENUE"
    reduction_confirmed: bool = False

    @field_validator("taxpayer_name", "tax_code", "business_address")
    @classmethod
    def strip(cls, value: str) -> str:
        return value.strip()

    @field_validator("tax_code")
    @classmethod
    def valid_code(cls, value: str) -> str:
        if value and not (10 <= len(value) <= 14 and value.replace("-", "").isascii() and value.replace("-", "").isdigit()):
            raise ValueError("Mã số thuế gồm 10 đến 14 chữ số, có thể có dấu gạch.")
        return value


class RevenueBody(BaseModel):
    month: Month
    tax_group: TaxGroup
    amount: int = Field(ge=0, le=MAX_AMOUNT)  # cho phép 0 để ghi nhận tháng trước không có doanh thu
    note: Note = ""


class CostBody(BaseModel):
    month: Month
    category: Literal["RENT", "UTILITIES", "PURCHASE", "REPAIR", "OTHER"]
    amount: int = Field(gt=0, le=MAX_AMOUNT)
    has_invoice: bool
    note: Note = ""


class PaymentBody(BaseModel):
    year: int
    quarter: int = Field(ge=1, le=4)
    tax: Literal["VAT", "PIT"]
    amount: int = Field(gt=0, le=MAX_AMOUNT)
    paid_on: date
    note: Note = ""


def day_start_utc(day: date, zone: ZoneInfo) -> datetime:
    return datetime(day.year, day.month, day.day, tzinfo=zone).astimezone(timezone.utc).replace(tzinfo=None)


def paid_filter(venue_id: int, first: date, last: date, zone: ZoneInfo) -> tuple:
    """Phiên đã thu tiền, theo ngày kết thúc giờ quán: cùng quy tắc với báo cáo doanh thu."""
    return (PlaySession.venue_id == venue_id, PlaySession.status == "PAID",
            PlaySession.ended_at >= day_start_utc(first, zone),
            PlaySession.ended_at < day_start_utc(last + timedelta(days=1), zone))


def load_invoices(db: Session, venue_id: int, first: date, last: date, zone: ZoneInfo) -> list[dict[str, Any]]:
    """Từng phiên đã thu tiền với tiền chia theo nhóm thuế, cũ trước."""
    where = paid_filter(venue_id, first, last, zone)
    items: dict[str, list[tuple[str | None, int]]] = defaultdict(list)
    unclassified: dict[str, dict[int, int]] = defaultdict(lambda: defaultdict(int))
    for session_id, product_id, amount, snapshot, current in db.execute(
        select(SessionItem.session_id, SessionItem.product_id, SessionItem.unit_price * SessionItem.quantity,
               SessionItem.tax_group_snapshot, Product.tax_group)
        .join(PlaySession, PlaySession.id == SessionItem.session_id)
        .join(Product, Product.id == SessionItem.product_id).where(*where)
    ):
        group = snapshot or current
        items[session_id].append((group, amount))
        if group is None:
            unclassified[session_id][product_id] += amount
    out = []
    for session_id, ended_at, total, discount, kind in db.execute(
        select(PlaySession.id, PlaySession.ended_at, PlaySession.total_amount, PlaySession.voucher_discount, Voucher.kind)
        .outerjoin(Voucher, Voucher.id == PlaySession.voucher_id).where(*where).order_by(PlaySession.ended_at, PlaySession.id)
    ):
        total, discount, lines = total or 0, discount or 0, items[session_id]
        # Suy tiền giờ từ tổng hoá đơn, để tổng các nhóm luôn khớp báo cáo doanh thu.
        table_amount = total + discount - sum(amount for _, amount in lines)
        out.append({
            "invoice_no": session_id[:8].upper(), "ended_at": ended_at.replace(tzinfo=timezone.utc).astimezone(zone).replace(tzinfo=None),
            "groups": split_session(table_amount, lines, kind, discount), "total_vnd": total,
            "unclassified": dict(unclassified[session_id]),
        })
    return out


def year_revenue_total(db: Session, venue_id: int, year: int, zone: ZoneInfo) -> int:
    """Doanh thu cả năm gồm khoản nhập tay; chỉ một câu SELECT vì gợi ý của Billy gọi thường xuyên."""
    app = select(func.coalesce(func.sum(PlaySession.total_amount), 0)).where(
        *paid_filter(venue_id, date(year, 1, 1), date(year, 12, 31), zone)).scalar_subquery()
    manual = select(func.coalesce(func.sum(TaxRevenueEntry.amount), 0)).where(
        TaxRevenueEntry.venue_id == venue_id, TaxRevenueEntry.month.like(f"{year}-%")).scalar_subquery()
    return db.scalar(select(app + manual))


def profile_view(row: VenueTaxProfile | None) -> dict[str, Any]:
    if row is None:
        return TaxProfileBody().model_dump()
    return {k: getattr(row, k) for k in TaxProfileBody.model_fields}


def payroll_cost(db: Session, venue_id: int, first_month: str, last_month: str) -> int:
    """Chi phí lương của các kỳ đã chốt: thu nhập nhân viên cộng phần bảo hiểm quán đóng."""
    rows = db.scalars(select(PayrollEntry.snapshot).join(PayrollRun, PayrollRun.id == PayrollEntry.run_id).where(
        PayrollRun.venue_id == venue_id, PayrollRun.status.in_(("FINALIZED", "PAID")),
        PayrollRun.month >= first_month, PayrollRun.month <= last_month))
    return sum(s["gross_vnd"] + s["insurance_employer_vnd"] for s in rows if s)


def recent_pace(db: Session, venue_id: int, today: date, zone: ZoneInfo) -> tuple[int, int]:
    """Doanh thu trong app của tối đa 60 ngày gần nhất và số ngày để chia, tính từ ngày đầu quán có doanh thu."""
    first = today - timedelta(days=RECENT_DAYS - 1)
    amount = db.scalar(select(func.coalesce(func.sum(PlaySession.total_amount), 0)).where(
        *paid_filter(venue_id, first, today, zone)))
    earliest = db.scalar(select(func.min(PlaySession.ended_at)).where(
        PlaySession.venue_id == venue_id, PlaySession.status == "PAID"))
    if earliest is None:
        return 0, RECENT_DAYS
    used = (today - earliest.replace(tzinfo=timezone.utc).astimezone(zone).date()).days + 1
    return amount, min(RECENT_DAYS, max(MIN_RECENT_DAYS, used))


def load_tax_year(
    db: Session, venue_id: int, year: int, now: datetime, zone: ZoneInfo, through_month: int = 12,
) -> dict[str, Any]:
    """Số liệu thuế từ đầu năm tới hết `through_month` (bảng kê quý dùng tháng cuối quý). Chỉ đọc."""
    today = now.astimezone(zone).date()
    last_month = min(through_month, today.month) if year == today.year else through_month
    first, last = date(year, 1, 1), (date(year, last_month, 1) + timedelta(days=32)).replace(day=1) - timedelta(days=1)
    first_key, last_key = f"{year}-01", f"{year}-{last_month:02d}"
    in_period = lambda model: (model.venue_id == venue_id, model.month >= first_key, model.month <= last_key)
    invoices = load_invoices(db, venue_id, first, last, zone)
    entries = db.scalars(select(TaxRevenueEntry).where(*in_period(TaxRevenueEntry)).order_by(TaxRevenueEntry.month, TaxRevenueEntry.id)).all()
    costs = db.scalars(select(TaxCostEntry).where(*in_period(TaxCostEntry)).order_by(TaxCostEntry.month, TaxCostEntry.id)).all()
    payments = db.scalars(select(TaxPayment).where(
        TaxPayment.venue_id == venue_id, TaxPayment.year == year, TaxPayment.quarter <= (through_month + 2) // 3,
    ).order_by(TaxPayment.paid_on, TaxPayment.id)).all()
    profile = profile_view(db.get(VenueTaxProfile, venue_id))

    months = {f"{year}-{m:02d}": {"app": defaultdict(int), "manual": defaultdict(int)} for m in range(1, last_month + 1)}
    by_day: dict[date, int] = defaultdict(int)
    missing: dict[int, int] = defaultdict(int)
    for invoice in invoices:
        day = invoice["ended_at"].date()
        by_day[day] += invoice["total_vnd"]
        for group, amount in invoice["groups"].items():
            months[day.strftime("%Y-%m")]["app"][group] += amount
        for product_id, amount in invoice["unclassified"].items():
            missing[product_id] += amount
    for entry in entries:
        months[entry.month]["manual"][entry.tax_group] += entry.amount
        # Khoản nhập theo tháng tính vào ngày cuối tháng (tháng này thì hôm nay) khi tìm ngày vượt mốc.
        month_end = (date.fromisoformat(f"{entry.month}-01") + timedelta(days=32)).replace(day=1) - timedelta(days=1)
        by_day[min(month_end, today)] += entry.amount

    ordered = lambda parts: {g: parts[g] for g in (*TAX_GROUPS, UNCLASSIFIED) if parts.get(g)}
    month_rows, revenue = [], defaultdict(int)
    for name, parts in months.items():
        both = {g: parts["app"].get(g, 0) + parts["manual"].get(g, 0) for g in (*TAX_GROUPS, UNCLASSIFIED)}
        for group, amount in both.items():
            revenue[group] += amount
        month_rows.append({"month": name, "groups": ordered(both), "app_groups": ordered(parts["app"]),
                           "manual_groups": ordered(parts["manual"]), "app_vnd": sum(parts["app"].values()),
                           "manual_vnd": sum(parts["manual"].values())})
    revenue = ordered(revenue)
    total = sum(revenue.values())

    rules = tax_rules(year)
    values = {key: rule["value"] for key, rule in rules.items()}
    threshold = values["tax_threshold"]
    invoiced = sum(c.amount for c in costs if c.has_invoice)
    payroll = payroll_cost(db, venue_id, first_key, last_key)
    paid = lambda tax: sum(p.amount for p in payments if p.tax == tax)
    # Phiên bị giảm hết tiền có thể còn món chưa phân nhóm nhưng không còn doanh thu, nên xét theo doanh thu.
    unclassified = revenue.get(UNCLASSIFIED, 0)
    computed = year >= FIRST_TAX_YEAR
    estimate = projected = due = pace = crossed = None
    if computed:
        if total > threshold:
            running = 0
            for day in sorted(by_day):
                running += by_day[day]
                if running > threshold:
                    crossed = day
                    break
        if year == today.year and through_month == 12:
            amount, days = recent_pace(db, venue_id, today, zone)
            pace = forecast(revenue, amount, today, threshold, days)
        if not unclassified:
            confirmed = profile["reduction_confirmed"]
            estimate = estimate_year(revenue, invoiced, payroll, confirmed, values)
            due = amount_due(estimate, profile["pit_method"], paid("VAT"), paid("PIT"))
            if pace and not estimate["over_threshold"]:
                expected = sum(pace["projected"].values())
                # Chi phí mới có tới hôm nay nên nhân theo cùng tỷ lệ với doanh thu dự kiến.
                scale = lambda cost: cost * expected // total if total else cost
                projected = estimate_year(pace["projected"], scale(invoiced), scale(payroll), confirmed, values)
    due_dates = deadlines(year, total > threshold, crossed, values) if computed else []
    # Trong tháng 1, hạn của năm trước vẫn còn và gần hơn mọi hạn của năm nay.
    if year == today.year and year > FIRST_TAX_YEAR and today <= date(year, 1, 31):
        last_year = load_tax_year(db, venue_id, year - 1, now, zone)["deadlines"]
        due_dates = [d for d in last_year if d["due"] >= today.isoformat()] + due_dates
    names = dict(db.execute(select(Product.id, Product.name).where(Product.id.in_(missing))).tuples().all()) if missing else {}
    return {
        "year": year, "computed": computed, "through_month": last_month,
        "rules": rules, "rules_verified": all(r["verified"] for r in rules.values()), "profile": profile,
        "months": month_rows, "revenue": revenue, "total_vnd": total,
        "threshold_vnd": threshold, "progress_bp": total * 10_000 // threshold,
        "unclassified": {"amount_vnd": unclassified, "products": sorted(
            ({"id": i, "name": names[i], "amount_vnd": a} for i, a in missing.items() if a), key=lambda p: (-p["amount_vnd"], p["id"]))},
        "costs": {"invoiced_vnd": invoiced, "uninvoiced_vnd": sum(c.amount for c in costs if not c.has_invoice), "payroll_vnd": payroll},
        "estimate": estimate, "projected_estimate": projected,
        "forecast": {**pace, "cross_date": pace["cross_date"].isoformat() if pace["cross_date"] else None,
                     "deadlines": forecast_deadlines(pace["cross_date"], values)} if pace else None,
        "method_used": method_used(estimate, profile["pit_method"]) if estimate else None,
        "paid": {"vat_vnd": paid("VAT"), "pit_vnd": paid("PIT")}, "due": due,
        "crossed_on": crossed.isoformat() if crossed else None,
        "deadlines": due_dates,
        "entries": [{"id": e.id, "month": e.month, "tax_group": e.tax_group, "amount": e.amount, "note": e.note} for e in entries],
        "cost_entries": [{"id": c.id, "month": c.month, "category": c.category, "amount": c.amount,
                          "has_invoice": c.has_invoice, "note": c.note} for c in costs],
        "payments": [{"id": p.id, "quarter": p.quarter, "tax": p.tax, "amount": p.amount,
                      "paid_on": p.paid_on.isoformat(), "note": p.note} for p in payments],
    }


def build_tax_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
) -> APIRouter:
    router = APIRouter(prefix="/api/venues/{venue_id}/tax", tags=["tax"])
    zone = ZoneInfo(timezone_name)
    Db = Annotated[Session, Depends(get_db)]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]

    def today() -> date:
        return now_fn().astimezone(zone).date()

    def check_year(year: int) -> None:
        if year < FIRST_YEAR:
            raise HTTPException(400, f"Chỉ xem được từ năm {FIRST_YEAR}.")
        if year > today().year:
            raise HTTPException(400, "Chưa tới năm này.")

    def check_month(month: str) -> None:
        check_year(int(month[:4]))
        if month > today().strftime("%Y-%m"):
            raise HTTPException(400, "Chưa tới tháng này.")

    def save_entry(db: Session, principal: Principal, venue_id: int, row: Any, kind: str, period: str, op: str) -> None:
        if op == "add":
            db.add(row)
        else:
            db.delete(row)
        audit(db, now_fn(), "tax_entry_changed", actor=principal.user, venue_id=venue_id,
              detail={"kind": kind, "period": period, "op": op})
        db.commit()

    @router.get("/profile")
    def get_profile(venue_id: int, _: OwnerOnly, db: Db):
        return profile_view(db.get(VenueTaxProfile, venue_id))

    @router.put("/profile")
    def put_profile(venue_id: int, body: TaxProfileBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        row = db.get(VenueTaxProfile, venue_id)
        if row is None:
            row = VenueTaxProfile(venue_id=venue_id)
            db.add(row)
        for key, value in body.model_dump().items():
            setattr(row, key, value)
        row.updated_at = utc_naive(now)
        audit(db, now, "tax_profile_updated", actor=principal.user, venue_id=venue_id)
        db.commit()
        return profile_view(row)

    @router.get("/{year}")
    def get_year(venue_id: int, year: int, _: OwnerOnly, db: Db):
        check_year(year)
        return load_tax_year(db, venue_id, year, now_fn(), zone)

    def log_export(db: Session, principal: Principal, venue_id: int, period: str, kind: str) -> str:
        audit(db, now_fn(), "tax_exported", actor=principal.user, venue_id=venue_id, detail={"period": period, "format": kind})
        name = db.get(Venue, venue_id).name
        db.commit()
        return name

    @router.get("/{year}/export.xlsx")
    def export_xlsx(venue_id: int, year: int, principal: OwnerOnly, db: Db):
        check_year(year)
        data = load_tax_year(db, venue_id, year, now_fn(), zone)
        invoices = load_invoices(db, venue_id, date(year, 1, 1), date(year, 12, 31), zone)
        return file_response(tax_xlsx(data, invoices, log_export(db, principal, venue_id, str(year), "xlsx")), f"so-lieu-thue_{year}.xlsx")

    @router.get("/{year}/export.docx")
    def export_docx(venue_id: int, year: int, principal: OwnerOnly, db: Db,
                    quarter: Annotated[int | None, Query(ge=1, le=4)] = None):
        check_year(year)
        if quarter and date(year, 3 * quarter - 2, 1) > today():
            raise HTTPException(400, "Chưa tới quý này.")
        period = f"{year}-Q{quarter}" if quarter else str(year)
        data = load_tax_year(db, venue_id, year, now_fn(), zone, 3 * quarter if quarter else 12)
        # Quý trước khi vượt mốc: phải nói rõ năm nay đã vượt, nếu không khoản đã nộp trông như nộp thừa.
        if quarter and data["estimate"] and not data["estimate"]["over_threshold"]:
            data["crossed_on"] = load_tax_year(db, venue_id, year, now_fn(), zone)["crossed_on"]
        return file_response(tax_docx(data, log_export(db, principal, venue_id, period, "docx"), quarter, today()), f"bang-ke-thue_{period}.docx")

    def created(principal: Principal) -> dict[str, Any]:
        return {"created_by": principal.user.id, "created_at": utc_naive(now_fn())}

    @router.post("/revenue-entries", status_code=201)
    def add_revenue(venue_id: int, body: RevenueBody, principal: OwnerOnly, db: Db):
        check_month(body.month)
        row = TaxRevenueEntry(venue_id=venue_id, **{**body.model_dump(), "note": body.note.strip()}, **created(principal))
        save_entry(db, principal, venue_id, row, "revenue", body.month, "add")
        return load_tax_year(db, venue_id, int(body.month[:4]), now_fn(), zone)

    @router.post("/cost-entries", status_code=201)
    def add_cost(venue_id: int, body: CostBody, principal: OwnerOnly, db: Db):
        check_month(body.month)
        row = TaxCostEntry(venue_id=venue_id, **{**body.model_dump(), "note": body.note.strip()}, **created(principal))
        save_entry(db, principal, venue_id, row, "cost", body.month, "add")
        return load_tax_year(db, venue_id, int(body.month[:4]), now_fn(), zone)

    @router.post("/payments", status_code=201)
    def add_payment(venue_id: int, body: PaymentBody, principal: OwnerOnly, db: Db):
        check_year(body.year)
        if body.paid_on > today():
            raise HTTPException(400, "Ngày nộp không được sau hôm nay.")
        row = TaxPayment(venue_id=venue_id, **{**body.model_dump(), "note": body.note.strip()}, **created(principal))
        save_entry(db, principal, venue_id, row, "payment", f"{body.year}-Q{body.quarter}", "add")
        return load_tax_year(db, venue_id, body.year, now_fn(), zone)

    def remove(db: Session, principal: Principal, venue_id: int, model: Any, entry_id: int, kind: str) -> dict[str, Any]:
        row = db.get(model, entry_id)
        if row is None or row.venue_id != venue_id:
            raise HTTPException(404, "Không tìm thấy khoản này.")
        year = row.year if model is TaxPayment else int(row.month[:4])
        period = f"{year}-Q{row.quarter}" if model is TaxPayment else row.month
        save_entry(db, principal, venue_id, row, kind, period, "delete")
        return load_tax_year(db, venue_id, year, now_fn(), zone)

    @router.delete("/revenue-entries/{entry_id}")
    def delete_revenue(venue_id: int, entry_id: int, principal: OwnerOnly, db: Db):
        return remove(db, principal, venue_id, TaxRevenueEntry, entry_id, "revenue")

    @router.delete("/cost-entries/{entry_id}")
    def delete_cost(venue_id: int, entry_id: int, principal: OwnerOnly, db: Db):
        return remove(db, principal, venue_id, TaxCostEntry, entry_id, "cost")

    @router.delete("/payments/{entry_id}")
    def delete_payment(venue_id: int, entry_id: int, principal: OwnerOnly, db: Db):
        return remove(db, principal, venue_id, TaxPayment, entry_id, "payment")

    return router
