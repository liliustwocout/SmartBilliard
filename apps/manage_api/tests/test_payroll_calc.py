from datetime import date, datetime, timedelta
from fractions import Fraction

import pytest

from apps.manage_api.payroll import ShiftFact, base_pay, hourly_base, night_minutes, round_vnd
from apps.manage_api.staff_ops import compute_estimated_pay

MON = date(2027, 1, 4)


def shift(day, start, end, wage_type="hourly", rate=30_000, base=None, scheduled=None, log_id=None):
    """Ca theo giờ quán; giờ ra không sau giờ vào nghĩa là hôm sau."""
    begin = datetime.fromisoformat(f"{day.isoformat()}T{start}")
    finish = datetime.fromisoformat(f"{day.isoformat()}T{end}")
    if finish <= begin:
        finish += timedelta(days=1)
    minutes = int((finish - begin).total_seconds() // 60)
    pay = compute_estimated_pay(wage_type, rate, minutes) if base is None else base
    return ShiftFact(log_id=log_id or f"{day.isoformat()}-{start}", work_date=day, start=begin, end=finish,
                     wage_type=wage_type, wage_rate=rate, base_pay=pay, scheduled_minutes=scheduled)


def test_round_half_up_is_symmetric():
    assert [round_vnd(Fraction(n, 2)) for n in (1, 3, -1, -3, 4)] == [1, 2, -1, -2, 2]
    assert round_vnd(Fraction(1, 3)) == 0 and round_vnd(7) == 7


@pytest.mark.parametrize("start, end, expected", [
    ("20:00", "02:00", 240), ("21:59", "22:01", 1), ("05:00", "07:00", 60),
    ("08:00", "22:00", 0), ("06:00", "14:00", 0), ("22:00", "06:00", 480), ("00:00", "23:59", 479)])
def test_night_minutes(start, end, expected):
    s = shift(MON, start, end)
    assert night_minutes(s.start, s.end) == expected


def test_monthly_pay_follows_days_worked():
    one = [shift(MON, "08:00", "16:00", "monthly", 7_800_000)]
    assert base_pay(one, 26) == 300_000  # hồi quy: trước đây 1 ca là trả đủ tháng
    assert base_pay(one, 26, paid_leave_days=2) == 900_000
    assert base_pay(one * 2, 26) == 300_000  # hai ca một ngày là một công
    assert base_pay(one, 26, excluded_dates=frozenset({MON})) == 0


def test_monthly_rate_change_and_cap():
    days = [date(2027, 1, 1) + timedelta(i) for i in range(27)]
    changed = [shift(d, "08:00", "16:00", "monthly", 7_800_000 if i < 10 else 9_100_000) for i, d in enumerate(days[:26])]
    assert base_pay(changed, 26) == 8_600_000
    assert base_pay([shift(d, "08:00", "16:00", "monthly", 7_800_000) for d in days], 26) == 7_800_000


def test_owner_override_is_kept_and_types_can_mix():
    a = shift(MON, "08:00", "16:00", "per_shift", 200_000, base=250_000, scheduled=480)
    b = shift(date(2027, 1, 5), "08:00", "16:00", "monthly", 7_800_000)
    assert base_pay([a, b], 26) == 550_000
    assert base_pay([], 26) == 0


def test_hourly_base():
    assert hourly_base(shift(MON, "08:00", "18:00", "per_shift", 240_000, scheduled=480), 26) == 30_000
    assert hourly_base(shift(MON, "08:00", "18:00", "per_shift", 240_000), 26) == 24_000
    assert hourly_base(shift(MON, "08:00", "16:00", "monthly", 6_240_000), 26) == 30_000
    assert hourly_base(shift(MON, "08:00", "16:00"), 26) == 30_000
    empty = ShiftFact("x", MON, datetime(2027, 1, 4, 8), datetime(2027, 1, 4, 8), "per_shift", 200_000, 0, None)
    assert hourly_base(empty, 26) == 0
