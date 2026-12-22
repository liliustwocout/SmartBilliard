"""Xuất bảng lương ra Excel và Word: mở lại file bằng thư viện và so với số API trả về."""
from io import BytesIO

import docx
import openpyxl
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.exports import NOTICE_DRAFT, NOTICE_UNVERIFIED
from apps.manage_api.models import AuditLog, Venue
from apps.manage_api.tests.test_payroll_api import add_shift, finalize, month, patch_entry, pay  # noqa: F401
from apps.manage_api.tests.test_staff_ops import create_and_login_staff, env, u  # noqa: F401

XLSX = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
DOCX = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


@pytest.fixture
def books(pay):  # noqa: F811
    add_shift(pay, pay["hourly"], "2027-01-04T20:00", "2027-01-05T02:00")
    add_shift(pay, pay["monthly"], "2027-01-04T08:00", "2027-01-04T16:00")
    return pay


def get(env, path, client="owner"):  # noqa: F811
    res = env[client].get(u(env, path))
    assert res.status_code == 200, res.text
    return res


def workbook(env, name="2027-01"):  # noqa: F811
    return openpyxl.load_workbook(BytesIO(get(env, f"/payroll/{name}/export.xlsx").content))


def table(sheet, header="STT"):
    """Các dòng dưới tiêu đề, dạng dict theo tên cột."""
    rows = list(sheet.iter_rows())
    top = next(i for i, r in enumerate(rows) if r[0].value == header)
    names = [c.value for c in rows[top]]
    return [dict(zip(names, r)) for r in rows[top + 1:] if any(c.value is not None for c in r)]


def doc_text(content: bytes) -> str:
    document = docx.Document(BytesIO(content))
    cells = [c.text for t in document.tables for r in t.rows for c in r.cells]
    return "\n".join([p.text for p in document.paragraphs] + cells)


def page_breaks(content: bytes) -> int:
    return docx.Document(BytesIO(content)).element.xml.count('w:type="page"')


def test_xlsx_numbers_match_api(books):
    data = month(books)
    wb = workbook(books)
    assert wb.sheetnames == ["Bảng lương", "Chi tiết công", "Trích nộp"]
    rows = table(wb["Bảng lương"])
    for item, r in zip(data["items"], rows):
        assert type(r["Thực nhận"].value) is int and r["Thực nhận"].value == item["net_vnd"]
        assert r["Thực nhận"].number_format == "#,##0"
    total = next(r for r in rows if r["Họ tên"].value == "Tổng cộng")
    assert (total["Thực nhận"].value, total["Tổng thu nhập"].value) == (data["totals"]["net_vnd"], data["totals"]["gross_vnd"])
    detail = table(wb["Chi tiết công"], "Họ tên")
    assert [(r["Phút làm"].value, r["Phút đêm"].value) for r in detail] == [(360, 240), (480, 0)]
    assert detail[0]["Ngày công"].is_date


def test_insurance_sheet_splits_each_fund(books):
    body = {"contract": "ge3m", "insured": True, "insurance_salary": 5_700_000}
    assert books["owner"].put(u(books, f"/payroll/staff/{books['monthly']['id']}"), json=body).status_code == 200
    rows = table(workbook(books)["Trích nộp"], "Họ tên")
    minh = next(r for r in rows if r["Họ tên"].value == "Minh Lương Tháng")
    assert (minh["Lương đóng BH"].value, minh["Hưu trí (NV)"].value, minh["Hưu trí (quán)"].value) == (5_700_000, 456_000, 798_000)
    assert (minh["Tổng NV đóng"].value, minh["Tổng quán đóng"].value) == (598_500, 1_225_500)


def test_names_are_text_not_formulas(books):
    evil, _ = create_and_login_staff(books, "evil-1", '=HYPERLINK("x")', wage_type="hourly", wage_rate=30_000)
    anh, _ = create_and_login_staff(books, "anh-1", "Nguyễn Thị Ánh", wage_type="hourly", wage_rate=30_000)
    for staff in (evil, anh):
        add_shift(books, staff, "2027-01-04T08:00", "2027-01-04T16:00")
    wb = workbook(books)
    cells = {r["Họ tên"].value: r["Họ tên"] for r in table(wb["Bảng lương"])}
    assert cells['=HYPERLINK("x")'].data_type == "s" and "Nguyễn Thị Ánh" in cells
    assert all(c.data_type != "f" for sheet in wb for r in sheet.iter_rows() for c in r)


def test_control_characters_in_names_do_not_break_files(books):
    renamed = books["owner"].patch(u(books, f"/staff/{books['hourly']['id']}"), json={"display_name": "Lan\u0007 A\u000b"})
    assert renamed.status_code == 200
    assert table(workbook(books)["Bảng lương"])[1]["Họ tên"].value == "Lan A"
    assert "Lan A" in doc_text(get(books, "/payroll/2027-01/export.docx").content)


