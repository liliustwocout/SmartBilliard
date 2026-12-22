# Lương nhân viên — kế hoạch triển khai (đợt 1)

> **Cho người thực hiện:** dùng superpowers:subagent-driven-development hoặc superpowers:executing-plans, làm lần lượt từng task. Các bước dùng ô đánh dấu (`- [ ]`).

**Goal:** Chủ quán tính, chốt và xuất bảng lương tháng từ chấm công; nhân viên xem phiếu lương của mình.

**Architecture:** `legal_rules.py` giữ mức luật theo ngày hiệu lực. `payroll.py` là hàm thuần tính phiếu lương. `payroll_api.py` đọc CSDL, gọi hàm thuần, chốt kỳ bằng bản chụp JSON. `exports.py` dựng `.xlsx` và `.docx` trong bộ nhớ từ cùng một kết quả mà API trả về.

**Tech Stack:** FastAPI, SQLAlchemy, SQLite, openpyxl 3.1.5, python-docx 1.2.0, React/TypeScript, Vitest.

**Spec:** `docs/superpowers/specs/2026-12-22-luong-va-thue-design.md`. Đợt 2: `docs/superpowers/plans/2026-12-22-thue-ho-kinh-doanh.md`.

## Global Constraints

- **Không commit, push, mở PR** cho tới khi người dùng bảo. Cuối mỗi task thêm một dòng vào `.agents/PROGRESS.md` thay cho bước commit.
- Nhánh mới `feat/luong-nhan-vien` tách từ `origin/main` (`386ed52`, đã gồm nhánh `fix/nut-dong-to`; `git fetch` lại trước khi tách). Không tách từ `main` trên máy: nhánh đó đang dừng ở PR 45. Cây làm việc đang có thay đổi dở của người dùng: không stash, không sửa, không gộp chúng.
- VND là `int`. Tính trung gian bằng `fractions.Fraction`; làm tròn nửa lên một lần ở mỗi dòng tiền. Tỷ lệ là phần vạn (`bp`, 1% = 100). Không dùng `float`.
- Giờ lưu UTC không múi giờ; tính ngày, đêm, tuần theo `settings.timezone`. Tuần bắt đầu thứ Hai.
- Hàm trong `legal_rules.py`, `payroll.py` không import FastAPI hay SQLAlchemy.
- Không có loại khoản trừ nào là phạt tiền.
- Mức luật chưa đối chiếu có `verified=False`; UI và file xuất hiện nguyên văn: `Ước tính, mức luật chưa đối chiếu văn bản gốc`.
- `audit_log` không chứa số tiền lương: admin nền tảng đọc được nhật ký nhưng không được xem lương.
- Chỉ `owner` đọc/ghi `payroll/*`. `my/payslips` chỉ `staff`, chỉ phiếu của chính mình, chỉ kỳ đã chốt.
- Kỳ lương sớm nhất `2026-07` (các mức TNCN và mức tham chiếu có hiệu lực từ 01/07/2026).
- UI tiếng Việt, thiết kế ở 375 px trước, không cuộn ngang, vùng chạm ≥ 44 px.

## Review Focus

- Ca bắt đầu 31/01, kết thúc 01/02: thuộc tháng 1 theo `work_date`, không tính hai lần (Task 5).
- Tuần vắt qua hai tháng: giờ của những ngày cuối tháng trước vẫn được cộng để xét mốc 48 giờ (Task 3).
- Chủ quán duyệt tăng ca rồi sửa giờ công: dòng duyệt cũ mất hiệu lực, không trả theo số phút cũ (Task 5).
- Nhân viên đã bị khoá nhưng có làm trong tháng vẫn nằm trong bảng lương (Task 5).
- Tên nhân viên bắt đầu bằng `=` hoặc có dấu tiếng Việt mở đúng trong Excel (Task 7).

## File Structure

| File | Việc |
|---|---|
| `apps/manage_api/legal_rules.py` (mới) | Mức luật theo ngày, tra cứu, chụp lại |
| `apps/manage_api/payroll.py` (mới) | Hàm thuần: lương chính, đêm, tăng ca, bảo hiểm, TNCN, phiếu lương |
| `apps/manage_api/payroll_api.py` (mới) | Đọc CSDL, API kỳ lương, chốt |
| `apps/manage_api/exports.py` (mới) | Dựng Excel/Word |
| `apps/manage_api/models.py` | Thêm 5 bảng, không đổi bảng cũ |
| `apps/manage_api/staff_api.py` | Sửa lương tháng ở bảng công, cờ `payroll_locked` |
| `apps/manage_web/src/payroll.ts` (mới) | Kiểu dữ liệu và nhãn tiếng Việt |
| `apps/manage_web/src/pages/shop/StaffPayrollTab.tsx`, `PayslipDialog.tsx`, `MyPayslips.tsx` (mới) | Giao diện |

---

### Task 1: Mức luật theo ngày hiệu lực

**Files:** Create `apps/manage_api/legal_rules.py`; Test `apps/manage_api/tests/test_legal_rules.py`

**Interfaces — Produces:**
- `@dataclass(frozen=True) class Rule: key: str; value: Any; effective_from: date; effective_to: date | None; source: str; verified: bool = False`
- `class RuleNotFound(LookupError)`
- `rule_on(key: str, day: date) -> Rule`; hai mức cùng khoá không được chồng ngày.
- `rules_snapshot(keys: Iterable[str], day: date) -> dict[str, dict]` với `value`, `source`, `verified`, `effective_from` (ISO), tuần tự hoá JSON được.
- `PAYROLL_RULE_KEYS: tuple[str, ...]` gồm các khoá dưới đây.

