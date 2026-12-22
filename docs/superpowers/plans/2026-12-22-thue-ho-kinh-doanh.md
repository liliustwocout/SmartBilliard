# Thuế hộ kinh doanh — kế hoạch triển khai (đợt 2)

> **Cho người thực hiện:** dùng superpowers:subagent-driven-development hoặc superpowers:executing-plans, làm lần lượt từng task. Các bước dùng ô đánh dấu (`- [ ]`).

**Goal:** Chủ quán thấy doanh thu so với mốc 1 tỷ, số thuế ước tính, hạn nộp và xuất được số liệu ra Excel/Word.

**Architecture:** Mỗi món có nhóm thuế, chụp lại lúc gọi món. `tax.py` là hàm thuần: chia doanh thu theo nhóm, tính GTGT/TNCN, dự báo, lịch hạn. `tax_api.py` gom doanh thu từ phiên đã thu tiền cộng khoản nhập tay. File xuất dùng chung hàm của đợt lương.

**Tech Stack:** như đợt 1.

**Spec:** `docs/superpowers/specs/2026-12-22-luong-va-thue-design.md`. **Làm sau** `docs/superpowers/plans/2026-12-22-luong-nhan-vien.md`; dùng `legal_rules.py`, `payroll.round_vnd`, `exports.add_table_sheet`, `exports.file_response`, `payroll_runs` của đợt đó.

## Global Constraints

- Giữ mọi ràng buộc của kế hoạch đợt 1: không commit khi chưa được bảo, không `float`, tiền là `int`, tỷ lệ là phần vạn, UI 375 px trước, ghi `PROGRESS.md` cuối mỗi task.
- Nhánh `feat/thue-ho-kinh-doanh`, tách sau khi đợt 1 đã vào `main` (hoặc từ nhánh đợt 1 nếu chưa gộp).
- Chỉ hộ kinh doanh. Tính thuế từ kỳ 2027; năm 2026 chỉ hiện tổng doanh thu; trước 2026 trả 400.
- Nhóm thuế: `SERVICE`, `FOOD_SERVICE`, `GOODS`. Tiền giờ luôn là `SERVICE`.
- Doanh thu: phiên `PAID`, theo ngày `ended_at` giờ quán, sau voucher, trước khi trừ cọc; tổng phải bằng `reports/revenue`.
- Chỉ `owner` dùng `tax/*`. Tính năng `tax`, gói tối thiểu `STANDARD`. Admin nền tảng không xem được; `audit_log` không chứa số tiền.
- Luôn hiện `Ước tính, mức luật chưa đối chiếu văn bản gốc` khi còn mức `verified=False`, và `App không nộp tờ khai thay bạn.`

## Review Focus

- Đổi nhóm thuế của món: doanh thu đã chụp nhóm cũ không đổi (Task 3).
- Quán vượt 1 tỷ giữa năm: số còn phải nộp gồm cả GTGT các quý trước, trừ số đã nộp (Task 2).
- Còn món chưa phân nhóm: không hiện số thuế sai, chỉ hiện danh sách cần phân nhóm (Task 3).
- Phiên kết thúc 00:30 ngày 01/01 giờ VN thuộc năm mới dù UTC vẫn là năm cũ (Task 3).
- Quán mới dùng app giữa năm: nhập doanh thu các tháng trước thì mốc 1 tỷ mới đúng; trang phải nhắc việc này (Task 5).

## File Structure

| File | Việc |
|---|---|
| `apps/manage_api/legal_rules.py` | Thêm mức thuế quán |
| `apps/manage_api/tax.py` (mới) | Hàm thuần |
| `apps/manage_api/tax_api.py` (mới) | API, gom doanh thu |
| `apps/manage_api/tax_exports.py` (mới) | Excel/Word |
| `apps/manage_api/models.py`, `schema_upgrade.py`, `shop_api.py` | Nhóm thuế cho món, 4 bảng mới |
| `apps/manage_web/src/tax.ts`, `pages/shop/TaxPage.tsx` (mới) | Giao diện |

---

### Task 1: Mức luật và chia doanh thu theo nhóm

**Files:** Modify `legal_rules.py`; Create `tax.py`; Test `tests/test_tax_calc.py`, `tests/test_legal_rules.py` (đều trong `apps/manage_api/`)

