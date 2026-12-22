"""Dựng file Excel và Word trong bộ nhớ. Số lấy nguyên từ kết quả API nên file luôn khớp màn hình.

Tiền ghi là giá trị số, không phải công thức: bảng lương đã chốt không được tự đổi khi mở ở máy khác."""
from datetime import date, datetime
from io import BytesIO
from typing import Any

from docx import Document
from docx.enum.section import WD_ORIENT
from docx.enum.text import WD_ALIGN_PARAGRAPH
from docx.oxml.ns import qn
from docx.shared import Cm, Pt
from fastapi.responses import Response
from openpyxl import Workbook
from openpyxl.cell.cell import ILLEGAL_CHARACTERS_RE
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter
from openpyxl.worksheet.properties import PageSetupProperties
from openpyxl.worksheet.worksheet import Worksheet

from apps.manage_api.staff_ops import POSITION_LABEL, WAGE_LABEL

NOTICE_DRAFT = "BẢN NHÁP"
NOTICE_UNVERIFIED = "Ước tính, mức luật chưa đối chiếu văn bản gốc"
MIME = {
    "xlsx": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    "docx": "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
}
FUND_LABEL = {"pension": "Hưu trí", "sickness": "Ốm đau, thai sản", "accident": "Tai nạn lao động",
              "health": "Y tế", "unemployment": "Thất nghiệp"}
OVERTIME_LABEL = {"weekday": "ngày thường", "rest_day": "ngày nghỉ", "holiday": "ngày lễ"}
ADJUSTMENT_LABEL = {"BONUS": "Thưởng", "ALLOWANCE": "Phụ cấp", "CORRECTION": "Điều chỉnh",
                    "ADVANCE": "Tạm ứng", "DAMAGE": "Bồi thường"}
PIT_LABEL = {"progressive": "Luỹ tiến", "flat": "Khấu trừ 10%", "none": "Không khấu trừ"}


def clean(value: Any) -> str:
    """Bỏ ký tự điều khiển: XML của Excel và Word không chứa được."""
    return ILLEGAL_CHARACTERS_RE.sub("", str(value))


def vnd(amount: int) -> str:
    return f"{amount:,}".replace(",", ".")


def hours(minutes: int) -> str:
    return f"{minutes // 60}g{minutes % 60:02d}"


def file_response(content: bytes, filename: str) -> Response:
    return Response(content, media_type=MIME[filename.rsplit(".", 1)[1]], headers={
        "Content-Disposition": f'attachment; filename="{filename}"', "Cache-Control": "no-store"})


def notices(data: dict[str, Any]) -> list[str]:
    out = [NOTICE_DRAFT] if data["status"] == "DRAFT" else []
    return out if data["rules_verified"] else [*out, NOTICE_UNVERIFIED]


def month_title(month: str) -> str:
    return f"tháng {month[5:]}/{month[:4]}"


# ==================== EXCEL ====================

def put_text(cell: Any, value: str) -> str:
    """Ghi chữ; tên bắt đầu bằng "=" vẫn là chữ, không thành công thức."""
    text = clean(value)
    cell.value, cell.data_type = text, "s"
    cell.quotePrefix = text.startswith(("=", "+", "-", "@"))
    return text