| Khoá | Giá trị | Hiệu lực |
|---|---|---|
| `min_wage_month` | `{"1":5310000,"2":4730000,"3":4140000,"4":3700000}` | 2026-01-01 → 2026-12-31 |
| | `{"1":5700000,"2":5080000,"3":4450000,"4":4040000}` | từ 2027-01-01 |
| `min_wage_hour` | `{"1":25500,"2":22700,"3":20000,"4":17800}` | 2026-01-01 → 2026-12-31 |
| | `{"1":27400,"2":24400,"3":21400,"4":19400}` | từ 2027-01-01 |
| `night_premium_bp` | `3000` | từ 2021-01-01 |
| `overtime_bp` | `{"weekday":15000,"rest_day":20000,"holiday":30000}` | từ 2021-01-01 |
| `night_overtime_extra_bp` | `2000` | từ 2021-01-01 |
| `overtime_limit_minutes` | `{"month":2400,"year":12000}` | từ 2021-01-01 |
| `insurance_employee_bp` | `{"pension":800,"health":150,"unemployment":100}` | từ 2026-01-01 |
| `insurance_employer_bp` | `{"pension":1400,"sickness":300,"accident":50,"health":300,"unemployment":100}` | 2026-01-01 → 2027-01-31, và từ 2028-01-01 |
| | như trên, `accident: 30` | 2027-02-01 → 2027-12-31 |
| `insurance_floor` / `insurance_cap` | `2530000` / `50600000` | từ 2026-07-01 |
| `pit_brackets` | `[[10000000,500],[30000000,1000],[60000000,2000],[100000000,3000],[null,3500]]` | từ 2026-01-01 |
| `pit_deduction` | `{"self":15500000,"dependant":6200000}` | từ 2026-01-01 |
| `flat_withholding` | `{"threshold":5000000,"bp":1000}` | từ 2026-07-01 |
| `damage_deduction_cap_bp` | `3000` | từ 2021-01-01 |

Trần đóng bảo hiểm thất nghiệp không có khoá riêng: 20 × `min_wage_month` của vùng. Cột `source` lấy từ bảng "Mức cho lương" trong spec.

- [ ] **Step 1: Viết test trượt**

```python
def test_rules_switch_on_effective_date():
    assert rule_on("min_wage_month", date(2026, 12, 31)).value["1"] == 5_310_000
    assert rule_on("min_wage_month", date(2027, 1, 1)).value["1"] == 5_700_000
    assert [sum(rule_on("insurance_employer_bp", d).value.values())
            for d in (date(2027, 1, 31), date(2027, 2, 1), date(2028, 1, 1))] == [2150, 2130, 2150]
    assert sum(rule_on("insurance_employee_bp", date(2027, 1, 1)).value.values()) == 1050

def test_missing_rule_raises_instead_of_guessing():
    with pytest.raises(RuleNotFound):
        rule_on("flat_withholding", date(2026, 6, 30))

def test_no_overlap_and_snapshot_is_json():
    for a, b in itertools.combinations(RULES, 2):
        if a.key == b.key:
            assert (a.effective_to or date.max) < b.effective_from or (b.effective_to or date.max) < a.effective_from
    snap = rules_snapshot(PAYROLL_RULE_KEYS, date(2027, 1, 1))
    assert json.loads(json.dumps(snap)) == snap and all(r["source"] for r in snap.values())
```

- [ ] **Step 2: Chạy, phải trượt vì chưa có module:** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_legal_rules.py`
- [ ] **Step 3: Viết module theo bảng trên.** Sao giá trị khi trả ra để nơi gọi không sửa được bảng gốc.
- [ ] **Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 2: Lương chính và giờ đêm

**Files:** Create `apps/manage_api/payroll.py`; Test `apps/manage_api/tests/test_payroll_calc.py`

**Interfaces — Produces:**
- `round_vnd(value: Fraction | int) -> int`: nửa lên; số âm làm tròn đối xứng (`-0.5 → -1`).
- `@dataclass(frozen=True) class ShiftFact: log_id: str; work_date: date; start: datetime; end: datetime; wage_type: str; wage_rate: int; base_pay: int; scheduled_minutes: int | None`; `start`/`end` là giờ quán không múi giờ; thuộc tính `minutes -> int` (bỏ giây lẻ).
- `night_minutes(start: datetime, end: datetime) -> int`: phần giao với 22:00–06:00.
- `hourly_base(shift: ShiftFact, standard_days: int) -> Fraction`: giờ = `wage_rate`; ca = `wage_rate × 60 / (scheduled_minutes hoặc minutes)`; tháng = `wage_rate / (standard_days × 8)`; mẫu số 0 trả `Fraction(0)`.
- `base_pay(shifts: Sequence[ShiftFact], standard_days: int, paid_leave_days: int = 0, excluded_dates: frozenset[date] = frozenset()) -> int`

Quy tắc `base_pay`: ca theo giờ/theo ca cộng `base_pay`. Ca tháng gom theo `work_date` khác nhau, bỏ `excluded_dates`, mỗi ngày lấy `wage_rate` của ca đầu tiên trong ngày; ngày nghỉ có lương lấy `wage_rate` của ngày cuối cùng; tổng chia `standard_days`, làm tròn một lần, không vượt `wage_rate` lớn nhất trong tháng.

- [ ] **Step 1: Viết test trượt.** Hàm phụ `shift(day, start, end, wage_type="hourly", rate=30000, base=None, scheduled=None)`, giờ kết thúc nhỏ hơn giờ bắt đầu nghĩa là hôm sau; `base` trống thì lấy `compute_estimated_pay`.

```python
@pytest.mark.parametrize("start, end, expected", [
    ("20:00", "02:00", 240), ("21:59", "22:01", 1), ("05:00", "07:00", 60),
    ("08:00", "22:00", 0), ("06:00", "14:00", 0), ("22:00", "06:00", 480)])