**Interfaces — Produces:**
- `TAX_RULE_KEYS` và các khoá:

| Khoá | Giá trị | Hiệu lực |
|---|---|---|
| `tax_threshold` | `1000000000` | từ 2026-01-01 |
| `vat_bp` | `{"SERVICE":500,"FOOD_SERVICE":300,"GOODS":100}` | từ 2027-01-01 |
| `pit_revenue_bp` | `{"SERVICE":200,"FOOD_SERVICE":150,"GOODS":50}` | từ 2027-01-01 |
| `pit_method_choice_max` | `10000000000` | từ 2027-01-01 |
| `pit_income_bp` | `[[3000000000,1500],[50000000000,1700],[null,2000]]` | từ 2027-01-01 |
| `pit_reduction` | `{"bp":3000,"max_revenue":10000000000}` | 2026-01-01 → 2027-12-31 |
| `einvoice_register_days` | `30` | từ 2026-01-01 |

- `TAX_GROUPS = ("SERVICE", "FOOD_SERVICE", "GOODS")`, `UNCLASSIFIED = "UNCLASSIFIED"`.
- `split_session(table_amount: int, items: Sequence[tuple[str | None, int]], voucher_kind: str | None, discount: int) -> dict[str, int]`: chỉ trả nhóm có tiền; tổng luôn bằng `table_amount + Σitems − discount`.

`free_minutes` trừ hết vào `SERVICE`. `discount_vnd` chia theo tỷ trọng, làm tròn xuống, phần lẻ dồn vào nhóm lớn nhất (bằng nhau thì theo thứ tự `SERVICE, FOOD_SERVICE, GOODS, UNCLASSIFIED`).

- [ ] **Step 1: Viết test trượt**

```python
def test_split_session():
    items = [("FOOD_SERVICE", 40_000), (None, 10_000)]
    assert split_session(100_000, items, None, 0) == {"SERVICE": 100_000, "FOOD_SERVICE": 40_000, "UNCLASSIFIED": 10_000}
    assert split_session(100_000, items, "free_minutes", 30_000)["SERVICE"] == 70_000
    assert split_session(100_000, [("GOODS", 50_000)], "discount_vnd", 30_000) == {"SERVICE": 80_000, "GOODS": 40_000}

@pytest.mark.parametrize("discount", [0, 1, 7, 33_333, 149_999, 150_000])
def test_split_always_sums_to_total(discount):
    parts = split_session(100_000, [("GOODS", 30_001), ("FOOD_SERVICE", 19_999)], "discount_vnd", discount)
    assert sum(parts.values()) == 150_000 - discount and all(v >= 0 for v in parts.values())
```

- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_tax_calc.py apps/manage_api/tests/test_legal_rules.py`
- [ ] **Step 3: Viết code. Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 2: Tính thuế, dự báo và lịch hạn

**Files:** Modify `tax.py`; Test `tests/test_tax_calc.py`

**Interfaces — Produces:**
- `estimate_year(revenue: Mapping[str, int], costs_vnd: int, payroll_cost_vnd: int, reduction_confirmed: bool, rules) -> dict` với `total_vnd, over_threshold, vat {nhóm: tiền}, vat_vnd, pit_revenue {before_vnd, after_vnd, available}, pit_income {before_vnd, after_vnd, profit_vnd, rate_bp}`. Có `UNCLASSIFIED` khác 0 thì `ValueError`.
- `amount_due(estimate: dict, method: Literal["REVENUE","INCOME"], paid_vat: int, paid_pit: int) -> dict` với `vat_vnd`, `pit_vnd` (âm nghĩa là nộp thừa, giữ nguyên dấu).
- `forecast(ytd: Mapping[str, int], last_60_days_vnd: int, today: date, threshold: int) -> dict` với `daily_vnd`, `cross_date: date | None` (null nếu quá 31/12 hoặc đã vượt), `projected: dict[str, int]` cả năm, chia theo tỷ trọng `ytd`.
- `deadlines(year: int, over_threshold: bool, crossed_on: date | None, rules) -> list[dict]` với `code, label, due (ISO), weekend: bool`.

Quy tắc: đến đúng ngưỡng thì mọi số thuế bằng 0. GTGT trên toàn bộ doanh thu. TNCN doanh thu trên phần vượt, chia theo tỷ trọng, làm tròn từng nhóm. `available=False` khi tổng quá 10 tỷ. Lãi không âm; thuế suất thu nhập theo bậc của tổng doanh thu. Giảm 30% làm tròn sau khi cộng.

- [ ] **Step 1: Viết test trượt**

```python
REV = {"SERVICE": 1_100_000_000, "FOOD_SERVICE": 400_000_000}

