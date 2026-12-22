"""API bảng lương: kỳ nháp tính lại mỗi lần xem, chốt kỳ thì lưu bản chụp và không đổi nữa.

Chỉ chủ quán xem bảng lương; nhân viên chỉ xem phiếu đã chốt của mình. Nhật ký không ghi số tiền
vì quản trị nền tảng đọc được nhật ký nhưng không được xem lương."""
from collections import defaultdict
from datetime import date, datetime, timedelta, timezone
from typing import Annotated, Any, Callable, Iterable, Literal
from zoneinfo import ZoneInfo

from fastapi import APIRouter, Depends, HTTPException, Path
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, field_validator, model_validator
from sqlalchemy import select, update
from sqlalchemy.dialects.sqlite import insert as sqlite_insert
from sqlalchemy.orm import Session

from apps.manage_api.auth import Principal, audit, utc_naive
from apps.manage_api.exports import file_response, payroll_docx, payroll_xlsx, payslips_docx
from apps.manage_api.legal_rules import PAYROLL_RULE_KEYS, rule_on, rules_snapshot
from apps.manage_api.models import (
    AttendanceLog,
    PayrollAdjustment,
    PayrollEntry,
    PayrollRun,
    ShiftSchedule,
    StaffPayrollProfile,
    StaffProfile,
    User,
    Venue,
    VenuePayrollSettings,
)
from apps.manage_api.payroll import Adjustment, PayTerms, ShiftFact, base_pay, build_payslip, night_minutes

FIRST_MONTH = "2026-07"  # các mức TNCN và mức tham chiếu có hiệu lực từ 01/07/2026
MAX_AMOUNT = 100_000_000
CLOSED = ("CLOSED", "ADJUSTED")
TERM_FIELDS = ("contract", "full_time", "standard_days", "insured", "insurance_salary", "dependants",
               "no_withholding", "night_included")
# Nhân viên không cần thấy phần quán đóng và các lưu ý dành cho chủ quán.
OWNER_ONLY_FIELDS = ("insurance_employer", "insurance_employer_vnd", "issues")

Month = Annotated[str, Path(pattern=r"^\d{4}-(0[1-9]|1[0-2])$")]


class PayrollSettingsBody(BaseModel):
    region: Literal["1", "2", "3", "4"] = "1"
    holidays: list[date] = Field(default_factory=list, max_length=60)

    @field_validator("holidays")
    @classmethod
    def unique_days(cls, value: list[date]) -> list[date]:
        if len(set(value)) != len(value):
            raise ValueError("Ngày lễ bị trùng.")
        return sorted(value)


class PayTermsBody(BaseModel):
    contract: Literal["none", "lt1m", "m1_3", "ge3m"] = "none"
    full_time: bool = False
    standard_days: int = Field(default=26, ge=1, le=31)
    insured: bool = False
    insurance_salary: int = Field(default=0, ge=0, le=MAX_AMOUNT)
    dependants: int = Field(default=0, ge=0, le=20)
    no_withholding: bool = False
    night_included: bool = False


OvertimeKeys = Annotated[list[Annotated[str, Field(max_length=80)]], Field(max_length=200)]
Days = Annotated[list[date], Field(max_length=31)]


class EntryPatch(BaseModel):
    """Chỉ gửi phần thay đổi, để hai máy cùng sửa một phiếu không đè lên nhau."""
    paid_leave_days: int | None = Field(default=None, ge=0, le=31)
    add_rest_dates: Days = []
    remove_rest_dates: Days = []
    approve: OvertimeKeys = []
    unapprove: OvertimeKeys = []


class AdjustmentBody(BaseModel):
    user_id: int
    kind: Literal["BONUS", "ALLOWANCE", "CORRECTION", "ADVANCE", "DAMAGE"]
    amount: int = Field(ge=-MAX_AMOUNT, le=MAX_AMOUNT)
    note: str = Field(default="", max_length=200)

    @model_validator(mode="after")
    def check(self):
        self.note = self.note.strip()
        if self.amount == 0 or (self.amount < 0 and self.kind != "CORRECTION"):
            raise ValueError("Số tiền phải lớn hơn 0.")
        if self.kind in ("CORRECTION", "DAMAGE") and len(self.note) < 3:
            raise ValueError("Khoản này cần ghi lý do (tối thiểu 3 ký tự).")
        return self