def test_night_minutes(start, end, expected): ...

def test_monthly_pay_follows_days_worked():
    one = [shift(date(2027, 1, 4), "08:00", "16:00", "monthly", 7_800_000)]
    assert base_pay(one, 26) == 300_000                       # hồi quy: trước đây trả đủ tháng
    assert base_pay(one, 26, paid_leave_days=2) == 900_000
    assert base_pay(one * 2, 26) == 300_000                   # hai ca một ngày là một công

def test_monthly_rate_change_and_cap():
    days = [date(2027, 1, 1) + timedelta(i) for i in range(27)]
    changed = [shift(d, "08:00", "16:00", "monthly", 7_800_000 if i < 10 else 9_100_000) for i, d in enumerate(days[:26])]
    assert base_pay(changed, 26) == 8_600_000
    assert base_pay([shift(d, "08:00", "16:00", "monthly", 7_800_000) for d in days], 26) == 7_800_000

def test_owner_override_is_kept_and_types_can_mix():
    a = shift(date(2027, 1, 4), "08:00", "16:00", "per_shift", 200_000, base=250_000, scheduled=480)
    b = shift(date(2027, 1, 5), "08:00", "16:00", "monthly", 7_800_000)
    assert base_pay([a, b], 26) == 550_000

def test_hourly_base():
    assert hourly_base(shift(date(2027, 1, 4), "08:00", "18:00", "per_shift", 240_000, scheduled=480), 26) == 30_000
    assert hourly_base(shift(date(2027, 1, 4), "08:00", "16:00", "monthly", 6_240_000), 26) == 30_000
```

- [ ] **Step 2: Chạy, phải trượt:** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_payroll_calc.py`
- [ ] **Step 3: Viết các hàm.**
- [ ] **Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 3: Đề xuất và tính tăng ca

**Files:** Modify `apps/manage_api/payroll.py`; Test `apps/manage_api/tests/test_payroll_overtime.py`

**Interfaces — Produces:**
- `@dataclass(frozen=True) class OvertimeLine: log_id: str; work_date: date; kind: Literal["weekday","rest_day","holiday"]; minutes: int; night_minutes: int; covered_minutes: int`; thuộc tính `key -> str` = `f"{log_id}:{kind}:{minutes}"`. Số phút nằm trong khoá nên sửa công làm mất hiệu lực lần duyệt cũ.
- `propose_overtime(shifts: Sequence[ShiftFact], month_start: date, rest_dates: frozenset[date], holidays: frozenset[date]) -> list[OvertimeLine]`
- `overtime_pay(line: OvertimeLine, hourly: Fraction, rules: Mapping[str, Any]) -> tuple[int, int]` = `(tiền, phần miễn TNCN)`; `rules` ánh xạ khoá → giá trị.

Quy tắc:
1. Ngày trong `holidays` rồi `rest_dates`: toàn bộ phút của ca là tăng ca loại đó.
2. Ngày thường: phần vượt 480 phút/ngày, tính từ cuối ngày ngược lên.
3. Phần còn lại vượt 2880 phút trong tuần thứ Hai–Chủ nhật, tính từ cuối tuần ngược lên; gộp vào dòng `weekday` của cùng ca.
4. `shifts` gồm cả các ngày từ thứ Hai của tuần chứa ngày 1; chỉ trả dòng có `work_date >= month_start`.
5. `night_minutes` là phần đêm nằm trong đúng các phút tăng ca (các phút cuối của ca).
6. `covered_minutes` là số phút lương chính đã trả 100%: theo giờ = `minutes`; theo ca = `minutes` trừ phần ca dài hơn `scheduled_minutes`, không có lịch thì = `minutes`; theo tháng = 0.
7. Tiền = giờ quy đổi × [`minutes` × hệ số − `covered_minutes` + `night_minutes` × 20% × hệ số ngày] / 60; hệ số ngày: thường 1, nghỉ tuần 2, lễ 3. Phần miễn thuế = tiền − giờ quy đổi × (`minutes` − `covered_minutes`) / 60.

- [ ] **Step 1: Viết test trượt**