def test_spec_example():
    e = estimate_year(REV, 0, 0, True, R)
    assert e["vat_vnd"] == 67_000_000
    assert e["pit_revenue"] == {"before_vnd": 9_333_333, "after_vnd": 6_533_333, "available": True}
    assert estimate_year(REV, 0, 0, False, R)["pit_revenue"]["after_vnd"] == 9_333_333

def test_threshold_edge():
    at, over = (estimate_year({"SERVICE": v}, 0, 0, False, R) for v in (1_000_000_000, 1_000_000_001))
    assert (at["over_threshold"], at["vat_vnd"]) == (False, 0)
    assert (over["over_threshold"], over["vat_vnd"], over["pit_revenue"]["before_vnd"]) == (True, 50_000_000, 0)

def test_income_method():
    i = estimate_year(REV, 900_000_000, 300_000_000, True, R)["pit_income"]
    assert (i["profit_vnd"], i["rate_bp"], i["after_vnd"]) == (300_000_000, 1500, 31_500_000)
    assert estimate_year(REV, 2_000_000_000, 0, True, R)["pit_income"]["after_vnd"] == 0

def test_choice_and_reduction_stop_above_10_billion():
    e = estimate_year({"SERVICE": 10_000_000_001}, 0, 0, True, R)
    assert e["pit_revenue"]["available"] is False and e["pit_income"]["before_vnd"] == e["pit_income"]["after_vnd"]

def test_due_after_crossing_mid_year_includes_earlier_quarters():
    e = estimate_year({"SERVICE": 1_200_000_000}, 0, 0, False, R)
    assert amount_due(e, "REVENUE", 0, 0) == {"vat_vnd": 60_000_000, "pit_vnd": 4_000_000}
    assert amount_due(e, "REVENUE", 45_000_000, 5_000_000) == {"vat_vnd": 15_000_000, "pit_vnd": -1_000_000}

def test_forecast_and_deadlines():
    f = forecast({"SERVICE": 700_000_000}, 180_000_000, date(2027, 6, 30), 1_000_000_000)
    assert (f["daily_vnd"], f["cross_date"]) == (3_000_000, date(2027, 10, 9))
    assert forecast({"SERVICE": 100_000_000}, 0, date(2027, 6, 30), 1_000_000_000)["cross_date"] is None
    assert [d["due"] for d in deadlines(2027, False, None, R)] == ["2028-01-31"]
    over = deadlines(2027, True, date(2027, 10, 9), R)
    assert [(d["due"], d["weekend"]) for d in over if d["code"].startswith("quarter")] == [
        ("2027-04-30", False), ("2027-07-31", True), ("2027-10-31", True), ("2028-01-31", False)]
    assert next(d["due"] for d in over if d["code"] == "einvoice") == "2028-01-30"