def test_draft_notice_disappears_after_finalize(books):
    paths = ("/payroll/2027-01/export.docx", "/payroll/2027-01/payslips.docx")
    sheet_text = lambda: str([c.value for r in workbook(books)["Bảng lương"].iter_rows() for c in r])
    texts = lambda: [doc_text(get(books, p).content) for p in paths] + [sheet_text()]
    assert all(NOTICE_DRAFT in t and NOTICE_UNVERIFIED in t for t in texts())
    assert finalize(books).status_code == 200
    assert all(NOTICE_DRAFT not in t and NOTICE_UNVERIFIED in t for t in texts())


def test_signing_sheet_is_landscape_with_signature_column(books):
    content = get(books, "/payroll/2027-01/export.docx").content
    section = docx.Document(BytesIO(content)).sections[0]
    assert section.page_width > section.page_height
    text = doc_text(content)
    assert "Ký nhận" in text and "Quán A" in text and "216.000" in text  # 6 giờ × 30.000 + 4 giờ đêm × 9.000


def test_payslips_one_page_each(books):
    everyone = get(books, "/payroll/2027-01/payslips.docx").content
    assert page_breaks(everyone) == len(month(books)["items"]) - 1
    one = get(books, f"/payroll/2027-01/payslips.docx?user_id={books['hourly']['id']}").content
    assert page_breaks(one) == 0
    assert "Lan Theo Giờ" in doc_text(one) and "Minh Lương Tháng" not in doc_text(one)
    assert books["owner"].get(u(books, "/payroll/2027-01/payslips.docx?user_id=99999")).status_code == 404


def test_staff_cannot_download_draft_or_others(books):
    mine = u(books, "/my/payslips/2027-01.docx")
    assert books["hourly_client"].get(mine).status_code == 404
    assert books["hourly_client"].get(u(books, "/payroll/2027-01/payslips.docx")).status_code == 403
    assert books["hourly_client"].get(u(books, "/payroll/2027-01/export.xlsx")).status_code == 403
    finalize(books)
    text = doc_text(books["hourly_client"].get(mine).content)
    assert "Lan Theo Giờ" in text and "Minh" not in text


def test_headers_and_audit(books):
    for path, mime, name in [("export.xlsx", XLSX, "bang-luong"), ("export.docx", DOCX, "bang-luong"), ("payslips.docx", DOCX, "phieu-luong")]:
        res = get(books, f"/payroll/2027-01/{path}")
        assert res.headers["content-type"] == mime and res.headers["cache-control"] == "no-store"
        assert res.headers["content-disposition"] == f'attachment; filename="{name}_2027-01.{path[-4:]}"'
    with Session(books["app"].state.engine) as db:
        logs = db.scalars(select(AuditLog).where(AuditLog.action == "payroll_exported")).all()
    assert [l.detail for l in logs] == [
        {"month": "2027-01", "format": f} for f in ("xlsx", "docx", "payslips")]


def test_empty_month_still_exports(books):
    for path in ("export.xlsx", "export.docx", "payslips.docx"):
        get(books, f"/payroll/2026-08/{path}")


def test_excel_sheets_print_on_a4_landscape_fit_to_width(books):
    for sheet in workbook(books):
        assert (sheet.page_setup.orientation, int(sheet.page_setup.paperSize)) == ("landscape", 9), sheet.title
        assert sheet.sheet_properties.pageSetUpPr.fitToPage and sheet.page_setup.fitToWidth == 1 and sheet.page_setup.fitToHeight == 0
        assert sheet.print_title_rows, sheet.title


def test_venue_name_is_text_and_every_sheet_says_draft(books):
    with Session(books["app"].state.engine) as db:
        db.get(Venue, books["a"]).name = "=1+1"
        db.commit()
    wb = workbook(books)
    assert (wb["Bảng lương"]["A1"].value, wb["Bảng lương"]["A1"].data_type) == ("=1+1", "s")
    for sheet in wb:
        assert NOTICE_DRAFT in [r[0].value for r in sheet.iter_rows(max_row=5)], sheet.title


def test_files_show_monthly_days(books):
    assert "Lương chính (1/26 ngày công)" in doc_text(get(books, "/payroll/2027-01/payslips.docx").content)


def test_payslip_prints_paid_leave_only_when_it_was_paid(books):
    for who in ("hourly", "monthly"):
        assert patch_entry(books, books[who], paid_leave_days=2).status_code == 200
    slip_text = lambda who: doc_text(get(books, f"/payroll/2027-01/payslips.docx?user_id={books[who]['id']}").content)
    assert "Nghỉ có lương" not in slip_text("hourly") and "Nghỉ có lương: 2 ngày" in slip_text("monthly")