class FinalizeBody(BaseModel):
    acknowledged: list[Annotated[str, Field(max_length=80)]] = Field(default_factory=list, max_length=2000)  # issues[].id đã xem


class ReopenBody(BaseModel):
    reason: str = Field(max_length=200)

    @field_validator("reason")
    @classmethod
    def long_enough(cls, value: str) -> str:
        if len(value.strip()) < 3:
            raise ValueError("Nhập lý do mở lại (tối thiểu 3 ký tự).")
        return value.strip()


def month_bounds(month: str) -> tuple[date, date]:
    start = date.fromisoformat(f"{month}-01")
    return start, (start + timedelta(days=32)).replace(day=1) - timedelta(days=1)


def shift_fact(log: AttendanceLog, zone: ZoneInfo, scheduled_minutes: int | None = None) -> ShiftFact:
    local = lambda value: value.replace(tzinfo=timezone.utc).astimezone(zone).replace(tzinfo=None)
    return ShiftFact(
        log_id=log.id, work_date=date.fromisoformat(log.work_date), start=local(log.clock_in_at),
        end=local(log.clock_out_at), wage_type=log.wage_type_snapshot, wage_rate=log.wage_rate_snapshot,
        base_pay=log.estimated_pay_vnd, scheduled_minutes=scheduled_minutes)


def estimated_base(logs: Iterable[AttendanceLog], zone: ZoneInfo, standard_days: int) -> int:
    """Lương chính của các ca đã đóng, tính riêng từng tháng vì trần lương tháng áp cho một tháng."""
    by_month: dict[str, list[ShiftFact]] = defaultdict(list)
    for log in logs:
        by_month[log.work_date[:7]].append(shift_fact(log, zone))
    return sum(base_pay(shifts, standard_days) for shifts in by_month.values())


def standard_days_by_user(db: Session, venue_id: int) -> dict[int, int]:
    return dict(db.execute(select(StaffPayrollProfile.user_id, StaffPayrollProfile.standard_days)
                           .where(StaffPayrollProfile.venue_id == venue_id)).tuples().all())


def find_run(db: Session, venue_id: int, month: str) -> PayrollRun | None:
    return db.scalar(select(PayrollRun).where(PayrollRun.venue_id == venue_id, PayrollRun.month == month))


def payroll_status(db: Session, venue_id: int, month: str) -> str:
    run = find_run(db, venue_id, month)
    return run.status if run else "DRAFT"


def approved_minutes_before(db: Session, venue_id: int, month: str) -> dict[int, int]:
    """Phút tăng ca đã duyệt ở các tháng trước trong cùng năm, theo nhân viên."""
    rows = db.execute(
        select(PayrollEntry.user_id, PayrollEntry.approved_overtime, PayrollEntry.snapshot)
        .join(PayrollRun, PayrollRun.id == PayrollEntry.run_id)
        .where(PayrollRun.venue_id == venue_id, PayrollRun.month >= f"{month[:4]}-01", PayrollRun.month < month)
    ).all()
    totals: dict[int, int] = defaultdict(int)
    for user_id, keys, snapshot in rows:
        if snapshot:
            totals[user_id] += sum(o["minutes"] for o in snapshot["overtime"] if o["approved"])
        else:
            totals[user_id] += sum(int(key.rsplit(":", 1)[1]) for key in keys)
    return {user_id: minutes for user_id, minutes in totals.items() if minutes}


def _payload(month: str, status: str, items: list[dict], rules: dict[str, dict], issues: list[dict]) -> dict[str, Any]:
    total = lambda key: sum(i[key] for i in items)
    return {
        "month": month, "status": status, "rules_verified": all(r["verified"] for r in rules.values()), "rules": rules,
        "totals": {key: total(key) for key in ("net_vnd", "gross_vnd", "insurance_employee_vnd",
                                               "insurance_employer_vnd", "pit_vnd")},
        "issues": issues, "items": items,
    }


