"""Xuất số liệu thuế: mở lại file bằng thư viện và so với số API trả về."""
from datetime import datetime, timezone
from io import BytesIO

import openpyxl
import pytest
from sqlalchemy import select
from sqlalchemy.orm import Session

from apps.manage_api.exports import NOTICE_UNVERIFIED
from apps.manage_api.models import AuditLog, Venue
from apps.manage_api.tax_exports import NOTICE_NOT_FILED
from apps.manage_api.tests.test_payroll_exports import DOCX, XLSX, doc_text, table
from apps.manage_api.tests.test_reports import p, relogin, v  # noqa: F401
from apps.manage_api.tests.test_tax_api import MILLION, add, group, paid, t, tax  # noqa: F401


def get(t, path, client="owner"):  # noqa: F811
    res = t[client].get(v(t, f"/tax/{path}"))
    assert res.status_code == 200, res.text
    return res


def workbook(t, year=2027):  # noqa: F811
    return openpyxl.load_workbook(BytesIO(get(t, f"{year}/export.xlsx").content))


@pytest.fixture
def books(t):  # noqa: F811
    paid(t, 700 * MILLION, "2027-02-10T05:00", items=[(t["chalk"], 30_000, "GOODS")])
    paid(t, 500 * MILLION, "2027-05-10T05:00", items=[(t["chalk"], 50_000, "GOODS")], voucher="discount_vnd", discount=10_001)
    add(t, "revenue-entries", month="2027-01", tax_group="FOOD_SERVICE", amount=9 * MILLION, note="=1+1")
    return t


def sheet_text(sheet):
    return "\n".join(str(c.value) for r in sheet.iter_rows() for c in r if c.value is not None)


def test_xlsx_sheets_agree_with_each_other_and_the_api(books):
    data, wb = tax(books), workbook(books)
    assert wb.sheetnames == ["Doanh thu", "Cách tính", "Hoá đơn"]
    revenue, invoices = table(wb["Doanh thu"], "Tháng"), table(wb["Hoá đơn"], "Mã hoá đơn")
    total, invoice_total = revenue[-1], invoices[-1]
    assert total["Tháng"].value == "Tổng cộng" and total["Tổng doanh thu"].value == data["total_vnd"]
    assert total["Tổng trong app"].value == invoice_total["Tổng"].value == data["total_vnd"] - 9 * MILLION
    assert sum(r["Tổng"].value for r in invoices[:-1]) == invoice_total["Tổng"].value
    assert all(type(r["Tổng"].value) is int and r["Tổng"].number_format == "#,##0" for r in invoices)
    assert invoices[0]["Ngày thu"].is_date and len(revenue) == 7


def test_xlsx_shows_each_step_with_rate_and_source(books):
    data, sheet = tax(books), workbook(books)["Cách tính"]
    steps = {r["Nội dung"].value: r for r in table(sheet, "Nội dung")}
    assert steps["Thuế GTGT: Dịch vụ"]["Số tiền"].value == data["estimate"]["vat"]["SERVICE"]
    assert steps["Thuế GTGT: Dịch vụ"]["Tỷ lệ"].value == "5%" and steps["Thuế GTGT: Dịch vụ"]["Căn cứ"].value
    assert steps["Còn phải nộp: GTGT"]["Số tiền"].value == data["due"]["vat_vnd"]
    assert steps["Tỷ lệ TNCN trên doanh thu: Bán hàng hoá"]["Tỷ lệ"].value == "0,5%"
    assert steps["TNCN theo doanh thu, trước giảm"]["Số tiền"].value == data["estimate"]["pit_revenue"]["before_vnd"]


def test_notices_and_response_headers(books):
    for path, mime, name in (("2027/export.xlsx", XLSX, "so-lieu-thue_2027.xlsx"), ("2027/export.docx", DOCX, "bang-ke-thue_2027.docx"),
                             ("2027/export.docx?quarter=1", DOCX, "bang-ke-thue_2027-Q1.docx")):
        res = get(books, path)
        assert res.headers["content-type"] == mime and name in res.headers["content-disposition"]
        assert res.headers["cache-control"] == "no-store"
        texts = [doc_text(res.content)] if mime == DOCX else [sheet_text(s) for s in openpyxl.load_workbook(BytesIO(res.content))]
        assert all(NOTICE_UNVERIFIED in x and NOTICE_NOT_FILED in x for x in texts)


def test_docx_quarter_covers_only_its_months_but_tax_is_cumulative(books):
    first, second = (doc_text(get(books, f"2027/export.docx?quarter={q}").content) for q in (1, 2))
    assert "01/2027" in first and "03/2027" in first and "04/2027" not in first
    assert "04/2027" in second and "03/2027" not in second
    assert "709.030.000" in first and "Tới hết quý 1/2027 chưa vượt mốc" in first  # 700 triệu + 30.000 + 9 triệu nhập tay
    data = tax(books)
    vnd = lambda n: f"{n:,}".replace(",", ".")
    assert vnd(data["estimate"]["vat_vnd"]) in second and "chưa kết thúc" not in first


