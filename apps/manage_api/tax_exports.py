"""Excel và Word cho phần thuế. Đây là bảng kê để chủ quán đối chiếu và đưa kế toán, không phải tờ khai chính thức."""
from datetime import date
from typing import Any

from openpyxl import Workbook
from openpyxl.styles import Font

from apps.manage_api.exports import (
    NOTICE_UNVERIFIED,
    add_line,
    add_table_sheet,
    add_word_signatures,
    add_word_table,
    document_bytes,
    new_document,
    vnd,
    workbook_bytes,
)
from apps.manage_api.tax import TAX_GROUPS, UNCLASSIFIED

NOTICE_NOT_FILED = "App không nộp tờ khai thay bạn."
GROUP_LABEL = {"SERVICE": "Dịch vụ", "FOOD_SERVICE": "Ăn uống tại quán", "GOODS": "Bán hàng hoá", UNCLASSIFIED: "Chưa phân nhóm"}
METHOD_LABEL = {"REVENUE": "theo doanh thu", "INCOME": "theo thu nhập"}


def notices(data: dict[str, Any]) -> list[str]:
    return [NOTICE_NOT_FILED] if data["rules_verified"] else [NOTICE_UNVERIFIED, NOTICE_NOT_FILED]


def percent(bp: int) -> str:
    return f"{bp / 100:g}%".replace(".", ",")


def month_label(month: str) -> str:
    return f"{month[5:]}/{month[:4]}"


def missing_reason(data: dict[str, Any]) -> str:
    if not data["computed"]:
        return "Chưa tính được: app tính thuế từ kỳ 2027, năm nay chỉ có tổng doanh thu."
    names = ", ".join(p["name"] for p in data["unclassified"]["products"][:10])
    return f"Chưa tính được: còn {vnd(data['unclassified']['amount_vnd'])} đ của món chưa phân nhóm thuế ({names})."


def calculation_rows(data: dict[str, Any]) -> list[list[Any]]:
    """Từng bước tính: nội dung, số dùng để tính, tỷ lệ, số tiền, căn cứ."""
    estimate = data["estimate"]
    rows: list[list[Any]] = [["Tổng doanh thu từ đầu năm", None, None, data["total_vnd"], None],
                             ["Mốc phải nộp thuế", None, None, data["threshold_vnd"], data["rules"]["tax_threshold"]["source"]]]
    if estimate is None:
        return [*rows, [missing_reason(data), None, None, None, None]]
    rules, over = data["rules"], estimate["over_threshold"]
    if not over:
        rows.append(["Chưa vượt mốc nên số thuế bằng 0", None, None, 0, None])
    excess = max(0, data["total_vnd"] - data["threshold_vnd"])
    for group, amount in data["revenue"].items():
        rows.append([f"Thuế GTGT: {GROUP_LABEL[group]}", amount, percent(rules["vat_bp"]["value"][group]) if over else None,
                     estimate["vat"][group], rules["vat_bp"]["source"]])
    rows.append(["Tổng thuế GTGT", None, None, estimate["vat_vnd"], None])
    by_revenue, by_income, costs = estimate["pit_revenue"], estimate["pit_income"], data["costs"]
    if by_revenue["available"]:
        if over:
            rows += [[f"Tỷ lệ TNCN trên doanh thu: {GROUP_LABEL[g]}", None, percent(rules["pit_revenue_bp"]["value"][g]), None,
                      rules["pit_revenue_bp"]["source"]] for g in data["revenue"]]
            rows.append(["Phần vượt mốc được chia cho các nhóm theo tỷ lệ doanh thu.", None, None, None, None])
        rows += [["TNCN theo doanh thu, trước giảm", excess, None, by_revenue["before_vnd"], rules["pit_revenue_bp"]["source"]],
                 ["TNCN theo doanh thu, sau giảm", None, None, by_revenue["after_vnd"], None]]
    else:
        rows.append(["TNCN theo doanh thu: không áp dụng vì doanh thu quá mức được chọn", None, None, None,
                     rules["pit_method_choice_max"]["source"]])
    rows += [["Chi phí có hoá đơn", None, None, costs["invoiced_vnd"], None],
             ["Chi phí lương các kỳ đã chốt", None, None, costs["payroll_vnd"], None],
             ["TNCN theo thu nhập, trước giảm", by_income["profit_vnd"], percent(by_income["rate_bp"]) if over else None,
              by_income["before_vnd"], rules["pit_income_bp"]["source"]],
             ["TNCN theo thu nhập, sau giảm", None, None, by_income["after_vnd"], None]]
    if any(way["before_vnd"] != way["after_vnd"] for way in (by_revenue, by_income)):
        rows.append(["Mức giảm TNCN chủ quán đã xác nhận đủ điều kiện", None, percent(rules["pit_reduction"]["value"]["bp"]), None,
                     rules["pit_reduction"]["source"]])
    return [*rows,
            ["Đã nộp: GTGT", None, None, data["paid"]["vat_vnd"], None], ["Đã nộp: TNCN", None, None, data["paid"]["pit_vnd"], None],
            ["Còn phải nộp: GTGT", None, None, data["due"]["vat_vnd"], None],
            [f"Còn phải nộp: TNCN {METHOD_LABEL[data['method_used']]}", None, None, data["due"]["pit_vnd"], None],
            ["Số âm nghĩa là nộp thừa.", None, None, None, None]]