def draft_payroll(db: Session, venue_id: int, month: str, now: datetime, zone: ZoneInfo) -> dict[str, Any]:
    """Tính kỳ lương từ chấm công hiện tại. Không ghi gì vào CSDL."""
    start, end = month_bounds(month)
    monday = start - timedelta(days=start.weekday())
    rules = rules_snapshot(PAYROLL_RULE_KEYS, start)
    values = {key: rule["value"] for key, rule in rules.items()}
    settings = db.get(VenuePayrollSettings, venue_id)
    region = settings.region if settings else "1"
    holidays = frozenset(date.fromisoformat(d) for d in (settings.holidays if settings else []))

    logs: dict[int, list[tuple[AttendanceLog, int | None]]] = defaultdict(list)
    for log, begin, finish in db.execute(
        select(AttendanceLog, ShiftSchedule.start_minute, ShiftSchedule.end_minute)
        .outerjoin(ShiftSchedule, ShiftSchedule.id == AttendanceLog.schedule_id)
        .where(AttendanceLog.venue_id == venue_id, AttendanceLog.work_date >= monday.isoformat(),
               AttendanceLog.work_date <= end.isoformat())
        .order_by(AttendanceLog.clock_in_at)
    ):
        logs[log.user_id].append((log, finish - begin if begin is not None else None))

    run = find_run(db, venue_id, month)
    entries: dict[int, PayrollEntry] = {}
    adjustments: dict[int, list[PayrollAdjustment]] = defaultdict(list)
    if run:
        entries = {e.user_id: e for e in db.scalars(select(PayrollEntry).where(PayrollEntry.run_id == run.id))}
        for a in db.scalars(select(PayrollAdjustment).where(PayrollAdjustment.run_id == run.id).order_by(PayrollAdjustment.id)):
            adjustments[a.user_id].append(a)
    # Tuần đầu tháng có thể bắt đầu ở tháng trước: ngày nghỉ tuần đã đánh dấu ở đó cũng không tính vào mốc 48 giờ.
    earlier_rest: dict[int, list[str]] = {}
    if monday < start:
        earlier_rest = {user_id: days for user_id, days in db.execute(
            select(PayrollEntry.user_id, PayrollEntry.rest_dates).join(PayrollRun, PayrollRun.id == PayrollEntry.run_id)
            .where(PayrollRun.venue_id == venue_id, PayrollRun.month == monday.strftime("%Y-%m")))}
    profiles = {p.user_id: p for p in db.scalars(select(StaffProfile).where(StaffProfile.venue_id == venue_id))}
    all_terms = {t.user_id: t for t in db.scalars(select(StaffPayrollProfile).where(StaffPayrollProfile.venue_id == venue_id))}
    year_overtime = approved_minutes_before(db, venue_id, month)

    items, issues = [], []
    if end >= now.astimezone(zone).date():
        issues.append({"code": "month_not_over", "level": "warn",
                       "message": "Tháng này chưa kết thúc. Ca làm sau khi chốt sẽ không vào bảng lương này."})
    for user in db.scalars(select(User).where(User.venue_id == venue_id, User.role == "staff").order_by(User.id)):
        in_month = [(log, minutes) for log, minutes in logs[user.id] if log.work_date >= start.isoformat()]
        profile, term_row, entry = profiles.get(user.id), all_terms.get(user.id), entries.get(user.id)
        hired_later = user.created_at.replace(tzinfo=timezone.utc).astimezone(zone).date() > end
        has_data = in_month or adjustments[user.id] or (entry and entry.paid_leave_days)
        if (user.status != "ACTIVE" or hired_later) and not has_data:
            continue
        terms = PayTerms(region=region, **({f: getattr(term_row, f) for f in TERM_FIELDS} if term_row else {}))
        facts = [shift_fact(log, zone, minutes) for log, minutes in logs[user.id] if log.status in CLOSED]
        shifts = [f for f in facts if f.work_date >= start]
        rest_dates = entry.rest_dates if entry else []
        slip = build_payslip(
            shifts, [f for f in facts if f.work_date < start], terms,
            [Adjustment(a.kind, a.amount, a.note) for a in adjustments[user.id]], values,
            month_start=start, paid_leave_days=entry.paid_leave_days if entry else 0,
            rest_dates=frozenset(date.fromisoformat(d) for d in [*rest_dates, *earlier_rest.get(user.id, [])]), holidays=holidays,
            approved_keys=set(entry.approved_overtime if entry else ()),
            open_shifts=sum(1 for log, _ in in_month if log.status == "OPEN"),
            year_overtime_minutes=year_overtime.get(user.id, 0),
            monthly_rate=profile.wage_rate if profile and profile.wage_type == "monthly" else 0)
        slip["adjustments"] = [{"id": a.id, "kind": a.kind, "amount": a.amount, "note": a.note} for a in adjustments[user.id]]
        items.append({
            "user_id": user.id, "display_name": user.display_name, "login": user.login,
            "position": profile.position if profile else "cashier",
            "wage_type": profile.wage_type if profile else "per_shift", "wage_rate": profile.wage_rate if profile else 0,
            "contract": terms.contract, "insurance_salary": terms.insurance_salary if terms.insured else 0,
            "paid_leave_days": entry.paid_leave_days if entry else 0, "rest_dates": list(rest_dates),
            "shifts": [{
                "work_date": f.work_date.isoformat(), "start": f.start.isoformat(timespec="minutes"),
                "end": f.end.isoformat(timespec="minutes"), "minutes": f.minutes,
                "night_minutes": night_minutes(f.start, f.end), "wage_type": f.wage_type, "wage_rate": f.wage_rate,
                "base_pay_vnd": f.base_pay,
            } for f in shifts],
            **slip,
        })
        issues += [{**i, "user_id": user.id, "display_name": user.display_name} for i in slip["issues"]]
    issues = [{**i, "id": f"{i['code']}:{i.get('user_id', '')}"} for i in issues]
    issues.sort(key=lambda i: i["level"] != "block")
    return _payload(month, "DRAFT", items, rules, issues)


