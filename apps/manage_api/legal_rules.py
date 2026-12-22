"""Mức luật dùng để tính lương và thuế, tra theo ngày hiệu lực.

Mọi mức ở đây mới đọc qua nguồn thứ cấp (xem docs/superpowers/specs/2026-12-22-luong-va-thue-design.md),
nên `verified=False`: giao diện và file xuất phải ghi rõ là số ước tính. Khi kế toán hoặc cơ quan thuế xác nhận
một mức thì đổi `verified=True` kèm số văn bản. Luật đổi thì thêm dòng mới, không sửa dòng cũ.
"""
from copy import deepcopy
from dataclasses import dataclass, replace
from datetime import date
from typing import Any, Iterable


@dataclass(frozen=True)
class Rule:
    key: str
    value: Any
    effective_from: date
    effective_to: date | None
    source: str
    verified: bool = False


class RuleNotFound(LookupError):
    """Không có mức nào hiệu lực vào ngày cần tra. Không lấy mức gần nhất thay thế."""


_BLLD = "Bộ luật Lao động 2019"
_INSURANCE = "Luật BHXH 2024, NĐ 188/2025, NĐ 374/2025"
_HKD = "NĐ 68/2026, sửa bởi NĐ 141/2026"
_INDUSTRY = "Danh mục ngành nghề hộ kinh doanh (chưa rõ số văn bản đang hiệu lực)"
_EMPLOYER = {"pension": 1400, "sickness": 300, "accident": 50, "health": 300, "unemployment": 100}

RULES: tuple[Rule, ...] = (
    Rule("min_wage_month", {"1": 5_310_000, "2": 4_730_000, "3": 4_140_000, "4": 3_700_000},
         date(2026, 1, 1), date(2026, 12, 31), "NĐ 293/2025, Điều 3"),
    Rule("min_wage_month", {"1": 5_700_000, "2": 5_080_000, "3": 4_450_000, "4": 4_040_000},
         date(2027, 1, 1), None, "NĐ 399/2026, Điều 3"),
    Rule("min_wage_hour", {"1": 25_500, "2": 22_700, "3": 20_000, "4": 17_800},
         date(2026, 1, 1), date(2026, 12, 31), "NĐ 293/2025, Điều 3"),
    Rule("min_wage_hour", {"1": 27_400, "2": 24_400, "3": 21_400, "4": 19_400},
         date(2027, 1, 1), None, "NĐ 399/2026, Điều 3"),
    Rule("night_premium_bp", 3000, date(2021, 1, 1), None, f"{_BLLD}, Điều 98 và 106"),
    Rule("overtime_bp", {"weekday": 15_000, "rest_day": 20_000, "holiday": 30_000},
         date(2021, 1, 1), None, f"{_BLLD}, Điều 98"),
    Rule("night_overtime_extra_bp", 2000, date(2021, 1, 1), None, f"{_BLLD}, Điều 98"),
    Rule("overtime_limit_minutes", {"month": 2400, "year": 12_000}, date(2021, 1, 1), None, f"{_BLLD}, Điều 107"),
    Rule("insurance_employee_bp", {"pension": 800, "health": 150, "unemployment": 100},
         date(2026, 1, 1), None, _INSURANCE),
    Rule("insurance_employer_bp", dict(_EMPLOYER), date(2026, 1, 1), date(2027, 1, 31), _INSURANCE),
    Rule("insurance_employer_bp", {**_EMPLOYER, "accident": 30},
         date(2027, 2, 1), date(2027, 12, 31), f"{_INSURANCE}, NĐ 424/2026"),
    Rule("insurance_employer_bp", dict(_EMPLOYER), date(2028, 1, 1), None, _INSURANCE),
    Rule("insurance_floor", 2_530_000, date(2026, 7, 1), None, "NĐ 161/2026 (mức tham chiếu)"),
    Rule("insurance_cap", 50_600_000, date(2026, 7, 1), None, "Luật BHXH 2024 (20 lần mức tham chiếu)"),
    Rule("pit_brackets", [[10_000_000, 500], [30_000_000, 1000], [60_000_000, 2000], [100_000_000, 3000], [None, 3500]],
         date(2026, 1, 1), None, "Luật Thuế TNCN 109/2025, Điều 9"),
    Rule("pit_deduction", {"self": 15_500_000, "dependant": 6_200_000},
         date(2026, 1, 1), None, "Luật Thuế TNCN 109/2025, Điều 10"),
    Rule("flat_withholding", {"threshold": 5_000_000, "bp": 1000},
         date(2026, 7, 1), None, "NĐ 253/2026, Điều 50 khoản 2"),
    Rule("damage_deduction_cap_bp", 3000, date(2021, 1, 1), None, f"{_BLLD}, Điều 102"),
    # Thuế hộ kinh doanh: chỉ tính từ kỳ 2027.
    Rule("tax_threshold", 1_000_000_000, date(2026, 1, 1), None, _HKD),
    Rule("vat_bp", {"SERVICE": 500, "FOOD_SERVICE": 300, "GOODS": 100}, date(2027, 1, 1), None, _INDUSTRY),
    Rule("pit_revenue_bp", {"SERVICE": 200, "FOOD_SERVICE": 150, "GOODS": 50}, date(2027, 1, 1), None, _INDUSTRY),
    Rule("pit_method_choice_max", 10_000_000_000, date(2027, 1, 1), None, "Luật 33/2026"),
    Rule("pit_income_bp", [[3_000_000_000, 1500], [50_000_000_000, 1700], [None, 2000]],
         date(2027, 1, 1), None, "NĐ 68/2026"),
    Rule("pit_reduction", {"bp": 3000, "max_revenue": 10_000_000_000},
         date(2026, 1, 1), date(2027, 12, 31), "NQ 43/2026, NĐ 398/2026"),
    Rule("einvoice_register_days", 30, date(2026, 1, 1), None, _HKD),
)

PAYROLL_RULE_KEYS: tuple[str, ...] = (
    "min_wage_month", "min_wage_hour", "night_premium_bp", "overtime_bp", "night_overtime_extra_bp",
    "overtime_limit_minutes", "insurance_employee_bp", "insurance_employer_bp", "insurance_floor", "insurance_cap",
    "pit_brackets", "pit_deduction", "flat_withholding", "damage_deduction_cap_bp",
)

TAX_RULE_KEYS: tuple[str, ...] = (
    "tax_threshold", "vat_bp", "pit_revenue_bp", "pit_method_choice_max", "pit_income_bp", "pit_reduction",
    "einvoice_register_days",
)


def rule_on(key: str, day: date) -> Rule:
    for rule in RULES:
        if rule.key == key and rule.effective_from <= day and (rule.effective_to is None or day <= rule.effective_to):
            return replace(rule, value=deepcopy(rule.value))
    raise RuleNotFound(f"Không có mức '{key}' hiệu lực ngày {day.isoformat()}")


def rules_snapshot(keys: Iterable[str], day: date) -> dict[str, dict]:
    """Bản chụp tuần tự hoá JSON được, lưu cùng kỳ lương đã chốt."""
    out = {}
    for key in keys:
        rule = rule_on(key, day)
        out[key] = {"value": rule.value, "source": rule.source, "verified": rule.verified,
                    "effective_from": rule.effective_from.isoformat()}
    return out