```

(Vượt mốc ngày 09/10 thuộc quý 4, kỳ kết thúc 31/12, cộng 30 ngày là 30/01/2028.)

- [ ] **Step 2: Chạy, phải trượt. Step 3: Viết code. Step 4: Chạy lại, phải đạt.** Cùng lệnh Task 1. Ghi `PROGRESS.md`.

---

### Task 3: Nhóm thuế cho món và API thuế

**Files:** Modify `models.py`, `schema_upgrade.py`, `shop_api.py`, `plans.py`, `main.py`, `hints_api.py`; Create `tax_api.py`; Test `tests/test_tax_api.py`, `tests/test_plans.py`, `tests/test_schema_check.py`, `tests/test_hints.py`

**Dữ liệu:**
- `Product.tax_group`, `SessionItem.tax_group_snapshot`: `String(16)`, null được; khai báo trong `ADDED_COLUMNS` với `VARCHAR(16)`. Thêm món vào phiên thì chụp nhóm. Dòng cũ (null) lấy nhóm hiện tại của món.
- `VenueTaxProfile` (`venue_tax_profiles`): `venue_id` PK, `taxpayer_name`, `tax_code` (10–14 chữ số, dấu gạch), `business_address`, `pit_method` `REVENUE|INCOME`, `reduction_confirmed`, `updated_at`.
- `TaxRevenueEntry`: `id, venue_id, month, tax_group, amount ≥ 0, note, created_by, created_at`.
- `TaxCostEntry`: `id, venue_id, month, category` (`RENT|UTILITIES|PURCHASE|REPAIR|OTHER`), `amount, has_invoice, note, created_by, created_at`.
- `TaxPayment`: `id, venue_id, year, quarter 1–4, tax` (`VAT|PIT`), `amount, paid_on, note, created_by, created_at`.

**Interfaces — Produces:**
- `build_tax_api(get_db, require_venue_roles, now_fn, timezone_name) -> APIRouter`, prefix `/api/venues/{venue_id}`.
- `load_tax_year(db, venue_id: int, year: int, now: datetime, zone: ZoneInfo) -> dict`: `year, computed (False với 2026), rules_verified, profile, months [{month, groups, app_vnd, manual_vnd}], total_vnd, threshold_vnd, progress_bp, unclassified {amount_vnd, products [{id, name, amount_vnd}]}, costs {invoiced_vnd, uninvoiced_vnd, payroll_vnd}, estimate|null, projected_estimate|null, forecast, due|null, deadlines, entries, cost_entries, payments`.
- `year_revenue_total(db, venue_id, year, zone) -> int`: một truy vấn `SUM`, cho gợi ý của Billy.

| API (O) | Ghi chú |
|---|---|
| `GET /tax/{year}` | 2026 đến năm hiện tại |
| `GET/PUT /tax/profile` | khai báo trước `/tax/{year}` |
| `POST /tax/revenue-entries`, `/tax/cost-entries`, `/tax/payments`; `DELETE .../{id}` | sửa = xoá rồi thêm; audit không ghi số tiền |
| `POST/PATCH /products` | thêm `tax_group`; `PATCH` gửi `null` để bỏ |

- `payroll_vnd` = tổng `gross_vnd + insurance_employer_vnd` của các kỳ lương đã chốt trong năm.
- `estimate` null khi còn tiền chưa phân nhóm hoặc năm chưa tính; khi dưới mốc, `projected_estimate` tính trên `forecast.projected`.
- `plans.py`: `"tax": "STANDARD"`, nhãn `Thuế hộ kinh doanh`, quy tắc `(r"^tax(/|$)", "tax")`.
- `hints_api.py`: chủ quán có tính năng `tax` nhận gợi ý khi doanh thu năm đạt 70%, 90%, 100% mốc (mức `info`, `remind`, `warn`), `id = f"tax-threshold-{year}-{mức}"`, liên kết `#/tax`. Chỉ `SELECT`.

- [ ] **Step 1: Viết test trượt**
  - `test_plans.py`: `("tax/2027", "tax")`, `("tax/profile", "tax")`; tập tính năng STANDARD thêm `tax`.
  - `test_total_equals_revenue_report`: vài phiên có món, voucher hai loại, một phiên `VOID`; `total_vnd` bằng `totals.revenue` của `reports/revenue` cùng năm.
  - `test_changing_group_keeps_history`: bán khi `GOODS`, đổi `FOOD_SERVICE`, tiền cũ vẫn ở `GOODS`; dòng `tax_group_snapshot` null đi theo nhóm hiện tại.
  - `test_unclassified_blocks_estimate`: `estimate is None`, `unclassified.products` có đúng món; phân nhóm xong thì có số.
  - `test_year_boundary_uses_venue_time`: phiên kết thúc `2026-12-31T17:30Z` thuộc 2027.
  - `test_manual_revenue_counts_to_threshold`, `test_payroll_cost_only_from_finalized_runs`.
  - `test_2026_shows_total_only`, `test_access` (quán khác 404, nhân viên 403, BASIC 403), `test_audit_has_no_amounts`.
  - `test_schema_check.py`: CSDL cũ thiếu hai cột được nâng cấp, dữ liệu món giữ nguyên.
  - `test_hints.py`: 69,99% không có gợi ý; 70%, 90%, 100% đúng mức; không có gói `tax` thì không có.
- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest -n auto apps/manage_api/tests/test_tax_api.py apps/manage_api/tests/test_plans.py apps/manage_api/tests/test_schema_check.py apps/manage_api/tests/test_hints.py`
- [ ] **Step 3: Viết code. Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 4: Xuất số liệu thuế

**Files:** Create `tax_exports.py`; Modify `tax_api.py`; Test `tests/test_tax_exports.py`

**Interfaces — Produces:** `tax_xlsx(data: dict, invoices: list[dict], venue_name: str) -> bytes`; `tax_docx(data: dict, venue_name: str, quarter: int | None) -> bytes`.

- `GET /tax/{year}/export.xlsx` → `so-lieu-thue_2027.xlsx`, ba trang: Doanh thu theo tháng (cột theo nhóm, tách app và nhập tay), Cách tính (từng bước, có tỷ lệ và văn bản), Hoá đơn (mã, ngày, tiền từng nhóm, tổng).
- `GET /tax/{year}/export.docx?quarter=1..4` → `bang-ke-thue_2027-Q1.docx`; bỏ `quarter` là cả năm. Có thông tin người nộp thuế, doanh thu theo nhóm, số ước tính luỹ kế, đã nộp, còn lại, chỗ ký.
- Năm 2026 hoặc còn món chưa phân nhóm: vẫn xuất doanh thu, phần thuế ghi `Chưa tính được` kèm lý do.

- [ ] **Step 1: Viết test trượt:** tổng trang Hoá đơn = tổng trang Doanh thu phần app = `total_vnd` trừ nhập tay; ô tiền là `int`; quý 1 chỉ có tháng 1–3; tên món/ghi chú bắt đầu bằng `=` là chuỗi; hai câu cảnh báo có trong cả hai file; quán khác 404; quý 5 trả 422.
- [ ] **Step 2: Chạy, phải trượt; viết code; chạy lại phải đạt.** `.venv/Scripts/python -m pytest -n auto apps/manage_api/tests/test_tax_exports.py`. Ghi `PROGRESS.md`.

---

### Task 5: Trang Thuế và nhóm thuế trong menu

**Files:** Create `apps/manage_web/src/tax.ts`, `pages/shop/TaxPage.tsx`; Modify `App.tsx`, `pages/AppShell.tsx` (route `tax`, `/tax`, mục "Thuế" nhóm "Thiết lập quán", chỉ `owner`), `plans.ts` (tính năng `tax`), `api.ts` (`ProductRow.tax_group`), `pages/shop/MenuPage.tsx`, `pages/admin/AdminAuditPage.tsx`; Test `src/tax.test.tsx`

**Interfaces — Produces (`tax.ts`):** `TaxGroup`, `TaxYear` khớp JSON Task 3; `TAX_GROUP_LABEL`: `SERVICE` "Dịch vụ", `FOOD_SERVICE` "Ăn uống tại quán", `GOODS` "Bán hàng hoá".

- Trang theo khung trong spec: thanh tiến độ, ngày dự kiến chạm mốc, ước tính, hạn gần nhất, việc cần làm, hai nút xuất. So sánh hai cách tính TNCN cạnh nhau, đánh dấu cách đang chọn; không tự khuyên chọn cách nào.
- Doanh thu ngoài app, chi phí, đã nộp và hồ sơ thuế nằm trong các mục thu gọn, bấm mới mở.
- Nếu tháng đầu có doanh thu trong app sau tháng 1 và chưa có khoản nhập tay: `Quán dùng app từ tháng N. Nhập doanh thu các tháng trước để mốc 1 tỷ tính đúng.`
- Menu: chọn "Nhóm thuế" khi thêm/sửa món (`Chưa phân nhóm` là lựa chọn trống), nhãn `Chưa phân nhóm thuế` trên danh sách. Quán không có tính năng `tax` không thấy phần này.
- Gợi ý dưới ô chọn: `Đồ uống, món ăn phục vụ tại quán: Ăn uống tại quán. Phấn, găng tay bán lẻ: Bán hàng hoá.`

- [ ] **Step 1: Viết test trượt:** dưới mốc hiện tiến độ và ngày dự kiến; trên mốc hiện số còn phải nộp; còn món chưa phân nhóm thì không hiện số thuế và có link `#/menu`; năm 2026 chỉ hiện tổng; nộp thừa hiện "Nộp thừa"; hai câu cảnh báo luôn có; menu gửi `tax_group`; nhân viên vào `#/tax` không gọi API thuế; gói Cơ bản thấy thẻ nâng cấp.
- [ ] **Step 2: Chạy, phải trượt.** `npm --prefix apps/manage_web test -- src/tax.test.tsx`
- [ ] **Step 3: Viết giao diện. Step 4: Chạy lại, phải đạt**, cùng `src/plans.test.tsx`, `src/shop.test.tsx`, `src/mobile.test.tsx` và `npm --prefix apps/manage_web run build`. Ghi `PROGRESS.md`.