def load_payroll(db: Session, venue_id: int, month: str, now: datetime, zone: ZoneInfo) -> dict[str, Any]:
    run = find_run(db, venue_id, month)
    if run is None or run.status == "DRAFT":
        return draft_payroll(db, venue_id, month, now, zone)
    items = [e.snapshot for e in db.scalars(
        select(PayrollEntry).where(PayrollEntry.run_id == run.id).order_by(PayrollEntry.user_id)) if e.snapshot]
    return _payload(month, run.status, items, run.rules_snapshot or {}, [])


def staff_payslips(db: Session, venue_id: int, user_id: int, month: str | None = None) -> list[dict[str, Any]]:
    """Phiếu đã chốt của một nhân viên, mới nhất trước, bỏ các phần chỉ dành cho chủ quán."""
    query = (
        select(PayrollRun.month, PayrollRun.status, PayrollRun.rules_snapshot, PayrollEntry.snapshot)
        .join(PayrollEntry, PayrollEntry.run_id == PayrollRun.id)
        .where(PayrollRun.venue_id == venue_id, PayrollRun.status.in_(("FINALIZED", "PAID")), PayrollEntry.user_id == user_id)
        .order_by(PayrollRun.month.desc())
    )
    if month:
        query = query.where(PayrollRun.month == month)
    return [
        {"month": name, "status": status, "rules_verified": all(r["verified"] for r in (rules or {}).values()),
         **{k: v for k, v in snapshot.items() if k not in OWNER_ONLY_FIELDS}}
        for name, status, rules, snapshot in db.execute(query) if snapshot
    ]