```python
MON = date(2027, 1, 4)
def pay(line, hourly=30_000): return overtime_pay(line, Fraction(hourly), RULES_2027)
def only(shifts, **kw): return propose(shifts, **kw)[0]   # propose: month_start=2027-01-01, rest/holidays rỗng

def test_two_extra_hours_by_wage_type():
    h = only([shift(MON, "08:00", "18:00")])
    assert (h.minutes, h.covered_minutes, pay(h)) == (120, 120, (30_000, 30_000))
    s = only([shift(MON, "08:00", "18:00", "per_shift", 240_000, scheduled=480)])
    assert (s.covered_minutes, pay(s)) == (0, (90_000, 30_000))
    m = only([shift(MON, "08:00", "18:00", "monthly", 6_240_000)])
    assert pay(m) == (90_000, 30_000)

def test_night_overtime_and_special_days():
    n = only([shift(MON, "14:00", "00:00")])
    assert (n.minutes, n.night_minutes, pay(n)) == (120, 120, (42_000, 42_000))
    hol = only([shift(MON, "08:00", "16:00")], holidays=frozenset({MON}))
    assert (hol.kind, hol.minutes, pay(hol)[0]) == ("holiday", 480, 480_000)
    rest = only([shift(MON, "08:00", "16:00", "monthly", 6_240_000)], rest_dates=frozenset({MON}))
    assert pay(rest) == (480_000, 240_000)

def test_weekly_limit_has_no_double_count():
    week = [MON + timedelta(i) for i in range(7)]
    assert [(l.work_date, l.minutes) for l in propose([shift(d, "08:00", "16:00") for d in week])] == [(week[6], 480)]
    assert sum(l.minutes for l in propose([shift(d, "08:00", "17:00") for d in week[:6]])) == 360

def test_week_crossing_month_uses_previous_days_but_reports_new_month_only():
    # 28/12/2026 là thứ Hai; 7 ngày 8 giờ, phần vượt rơi vào Chủ nhật 03/01/2027
    lines = propose([shift(date(2026, 12, 28) + timedelta(i), "08:00", "16:00") for i in range(7)])
    assert [(l.work_date, l.minutes) for l in lines] == [(date(2027, 1, 3), 480)]
```

- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_payroll_overtime.py`
- [ ] **Step 3: Viết hai hàm.**
- [ ] **Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 4: Bảo hiểm, TNCN và phiếu lương hoàn chỉnh

**Files:** Modify `apps/manage_api/payroll.py`; Test `apps/manage_api/tests/test_payslip.py`

**Interfaces — Produces:**
- `@dataclass(frozen=True) class PayTerms: contract: Literal["none","lt1m","m1_3","ge3m"] = "none"; full_time: bool = False; standard_days: int = 26; insured: bool = False; insurance_salary: int = 0; dependants: int = 0; no_withholding: bool = False; night_included: bool = False; region: str = "1"`
- `@dataclass(frozen=True) class Adjustment: kind: Literal["BONUS","ALLOWANCE","CORRECTION","ADVANCE","DAMAGE"]; amount: int; note: str`. Chỉ `CORRECTION` được âm.
- `insurance(salary: int, region: str, rules) -> tuple[dict[str, int], dict[str, int]]` (nhân viên, quán), làm tròn từng quỹ; thất nghiệp dùng trần riêng.
- `progressive_tax(taxable: int, rules) -> int`
- `build_payslip(shifts, prior_shifts, terms, adjustments, rules, *, month_start: date, paid_leave_days: int, rest_dates, holidays, approved_keys: set[str], open_shifts: int, year_overtime_minutes: int) -> dict`; `prior_shifts` là ca của tuần đầu tháng thuộc tháng trước, chỉ dùng xét mốc 48 giờ.

Khoá của phiếu lương (đợt 2 và phần xuất file dùng lại): `shifts_count, worked_minutes, base_vnd, night_minutes, night_vnd, overtime (list: key, work_date, kind, minutes, night_minutes, amount_vnd, approved), overtime_vnd, bonus_vnd, allowance_vnd, correction_vnd, gross_vnd, exempt_vnd, insurance_employee, insurance_employee_vnd, insurance_employer, insurance_employer_vnd, pit_method ("progressive"|"flat"|"none"), taxable_vnd, pit_vnd, advance_vnd, damage_vnd, net_vnd, adjustments, issues`.

Quy tắc:
- Dòng tăng ca chưa duyệt không cộng tiền. Ngày nghỉ/lễ đã duyệt của lương tháng nằm trong `excluded_dates` của `base_pay`.
- `night_included=True`: `night_vnd = 0`, vẫn hiện `night_minutes`.
- `gross = base + night + overtime + bonus + allowance + correction`; `exempt = night + phần miễn của tăng ca`.
- `ge3m`: luỹ tiến trên `max(0, gross − exempt − bảo hiểm − 15.500.000 − 6.200.000 × dependants)`. Còn lại: `gross − exempt ≥ 5.000.000` và không có cam kết thì 10% trên khoản đó.
- `net = gross − bảo hiểm − pit − advance − damage`.
- `issues` là danh sách `{"code", "level": "block"|"warn", "message"}`:

| Mã | Mức | Khi |
|---|---|---|
| `open_shift` | block | còn ca chưa đóng |
| `negative_net` | block | thực nhận < 0 |
| `damage_over_cap` | block | bồi thường > 30% × (gross − bảo hiểm − pit) |
| `insurance_salary_invalid` | block | `insured` mà mức đóng < mức tham chiếu |
| `below_min_wage` | warn | giờ quy đổi của một ca dưới mức giờ, hoặc lương tháng toàn thời gian dưới mức tháng |
| `overtime_pending` | warn | có dòng tăng ca chưa duyệt |
| `overtime_over_limit` | warn | tăng ca đã duyệt quá 40 giờ/tháng hoặc 200 giờ/năm |
| `insurance_suggested` | warn | hợp đồng từ 1 tháng, chưa `insured`, và là toàn thời gian hoặc gross ≥ mức tham chiếu |
| `zero_rate` | warn | có ca mà đơn giá bằng 0 |
| `monthly_override_ignored` | warn | ca tháng có `base_pay` khác 0 |

- [ ] **Step 1: Viết test trượt**

```python
def test_progressive_tax_at_every_boundary():
    got = [progressive_tax(x, R) for x in (0, 4_500_000, 10_000_000, 14_500_000, 30_000_000, 34_500_000, 60_000_000, 100_000_000, 110_000_000)]
    assert got == [0, 225_000, 500_000, 950_000, 2_500_000, 3_400_000, 8_500_000, 20_500_000, 24_000_000]