def tax_xlsx(data: dict[str, Any], invoices: list[dict[str, Any]], venue_name: str) -> bytes:
    wb = Workbook()
    wb.remove(wb.active)
    year, groups = data["year"], (*TAX_GROUPS, UNCLASSIFIED)
    head = lambda title: [venue_name, f"{title} năm {year}", *notices(data)]
    bold_last = lambda sheet: [setattr(c, "font", Font(bold=True)) for c in sheet[sheet.max_row]]

    keys = [*[("app_groups", g) for g in groups], ("app_vnd", None), *[("manual_groups", g) for g in TAX_GROUPS], ("manual_vnd", None)]
    pick = lambda m, key, group: m[key].get(group, 0) if group else m[key]
    rows: list[list[Any]] = [[month_label(m["month"]), *[pick(m, *k) for k in keys], m["app_vnd"] + m["manual_vnd"]] for m in data["months"]]
    rows.append(["Tổng cộng", *[sum(r[c] for r in rows) for c in range(1, len(keys) + 2)]])
    bold_last(add_table_sheet(wb, "Doanh thu", head("Doanh thu theo tháng"), [
        "Tháng", *[GROUP_LABEL[g] for g in groups], "Tổng trong app", *[f"{GROUP_LABEL[g]} (nhập tay)" for g in TAX_GROUPS],
        "Tổng nhập tay", "Tổng doanh thu"], rows, set(range(1, len(keys) + 2))))

    add_table_sheet(wb, "Cách tính", head("Cách tính thuế ước tính"),
                    ["Nội dung", "Số dùng để tính", "Tỷ lệ", "Số tiền", "Căn cứ"], calculation_rows(data), {1, 3})

    rows = [[i["invoice_no"], i["ended_at"], *[i["groups"].get(g, 0) for g in groups], i["total_vnd"]] for i in invoices]
    rows.append(["Tổng cộng", None, *[sum(r[c] for r in rows) for c in range(2, len(groups) + 3)]])
    bold_last(add_table_sheet(wb, "Hoá đơn", head("Hoá đơn đã thu tiền trong app"),
                              ["Mã hoá đơn", "Ngày thu", *[GROUP_LABEL[g] for g in groups], "Tổng"], rows, set(range(2, len(groups) + 3))))
    return workbook_bytes(wb)