def add_table_sheet(
    wb: Workbook, title: str, notice_lines: list[str], headers: list[str], rows: list[list[Any]], money_columns: set[int],
) -> Worksheet:
    """Một trang gồm các dòng ghi chú, dòng tiêu đề cố định và dữ liệu. `money_columns` đếm từ 0."""
    sheet = wb.create_sheet(title)
    for n, line in enumerate(notice_lines, 1):
        cell = sheet.cell(n, 1)
        put_text(cell, line)
        cell.font = Font(bold=True)
    top = len(notice_lines) + 1
    widths = [len(h) + 2 for h in headers]
    for c, header in enumerate(headers, 1):
        cell = sheet.cell(top, c, header)
        cell.font = Font(bold=True)
        cell.fill = PatternFill("solid", fgColor="E8EEF4")
        cell.alignment = Alignment(wrap_text=True, vertical="center")
    for r, row in enumerate(rows, top + 1):
        for c, value in enumerate(row, 1):
            if value is None:
                continue
            cell = sheet.cell(r, c)
            if isinstance(value, str):
                shown = put_text(cell, value)
            else:
                cell.value = value
                shown = f"{value:,}" if isinstance(value, int) else "00/00/0000 00:00" if isinstance(value, datetime) else "00/00/0000"
                if c - 1 in money_columns:
                    cell.number_format = "#,##0"
                elif isinstance(value, datetime):
                    cell.number_format = "dd/mm/yyyy hh:mm"
                elif isinstance(value, date):
                    cell.number_format = "dd/mm/yyyy"
            widths[c - 1] = max(widths[c - 1], len(shown) + 2)
    for c, width in enumerate(widths, 1):
        sheet.column_dimensions[get_column_letter(c)].width = min(width, 40)
    sheet.freeze_panes = sheet.cell(top + 1, 1)
    # In ra vừa khổ A4 ngang, tiêu đề lặp lại ở mỗi trang.
    sheet.page_setup.orientation = "landscape"
    sheet.page_setup.paperSize = sheet.PAPERSIZE_A4
    sheet.sheet_properties.pageSetUpPr = PageSetupProperties(fitToPage=True)
    sheet.page_setup.fitToWidth, sheet.page_setup.fitToHeight = 1, 0
    sheet.print_title_rows = f"{top}:{top}"
    return sheet


def workbook_bytes(wb: Workbook) -> bytes:
    out = BytesIO()
    wb.save(out)
    return out.getvalue()


def payroll_xlsx(data: dict[str, Any], venue_name: str) -> bytes:
    items, title = data["items"], month_title(data["month"])
    wb = Workbook()
    wb.remove(wb.active)
    head = [venue_name, f"Bảng lương {title}", *notices(data)]

    money = ["base_vnd", "night_vnd", "overtime_vnd", "bonus_vnd", "allowance_vnd", "correction_vnd", "gross_vnd",
             "insurance_employee_vnd", "pit_vnd", "advance_vnd", "damage_vnd", "net_vnd"]
    rows: list[list[Any]] = [
        [n, i["display_name"], i["login"], POSITION_LABEL.get(i["position"], i["position"]), i["shifts_count"],
         hours(i["worked_minutes"]), *[i[k] for k in money]] for n, i in enumerate(items, 1)]
    rows.append([None, "Tổng cộng", None, None, sum(i["shifts_count"] for i in items),
                 hours(sum(i["worked_minutes"] for i in items)), *[sum(i[k] for i in items) for k in money]])
    sheet = add_table_sheet(wb, "Bảng lương", head, [
        "STT", "Họ tên", "Đăng nhập", "Chức danh", "Số ca", "Giờ làm", "Lương chính", "Phụ cấp đêm", "Tăng ca", "Thưởng",
        "Phụ cấp", "Điều chỉnh", "Tổng thu nhập", "Bảo hiểm NV", "Thuế TNCN", "Tạm ứng", "Bồi thường", "Thực nhận",
    ], rows, set(range(6, 18)))
    for cell in sheet[sheet.max_row]:
        cell.font = Font(bold=True)

    add_table_sheet(wb, "Chi tiết công", [f"Chi tiết công {title}", *notices(data)], [
        "Họ tên", "Ngày công", "Giờ vào", "Giờ ra", "Phút làm", "Phút đêm", "Hình thức lương", "Đơn giá", "Tiền công ca",
    ], [[i["display_name"], date.fromisoformat(s["work_date"]), datetime.fromisoformat(s["start"]),
         datetime.fromisoformat(s["end"]), s["minutes"], s["night_minutes"], WAGE_LABEL.get(s["wage_type"], s["wage_type"]),
         s["wage_rate"], s["base_pay_vnd"]] for i in items for s in i["shifts"]], {7, 8})

    employee, employer = ("pension", "health", "unemployment"), ("pension", "sickness", "accident", "health", "unemployment")
    sheet = add_table_sheet(wb, "Trích nộp", [f"Bảo hiểm và thuế {title}", *notices(data)], [
        "Họ tên", "Lương đóng BH", *[f"{FUND_LABEL[f]} (NV)" for f in employee], "Tổng NV đóng",
        *[f"{FUND_LABEL[f]} (quán)" for f in employer], "Tổng quán đóng", "Cách tính thuế", "Thu nhập tính thuế", "Thuế TNCN",
    ], [[i["display_name"], i["insurance_salary"], *[i["insurance_employee"].get(f, 0) for f in employee],
         i["insurance_employee_vnd"], *[i["insurance_employer"].get(f, 0) for f in employer], i["insurance_employer_vnd"],
         PIT_LABEL[i["pit_method"]], i["taxable_vnd"], i["pit_vnd"]] for i in items], {*range(1, 12), 13, 14})
    sheet.append([])
    sheet.append(["Căn cứ: " + "; ".join(dict.fromkeys(r["source"] for r in data["rules"].values()))])
    return workbook_bytes(wb)


