"""Tính thuế hộ kinh doanh: hàm thuần, chỉ dùng số nguyên và phân số, không đọc cơ sở dữ liệu.

Kết quả là số ước tính để chủ quán chuẩn bị tiền và đối chiếu, không phải số thuế chính thức."""
from datetime import date, timedelta
from fractions import Fraction
from typing import Any, Literal, Mapping, Sequence

from apps.manage_api.legal_rules import TAX_RULE_KEYS, RuleNotFound, rules_snapshot
from apps.manage_api.payroll import round_vnd

TAX_GROUPS = ("SERVICE", "FOOD_SERVICE", "GOODS")
UNCLASSIFIED = "UNCLASSIFIED"
_ORDER = (*TAX_GROUPS, UNCLASSIFIED)
RECENT_DAYS = 60


def tax_rules(year: int) -> dict[str, dict[str, Any]]:
    """Các mức hiệu lực trong năm. Năm không có mức nào (2026 chưa tính thuế, 2028 hết giảm 30%) thì bỏ khoá đó."""
    out: dict[str, dict[str, Any]] = {}
    for key in TAX_RULE_KEYS:
        try:
            out |= rules_snapshot([key], date(year, 12, 31))
        except RuleNotFound:
            continue
    return out


def _share(amount: int, weights: Mapping[str, int]) -> dict[str, int]:
    """Chia `amount` theo tỷ trọng, làm tròn xuống; phần lẻ dồn vào nhóm lớn nhất."""
    total = sum(weights.values())
    parts = {g: amount * w // total for g, w in weights.items()}
    largest = max(weights, key=lambda g: (weights[g], -_ORDER.index(g)))
    parts[largest] += amount - sum(parts.values())
    return parts


def split_session(
    table_amount: int, items: Sequence[tuple[str | None, int]], voucher_kind: str | None, discount: int,
) -> dict[str, int]:
    """Tiền một phiên theo nhóm thuế, sau voucher. Tổng luôn bằng tiền giờ + tiền món − voucher."""
    groups = dict.fromkeys(_ORDER, 0)
    groups["SERVICE"] = table_amount
    for group, amount in items:
        groups[group or UNCLASSIFIED] += amount
    if voucher_kind == "free_minutes":
        groups["SERVICE"] -= discount
    elif discount:
        # Chia phần còn lại thay vì phần giảm, nên không nhóm nào bị âm.
        groups |= _share(sum(groups.values()) - discount, {g: v for g, v in groups.items() if v})
    return {g: v for g, v in groups.items() if v}


def _bracket(total: int, brackets: Sequence[Sequence[int | None]]) -> int:
    return next(bp for limit, bp in brackets if limit is None or total <= limit)


def estimate_year(
    revenue: Mapping[str, int], costs_vnd: int, payroll_cost_vnd: int, reduction_confirmed: bool, rules: Mapping[str, Any],
) -> dict[str, Any]:
    """Số thuế của doanh thu đã cho. `rules` là {khoá: giá trị} của năm tính thuế."""
    if revenue.get(UNCLASSIFIED):
        raise ValueError("Còn doanh thu chưa phân nhóm thuế.")
    revenue = {g: revenue[g] for g in TAX_GROUPS if revenue.get(g)}
    total, threshold = sum(revenue.values()), rules["tax_threshold"]
    over = total > threshold
    vat = {g: round_vnd(Fraction(v * rules["vat_bp"][g], 10_000)) if over else 0 for g, v in revenue.items()}
    # Phần vượt mốc chia cho các nhóm theo tỷ trọng doanh thu.
    by_revenue = sum(round_vnd(Fraction((total - threshold) * v * rules["pit_revenue_bp"][g], total * 10_000))
                     for g, v in revenue.items()) if over else 0
    profit = max(0, total - costs_vnd - payroll_cost_vnd)
    rate = _bracket(total, rules["pit_income_bp"])
    by_income = round_vnd(Fraction(profit * rate, 10_000)) if over else 0
    cut = rules.get("pit_reduction")
    keep = 10_000 - cut["bp"] if cut and reduction_confirmed and total <= cut["max_revenue"] else 10_000
    after = lambda amount: round_vnd(Fraction(amount * keep, 10_000))
    return {
        "total_vnd": total, "over_threshold": over, "vat": vat, "vat_vnd": sum(vat.values()),
        "pit_revenue": {"before_vnd": by_revenue, "after_vnd": after(by_revenue),
                        "available": total <= rules["pit_method_choice_max"]},
        "pit_income": {"before_vnd": by_income, "after_vnd": after(by_income), "profit_vnd": profit, "rate_bp": rate},
    }


def method_used(estimate: Mapping[str, Any], method: str) -> Literal["REVENUE", "INCOME"]:
    """Quá mức được chọn thì chỉ còn cách tính theo thu nhập."""
    return "REVENUE" if method == "REVENUE" and estimate["pit_revenue"]["available"] else "INCOME"


def amount_due(estimate: Mapping[str, Any], method: str, paid_vat: int, paid_pit: int) -> dict[str, int]:
    """Số luỹ kế từ đầu năm trừ số đã nộp; âm nghĩa là nộp thừa."""
    pit = estimate["pit_revenue" if method_used(estimate, method) == "REVENUE" else "pit_income"]["after_vnd"]
    return {"vat_vnd": estimate["vat_vnd"] - paid_vat, "pit_vnd": pit - paid_pit}


def forecast(
    ytd: Mapping[str, int], recent_vnd: int, today: date, threshold: int, recent_days: int = RECENT_DAYS,
) -> dict[str, Any]:
    """Ngày dự kiến vượt mốc và doanh thu cả năm nếu giữ tốc độ gần đây."""
    total, daily, year_end = sum(ytd.values()), recent_vnd // recent_days, date(today.year, 12, 31)
    days_left = (year_end - today).days
    cross = None
    if daily and total <= threshold and (days := (threshold - total) // daily + 1) <= days_left:
        cross = today + timedelta(days=days)
    future = daily * days_left
    weights = {g: v for g, v in ytd.items() if v} or {"SERVICE": 1}
    extra = _share(future, weights) if future else {}
    return {"daily_vnd": daily, "cross_date": cross,
            "projected": {g: ytd.get(g, 0) + extra.get(g, 0) for g in _ORDER if ytd.get(g) or extra.get(g)}}


def forecast_deadlines(cross: date | None, rules: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Hạn của quý dự kiến vượt mốc, để chủ quán biết trước."""
    if cross is None:
        return []
    codes = {"einvoice", f"quarter_{(cross.month + 2) // 3}"}
    return [d for d in deadlines(cross.year, True, cross, rules) if d["code"] in codes]


def deadlines(year: int, over_threshold: bool, crossed_on: date | None, rules: Mapping[str, Any]) -> list[dict[str, Any]]:
    """Hạn theo quy định; rơi vào cuối tuần thì chỉ đánh dấu, không tự dời ngày."""
    def item(code: str, label: str, due: date) -> dict[str, Any]:
        return {"code": code, "label": label, "due": due.isoformat(), "weekend": due.weekday() >= 5}

    if not over_threshold:
        return [item("revenue_notice", f"Thông báo doanh thu năm {year}", date(year + 1, 1, 31))]
    quarter_due = [date(year, 4, 30), date(year, 7, 31), date(year, 10, 31), date(year + 1, 1, 31)]
    out = [item(f"quarter_{q}", f"Tờ khai và nộp thuế quý {q}/{year}", due) for q, due in enumerate(quarter_due, 1)]
    if crossed_on:
        period_end = quarter_due[(crossed_on.month - 1) // 3].replace(day=1) - timedelta(days=1)
        due = period_end + timedelta(days=rules["einvoice_register_days"])
        out.append(item("einvoice", "Đăng ký hoá đơn điện tử", due))
    return sorted(out, key=lambda d: d["due"])
