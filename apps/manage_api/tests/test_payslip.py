from datetime import date, timedelta

import pytest

from apps.manage_api.legal_rules import PAYROLL_RULE_KEYS, rule_on
from apps.manage_api.payroll import Adjustment, PayTerms, build_payslip, insurance, progressive_tax
from apps.manage_api.tests.test_payroll_calc import MON, shift

JAN = date(2027, 1, 1)


def rules(month=1):
    return {key: rule_on(key, date(2027, month, 1)).value for key in PAYROLL_RULE_KEYS}


R = rules()


def slip(shifts=None, *, base=None, adjustments=(), prior=(), paid_leave_days=0, rest=(), holidays=(), approved=(),
         open_shifts=0, year_overtime=0, monthly_rate=0, **terms):
    if shifts is None:
        shifts = [shift(MON, "08:00", "16:00", "per_shift", 200_000, base=base, scheduled=480)]
    return build_payslip(shifts, prior, PayTerms(**terms), adjustments, R, month_start=JAN,
                         paid_leave_days=paid_leave_days, rest_dates=frozenset(rest), holidays=frozenset(holidays),
                         approved_keys=set(approved), open_shifts=open_shifts, year_overtime_minutes=year_overtime,
                         monthly_rate=monthly_rate)


def workdays(count):
    """Ngày làm việc của tháng 1/2027, tối đa 6 ngày/tuần để không chạm mốc 48 giờ."""
    days = [JAN + timedelta(i) for i in range(31)]
    return [d for d in days if d.weekday() != 6][:count]


def codes(payslip, level=None):
    return {i["code"] for i in payslip["issues"] if level in (None, i["level"])}


def test_progressive_tax_at_every_boundary():
    got = [progressive_tax(x, R) for x in (0, 4_500_000, 10_000_000, 14_500_000, 30_000_000, 34_500_000,
                                           60_000_000, 100_000_000, 110_000_000)]
    assert got == [0, 225_000, 500_000, 950_000, 2_500_000, 3_400_000, 8_500_000, 20_500_000, 24_000_000]
    assert progressive_tax(-5, R) == 0


def test_insurance_rates_change_in_february_and_caps():
    assert [sum(insurance(5_700_000, "1", rules(m))[1].values()) for m in (1, 2)] == [1_225_500, 1_214_100]
    assert sum(insurance(5_700_000, "1", R)[0].values()) == 598_500
    assert sum(insurance(60_000_000, "1", R)[0].values()) == 5_407_000
    # Trần thất nghiệp theo vùng: vùng 4 là 20 × 4.040.000.
    assert insurance(90_000_000, "4", R)[0]["unemployment"] == 808_000


def test_flat_withholding_threshold():
    assert [slip(base=b)["pit_vnd"] for b in (4_999_999, 5_000_000)] == [0, 500_000]
    assert slip(base=5_000_000)["pit_method"] == "flat"
    committed = slip(base=5_000_000, no_withholding=True)
    assert (committed["pit_vnd"], committed["pit_method"]) == (0, "none")


def test_example_from_spec():
    # 60 giờ ban ngày + 40 giờ đêm × 30.000 đ, tạm ứng 500.000 đ.
    days = workdays(13)
    shifts = [shift(d, "08:00", "16:00") for d in days[:7]] + [shift(days[7], "08:00", "12:00")]
    shifts += [shift(d, "22:00", "06:00") for d in days[8:13]]
    s = slip(shifts, adjustments=[Adjustment("ADVANCE", 500_000, "15/01")])
    assert (s["worked_minutes"], s["night_minutes"], s["overtime"]) == (6000, 2400, [])
    assert (s["base_vnd"], s["night_vnd"], s["advance_vnd"], s["net_vnd"]) == (3_000_000, 360_000, 500_000, 2_860_000)


def test_full_time_monthly_payslip():
    shifts = [shift(d, "08:00", "16:00", "monthly", 20_000_000) for d in workdays(26)]
    s = slip(shifts, contract="ge3m", full_time=True, insured=True, insurance_salary=5_700_000)
    assert s["base_vnd"] == 20_000_000 and s["pit_method"] == "progressive"
    assert (s["insurance_employee_vnd"], s["taxable_vnd"], s["pit_vnd"], s["net_vnd"]) == (598_500, 3_901_500, 195_075, 19_206_425)
    assert s["insurance_employer_vnd"] == 1_225_500
    assert slip(shifts, contract="ge3m", insured=True, insurance_salary=5_700_000, dependants=1)["pit_vnd"] == 0