# ==================== WORD ====================

def new_document(landscape: bool = False) -> Any:
    document = Document()
    style = document.styles["Normal"]
    style.font.name, style.font.size = "Times New Roman", Pt(11)
    style.element.rPr.rFonts.set(qn("w:eastAsia"), "Times New Roman")
    style.paragraph_format.space_after = Pt(4)
    section = document.sections[0]
    section.page_width, section.page_height = Cm(21), Cm(29.7)
    if landscape:
        section.orientation = WD_ORIENT.LANDSCAPE
        section.page_width, section.page_height = Cm(29.7), Cm(21)
    section.left_margin = section.right_margin = Cm(1.5)
    section.top_margin = section.bottom_margin = Cm(1.5)
    return document


def add_line(document: Any, text: str, *, bold: bool = False, size: int | None = None, center: bool = False) -> Any:
    paragraph = document.add_paragraph()
    run = paragraph.add_run(clean(text))
    run.bold = bold
    if size:
        run.font.size = Pt(size)
    if center:
        paragraph.alignment = WD_ALIGN_PARAGRAPH.CENTER
    return paragraph


def add_word_table(document: Any, rows: list[list[str]], widths_cm: list[float], *, header: bool = True,
                   right_from: int = 1, bold_rows: tuple[int, ...] = (), font_size: int | None = None) -> Any:
    """Bảng có viền; cột từ `right_from` trở đi canh phải (cột tiền). `bold_rows` nhận chỉ số âm."""
    table = document.add_table(rows=len(rows), cols=len(widths_cm))
    table.style = "Table Grid"
    table.autofit = False
    strong = {i % len(rows) for i in bold_rows} | ({0} if header else set())
    for r, values in enumerate(rows):
        for c, (cell, value) in enumerate(zip(table.rows[r].cells, values)):
            cell.width = Cm(widths_cm[c])
            paragraph = cell.paragraphs[0]
            paragraph.paragraph_format.space_after = Pt(0)
            run = paragraph.add_run(clean(value))
            run.bold = r in strong
            if font_size:
                run.font.size = Pt(font_size)
            if c >= right_from and not (header and r == 0):
                paragraph.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    if header:
        table.rows[0]._tr.get_or_add_trPr().append(table.rows[0]._tr.makeelement(qn("w:tblHeader"), {}))
    return table


def document_bytes(document: Any) -> bytes:
    out = BytesIO()
    document.save(out)
    return out.getvalue()


def payroll_docx(data: dict[str, Any], venue_name: str) -> bytes:
    document = new_document(landscape=True)
    add_line(document, venue_name, bold=True)
    add_line(document, f"BẢNG THANH TOÁN LƯƠNG {month_title(data['month'])}".upper(), bold=True, size=15, center=True)
    for line in notices(data):
        add_line(document, line, bold=line == NOTICE_DRAFT, center=True)
    keys = ["base_vnd", "night_vnd", "overtime_vnd", "extra", "gross_vnd", "insurance_employee_vnd", "pit_vnd", "deducted", "net_vnd"]
    items = [{**i, "extra": i["bonus_vnd"] + i["allowance_vnd"] + i["correction_vnd"],
              "deducted": i["advance_vnd"] + i["damage_vnd"]} for i in data["items"]]
    rows = [["STT", "Họ tên", "Số ca", "Lương chính", "Phụ cấp đêm", "Tăng ca", "Thưởng, phụ cấp", "Tổng thu nhập", "Bảo hiểm",
             "Thuế TNCN", "Tạm ứng, bồi thường", "Thực nhận", "Ký nhận"]]
    rows += [[str(n), i["display_name"], str(i["shifts_count"]), *[vnd(i[k]) for k in keys], ""] for n, i in enumerate(items, 1)]
    rows.append(["", "Tổng cộng", str(sum(i["shifts_count"] for i in items)), *[vnd(sum(i[k] for i in items)) for k in keys], ""])
    add_word_table(document, rows, [1, 4.2, 1.1, 2.1, 1.9, 1.9, 1.9, 2.2, 1.9, 1.9, 2.0, 2.2, 2.3],
                   right_from=2, bold_rows=(-1,), font_size=9)
    add_line(document, "")
    add_word_signatures(document, ["Người lập bảng", "Chủ quán"])
    return document_bytes(document)