def build_payroll_api(
    get_db: Callable,
    require_venue_roles: Callable,
    now_fn: Callable[[], datetime],
    timezone_name: str,
) -> APIRouter:
    router = APIRouter(prefix="/api/venues/{venue_id}", tags=["payroll"])
    zone = ZoneInfo(timezone_name)
    Db = Annotated[Session, Depends(get_db)]
    OwnerOnly = Annotated[Principal, Depends(require_venue_roles("owner"))]
    StaffOnly = Annotated[Principal, Depends(require_venue_roles("staff"))]

    def check_month(month: str) -> None:
        if month < FIRST_MONTH:
            raise HTTPException(400, "Bảng lương chỉ hỗ trợ từ tháng 07/2026.")
        if month > now_fn().astimezone(zone).strftime("%Y-%m"):
            raise HTTPException(400, "Chưa tới tháng này.")

    def staff_or_404(db: Session, venue_id: int, user_id: int) -> User:
        user = db.get(User, user_id)
        if user is None or user.venue_id != venue_id or user.role != "staff":
            raise HTTPException(404, "Không tìm thấy nhân viên.")
        return user

    def lock_draft(db: Session, venue_id: int, month: str, new_status: str = "DRAFT") -> PayrollRun:
        """Lấy khoá ghi trên kỳ nháp trước khi đọc hay sửa, để không chen ngang lúc đang chốt."""
        check_month(month)
        db.execute(sqlite_insert(PayrollRun).values(venue_id=venue_id, month=month, status="DRAFT")
                   .on_conflict_do_nothing(index_elements=["venue_id", "month"]))
        changed = db.execute(update(PayrollRun).where(
            PayrollRun.venue_id == venue_id, PayrollRun.month == month, PayrollRun.status == "DRAFT",
        ).values(status=new_status).execution_options(synchronize_session=False))
        if changed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, "Kỳ lương đã chốt. Mở lại kỳ lương để sửa.")
        db.expire_all()
        return find_run(db, venue_id, month)

    def entry_for(db: Session, run_id: int, user_id: int) -> PayrollEntry:
        entry = db.get(PayrollEntry, (run_id, user_id))
        if entry is None:
            entry = PayrollEntry(run_id=run_id, user_id=user_id, paid_leave_days=0, rest_dates=[], approved_overtime=[])
            db.add(entry)
        return entry

    def load(db: Session, venue_id: int, month: str) -> dict[str, Any]:
        return load_payroll(db, venue_id, month, now_fn(), zone)

    @router.get("/payroll/settings")
    def get_settings(venue_id: int, _: OwnerOnly, db: Db):
        row = db.get(VenuePayrollSettings, venue_id)
        return {"region": row.region if row else "1", "holidays": row.holidays if row else []}

    @router.put("/payroll/settings")
    def put_settings(venue_id: int, body: PayrollSettingsBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        row = db.get(VenuePayrollSettings, venue_id)
        if row is None:
            row = VenuePayrollSettings(venue_id=venue_id)
            db.add(row)
        row.region, row.holidays, row.updated_at = body.region, [d.isoformat() for d in body.holidays], utc_naive(now)
        audit(db, now, "payroll_settings_updated", actor=principal.user, venue_id=venue_id,
              detail={"region": body.region, "holidays": len(body.holidays)})
        db.commit()
        return {"region": row.region, "holidays": row.holidays}

    @router.get("/payroll/staff/{user_id}")
    def get_terms(venue_id: int, user_id: int, _: OwnerOnly, db: Db):
        staff_or_404(db, venue_id, user_id)
        row = db.get(StaffPayrollProfile, user_id)
        return {f: getattr(row, f) for f in TERM_FIELDS} if row else PayTermsBody().model_dump()

    @router.put("/payroll/staff/{user_id}")
    def put_terms(venue_id: int, user_id: int, body: PayTermsBody, principal: OwnerOnly, db: Db):
        user, now = staff_or_404(db, venue_id, user_id), now_fn()
        floor = rule_on("insurance_floor", now.astimezone(zone).date()).value
        if body.insured and body.insurance_salary < floor:
            raise HTTPException(400, f"Mức lương đóng bảo hiểm tối thiểu {floor:,} đ.".replace(",", "."))
        row = db.get(StaffPayrollProfile, user_id)
        if row is None:
            row = StaffPayrollProfile(user_id=user_id, venue_id=venue_id)
            db.add(row)
        for field, value in body.model_dump().items():
            setattr(row, field, value)
        row.updated_at = utc_naive(now)
        audit(db, now, "payroll_terms_updated", actor=principal.user, venue_id=venue_id, target=user.login)
        db.commit()
        return body.model_dump()

    @router.get("/payroll/{month}")
    def get_payroll(venue_id: int, month: Month, _: OwnerOnly, db: Db):
        check_month(month)
        return load(db, venue_id, month)

    @router.patch("/payroll/{month}/entries/{user_id}")
    def patch_entry(venue_id: int, month: Month, user_id: int, body: EntryPatch, principal: OwnerOnly, db: Db):
        user = staff_or_404(db, venue_id, user_id)
        login = user.login
        if any(d.strftime("%Y-%m") != month for d in body.add_rest_dates):
            raise HTTPException(400, "Ngày nghỉ phải nằm trong tháng tính lương.")
        run = lock_draft(db, venue_id, month)
        entry = entry_for(db, run.id, user_id)
        if body.paid_leave_days is not None:
            entry.paid_leave_days = body.paid_leave_days
        iso = lambda days: {d.isoformat() for d in days}
        entry.rest_dates = sorted((set(entry.rest_dates) | iso(body.add_rest_dates)) - iso(body.remove_rest_dates))
        entry.approved_overtime = sorted((set(entry.approved_overtime) | set(body.approve)) - set(body.unapprove))
        db.flush()
        data = load(db, venue_id, month)
        # Chỉ giữ dòng còn đúng với chấm công hiện tại.
        entry.approved_overtime = [o["key"] for i in data["items"] if i["user_id"] == user_id
                                   for o in i["overtime"] if o["approved"]]
        audit(db, now_fn(), "payroll_entry_updated", actor=principal.user, venue_id=venue_id, target=login,
              detail={"month": month})
        db.commit()
        return data

    @router.post("/payroll/{month}/adjustments", status_code=201)
    def add_adjustment(venue_id: int, month: Month, body: AdjustmentBody, principal: OwnerOnly, db: Db):
        login = staff_or_404(db, venue_id, body.user_id).login
        run, now = lock_draft(db, venue_id, month), now_fn()
        db.add(PayrollAdjustment(run_id=run.id, user_id=body.user_id, kind=body.kind, amount=body.amount, note=body.note,
                                 created_by=principal.user.id, created_at=utc_naive(now)))
        audit(db, now, "payroll_adjusted", actor=principal.user, venue_id=venue_id, target=login,
              detail={"month": month, "kind": body.kind, "op": "add"})
        db.commit()
        return load(db, venue_id, month)

    @router.delete("/payroll/{month}/adjustments/{adjustment_id}")
    def delete_adjustment(venue_id: int, month: Month, adjustment_id: int, principal: OwnerOnly, db: Db):
        run = lock_draft(db, venue_id, month)
        row = db.get(PayrollAdjustment, adjustment_id)
        if row is None or row.run_id != run.id:
            db.rollback()
            raise HTTPException(404, "Không tìm thấy khoản này.")
        login = db.get(User, row.user_id).login
        audit(db, now_fn(), "payroll_adjusted", actor=principal.user, venue_id=venue_id, target=login,
              detail={"month": month, "kind": row.kind, "op": "remove"})
        db.delete(row)
        db.commit()
        return load(db, venue_id, month)

    @router.post("/payroll/{month}/finalize")
    def finalize(venue_id: int, month: Month, body: FinalizeBody, principal: OwnerOnly, db: Db):
        now = now_fn()
        run = lock_draft(db, venue_id, month, new_status="FINALIZED")
        data = draft_payroll(db, venue_id, month, now, zone)
        blocks = [i for i in data["issues"] if i["level"] == "block"]
        warnings = [i for i in data["issues"] if i["level"] == "warn"]
        if blocks or {i["id"] for i in warnings} - set(body.acknowledged):
            db.rollback()
            code, detail = (("payroll_blocked", "Còn việc phải xử lý trước khi chốt.") if blocks
                            else ("payroll_warnings", "Kiểm tra các lưu ý trước khi chốt."))
            return JSONResponse({"detail": detail, "code": code, "issues": blocks or warnings}, status_code=409)
        if not data["items"]:
            db.rollback()
            raise HTTPException(400, "Quán chưa có nhân viên nào để chốt lương.")
        for item in data["items"]:
            entry_for(db, run.id, item["user_id"]).snapshot = item
        run.rules_snapshot = data["rules"]
        run.finalized_at, run.finalized_by = utc_naive(now), principal.user.id
        audit(db, now, "payroll_finalized", actor=principal.user, venue_id=venue_id, target=month,
              detail={"month": month, "staff_count": len(data["items"])})
        db.commit()
        return load(db, venue_id, month)

    def change_status(db: Session, venue_id: int, month: str, new: str, error: str, **values: Any) -> PayrollRun:
        check_month(month)
        changed = db.execute(update(PayrollRun).where(
            PayrollRun.venue_id == venue_id, PayrollRun.month == month, PayrollRun.status == "FINALIZED",
        ).values(status=new, **values).execution_options(synchronize_session=False))
        if changed.rowcount != 1:
            db.rollback()
            raise HTTPException(409, error)
        db.expire_all()
        return find_run(db, venue_id, month)

    @router.post("/payroll/{month}/reopen")
    def reopen(venue_id: int, month: Month, body: ReopenBody, principal: OwnerOnly, db: Db):
        run = change_status(db, venue_id, month, "DRAFT", "Chỉ mở lại được kỳ đã chốt và chưa trả lương.",
                            reopen_reason=body.reason, finalized_at=None, finalized_by=None, rules_snapshot=None)
        for entry in db.scalars(select(PayrollEntry).where(PayrollEntry.run_id == run.id)):
            entry.snapshot = None
        audit(db, now_fn(), "payroll_reopened", actor=principal.user, venue_id=venue_id, target=month,
              detail={"month": month, "reason": body.reason})
        db.commit()
        return load(db, venue_id, month)

    @router.post("/payroll/{month}/mark-paid")
    def mark_paid(venue_id: int, month: Month, principal: OwnerOnly, db: Db):
        now = now_fn()
        check_month(month)
        if month_bounds(month)[1] >= now.astimezone(zone).date():
            raise HTTPException(409, "Chưa hết tháng nên chưa đánh dấu đã trả được: kỳ đã trả không mở lại để thêm ca.")
        change_status(db, venue_id, month, "PAID", "Chốt kỳ lương trước khi đánh dấu đã trả.",
                      paid_at=utc_naive(now), paid_by=principal.user.id)
        audit(db, now, "payroll_paid", actor=principal.user, venue_id=venue_id, target=month, detail={"month": month})
        db.commit()
        return load(db, venue_id, month)

    def export_payroll(db: Session, venue_id: int, month: str, principal: Principal, kind: str) -> tuple[dict[str, Any], str]:
        check_month(month)
        data = load(db, venue_id, month)
        venue_name = db.get(Venue, venue_id).name
        audit(db, now_fn(), "payroll_exported", actor=principal.user, venue_id=venue_id, target=month,
              detail={"month": month, "format": kind})
        db.commit()
        return data, venue_name

    @router.get("/payroll/{month}/export.xlsx")
    def export_xlsx(venue_id: int, month: Month, principal: OwnerOnly, db: Db):
        data, venue_name = export_payroll(db, venue_id, month, principal, "xlsx")
        return file_response(payroll_xlsx(data, venue_name), f"bang-luong_{month}.xlsx")

    @router.get("/payroll/{month}/export.docx")
    def export_docx(venue_id: int, month: Month, principal: OwnerOnly, db: Db):
        data, venue_name = export_payroll(db, venue_id, month, principal, "docx")
        return file_response(payroll_docx(data, venue_name), f"bang-luong_{month}.docx")

    @router.get("/payroll/{month}/payslips.docx")
    def export_payslips(venue_id: int, month: Month, principal: OwnerOnly, db: Db, user_id: int | None = None):
        if user_id is not None:
            staff_or_404(db, venue_id, user_id)
        data, venue_name = export_payroll(db, venue_id, month, principal, "payslips")
        return file_response(payslips_docx(data, venue_name, user_id), f"phieu-luong_{month}.docx")

    @router.get("/my/payslips/{month}.docx")
    def my_payslip_docx(venue_id: int, month: Month, principal: StaffOnly, db: Db):
        slips = staff_payslips(db, venue_id, principal.user.id, month)
        if not slips:
            raise HTTPException(404, "Chưa có phiếu lương của tháng này.")
        data = {"month": month, "status": slips[0]["status"], "rules_verified": slips[0]["rules_verified"], "items": slips}
        return file_response(payslips_docx(data, db.get(Venue, venue_id).name), f"phieu-luong_{month}.docx")

    @router.get("/my/payslips")
    def my_payslips(venue_id: int, principal: StaffOnly, db: Db):
        return {"items": staff_payslips(db, venue_id, principal.user.id)}

    return router
