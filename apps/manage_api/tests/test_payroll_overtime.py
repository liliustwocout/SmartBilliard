from dataclasses import replace
from datetime import date, timedelta
from fractions import Fraction

from apps.manage_api.legal_rules import PAYROLL_RULE_KEYS, rule_on
from apps.manage_api.payroll import overtime_pay, propose_overtime
from apps.manage_api.tests.test_payroll_calc import MON, shift

RULES_2027 = {key: rule_on(key, date(2027, 1, 1)).value for key in PAYROLL_RULE_KEYS}
NONE = frozenset()


def propose(shifts, rest_dates=NONE, holidays=NONE, month_start=date(2027, 1, 1)):
    return propose_overtime(shifts, month_start, rest_dates, holidays)


def only(shifts, **kw):
    lines = propose(shifts, **kw)
    assert len(lines) == 1
    return lines[0]


def pay(line, hourly=30_000):
    return overtime_pay(line, Fraction(hourly), RULES_2027)


def test_no_overtime_within_eight_hours():
    assert propose([shift(MON, "08:00", "16:00")]) == []


def test_two_extra_hours_by_wage_type():
    h = only([shift(MON, "08:00", "18:00")])
    assert (h.minutes, h.covered_minutes, pay(h)) == (120, 120, (30_000, 30_000))
    s = only([shift(MON, "08:00", "18:00", "per_shift", 240_000, scheduled=480)])
    assert (s.covered_minutes, pay(s)) == (0, (90_000, 30_000))
    m = only([shift(MON, "08:00", "18:00", "monthly", 6_240_000)])
    assert (m.covered_minutes, pay(m)) == (0, (90_000, 30_000))


def test_ten_hour_shift_price_already_covers_its_scheduled_length():
    s = only([shift(MON, "08:00", "18:00", "per_shift", 300_000, scheduled=600)])
    assert (s.covered_minutes, pay(s)) == (120, (30_000, 30_000))


def test_second_shift_of_the_day_carries_the_overtime():
    lines = propose([shift(MON, "08:00", "13:00"), shift(MON, "17:00", "23:00")])
    assert [(l.log_id, l.minutes, l.night_minutes) for l in lines] == [("2027-01-04-17:00", 180, 60)]


def test_night_overtime_and_special_days():
    n = only([shift(MON, "14:00", "00:00")])
    assert (n.minutes, n.night_minutes, pay(n)) == (120, 120, (42_000, 42_000))
    hol = only([shift(MON, "08:00", "16:00")], holidays=frozenset({MON}))
    assert (hol.kind, hol.minutes, pay(hol)[0]) == ("holiday", 480, 480_000)
    rest = only([shift(MON, "08:00", "16:00", "monthly", 6_240_000)], rest_dates=frozenset({MON}))
    assert (rest.kind, pay(rest)) == ("rest_day", (480_000, 240_000))
    both = only([shift(MON, "08:00", "16:00")], rest_dates=frozenset({MON}), holidays=frozenset({MON}))
    assert both.kind == "holiday"


def test_weekly_limit_has_no_double_count():
    week = [MON + timedelta(i) for i in range(7)]
    assert [(l.work_date, l.minutes) for l in propose([shift(d, "08:00", "16:00") for d in week])] == [(week[6], 480)]
    assert sum(l.minutes for l in propose([shift(d, "08:00", "17:00") for d in week[:6]])) == 360
    # 7 ngày 9 giờ: 7 × 60 phút vượt ngày + 480 phút vượt tuần; Chủ nhật gộp thành một dòng.
    lines = propose([shift(d, "08:00", "17:00") for d in week])
    assert [l.minutes for l in lines] == [60] * 6 + [540]


def test_holiday_hours_do_not_count_toward_the_weekly_limit():
    week = [MON + timedelta(i) for i in range(7)]
    lines = propose([shift(d, "08:00", "16:00") for d in week], holidays=frozenset({MON}))
    assert [(l.kind, l.minutes) for l in lines] == [("holiday", 480)]


def test_week_crossing_month_uses_previous_days_but_reports_new_month_only():
    lines = propose([shift(date(2026, 12, 28) + timedelta(i), "08:00", "16:00") for i in range(7)])
    assert [(l.work_date, l.minutes) for l in lines] == [(date(2027, 1, 3), 480)]
    long_days = propose([shift(date(2026, 12, 28) + timedelta(i), "08:00", "18:00") for i in range(3)])
    assert long_days == []


def test_key_changes_when_minutes_change():
    a, b = only([shift(MON, "08:00", "18:00")]), only([shift(MON, "08:00", "18:01")])
    assert a.log_id == b.log_id and a.key != b.key


def test_key_changes_when_same_minutes_move_to_night_or_another_day():
    same_log = lambda s: only([replace(s, log_id="log-1")])
    day = same_log(shift(MON, "08:00", "18:00"))
    night = same_log(shift(MON, "20:00", "06:00"))
    other = same_log(shift(MON + timedelta(1), "08:00", "18:00"))
    assert day.minutes == night.minutes == other.minutes == 120
    assert len({day.key, night.key, other.key}) == 3