def add_word_signatures(document: Any, roles: list[str]) -> None:
    table = document.add_table(rows=1, cols=len(roles))
    for cell, role in zip(table.rows[0].cells, roles):
        cell.paragraphs[0].alignment = WD_ALIGN_PARAGRAPH.CENTER
        cell.paragraphs[0].add_run(role).bold = True
        note = cell.add_paragraph("(Ký, ghi rõ họ tên)")
        note.alignment = WD_ALIGN_PARAGRAPH.CENTER


def payslip_rows(slip: dict[str, Any]) -> list[list[str]]:
    """Từng dòng của phiếu lương; bỏ dòng bằng 0 để phiếu ngắn."""
    days = f" ({slip['monthly_days']}/{slip['standard_days']} ngày công)" if slip["monthly_days"] else ""
    rows = [[f"Lương chính{days}", vnd(slip["base_vnd"])]]
    if slip["night_vnd"]:
        rows.append([f"Phụ cấp đêm ({hours(slip['night_minutes'])})", vnd(slip["night_vnd"])])
    rows += [[f"Tăng ca {OVERTIME_LABEL[o['kind']]} {o['work_date'][8:]}/{o['work_date'][5:7]} ({hours(o['minutes'])})", vnd(o["amount_vnd"])]
             for o in slip["overtime"] if o["approved"]]
    label = lambda a: ADJUSTMENT_LABEL[a["kind"]] + (f" ({a['note']})" if a["note"] else "")
    rows += [[label(a), vnd(a["amount"])] for a in slip["adjustments"] if a["kind"] in ("BONUS", "ALLOWANCE", "CORRECTION")]
    rows.append(["Tổng thu nhập", vnd(slip["gross_vnd"])])
    rows += [[f"Trừ bảo hiểm: {FUND_LABEL[f].lower()}", vnd(-amount)] for f, amount in slip["insurance_employee"].items() if amount]
    if slip["pit_vnd"]:
        rows.append(["Trừ thuế thu nhập cá nhân", vnd(-slip["pit_vnd"])])
    rows += [[f"Trừ {label(a)[0].lower()}{label(a)[1:]}", vnd(-a["amount"])] for a in slip["adjustments"] if a["kind"] in ("ADVANCE", "DAMAGE")]
    rows.append(["THỰC NHẬN", vnd(slip["net_vnd"])])
    return rows


def payslips_docx(data: dict[str, Any], venue_name: str, user_id: int | None = None) -> bytes:
    document = new_document()
    slips = [i for i in data["items"] if user_id is None or i["user_id"] == user_id]
    for n, slip in enumerate(slips):
        if n:
            document.add_page_break()
        add_line(document, venue_name, bold=True)
        add_line(document, f"PHIẾU LƯƠNG {month_title(data['month'])}".upper(), bold=True, size=15, center=True)
        for line in notices(data):
            add_line(document, line, bold=line == NOTICE_DRAFT, center=True)
        add_line(document, f"Họ tên: {slip['display_name']}")
        add_line(document, f"Chức danh: {POSITION_LABEL.get(slip['position'], slip['position'])}")
        add_line(document, f"Số ca: {slip['shifts_count']}    Giờ làm: {hours(slip['worked_minutes'])}"
                           + (f"    Nghỉ có lương: {slip['paid_leave_days']} ngày" if slip["paid_leave_days"] and slip["monthly_days"] else ""))
        rows = [["Khoản", "Số tiền (đ)"], *payslip_rows(slip)]
        add_word_table(document, rows, [12, 5], bold_rows=(-1,))
        add_line(document, "")
        add_word_signatures(document, ["Người nhận", "Chủ quán"])
    if not slips:
        add_line(document, f"Chưa có phiếu lương {month_title(data['month'])}.")
    return document_bytes(document)
