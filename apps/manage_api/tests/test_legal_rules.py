import itertools
import json
from datetime import date

import pytest

from apps.manage_api.legal_rules import PAYROLL_RULE_KEYS, RULES, TAX_RULE_KEYS, RuleNotFound, rule_on, rules_snapshot


def test_rules_switch_on_effective_date():
    assert rule_on("min_wage_month", date(2026, 12, 31)).value["1"] == 5_310_000
    assert rule_on("min_wage_month", date(2027, 1, 1)).value["1"] == 5_700_000
    assert rule_on("min_wage_hour", date(2027, 1, 1)).value == {"1": 27_400, "2": 24_400, "3": 21_400, "4": 19_400}
    assert [sum(rule_on("insurance_employer_bp", d).value.values())
            for d in (date(2027, 1, 31), date(2027, 2, 1), date(2028, 1, 1))] == [2150, 2130, 2150]
    assert sum(rule_on("insurance_employee_bp", date(2027, 1, 1)).value.values()) == 1050


def test_missing_rule_raises_instead_of_guessing():
    with pytest.raises(RuleNotFound):
        rule_on("flat_withholding", date(2026, 6, 30))
    with pytest.raises(RuleNotFound):
        rule_on("khong_co", date(2027, 1, 1))


def test_no_overlap_and_snapshot_is_json():
    for a, b in itertools.combinations(RULES, 2):
        if a.key == b.key:
            assert (a.effective_to or date.max) < b.effective_from or (b.effective_to or date.max) < a.effective_from
    snap = rules_snapshot(PAYROLL_RULE_KEYS, date(2027, 1, 1))
    assert json.loads(json.dumps(snap)) == snap and all(r["source"] for r in snap.values())


def test_every_payroll_month_from_july_2026_has_all_rules():
    for year, month in [(2026, 7), (2026, 12), (2027, 1), (2027, 2), (2028, 1)]:
        assert set(rules_snapshot(PAYROLL_RULE_KEYS, date(year, month, 1))) == set(PAYROLL_RULE_KEYS)


def test_tax_year_2027_has_all_rules():
    snap = rules_snapshot(TAX_RULE_KEYS, date(2027, 1, 1))
    assert (snap["tax_threshold"]["value"], snap["vat_bp"]["value"]["FOOD_SERVICE"]) == (1_000_000_000, 300)
    assert snap["pit_revenue_bp"]["value"] == {"SERVICE": 200, "FOOD_SERVICE": 150, "GOODS": 50}
    with pytest.raises(RuleNotFound):
        rule_on("pit_reduction", date(2028, 1, 1))


def test_callers_cannot_change_the_table():
    rule_on("min_wage_month", date(2027, 1, 1)).value["1"] = 1
    rules_snapshot(["pit_brackets"], date(2027, 1, 1))["pit_brackets"]["value"][0][1] = 1
    assert rule_on("min_wage_month", date(2027, 1, 1)).value["1"] == 5_700_000
    assert rule_on("pit_brackets", date(2027, 1, 1)).value[0][1] == 500