def tax_docx(data: dict[str, Any], venue_name: str, quarter: int | None, today: date) -> bytes:
    """`data` là số luỹ kế từ đầu năm tới hết quý; bảng doanh thu chỉ gồm các tháng của quý."""
    year, estimate = data["year"], data["estimate"]
    first = 3 * quarter - 2 if quarter else 1
    end_month = 3 * quarter if quarter else 12
    period = f"quý {quarter}/{year}" if quarter else f"năm {year}"
    document = new_document()
    add_line(document, venue_name, bold=True)
    add_line(document, f"BẢNG KÊ SỐ LIỆU THUẾ {period}".upper(), bold=True, size=15, center=True)
    for line in notices(data):
        add_line(document, line, center=True)
    if (year, end_month) >= (today.year, today.month):
        add_line(document, f"{period[0].upper()}{period[1:]} chưa kết thúc, số liệu tính tới ngày {today:%d/%m/%Y}.", bold=True, center=True)
    profile = data["profile"]
    for label, key in (("Người nộp thuế", "taxpayer_name"), ("Mã số thuế", "tax_code"), ("Địa chỉ kinh doanh", "business_address")):
        add_line(document, f"{label}: {profile[key] or '........................................'}")

    add_line(document, f"1. Doanh thu {period}", bold=True)
    months = [m for m in data["months"] if int(m["month"][5:]) >= first]
    groups = [g for g in (*TAX_GROUPS, UNCLASSIFIED) if g != UNCLASSIFIED or any(m["groups"].get(g) for m in months)]
    amounts = [[m["groups"].get(g, 0) for g in groups] for m in months]
    rows = [["Tháng", *[GROUP_LABEL[g] for g in groups], "Tổng"],
            *[[month_label(m["month"]), *map(vnd, a), vnd(sum(a))] for m, a in zip(months, amounts)],
            ["Tổng cộng", *[vnd(sum(a[c] for a in amounts)) for c in range(len(groups))], vnd(sum(map(sum, amounts)))]]
    width = 15 / (len(groups) + 1)
    add_word_table(document, rows, [3, *[width] * (len(groups) + 1)], bold_rows=(-1,), font_size=10)
    manual = sum(m["manual_vnd"] for m in months)
    if manual:
        add_line(document, f"Trong đó chủ quán nhập tay (ngoài app): {vnd(manual)} đ.")

    add_line(document, "")
    add_line(document, f"2. Số thuế ước tính luỹ kế từ đầu năm {year}", bold=True)
    add_line(document, f"Doanh thu luỹ kế: {vnd(data['total_vnd'])} đ. Mốc phải nộp thuế: {vnd(data['threshold_vnd'])} đ.")
    if estimate is None:
        add_line(document, missing_reason(data))
    else:
        crossed_later = not estimate["over_threshold"] and data["crossed_on"]
        if crossed_later:
            crossed = date.fromisoformat(crossed_later)
            add_line(document, f"Tới hết {period} chưa vượt mốc. Quán đã vượt mốc ngày {crossed:%d/%m/%Y} nên thuế được tính trên doanh thu cả năm: "
                               f"xem số phải nộp ở bảng kê quý {(crossed.month + 2) // 3} hoặc bảng kê cả năm.")
        elif not estimate["over_threshold"]:
            add_line(document, "Chưa vượt mốc nên số thuế bằng 0.")
        method = data["method_used"]
        pit = estimate["pit_revenue" if method == "REVENUE" else "pit_income"]["after_vnd"]
        lines = [("Thuế GTGT", estimate["vat_vnd"], data["paid"]["vat_vnd"], data["due"]["vat_vnd"]),
                 (f"Thuế TNCN ({METHOD_LABEL[method]})", pit, data["paid"]["pit_vnd"], data["due"]["pit_vnd"])]
        remaining = lambda amount: vnd(amount) if amount >= 0 else f"Nộp thừa {vnd(-amount)}"
        if crossed_later:
            add_word_table(document, [["Loại thuế", "Đã nộp (đ)"], *[[name, vnd(b)] for name, _, b, _ in lines]], [6, 4])
        else:
            add_word_table(document, [["Loại thuế", "Ước tính (đ)", "Đã nộp (đ)", "Còn phải nộp (đ)"],
                                      *[[name, vnd(a), vnd(b), remaining(c)] for name, a, b, c in lines]], [6, 4, 4, 4])
        if estimate["over_threshold"]:
            add_line(document, "")
            add_line(document, "3. Cách tính", bold=True)
            for group, amount in data["revenue"].items():
                rates = data["rules"]
                add_line(document, f"{GROUP_LABEL[group]}: doanh thu {vnd(amount)} đ, GTGT {percent(rates['vat_bp']['value'][group])}"
                                   + (f", TNCN {percent(rates['pit_revenue_bp']['value'][group])} trên phần vượt mốc của nhóm" if method == "REVENUE" else "") + ".")
            if method == "REVENUE":
                add_line(document, "Phần vượt mốc được chia cho các nhóm theo tỷ lệ doanh thu.")
            if method == "INCOME":
                income = estimate["pit_income"]
                add_line(document, f"TNCN: thu nhập {vnd(income['profit_vnd'])} đ nhân {percent(income['rate_bp'])}. Chi phí có hoá đơn "
                                   f"{vnd(data['costs']['invoiced_vnd'])} đ, chi phí lương {vnd(data['costs']['payroll_vnd'])} đ.")
            chosen = estimate["pit_revenue" if method == "REVENUE" else "pit_income"]
            if chosen["before_vnd"] != chosen["after_vnd"]:
                add_line(document, f"Giảm {percent(data['rules']['pit_reduction']['value']['bp'])} TNCN: "
                                   f"{vnd(chosen['before_vnd'])} đ còn {vnd(chosen['after_vnd'])} đ.")
    sources = "; ".join(dict.fromkeys(r["source"] for r in data["rules"].values()))
    add_line(document, f"Căn cứ: {sources}.")
    add_line(document, "")
    add_word_signatures(document, ["Người lập", "Chủ hộ kinh doanh"])
    return document_bytes(document)