def test_overtime_is_paid_only_after_approval_and_exempt_from_tax():
    long_day = [shift(MON, "14:00", "00:00")]
    waiting = slip(long_day)
    assert (waiting["overtime_vnd"], waiting["night_vnd"], waiting["gross_vnd"]) == (0, 18_000, 318_000)
    assert waiting["overtime"][0]["approved"] is False and waiting["overtime"][0]["amount_vnd"] == 42_000
    paid = slip(long_day, approved=[waiting["overtime"][0]["key"]])
    assert (paid["overtime_vnd"], paid["gross_vnd"], paid["exempt_vnd"]) == (42_000, 360_000, 60_000)
    assert "overtime_pending" in codes(waiting, "warn") and "overtime_pending" not in codes(paid)


def test_monthly_rest_day_is_paid_once():
    shifts = [shift(MON, "08:00", "16:00", "monthly", 6_240_000)]
    waiting = slip(shifts, rest=[MON])
    assert waiting["base_vnd"] == 240_000  # chưa duyệt: vẫn là một công thường
    paid = slip(shifts, rest=[MON], approved=[waiting["overtime"][0]["key"]])
    assert (paid["base_vnd"], paid["overtime_vnd"]) == (0, 480_000)


def test_night_included_price_adds_no_premium():
    s = slip([shift(MON, "22:00", "06:00")], night_included=True)
    assert (s["night_minutes"], s["night_vnd"]) == (480, 0)


def test_adjustments_and_net():
    s = slip(base=1_000_000, adjustments=[
        Adjustment("BONUS", 200_000, "Tết"), Adjustment("ALLOWANCE", 100_000, "Gửi xe"),
        Adjustment("CORRECTION", -50_000, "Trả thừa tháng 12"), Adjustment("ADVANCE", 150_000, "10/01"),
        Adjustment("DAMAGE", 100_000, "Vỡ kính")])
    assert (s["gross_vnd"], s["net_vnd"]) == (1_250_000, 1_000_000)
    assert [a["kind"] for a in s["adjustments"]] == ["BONUS", "ALLOWANCE", "CORRECTION", "ADVANCE", "DAMAGE"]


def test_empty_month_and_paid_leave_only():
    assert slip([])["net_vnd"] == 0
    assert slip([], paid_leave_days=26, monthly_rate=7_800_000)["base_vnd"] == 7_800_000


BLOCKS = [
    ("open_shift", dict(base=1_000_000, open_shifts=1), dict(base=1_000_000)),
    ("negative_net", dict(base=100_000, adjustments=[Adjustment("ADVANCE", 100_001, "x")]),
     dict(base=100_000, adjustments=[Adjustment("ADVANCE", 100_000, "x")])),
    ("damage_over_cap", dict(base=1_000_000, adjustments=[Adjustment("DAMAGE", 300_001, "x")]),
     dict(base=1_000_000, adjustments=[Adjustment("DAMAGE", 300_000, "x")])),
    ("insurance_salary_invalid", dict(base=9_000_000, insured=True, insurance_salary=2_529_999),
     dict(base=9_000_000, insured=True, insurance_salary=2_530_000)),
]


@pytest.mark.parametrize("code, bad, good", BLOCKS, ids=[b[0] for b in BLOCKS])
def test_blocking_issues(code, bad, good):
    assert code in codes(slip(**bad), "block") and code not in codes(slip(**good))


def _hourly(rate, **kw):
    return dict(shifts=[shift(MON, "08:00", "16:00", "hourly", rate)], **kw)


def _overtime(minutes_text, **kw):
    shifts = [shift(MON, "08:00", minutes_text)]
    key = slip(shifts)["overtime"][0]["key"]
    return dict(shifts=shifts, approved=[key], **kw)