def test_docx_marks_a_quarter_in_progress_and_rejects_a_future_one(books):
    assert "chưa kết thúc" in doc_text(get(books, "2027/export.docx?quarter=2").content)
    assert books["owner"].get(v(books, "/tax/2027/export.docx?quarter=3")).status_code == 400
    assert books["owner"].get(v(books, "/tax/2027/export.docx?quarter=5")).status_code == 422


def test_docx_has_the_taxpayer_and_payments(books):
    body = {"taxpayer_name": "=Nguyễn Văn A", "tax_code": "0123456789", "business_address": "12 Phố Huế, Hà Nội",
            "pit_method": "REVENUE", "reduction_confirmed": False}
    books["owner"].put(v(books, "/tax/profile"), json=body)
    add(books, "payments", year=2027, quarter=2, tax="VAT", amount=90 * MILLION, paid_on="2027-06-20", note="")
    text = doc_text(get(books, "2027/export.docx").content)
    assert "=Nguyễn Văn A" in text and "0123456789" in text and "12 Phố Huế" in text
    assert "90.000.000" in text and "Nộp thừa" in text and "(Ký, ghi rõ họ tên)" in text


def test_text_starting_with_equals_stays_text(books):
    with Session(books["app"].state.engine) as db:
        db.get(Venue, books["a"]).name = "=HYPERLINK(1)"
        db.commit()
    wb = workbook(books)
    cells = [c for s in wb for r in s.iter_rows() for c in r]
    assert not [c for c in cells if c.data_type == "f"]
    assert wb["Doanh thu"]["A1"].value == "=HYPERLINK(1)"


def test_unclassified_and_2026_still_export_revenue(t):  # noqa: F811
    paid(t, 5 * MILLION, items=[(t["water"], 40_000, None)])
    paid(t, 3 * MILLION, "2026-11-10T05:00")
    wb = workbook(t)
    assert table(wb["Doanh thu"], "Tháng")[-1]["Chưa phân nhóm"].value == 40_000
    for text in (sheet_text(wb["Cách tính"]), doc_text(get(t, "2027/export.docx").content)):
        assert "Chưa tính được" in text and "Nước" in text
    old = workbook(t, 2026)
    assert table(old["Doanh thu"], "Tháng")[-1]["Tổng doanh thu"].value == 3 * MILLION
    assert "Chưa tính được" in sheet_text(old["Cách tính"]) and "Chưa tính được" in doc_text(get(t, "2026/export.docx").content)


def test_empty_year_exports(t):  # noqa: F811
    assert table(workbook(t)["Hoá đơn"], "Mã hoá đơn")[-1]["Tổng"].value == 0
    assert doc_text(get(t, "2027/export.docx").content)


def test_access_and_audit(books):
    assert books["owner_b"].get(v(books, "/tax/2027/export.xlsx")).status_code == 404
    assert books["staff"].get(v(books, "/tax/2027/export.docx")).status_code == 403
    assert books["owner"].get(v(books, "/tax/2025/export.xlsx")).status_code == 400
    get(books, "2027/export.xlsx")
    get(books, "2027/export.docx?quarter=1")
    with Session(books["app"].state.engine) as db:
        logs = db.scalars(select(AuditLog).where(AuditLog.action == "tax_exported").order_by(AuditLog.id)).all()
    assert [(a.detail["period"], a.detail["format"]) for a in logs] == [("2027", "xlsx"), ("2027-Q1", "docx")]


def test_docx_of_an_early_quarter_does_not_claim_overpayment_after_crossing(t):  # noqa: F811
    paid(t, 600 * MILLION, "2027-02-10T05:00")
    paid(t, 600 * MILLION, "2027-06-10T05:00")
    add(t, "payments", year=2027, quarter=1, tax="VAT", amount=30 * MILLION, paid_on="2027-06-20", note="")
    first, second = (doc_text(get(t, f"2027/export.docx?quarter={q}").content) for q in (1, 2))
    assert "Nộp thừa" not in first and "30.000.000" in first
    assert "Quán đã vượt mốc ngày 10/06/2027" in first and "Còn phải nộp" not in first
    assert "Quán đã vượt mốc ngày" not in second and "30.000.000" in second


def test_reduction_is_listed_only_when_applied(t):  # noqa: F811
    body = {"taxpayer_name": "", "tax_code": "", "business_address": "", "pit_method": "REVENUE", "reduction_confirmed": True}
    assert t["owner"].put(v(t, "/tax/profile"), json=body).status_code == 200
    paid(t, 2_000 * MILLION)
    assert "Mức giảm TNCN" in sheet_text(workbook(t)["Cách tính"])
    paid(t, 8_001 * MILLION)
    assert "Mức giảm TNCN" not in sheet_text(workbook(t)["Cách tính"])
