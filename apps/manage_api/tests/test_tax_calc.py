"""Hàm thuần của phần thuế: chia doanh thu theo nhóm, số thuế, dự báo, lịch hạn. Mức luật là số ước tính."""
from datetime import date

import pytest

from apps.manage_api.tax import amount_due, deadlines, estimate_year, forecast, split_session, tax_rules

R = {key: rule["value"] for key, rule in tax_rules(2027).items()}
REV = {"SERVICE": 1_100_000_000, "FOOD_SERVICE": 400_000_000}


def test_split_session():
    items = [("FOOD_SERVICE", 40_000), (None, 10_000)]
    assert split_session(100_000, items, None, 0) == {"SERVICE": 100_000, "FOOD_SERVICE": 40_000, "UNCLASSIFIED": 10_000}
    assert split_session(100_000, items, "free_minutes", 30_000)["SERVICE"] == 70_000
    assert split_session(100_000, [("GOODS", 50_000)], "discount_vnd", 30_000) == {"SERVICE": 80_000, "GOODS": 40_000}
    assert split_session(50_000, [], "free_minutes", 50_000) == {}


@pytest.mark.parametrize("discount", [0, 1, 7, 33_333, 149_999, 150_000])
def test_split_always_sums_to_total(discount):
    parts = split_session(100_000, [("GOODS", 30_001), ("FOOD_SERVICE", 19_999)], "discount_vnd", discount)
    assert sum(parts.values()) == 150_000 - discount and all(v >= 0 for v in parts.values())


def test_split_of_tiny_amounts_never_goes_negative():
    parts = split_session(1, [("GOODS", 1), ("FOOD_SERVICE", 1)], "discount_vnd", 2)
    assert sum(parts.values()) == 1 and all(v > 0 for v in parts.values())


def test_spec_example():
    e = estimate_year(REV, 0, 0, True, R)
    assert e["vat"] == {"SERVICE": 55_000_000, "FOOD_SERVICE": 12_000_000} and e["vat_vnd"] == 67_000_000
    assert e["pit_revenue"] == {"before_vnd": 9_333_333, "after_vnd": 6_533_333, "available": True}
    assert estimate_year(REV, 0, 0, False, R)["pit_revenue"]["after_vnd"] == 9_333_333


def test_threshold_edge():
    at, over = (estimate_year({"SERVICE": v}, 0, 0, False, R) for v in (1_000_000_000, 1_000_000_001))
    assert (at["over_threshold"], at["vat_vnd"], at["pit_income"]["after_vnd"]) == (False, 0, 0)
    assert (over["over_threshold"], over["vat_vnd"], over["pit_revenue"]["before_vnd"]) == (True, 50_000_000, 0)


def test_income_method():
    i = estimate_year(REV, 900_000_000, 300_000_000, True, R)["pit_income"]
    assert (i["profit_vnd"], i["rate_bp"], i["after_vnd"]) == (300_000_000, 1500, 31_500_000)
    assert estimate_year(REV, 2_000_000_000, 0, True, R)["pit_income"]["after_vnd"] == 0
    rate = lambda total: estimate_year({"SERVICE": total}, 0, 0, False, R)["pit_income"]["rate_bp"]
    assert [rate(v) for v in (3_000_000_000, 3_000_000_001, 50_000_000_000, 50_000_000_001)] == [1500, 1700, 1700, 2000]


def test_choice_and_reduction_stop_above_10_billion():
    e = estimate_year({"SERVICE": 10_000_000_001}, 0, 0, True, R)
    assert e["pit_revenue"]["available"] is False and e["pit_income"]["before_vnd"] == e["pit_income"]["after_vnd"]
    # Đang chọn cách doanh thu nhưng không còn được chọn thì phải tính theo thu nhập.
    assert amount_due(e, "REVENUE", 0, 0)["pit_vnd"] == e["pit_income"]["after_vnd"]


def test_reduction_rule_ends_after_2027():
    assert "pit_reduction" not in tax_rules(2028)
    later = {key: rule["value"] for key, rule in tax_rules(2028).items()}
    assert estimate_year(REV, 0, 0, True, later)["pit_revenue"]["after_vnd"] == 9_333_333


def test_2026_has_threshold_but_no_rates():
    assert "tax_threshold" in tax_rules(2026) and "vat_bp" not in tax_rules(2026)


def test_unclassified_revenue_is_refused():
    with pytest.raises(ValueError):
        estimate_year({"SERVICE": 1, "UNCLASSIFIED": 1}, 0, 0, False, R)


def test_due_after_crossing_mid_year_includes_earlier_quarters():
    e = estimate_year({"SERVICE": 1_200_000_000}, 0, 0, False, R)
    assert amount_due(e, "REVENUE", 0, 0) == {"vat_vnd": 60_000_000, "pit_vnd": 4_000_000}
    assert amount_due(e, "REVENUE", 45_000_000, 5_000_000) == {"vat_vnd": 15_000_000, "pit_vnd": -1_000_000}


def test_forecast():
    f = forecast({"SERVICE": 700_000_000}, 180_000_000, date(2027, 6, 30), 1_000_000_000)
    assert (f["daily_vnd"], f["cross_date"]) == (3_000_000, date(2027, 10, 9))
    assert f["projected"] == {"SERVICE": 700_000_000 + 3_000_000 * 184}
    assert forecast({"SERVICE": 100_000_000}, 0, date(2027, 6, 30), 1_000_000_000)["cross_date"] is None
    assert forecast({"SERVICE": 1_000_000_001}, 180_000_000, date(2027, 6, 30), 1_000_000_000)["cross_date"] is None
    assert forecast({}, 0, date(2027, 1, 1), 1_000_000_000) == {"daily_vnd": 0, "cross_date": None, "projected": {}}


def test_forecast_split_keeps_the_total():
    f = forecast({"SERVICE": 2, "GOODS": 1}, 6_000, date(2027, 12, 30), 1_000_000_000)
    assert sum(f["projected"].values()) == 3 + 100


def test_forecast_of_a_venue_with_only_two_weeks_of_data():
    f = forecast({"SERVICE": 42_000_000}, 42_000_000, date(2027, 1, 14), 1_000_000_000, recent_days=14)
    assert f["daily_vnd"] == 3_000_000


def test_deadlines():
    assert [d["due"] for d in deadlines(2027, False, None, R)] == ["2028-01-31"]
    over = deadlines(2027, True, date(2027, 10, 9), R)
    assert [(d["due"], d["weekend"]) for d in over if d["code"].startswith("quarter")] == [
        ("2027-04-30", False), ("2027-07-31", True), ("2027-10-31", True), ("2028-01-31", False)]
    assert next(d["due"] for d in over if d["code"] == "einvoice") == "2028-01-30"