def test_insurance_rates_change_in_february_and_caps():
    assert [sum(insurance(5_700_000, "1", rules(m))[1].values()) for m in (1, 2)] == [1_225_500, 1_214_100]
    assert sum(insurance(5_700_000, "1", R)[0].values()) == 598_500
    assert sum(insurance(60_000_000, "1", R)[0].values()) == 5_407_000

def test_flat_withholding_threshold():       # một ca per_shift có base ghi đè
    assert [slip(base=b)["pit_vnd"] for b in (4_999_999, 5_000_000)] == [0, 500_000]
    assert slip(base=5_000_000, no_withholding=True)["pit_vnd"] == 0

def test_example_from_spec():                # 100 giờ × 30.000, 40 giờ đêm, tạm ứng 500.000
    s = hourly_slip(day_hours=60, night_hours=40, adjustments=[Adjustment("ADVANCE", 500_000, "15/01")])
    assert (s["base_vnd"], s["night_vnd"], s["net_vnd"]) == (3_000_000, 1_200_000 * 30 // 100, 2_860_000)

def test_full_time_monthly_payslip():        # 26 công, 20.000.000, ge3m, đóng bảo hiểm 5.700.000
    s = monthly_slip(rate=20_000_000, contract="ge3m", insured=True, insurance_salary=5_700_000)
    assert (s["insurance_employee_vnd"], s["taxable_vnd"], s["pit_vnd"], s["net_vnd"]) == (598_500, 3_901_500, 195_075, 19_206_425)
```

Thêm một test cho mỗi mã trong bảng `issues`: trường hợp kích hoạt có mã và đúng `level`, trường hợp sát ngưỡng không có mã. Riêng `damage_over_cap`: base 1.000.000, bồi thường 300.000 đạt, 300.001 bị chặn.

- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_payslip.py`
- [ ] **Step 3: Viết các hàm.** `hourly_slip` rải giờ thành ca ≤ 8 giờ/ngày, ≤ 48 giờ/tuần để không phát sinh tăng ca.
- [ ] **Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 5: Bảng dữ liệu và API kỳ lương nháp

**Files:** Modify `models.py`, `plans.py`, `main.py`; Create `payroll_api.py`; Test `tests/test_payroll_api.py`, sửa `tests/test_plans.py` (đều trong `apps/manage_api/`)

**Bảng mới** (tạo bằng `create_all`):
- `VenuePayrollSettings` (`venue_payroll_settings`): `venue_id` PK, `region` `'1'..'4'` mặc định `'1'`, `holidays` JSON, `updated_at`.
- `StaffPayrollProfile` (`staff_payroll_profiles`): `user_id` PK, `venue_id`, các trường của `PayTerms` trừ `region`, `updated_at`.
- `PayrollRun` (`payroll_runs`): `id`, `venue_id`, `month` `YYYY-MM`, `status` `DRAFT|FINALIZED|PAID`, `rules_snapshot` JSON, `finalized_at/by`, `paid_at/by`, `reopen_reason`; unique `(venue_id, month)`.
- `PayrollEntry` (`payroll_entries`): PK `(run_id, user_id)`, `paid_leave_days` 0–31, `rest_dates` JSON, `approved_overtime` JSON, `snapshot` JSON hoặc null.
- `PayrollAdjustment` (`payroll_adjustments`): `id`, `run_id`, `user_id`, `kind`, `amount`, `note`, `created_by`, `created_at`.

**Interfaces — Produces:**
- `build_payroll_api(get_db, require_venue_roles, now_fn, timezone_name) -> APIRouter`, prefix `/api/venues/{venue_id}`.
- `load_payroll(db: Session, venue_id: int, month: str, now: datetime, zone: ZoneInfo) -> dict` với `month, status, rules_verified, totals {net_vnd, gross_vnd, insurance_employer_vnd, pit_vnd}, issues, items`; mỗi item là phiếu lương cộng `user_id, display_name, login, position, paid_leave_days, rest_dates`. Kỳ đã chốt chỉ đọc `snapshot`.
- `payroll_status(db: Session, venue_id: int, month: str) -> str`: chưa có kỳ thì `DRAFT`.

| API (O = chủ quán) | Body |
|---|---|
| `GET/PUT /payroll/settings` | `region`, `holidays: list[date]` (≤ 60, không trùng) |
| `GET/PUT /payroll/staff/{user_id}` | các trường `PayTerms` trừ `region` |
| `GET /payroll/{month}` | — |
| `PUT /payroll/{month}/entries/{user_id}` | `paid_leave_days`, `rest_dates` (trong tháng), `approved_overtime` (khoá) |
| `POST /payroll/{month}/adjustments`, `DELETE .../{adjustment_id}` | `user_id`, `kind`, `amount`, `note` (≥ 3 ký tự với `CORRECTION`, `DAMAGE`) |

- Khai báo route `/payroll/settings`, `/payroll/staff/...` trước `/payroll/{month}`. `month` sai định dạng 422; trước `2026-07` hoặc sau tháng hiện tại 400; ghi vào kỳ đã chốt 409.
- `insured=true` với `insurance_salary` dưới mức tham chiếu: 400.
- Danh sách gồm nhân viên `ACTIVE` và nhân viên khoá nhưng có ca hoặc khoản điều chỉnh trong tháng.
- Mức luật lấy theo ngày 1 của tháng. Kỳ `DRAFT` không tạo bản ghi khi chỉ `GET`.
- `scheduled_minutes` lấy từ `ShiftSchedule` của ca. Tháng chưa kết thúc: thêm issue cấp kỳ `month_not_over` (warn).
- `plans.py`: thêm `(r"^(payroll|my/payslips)(/|$)", "staff_ops")`.

- [ ] **Step 1: Viết test trượt** (chép fixture `env`, `Clock`, `login_client` từ `test_staff_ops.py`; đồng hồ 05/02/2027):
  - `test_plans.py`: thêm `("payroll/2027-01", "staff_ops")`, `("my/payslips", "staff_ops")`.
  - `test_draft_matches_attendance`: tạo ca qua `POST /attendance/manual`, `net_vnd` khớp số tính tay.
  - `test_shift_crossing_month_end_counts_once`: ca 31/01 20:00 → 01/02 02:00; kỳ `2027-01` có 1 ca, `2027-02` có 0.
  - `test_editing_attendance_drops_overtime_approval`: duyệt khoá, sửa giờ ra, dòng mới `approved` là `False` và `overtime_vnd == 0`.
  - `test_disabled_staff_with_shifts_still_listed`.
  - `test_get_draft_writes_nothing`: sau `GET`, `payroll_runs` rỗng.
  - `test_access`: chủ quán B 404; nhân viên và nhân viên `shift_manager` 403; admin nền tảng bị từ chối; gói BASIC 403 `plan_required`.
  - `test_validation`: `2027-13` 422; `2026-06` 400; `2027-03` 400; loại `PENALTY` 422; `BONUS` âm 422; ngày nghỉ ngoài tháng 400.
- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest -n auto apps/manage_api/tests/test_payroll_api.py apps/manage_api/tests/test_plans.py`
- [ ] **Step 3: Viết bảng, API và nối vào `main.py`** ngay sau `build_staff_api`.
- [ ] **Step 4: Chạy lại, phải đạt**, thêm `apps/manage_api/tests/test_schema_check.py`. Ghi `PROGRESS.md`.

---

### Task 6: Chốt kỳ, phiếu lương của tôi và sửa bảng công

**Files:** Modify `payroll_api.py`, `staff_api.py`; Test `tests/test_payroll_api.py`, `tests/test_staff_ops.py`

**API:**
- `POST /payroll/{month}/finalize` body `{"acknowledge_warnings": bool}`. Có `block`: 409 `{"detail", "code": "payroll_blocked", "issues"}`. Chỉ có `warn` mà chưa xác nhận: 409 với `code: "payroll_warnings"`.
- `POST /payroll/{month}/reopen` body `{"reason"}` (≥ 3 ký tự): `FINALIZED → DRAFT`, xoá `snapshot`. Kỳ `PAID` 409.
- `POST /payroll/{month}/mark-paid`: `FINALIZED → PAID`.
- `GET /my/payslips` (S): các kỳ `FINALIZED|PAID` có phiếu của mình, mới nhất trước.

Chốt trong một giao dịch: chèn kỳ nếu chưa có, `UPDATE ... SET status='FINALIZED' WHERE status='DRAFT'` để giữ khoá ghi, rồi mới tính và lưu `snapshot` + `rules_snapshot`; có lỗi thì rollback. Audit: `payroll_finalized`, `payroll_reopened`, `payroll_paid`, `detail` chỉ gồm `month`, `staff_count`, `reason`.

`staff_api.py`: `build_timesheet_data` và `month_summary` của `my/attendance/status` dùng `payroll.base_pay` cho lương tháng với `standard_days` của hồ sơ (mặc định 26); hình thức lương lấy theo ca. Hai API ghi chấm công trả thêm `payroll_locked: bool`.

- [ ] **Step 1: Viết test trượt**
  - `test_staff_ops.py`: sửa kỳ vọng dòng 369 từ `6_000_000` thành `230_769` (1 công trên 26); đây là lỗi spec yêu cầu sửa.
  - `test_finalized_numbers_never_move`: chốt, rồi sửa giờ công, đơn giá, vùng lương; `GET` trả nguyên số cũ, API chấm công trả `payroll_locked == True`.
  - `test_concurrent_finalize_creates_one_run`: hai luồng, mã trả về `[200, 409]`, một dòng `payroll_runs`.
  - `test_blocked_and_warning_flow`: ca đang mở → `payroll_blocked`; chỉ cảnh báo → `payroll_warnings`, gửi lại có xác nhận → 200.
  - `test_reopen_and_paid_rules`.
  - `test_my_payslips_only_mine_and_only_finalized`.
  - `test_audit_has_no_amounts`: không `detail` nào của ba hành động chứa `vnd` hoặc số tiền thực nhận.
- [ ] **Step 2: Chạy, phải trượt.** `.venv/Scripts/python -m pytest -n auto apps/manage_api/tests/test_payroll_api.py apps/manage_api/tests/test_staff_ops.py`
- [ ] **Step 3: Viết code.**
- [ ] **Step 4: Chạy lại, phải đạt.** Ghi `PROGRESS.md`.

---

### Task 7: Xuất Excel và Word

**Files:** Create `apps/manage_api/exports.py`; Modify `payroll_api.py`, `requirements-manage.txt`, `requirements.txt`, `requirements.lock.txt`; Test `tests/test_payroll_exports.py`

**Interfaces — Produces** (đợt 2 dùng lại hai hàm đầu):
- `add_table_sheet(wb: Workbook, title: str, notices: list[str], headers: list[str], rows: list[list[Any]], money_columns: set[int]) -> Worksheet`: chuỗi luôn ghi `data_type = "s"`, tiền là `int` với `number_format = '#,##0'`, cố định dòng tiêu đề, đặt độ rộng cột.
- `file_response(content: bytes, filename: str) -> Response`: đúng MIME theo đuôi, `Content-Disposition: attachment`, `Cache-Control: no-store`.
- `payroll_xlsx(data: dict, venue_name: str) -> bytes`, `payroll_docx(data, venue_name) -> bytes`, `payslips_docx(data, venue_name, user_id: int | None = None) -> bytes`; `data` là kết quả `load_payroll`.
- `NOTICE_DRAFT = "BẢN NHÁP"`, `NOTICE_UNVERIFIED = "Ước tính, mức luật chưa đối chiếu văn bản gốc"`.

| Route | Tên file |
|---|---|
| `GET /payroll/{month}/export.xlsx` (O) | `bang-luong_2027-01.xlsx`, ba trang: Bảng lương, Chi tiết công, Trích nộp |
| `GET /payroll/{month}/export.docx` (O) | `bang-luong_2027-01.docx`, A4 ngang, có cột Ký nhận |
| `GET /payroll/{month}/payslips.docx?user_id=` (O) | `phieu-luong_2027-01.docx`, mỗi người một trang |
| `GET /my/payslips/{month}.docx` (S) | `phieu-luong_2027-01.docx`, chỉ của mình |

Font Word `Times New Roman`, đặt cả `w:eastAsia`. Tổng là giá trị, không phải công thức. Audit `payroll_exported` với `month`, `format`.

Ghim `openpyxl==3.1.5`, `python-docx==1.2.0` và đúng phiên bản `lxml`, `et_xmlfile` mà pip cài được dạng wheel cho cả Windows và Linux (máy chủ cài với `--only-binary=:all:`).

- [ ] **Step 1: Cài thư viện vào `.venv`, ghim phiên bản.** Kiểm tra: `.venv/Scripts/python -c "import openpyxl, docx"`.
- [ ] **Step 2: Viết test trượt** (mở lại file bằng chính thư viện từ `BytesIO`):
  - `test_xlsx_numbers_match_api`: từng `net_vnd` là `int` và bằng API; dòng tổng khớp `totals`.
  - `test_names_are_text_not_formulas`: `=HYPERLINK("x")` và `Nguyễn Thị Ánh` đọc lại nguyên văn, `data_type == "s"`.
  - `test_draft_notice_disappears_after_finalize`: "BẢN NHÁP" có ở kỳ nháp, mất sau khi chốt; câu chưa đối chiếu luôn còn khi có mức `verified=False`.
  - `test_payslips_one_page_each`: hai nhân viên có đúng một ngắt trang; `user_id` chỉ ra một người.
  - `test_staff_cannot_download_draft_or_others`: kỳ nháp 404; `payroll/...` 403.
  - `test_headers`: MIME, tên file, `no-store`.
- [ ] **Step 3: Chạy, phải trượt; viết code; chạy lại phải đạt.** `.venv/Scripts/python -m pytest -n auto apps/manage_api/tests/test_payroll_exports.py`. Ghi `PROGRESS.md`.

---

### Task 8: Màn hình bảng lương cho chủ quán

**Files:** Create `apps/manage_web/src/payroll.ts`, `pages/shop/StaffPayrollTab.tsx`, `pages/shop/PayslipDialog.tsx`; Modify `pages/shop/StaffPage.tsx` (tab `payroll`, nhãn "Bảng lương", sau "Bảng công"; ẩn khi thiếu `staff_ops`), `pages/shop/StaffTimesheetTab.tsx`, `pages/shop/StaffAttendanceTab.tsx`, `pages/admin/AdminAuditPage.tsx` (nhãn các hành động mới); Test `src/payroll.test.tsx`

**Interfaces — Produces (`payroll.ts`):** `PayrollMonth`, `Payslip`, `PayrollIssue`, `PayTerms`, `AdjustmentKind` khớp JSON của Task 4–5; `ADJUSTMENT_LABEL`, `CONTRACT_LABEL`, `PAYROLL_STATUS_LABEL` (`DRAFT` Nháp, `FINALIZED` Đã chốt, `PAID` Đã trả); `shiftMonth(month: string, delta: number): string`.

Bố cục theo khung trong spec: chuyển tháng, nhãn trạng thái, hai số tổng, dòng "N việc cần xử lý trước khi chốt", danh sách nhân viên dạng dòng bấm được, nút chốt, hai nút xuất. Mặc định mở tháng trước. `PayslipDialog` hiện từng dòng tiền, duyệt tăng ca bằng `Switch`, thêm/xoá khoản, ngày nghỉ, và phần "Thông tin tính lương" (`PayTerms`). Kỳ đã chốt chỉ đọc.

Câu cố định:
- Hộp chốt: `Sau khi chốt, sửa chấm công hoặc đơn giá sẽ không làm đổi bảng lương này.`
- Khi `payroll_locked`: `Kỳ lương tháng này đã chốt. Số lương không đổi; muốn tính lại hãy mở lại kỳ lương.`
- Chân bảng công: `Lương tháng tính theo số ngày công. Phụ cấp đêm, tăng ca, bảo hiểm và thuế nằm trong Bảng lương.`

- [ ] **Step 1: Viết test trượt** (dùng cách `mock` của `staff.test.tsx`):
  - hiện tổng thực trả, nhãn Nháp và câu chưa đối chiếu khi `rules_verified=false`;
  - bấm chốt nhận 409 `payroll_warnings` thì hiện danh sách cảnh báo, xác nhận gửi lại `{"acknowledge_warnings": true}`;
  - 409 `payroll_blocked` hiện lý do và không có nút xác nhận;
  - duyệt một dòng tăng ca gửi `PUT .../entries/7` với đúng khoá;
  - kỳ `FINALIZED` không có nút thêm khoản, có "Mở lại" và "Đánh dấu đã trả";
  - hai link xuất đúng địa chỉ; `shiftMonth('2027-01', -1) === '2026-12'`.
- [ ] **Step 2: Chạy, phải trượt.** `npm --prefix apps/manage_web test -- src/payroll.test.tsx`
- [ ] **Step 3: Viết giao diện.**
- [ ] **Step 4: Chạy lại, phải đạt**, cùng `src/staff.test.tsx` và `npm --prefix apps/manage_web run build`. Ghi `PROGRESS.md`.

---

### Task 9: Phiếu lương cho nhân viên

**Files:** Create `apps/manage_web/src/pages/shop/MyPayslips.tsx`; Modify `pages/shop/MyShiftsPage.tsx`; Test `src/payroll.test.tsx`

Thẻ "Phiếu lương" dưới phần chấm công: mỗi kỳ một dòng (tháng, thực nhận, trạng thái), bấm để xem từng dòng tiền, nút "Tải bản Word". Chưa có kỳ nào thì hiện "Chưa có phiếu lương. Chủ quán chốt lương xong sẽ hiện ở đây."

- [ ] **Step 1: Viết test trượt:** một kỳ đã chốt hiện đúng tiền và link `/api/venues/1/my/payslips/2027-01.docx`; danh sách rỗng hiện câu trên; phần đóng của quán không hiện cho nhân viên.
- [ ] **Step 2: Chạy trượt, viết code, chạy lại phải đạt.** Ghi `PROGRESS.md`.

---

### Task 10: Tài liệu và kiểm chứng toàn bộ

**Files:** Modify `docs/architecture/MANAGE_API_SPEC.md`, `README.md`, `scripts/manage_smoke.py`; Create `docs/architecture/ADR/0006-luong-thue-muc-luat.md` (mức luật theo ngày, chụp lại khi chốt, lý do thêm hai thư viện)

- [ ] **Step 1: Thêm bước smoke:** sau khi nhân viên tan ca, chủ quán mở kỳ của tháng hiện tại, chốt với `acknowledge_warnings=true`, tải `.xlsx` (hai byte đầu `PK`), nhân viên thấy một phiếu lương.
- [ ] **Step 2: Chạy song song các bộ kiểm tra:** `.venv/Scripts/python -m pytest -n auto`; `npm --prefix apps/manage_web test`; `npm --prefix apps/web test`. Sau đó `npm --prefix apps/manage_web run build`, `npm --prefix apps/web run build`, rồi `scripts/manage_smoke.py` và `scripts/smoke.py`.
- [ ] **Step 3: Kiểm tra trên bản sao CSDL** (sao lưu bằng `scripts/manage_backup.py`, không dùng tệp gốc): `scripts/manage_schema_check.py --db <bản sao>` đạt; chạy `manage-api` và `manage-web` với bản sao.
- [ ] **Step 4: Xem ở 375 px rồi desktop:** nháp → duyệt tăng ca → chốt → phiếu của nhân viên. Không cuộn ngang, nút chốt không bị thanh dưới che.
- [ ] **Step 5: Mở file xuất** bằng Excel và Word trên máy. Phần mở bằng Google Docs trên điện thoại do người dùng làm; chưa làm thì ghi rõ là chưa kiểm.
- [ ] **Step 6: Cập nhật `PROGRESS.md`** với kết quả thật và phần chưa kiểm, rồi hỏi người dùng về commit.

## Trước khi phát hành cho quán dùng thật

Kế toán hoặc cơ quan thuế xác nhận bảng ở Task 1 và các điểm 1, 3, 8 trong mục "Cần xác nhận trước khi phát hành" của spec. Mức nào được xác nhận thì đổi `verified=True` kèm số văn bản. Câu "Ước tính…" chỉ mất khi mọi mức dùng trong kỳ đã được xác nhận.
