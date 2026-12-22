"""Hàm thuần tính lương: lương chính, phụ cấp đêm, tăng ca, bảo hiểm, thuế TNCN và phiếu lương.

Không phụ thuộc FastAPI hay CSDL. Tiền là số nguyên VND; phép tính trung gian dùng Fraction và chỉ làm tròn
nửa lên một lần ở mỗi dòng tiền. Tỷ lệ là phần vạn (bp). Giờ trong ShiftFact là giờ quán, không múi giờ."""
from collections import defaultdict
from dataclasses import dataclass
from datetime import date, datetime, time, timedelta
from fractions import Fraction
from typing import Any, Literal, Mapping, Sequence

NIGHT_START = time(22, 0)
NIGHT_END = time(6, 0)
DAY_MINUTES = 480
WEEK_MINUTES = 2880


def round_vnd(value: Fraction | int) -> int:
    """Làm tròn nửa lên theo trị tuyệt đối, để khoản cộng và khoản trừ cùng cỡ làm tròn như nhau."""
    amount = Fraction(value)
    whole = (2 * abs(amount) + 1) // 2
    return int(whole if amount >= 0 else -whole)


@dataclass(frozen=True)
class ShiftFact:
    log_id: str
    work_date: date
    start: datetime
    end: datetime
    wage_type: str
    wage_rate: int
    base_pay: int
    scheduled_minutes: int | None

    @property
    def minutes(self) -> int:
        return max(0, int((self.end - self.start).total_seconds() // 60))


def night_minutes(start: datetime, end: datetime) -> int:
    """Số phút nằm trong 22:00–06:00."""
    total = timedelta()
    day = start.date() - timedelta(days=1)
    while day <= end.date():
        lo = max(start, datetime.combine(day, NIGHT_START))
        hi = min(end, datetime.combine(day + timedelta(days=1), NIGHT_END))
        total += max(timedelta(), hi - lo)
        day += timedelta(days=1)
    return int(total.total_seconds() // 60)


def hourly_base(shift: ShiftFact, standard_days: int) -> Fraction:
    """Đơn giá một giờ quy đổi, làm gốc cho phụ cấp đêm và tăng ca."""
    if shift.wage_type == "hourly":
        return Fraction(shift.wage_rate)
    if shift.wage_type == "monthly":
        return Fraction(shift.wage_rate, standard_days * 8) if standard_days else Fraction(0)
    minutes = shift.scheduled_minutes or shift.minutes
    return Fraction(shift.wage_rate * 60, minutes) if minutes else Fraction(0)


def base_pay(
    shifts: Sequence[ShiftFact],
    standard_days: int,
    paid_leave_days: int = 0,
    excluded_dates: frozenset[date] = frozenset(),
    monthly_rate: int = 0,
) -> int:
    """Lương chính. Ca theo giờ/theo ca lấy số đã chốt ở từng ca; lương tháng tính theo số ngày công.

    `monthly_rate` là đơn giá tháng hiện tại, chỉ dùng cho ngày nghỉ có lương khi cả tháng không có ca nào."""
    total = sum(s.base_pay for s in shifts if s.wage_type != "monthly")
    rate_by_day: dict[date, int] = {}
    for s in sorted((s for s in shifts if s.wage_type == "monthly"), key=lambda s: s.start):
        rate_by_day.setdefault(s.work_date, s.wage_rate)
    leave_rate = rate_by_day[max(rate_by_day)] if rate_by_day else monthly_rate
    if not leave_rate or not standard_days:
        return total
    worked = sum(rate for day, rate in rate_by_day.items() if day not in excluded_dates)
    amount = round_vnd(Fraction(worked + paid_leave_days * leave_rate, standard_days))
    return total + min(amount, max([*rate_by_day.values(), leave_rate]))


OvertimeKind = Literal["weekday", "rest_day", "holiday"]
_DAY_FACTOR = {"weekday": 1, "rest_day": 2, "holiday": 3}


@dataclass(frozen=True)
class OvertimeLine:
    log_id: str
    work_date: date
    kind: OvertimeKind
    minutes: int
    night_minutes: int
    covered_minutes: int

    @property
    def key(self) -> str:
        """Có ngày, phút đêm và số phút: sửa giờ công làm đổi tiền tăng ca thì lần duyệt cũ mất hiệu lực.

        Số phút luôn đứng cuối, `approved_minutes_before` đọc từ đó."""
        return f"{self.log_id}:{self.kind}:{self.work_date.isoformat()}:{self.night_minutes}:{self.minutes}"


def _covered(shift: ShiftFact, minutes: int) -> int:
    """Số phút tăng ca mà lương chính đã trả 100%."""
    if shift.wage_type == "monthly":
        return 0
    if shift.wage_type == "hourly" or not shift.scheduled_minutes:
        return minutes
    beyond_schedule = max(0, shift.minutes - shift.scheduled_minutes)
    return max(0, minutes - beyond_schedule)


def propose_overtime(
    shifts: Sequence[ShiftFact],
    month_start: date,
    rest_dates: frozenset[date],
    holidays: frozenset[date],
) -> list[OvertimeLine]:
    """Tăng ca đề xuất. `shifts` gồm cả các ngày từ thứ Hai của tuần chứa ngày 1 để xét mốc 48 giờ/tuần."""
    ordered = sorted(shifts, key=lambda s: (s.start, s.log_id))
    kinds: list[OvertimeKind] = [
        "holiday" if s.work_date in holidays else "rest_day" if s.work_date in rest_dates else "weekday" for s in ordered
    ]
    extra = [s.minutes if kind != "weekday" else 0 for s, kind in zip(ordered, kinds)]

    def take_from_end(indexes: list[int], limit: int) -> None:
        excess = sum(ordered[i].minutes - extra[i] for i in indexes) - limit
        for i in reversed(indexes):
            if excess <= 0:
                return
            taken = min(excess, ordered[i].minutes - extra[i])
            extra[i] += taken
            excess -= taken

    by_day: dict[date, list[int]] = defaultdict(list)
    by_week: dict[date, list[int]] = defaultdict(list)
    for i, (s, kind) in enumerate(zip(ordered, kinds)):
        if kind == "weekday":
            by_day[s.work_date].append(i)
            by_week[s.work_date - timedelta(days=s.work_date.weekday())].append(i)
    for indexes in by_day.values():
        take_from_end(indexes, DAY_MINUTES)
    for indexes in by_week.values():
        take_from_end(indexes, WEEK_MINUTES)

    return [
        OvertimeLine(
            log_id=s.log_id, work_date=s.work_date, kind=kind, minutes=minutes,
            night_minutes=night_minutes(s.end - timedelta(minutes=minutes), s.end),
            covered_minutes=_covered(s, minutes),
        )
        for s, kind, minutes in zip(ordered, kinds, extra)
        if minutes and s.work_date >= month_start
    ]


def overtime_pay(line: OvertimeLine, hourly: Fraction, rules: Mapping[str, Any]) -> tuple[int, int]:
    """(tiền tăng ca trả thêm ngoài lương chính, phần cao hơn giờ thường được miễn TNCN)."""
    weighted = (
        Fraction(line.minutes * rules["overtime_bp"][line.kind], 10_000)
        - line.covered_minutes
        + Fraction(line.night_minutes * rules["night_overtime_extra_bp"] * _DAY_FACTOR[line.kind], 10_000)
    )
    amount = round_vnd(hourly * weighted / 60)
    normal = round_vnd(hourly * (line.minutes - line.covered_minutes) / 60)
    return amount, amount - normal


@dataclass(frozen=True)
class PayTerms:
    contract: Literal["none", "lt1m", "m1_3", "ge3m"] = "none"
    full_time: bool = False
    standard_days: int = 26
    insured: bool = False
    insurance_salary: int = 0
    dependants: int = 0
    no_withholding: bool = False
    night_included: bool = False
    region: str = "1"


@dataclass(frozen=True)
class Adjustment:
    kind: Literal["BONUS", "ALLOWANCE", "CORRECTION", "ADVANCE", "DAMAGE"]
    amount: int
    note: str


def insurance(salary: int, region: str, rules: Mapping[str, Any]) -> tuple[dict[str, int], dict[str, int]]:
    """(phần nhân viên, phần quán) theo từng quỹ. Thất nghiệp có trần riêng theo lương tối thiểu vùng."""
    caps = {"unemployment": 20 * rules["min_wage_month"][region]}

    def part(rates: Mapping[str, int]) -> dict[str, int]:
        return {fund: round_vnd(Fraction(min(salary, caps.get(fund, rules["insurance_cap"])) * bp, 10_000))
                for fund, bp in rates.items()}

    return part(rules["insurance_employee_bp"]), part(rules["insurance_employer_bp"])


def progressive_tax(taxable: int, rules: Mapping[str, Any]) -> int:
    tax, floor = Fraction(0), 0
    for ceiling, bp in rules["pit_brackets"]:
        top = taxable if ceiling is None else min(taxable, ceiling)
        if top > floor:
            tax += Fraction((top - floor) * bp, 10_000)
        if ceiling is None or taxable <= ceiling:
            break
        floor = ceiling
    return round_vnd(tax)


def build_payslip(
    shifts: Sequence[ShiftFact],
    prior_shifts: Sequence[ShiftFact],
    terms: PayTerms,
    adjustments: Sequence[Adjustment],
    rules: Mapping[str, Any],
    *,
    month_start: date,
    paid_leave_days: int,
    rest_dates: frozenset[date],
    holidays: frozenset[date],
    approved_keys: set[str],
    open_shifts: int,
    year_overtime_minutes: int,
    monthly_rate: int = 0,
) -> dict[str, Any]:
    """Phiếu lương một người trong một tháng.

    `prior_shifts` là ca của tuần đầu tháng nhưng thuộc tháng trước, chỉ dùng xét mốc 48 giờ/tuần.
    `year_overtime_minutes` là tăng ca đã duyệt ở các tháng trước trong năm."""
    hourly = {s.log_id: hourly_base(s, terms.standard_days) for s in shifts}
    monthly_ids = {s.log_id for s in shifts if s.wage_type == "monthly"}

    overtime, overtime_vnd, overtime_exempt, approved_minutes = [], 0, 0, 0
    paid_as_overtime: set[date] = set()
    for line in propose_overtime([*prior_shifts, *shifts], month_start, rest_dates, holidays):
        amount, exempt = overtime_pay(line, hourly[line.log_id], rules)
        approved = line.key in approved_keys
        replaces_day = line.kind != "weekday" and line.log_id in monthly_ids
        overtime.append({
            "key": line.key, "work_date": line.work_date.isoformat(), "kind": line.kind, "minutes": line.minutes,
            "night_minutes": line.night_minutes, "amount_vnd": amount, "approved": approved,
            # Lương tháng: duyệt thì tiền này thay cho tiền công của ngày đó, không cộng thêm.
            "replaces_day": replaces_day,
        })
        if approved:
            overtime_vnd += amount
            overtime_exempt += exempt
            approved_minutes += line.minutes
            if replaces_day:
                paid_as_overtime.add(line.work_date)

    monthly_days = len({s.work_date for s in shifts if s.log_id in monthly_ids} - paid_as_overtime)
    if monthly_ids or monthly_rate:
        monthly_days += paid_leave_days
    base = base_pay(shifts, terms.standard_days, paid_leave_days, frozenset(paid_as_overtime), monthly_rate)
    night_total = sum(night_minutes(s.start, s.end) for s in shifts)
    night_vnd = 0 if terms.night_included else round_vnd(sum(
        (hourly[s.log_id] * night_minutes(s.start, s.end) * rules["night_premium_bp"] / 600_000 for s in shifts),
        Fraction(0)))

    totals = {kind: sum(a.amount for a in adjustments if a.kind == kind)
              for kind in ("BONUS", "ALLOWANCE", "CORRECTION", "ADVANCE", "DAMAGE")}
    gross = base + night_vnd + overtime_vnd + totals["BONUS"] + totals["ALLOWANCE"] + totals["CORRECTION"]
    exempt = night_vnd + overtime_exempt

    # Tháng không có thu nhập (nghỉ không lương, thai sản…) thì không tự trừ bảo hiểm vào số 0.
    deduct_insurance = terms.insured and gross > 0
    employee, employer = insurance(terms.insurance_salary, terms.region, rules) if deduct_insurance else ({}, {})
    employee_vnd, employer_vnd = sum(employee.values()), sum(employer.values())

    flat = rules["flat_withholding"]
    pit_method, taxable, pit = "none", 0, 0
    if terms.contract == "ge3m":
        deduction = rules["pit_deduction"]["self"] + rules["pit_deduction"]["dependant"] * terms.dependants
        pit_method = "progressive"
        taxable = max(0, gross - exempt - employee_vnd - deduction)
        pit = progressive_tax(taxable, rules)
    elif not terms.no_withholding and gross - exempt >= flat["threshold"]:
        pit_method = "flat"
        taxable = gross - exempt
        pit = round_vnd(Fraction(taxable * flat["bp"], 10_000))

    before_deductions = gross - employee_vnd - pit
    net = before_deductions - totals["ADVANCE"] - totals["DAMAGE"]

    issues: list[dict[str, str]] = []

    def issue(level: str, code: str, message: str) -> None:
        issues.append({"code": code, "level": level, "message": message})

    if open_shifts:
        issue("block", "open_shift", f"Còn {open_shifts} ca chưa bấm tan ca trong tháng.")
    if net < 0:
        issue("block", "negative_net", "Thực nhận đang âm. Giảm tạm ứng hoặc khoản trừ.")
    if totals["DAMAGE"] * 10_000 > max(0, before_deductions) * rules["damage_deduction_cap_bp"]:
        issue("block", "damage_over_cap", "Khấu trừ bồi thường vượt 30% lương sau bảo hiểm và thuế. Chia sang tháng sau.")
    if terms.insured and terms.insurance_salary < rules["insurance_floor"]:
        issue("block", "insurance_salary_invalid", "Mức lương đóng bảo hiểm thấp hơn mức tối thiểu.")

    if terms.insured and not deduct_insurance:
        issue("warn", "insurance_no_income", "Tháng này không có thu nhập nên chưa trừ bảo hiểm. Kiểm tra có phải báo giảm hay đóng bù không.")
    if 0 < monthly_days < terms.standard_days:
        issue("warn", "monthly_days_short", f"Lương tháng mới tính {monthly_days}/{terms.standard_days} ngày công. "
              "Nếu đã làm đủ hoặc nghỉ lễ, thêm ngày nghỉ có lương hoặc sửa số ngày công chuẩn.")
    if paid_leave_days and not (monthly_ids or monthly_rate):
        issue("warn", "paid_leave_ignored", "Ngày nghỉ có lương chỉ tính cho lương tháng nên chưa cộng tiền. Dùng phụ cấp nếu cần trả.")
    if any(s.wage_rate == 0 for s in shifts):
        issue("warn", "zero_rate", "Có ca chưa đặt đơn giá lương (đang là 0 đ).")
    region_hour, region_month = rules["min_wage_hour"][terms.region], rules["min_wage_month"][terms.region]
    if any(s.wage_rate and (
        (s.minutes and hourly[s.log_id] < region_hour)
        or (terms.full_time and s.wage_type == "monthly" and s.wage_rate < region_month)
    ) for s in shifts):
        issue("warn", "below_min_wage", "Đơn giá quy đổi thấp hơn lương tối thiểu vùng.")
    if any(not o["approved"] for o in overtime):
        issue("warn", "overtime_pending", "Có giờ tăng ca chưa duyệt, chưa tính vào lương.")
    limit = rules["overtime_limit_minutes"]
    if approved_minutes > limit["month"] or approved_minutes + year_overtime_minutes > limit["year"]:
        issue("warn", "overtime_over_limit", "Tăng ca vượt mức 40 giờ/tháng hoặc 200 giờ/năm.")
    if terms.contract in ("m1_3", "ge3m") and not terms.insured and (terms.full_time or gross >= rules["insurance_floor"]):
        issue("warn", "insurance_suggested", "Hợp đồng từ 1 tháng có thể phải đóng bảo hiểm bắt buộc.")
    if any(s.wage_type == "monthly" and s.base_pay for s in shifts):
        issue("warn", "monthly_override_ignored", "Tiền ghi tay ở ca của lương tháng không được cộng. Dùng thưởng hoặc điều chỉnh.")

    return {
        "shifts_count": len(shifts), "worked_minutes": sum(s.minutes for s in shifts), "base_vnd": base,
        "monthly_days": monthly_days, "standard_days": terms.standard_days,
        "night_minutes": night_total, "night_vnd": night_vnd, "overtime": overtime, "overtime_vnd": overtime_vnd,
        "bonus_vnd": totals["BONUS"], "allowance_vnd": totals["ALLOWANCE"], "correction_vnd": totals["CORRECTION"],
        "gross_vnd": gross, "exempt_vnd": exempt,
        "insurance_employee": employee, "insurance_employee_vnd": employee_vnd,
        "insurance_employer": employer, "insurance_employer_vnd": employer_vnd,
        "pit_method": pit_method, "taxable_vnd": taxable, "pit_vnd": pit,
        "advance_vnd": totals["ADVANCE"], "damage_vnd": totals["DAMAGE"], "net_vnd": net,
        "adjustments": [{"kind": a.kind, "amount": a.amount, "note": a.note} for a in adjustments],
        "issues": issues,
    }