---

### Task 6: Tài liệu và kiểm chứng toàn bộ

**Files:** Modify `docs/architecture/MANAGE_API_SPEC.md`, `README.md`, `scripts/manage_smoke.py`, ADR 0006

- [ ] **Step 1: Thêm bước smoke:** đặt nhóm cho món trong smoke, `GET /tax/{năm hiện tại}` có `total_vnd` bằng tiền phiên vừa thu, tải `.xlsx` bắt đầu bằng `PK`.
- [ ] **Step 2: Chạy song song** các bộ kiểm tra rồi build và hai smoke, đúng như Task 10 Step 2 của đợt 1.
- [ ] **Step 3: Kiểm tra trên bản sao CSDL:** `manage_schema_check.py` báo hai cột nằm trong `upgradable_columns`; khởi động xong món cũ còn đủ; tổng doanh thu trang Thuế khớp trang Báo cáo.
- [ ] **Step 4: Xem ở 375 px rồi desktop**, mở hai file xuất. Ghi rõ phần chưa kiểm vào `PROGRESS.md`, rồi hỏi người dùng về commit.

---

### Task 7: Điền sẵn mẫu chính thức (chỉ làm khi đã có file mẫu)

**Điều kiện bắt đầu:** người dùng đưa file `.docx` của mẫu 01/TKN-CNKD hoặc 01/CNKD tải từ cổng của Bộ Tài chính, Cục Thuế hoặc Công báo, kèm số thông tư đang hiệu lực. Chưa có thì đợt 2 kết thúc ở Task 6 và chủ quán dùng bảng kê.

**Files:** Create `apps/manage_api/form_templates/<mẫu>_<ngày hiệu lực>.docx`, `apps/manage_api/tax_forms.py`; Modify `tax_api.py`, `TaxPage.tsx`; Test `tests/test_tax_forms.py`

**Interfaces — Produces:** `available_forms(day: date) -> list[dict]` với `code, label, source, effective_from`; `fill_form(code: str, day: date, data: dict) -> bytes`. API: `GET /tax/{year}/forms`, `GET /tax/{year}/forms/{code}.docx`.

- [ ] **Step 1:** Đọc mẫu thật, lập bảng "chỉ tiêu trên mẫu → trường trong `load_tax_year`" và đưa người dùng duyệt. Chỉ tiêu nào app không có số thì để trống.
- [ ] **Step 2: Viết test trượt:** mọi chỉ tiêu trong bảng có đúng giá trị; phần chữ còn lại của mẫu không đổi; mẫu chưa hiệu lực hoặc đã hết hiệu lực không xuất hiện trong danh sách.
- [ ] **Step 3: Viết code, chạy lại phải đạt.** Nút trên trang Thuế chỉ hiện khi danh sách khác rỗng.

## Trước khi phát hành cho quán dùng thật

Kế toán hoặc cơ quan thuế xác nhận bảng ở Task 1 và các điểm 1, 2, 4, 5, 6, 7, 9 trong spec. Nếu nghị định hướng dẫn cách tính 2027 được ban hành trước đó, đối chiếu lại Task 2 trước khi làm.