WARNINGS = [
    ("below_min_wage", _hourly(27_399), _hourly(27_400)),
    ("overtime_over_limit", _overtime("18:00", year_overtime=11_881), _overtime("18:00", year_overtime=11_880)),
    ("insurance_suggested", dict(base=2_530_000, contract="m1_3"), dict(base=2_529_999, contract="m1_3")),
    ("zero_rate", _hourly(0), _hourly(30_000)),
    ("monthly_override_ignored", dict(shifts=[shift(MON, "08:00", "16:00", "monthly", 7_800_000, base=500_000)]),
     dict(shifts=[shift(MON, "08:00", "16:00", "monthly", 7_800_000)])),
]


@pytest.mark.parametrize("code, bad, good", WARNINGS, ids=[w[0] for w in WARNINGS])
def test_warnings(code, bad, good):
    assert code in codes(slip(**bad), "warn") and code not in codes(slip(**good))


def test_full_time_monthly_pay_under_regional_minimum_warns():
    low = [shift(MON, "08:00", "16:00", "monthly", 5_699_999)]
    enough = [shift(MON, "08:00", "16:00", "monthly", 5_700_000)]
    assert "below_min_wage" in codes(slip(low, full_time=True))
    assert "below_min_wage" not in codes(slip(enough, full_time=True))


def test_insurance_suggestion_needs_a_contract_and_stops_when_insured():
    assert "insurance_suggested" not in codes(slip(base=9_000_000, contract="none"))
    assert "insurance_suggested" not in codes(slip(base=9_000_000, contract="lt1m"))
    assert "insurance_suggested" in codes(slip(base=100_000, contract="ge3m", full_time=True))
    assert "insurance_suggested" not in codes(slip(base=9_000_000, contract="ge3m", insured=True, insurance_salary=5_700_000))


def test_month_overtime_limit_of_forty_hours():
    # 21 ngày × 2 giờ = 42 giờ tăng ca trong tháng.
    shifts = [shift(d, "08:00", "18:00") for d in workdays(21)]
    keys = [o["key"] for o in slip(shifts)["overtime"]]
    assert "overtime_over_limit" in codes(slip(shifts, approved=keys))
    assert "overtime_over_limit" not in codes(slip(shifts, approved=keys[:20]))


def test_insured_month_without_income_does_not_deduct_insurance():
    result = slip([], insured=True, insurance_salary=5_700_000, contract="ge3m")
    assert (result["net_vnd"], result["insurance_employee_vnd"], result["insurance_employer_vnd"]) == (0, 0, 0)
    assert codes(result, "block") == set() and "insurance_no_income" in codes(result, "warn")
    # Có nghỉ phép hưởng lương thì vẫn trừ như thường.
    leave = slip([], insured=True, insurance_salary=5_700_000, contract="ge3m", paid_leave_days=26, monthly_rate=7_800_000)
    assert leave["insurance_employee_vnd"] == 598_500 and "insurance_no_income" not in codes(leave)


def test_monthly_pay_below_full_rate_is_visible():
    days = [shift(d, "08:00", "16:00", "monthly", 7_800_000) for d in workdays(25)]
    short = slip(days)
    assert (short["base_vnd"], short["monthly_days"], short["standard_days"]) == (7_500_000, 25, 26)
    assert "monthly_days_short" in codes(short, "warn")
    full = slip(days, paid_leave_days=1)
    assert (full["base_vnd"], full["monthly_days"]) == (7_800_000, 26) and "monthly_days_short" not in codes(full)
    assert slip()["monthly_days"] == 0


def test_paid_leave_warns_when_wage_is_not_monthly():
    result = slip(paid_leave_days=2)
    assert result["base_vnd"] == 200_000 and "paid_leave_ignored" in codes(result, "warn")
    assert "paid_leave_ignored" not in codes(slip([], paid_leave_days=2, monthly_rate=7_800_000))


def test_overtime_line_says_when_it_replaces_the_day():
    sunday = date(2027, 1, 3)
    monthly = slip([shift(sunday, "08:00", "10:00", "monthly", 7_800_000)], rest=[sunday])["overtime"][0]
    hourly = slip([shift(sunday, "08:00", "10:00")], rest=[sunday])["overtime"][0]
    assert (monthly["replaces_day"], hourly["replaces_day"]) == (True, False)
