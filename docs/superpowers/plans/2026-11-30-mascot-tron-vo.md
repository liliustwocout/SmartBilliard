# Mascot Tròn Vo — kế hoạch code

> **Cách thực hiện (người dùng đã chọn):** Gemini (gọi qua `agy --mode accept-edits`) viết code từng task. Claude (Opus 5.5) viết brief cho từng task từ kế hoạch này, đọc diff, chạy test và tự kiểm tra trên trình duyệt. `agy` không chạy được lệnh shell, nên mọi bước "Run" do Claude chạy. Các bước dùng checkbox (`- [ ]`).

**Goal:** Thêm Tròn Vo vào phòng quản lý: backend trả lời nhắc theo vai (`GET /api/hints`, chỉ đọc), web hiện thẻ thoại có ảnh mèo, cho phép "Để sau" và tắt mascot.

**Architecture:** Module mới `apps/manage_api/hints_api.py` tính lời nhắc từ dữ liệu sẵn có bằng truy vấn chỉ đọc, dùng chung hàm thuần với `game_api.py`/`booking_api.py`. Web có hook `useHints` (poll 60 giây), component `MascotHints` đặt ở trang Tổng quan/Trang chủ, và ảnh WebP nền trong suốt do script Pillow tạo từ ảnh gốc Gemini vẽ.

**Tech Stack:** Python 3.11, FastAPI, SQLAlchemy, pytest; React 19 + TypeScript strict, Vite, Vitest + Testing Library; Pillow 13 (đã có trong `.venv`, chỉ dùng cho script tài sản).

**Spec:** [docs/superpowers/specs/2026-11-30-mascot-tron-vo-design.md](../specs/2026-11-30-mascot-tron-vo-design.md)

## Global Constraints

- Phạm vi: `apps/manage_api`, `apps/manage_web`, `scripts/`, `docs/`. Không đụng `apps/api`, `apps/web` (phòng demo).
- `GET /api/hints` **không ghi DB**: không gọi `expire_tickets`, `expire_stale`, `settings_for`, `game_for`, không `db.commit()`; so hạn bằng `expires_at > now`.
- Thời gian lấy từ `clock` của app; lưu/so sánh UTC naive như code hiện có; hiển thị `HH:MM` theo `settings.timezone` (mặc định `Asia/Ho_Chi_Minh`).
- Quán lấy từ `principal.user.venue_id`, không nhận `venue_id` từ client. Người dùng `must_change_password` nhận `hints: []`.
- Tối đa 5 mục. Thứ tự: severity `warn` > `remind` > `info`, rồi thời điểm gấp sớm hơn, rồi thứ tự tạo.
- Mood `plead` chỉ cho khách. Lời nhắc không chứa số điện thoại, chỉ tên hiển thị.
- Ngưỡng (hằng số đầu `hints_api.py`): `CUSTOMER_BOOKING_SOON_MIN = 60`, `STAFF_BOOKING_DUE_BEFORE_MIN = 15`, `TABLE_BUSY_BEFORE_MIN = 30`, `LONG_SESSION_MIN = 300`, `VOUCHER_EXPIRING_HOURS = 24`, `PLEAD_FROM_HOUR = 18`, `MAX_HINTS = 5`.
- UI tiếng Việt; dùng token màu sẵn có trong `style.css`; đúng theme sáng và tối; rộng 375 px không cuộn ngang; hoạt ảnh tắt khi `prefers-reduced-motion: reduce`.
- Không thêm dependency mới (Python hay npm). Không thêm bảng/cột DB.
- Không commit ảnh mèo thật của người dùng, `.env`, dữ liệu SQLite.
- Nhánh: `feat/mascot-tron-vo` tách từ `feat/manage-m0`. Chỉ commit/push khi người dùng đồng ý.

## Review Focus

1. **Vé quay/voucher/lịch đã quá hạn nhưng DB chưa cập nhật trạng thái** (vì các hàm lazy-expire chưa chạy): không được nhắc. Test: `test_expired_but_unswept_rows_are_not_hinted_and_stay_untouched` (Task 2).
2. **Quán đặt check-in kiểu `wifi`/`wifi_and_code` nhưng chưa cài mạng:** khách không check-in được, nên không nhắc khách check-in (chủ quán nhận cảnh báo thay). Test: `test_customer_not_told_to_check_in_when_it_cannot_succeed` (Task 2).
3. **Quán chưa từng mở trang Gamification** (không có dòng `game_settings`, `customer_game`, `venue_booking_settings`): API vẫn chạy bằng giá trị mặc định và không tạo dòng. Test: `test_missing_settings_rows_use_defaults_without_writing` (Task 2).
4. **Giờ ranh giới ngày theo giờ Việt Nam** (23:30 UTC đã là ngày hôm sau ở VN): "hôm nay", streak và "Để sau" phải theo ngày giờ quán. Test backend: `test_today_follows_venue_timezone` (Task 2); test web: `snooze resets on the next venue day` (Task 6).
5. **Nhân viên/chủ quán quán B, hoặc khách khác cùng quán:** không thấy lịch, phiên, tên khách của người khác. Test: `test_hints_are_scoped_to_the_signed_in_user_and_venue` (Task 3).

---

### Task 1: Tách hàm thuần dùng chung trong game/booking

**Files:**
- Modify: `apps/manage_api/game_api.py` (`streak_view`, `wheel_ready` đang lồng trong `build_game_api`, khoảng dòng 160–180)
- Modify: `apps/manage_api/booking_api.py` (`settings_for`, khoảng dòng 60–67)
- Test: `apps/manage_api/tests/test_game.py`, `apps/manage_api/tests/test_booking.py`

**Interfaces:**
- Produces (cấp module, `game_api.py`):
  - `def current_streak(last_checkin_day: str | None, streak: int, today: str) -> int` — logic y hệt `streak_view` hiện tại (ngày dạng `YYYY-MM-DD`).
  - `def wheel_ready(prizes: list[WheelPrize]) -> bool` — `len >= 2` và có ô `kind == "nothing"`.
  - `DEFAULT_CHECKIN_MODE = "wifi"`, `DEFAULT_WHEEL_ENABLED = True` (cùng giá trị default trong `GameSettings`); `DEFAULT_MILESTONES` giữ nguyên.
- Produces (`booking_api.py`): `DEFAULT_BOOKING_SETTINGS = {"deposit_amount": 50000, "hold_minutes": 15, "refund_before_minutes": 60, "noshow_grace_minutes": 30}`; `settings_for` dùng dict này.

- [ ] **Step 1: Viết test hỏng** trong `test_game.py`:
```python
def test_current_streak_counts_only_today_or_yesterday():
    assert game_api.current_streak(None, 0, "2026-11-30") == 0
    assert game_api.current_streak("2026-11-30", 4, "2026-11-30") == 4
    assert game_api.current_streak("2026-11-29", 4, "2026-11-30") == 4
    assert game_api.current_streak("2026-11-28", 4, "2026-11-30") == 0
```
và trong `test_booking.py`:
```python
def test_default_booking_settings_are_shared():
    assert booking_api.DEFAULT_BOOKING_SETTINGS == {"deposit_amount": 50000, "hold_minutes": 15, "refund_before_minutes": 60, "noshow_grace_minutes": 30}
```
- [ ] **Step 2: Chạy** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_game.py apps/manage_api/tests/test_booking.py -k "current_streak or default_booking"` → FAIL (`AttributeError`).
- [ ] **Step 3: Đưa hàm ra cấp module**, hàm lồng cũ gọi lại hàm mới; không đổi hành vi.
- [ ] **Step 4: Chạy toàn bộ** `.venv/Scripts/python -m pytest apps/manage_api` → PASS, số test cũ không giảm.
- [ ] **Step 5: Commit** `refactor(manage): expose streak, wheel and booking defaults for reuse`.

### Task 2: API lời nhắc — khung và luật cho khách

**Files:**
- Create: `apps/manage_api/hints_api.py`
- Modify: `apps/manage_api/main.py` (sau dòng `app.include_router(build_game_api(...))`)
- Test: `apps/manage_api/tests/test_hints.py` (tạo mới; chép fixture `Clock`, `sign_in`, `register` theo kiểu `test_game.py`)

**Interfaces:**
- Consumes: Task 1 (`current_streak`, `wheel_ready`, `DEFAULT_*`, `DEFAULT_BOOKING_SETTINGS`).
- Produces:
  - `@dataclass class Hint: id: str; kind: str; severity: Literal["warn","remind","info"]; mood: Literal["wave","happy","remind","guide","warn","plead"]; message: str; action: dict | None = None; sort_at: datetime | None = None` (`sort_at` không trả ra JSON).
  - `def rank(hints: list[Hint], limit: int = MAX_HINTS) -> list[Hint]`
  - `def customer_hints(db: Session, user: User, now: datetime, zone: ZoneInfo) -> list[Hint]`
  - `def build_hints_api(get_db: Callable, current_principal: Callable, now_fn: Callable[[], datetime], timezone_name: str) -> APIRouter` — route `GET /api/hints` trả `{"server_time": iso, "hints": [{"id","kind","severity","mood","message","action"}]}`; `action` là `{"label": str, "href": str}` hoặc `null`.
  - Gắn ở `main.py`: `app.include_router(build_hints_api(get_db, current_principal, clock, settings.timezone))`.

Luật khách (id → điều kiện → severity/mood → action href):

| kind | id | điều kiện | sev / mood | href |
|---|---|---|---|---|
| `booking_pending_deposit` | `deposit:<booking_id>` | PENDING, `expires_at > now`; message có giờ hết giữ chỗ | warn / warn | `#/my/bookings` |
| `booking_soon` | `booking:<id>` | CONFIRMED, `start_at - 60' <= now < end_at`; nếu `now < start_at - refund_before_minutes` thì message nêu giờ cuối huỷ còn hoàn cọc | remind / remind | `#/my/bookings` |
| `streak_at_risk` | `streak:<today>` | check-in khả dụng (xem dưới), chưa check-in hôm nay, `current_streak >= 2`; message có số ngày và, nếu `streak + 1` là mốc, số điểm thưởng; mood `plead` khi giờ quán ≥ 18, ngược lại `remind` | remind | `#/` |
| `checkin_today` | `checkin:<today>` | check-in khả dụng, chưa check-in hôm nay, không có `streak_at_risk` | remind / remind | `#/` |
| `spin_ticket` | `spin:<id vé hết hạn sớm nhất>` | có vé UNUSED `expires_at > now`, `wheel_enabled` và `wheel_ready`; message có số vé và giờ hết hạn sớm nhất | remind / happy | `#/my/spin` |
| `voucher_expiring` | `voucher:<voucher_id>` | voucher UNUSED, `now < expires_at <= now + 24h` | remind / plead | `#/my/wallet` |
| `greeting` | `greeting:<today>` | luôn có, `sort_at=None`, thêm cuối; "Chào buổi sáng/trưa/chiều/tối, <tên>!" theo giờ quán (<11, <14, <18, còn lại) | info / wave | null |

"Check-in khả dụng": `checkin_mode != "off"` và không phải (`mode in ("wifi","wifi_and_code")` mà quán chưa có `VenueNetwork`). `sort_at` của lịch là `start_at`/`expires_at`, của voucher là `expires_at`.

- [ ] **Step 1: Viết test hỏng** trong `test_hints.py` (mỗi test dùng đồng hồ giả, đặt dữ liệu bằng API thật hoặc thêm dòng trực tiếp qua `Session`):
  - `test_requires_login` → 401 khi chưa đăng nhập.
  - `test_customer_gets_checkin_and_greeting` → `[h["kind"] for h in hints] == ["checkin_today", "greeting"]`, `greeting` có `mood == "wave"` và `action is None`.
  - `test_streak_at_risk_mentions_days_and_milestone_bonus` → check-in 2 ngày liên tiếp (mốc 3 ngày thưởng 20), sang ngày thứ 3: có `streak_at_risk`, message chứa `"2"` và `"20"`, không có `checkin_today`; lúc 17:59 giờ VN mood `remind`, lúc 18:00 mood `plead`.
  - `test_spin_ticket_hint_and_expiry` → sau check-in có `spin_ticket` (`href == "#/my/spin"`); tắt vòng quay → không còn.
  - `test_voucher_expiring_within_24h` → voucher hết hạn sau 23 giờ: có; sau 25 giờ: không.
  - `test_booking_hints` → lịch PENDING: `booking_pending_deposit` severity `warn` đứng đầu; trả cọc, còn 61 phút: không có `booking_soon`; còn 59 phút: có.
  - `test_expired_but_unswept_rows_are_not_hinted_and_stay_untouched` → vé/voucher/lịch PENDING quá hạn: không nhắc; sau khi gọi API, trong DB vé vẫn `UNUSED`, voucher vẫn `UNUSED`, lịch vẫn `PENDING`.
  - `test_customer_not_told_to_check_in_when_it_cannot_succeed` → mode `wifi`, xoá mạng: không có `checkin_today`/`streak_at_risk`.
  - `test_missing_settings_rows_use_defaults_without_writing` → quán mới không có dòng `game_settings`/`venue_booking_settings`, khách mới: API 200, sau đó `select(func.count()).select_from(GameSettings)` (và `CustomerGame`, `VenueBookingSettings`) không tăng.
  - `test_today_follows_venue_timezone` → check-in lúc 2026-11-30 16:30 UTC (23:30 VN), đặt đồng hồ 17:30 UTC (00:30 VN ngày 01/12): có `checkin_today` với `id == "checkin:2026-12-01"`.
  - `test_temp_password_user_gets_no_hints` → khách/nhân viên `must_change_password`: `hints == []`.
  - `test_rank_orders_by_severity_then_time_and_limits_to_five` → gọi `rank` trực tiếp với 7 `Hint` hỗn hợp: 5 mục, `warn` trước, cùng severity thì `sort_at` sớm trước, `None` sau cùng.
- [ ] **Step 2: Chạy** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_hints.py` → FAIL (`ModuleNotFoundError` / 404).
- [ ] **Step 3: Viết `hints_api.py`** theo Interfaces và bảng luật; router chỉ có nhánh khách (vai khác trả `[]` tạm, Task 3–4 bổ sung). Truy vấn trực tiếp model, không gọi helper có ghi.
- [ ] **Step 4: Chạy** test file → PASS; `.venv/Scripts/python -m pytest apps/manage_api` → PASS.
- [ ] **Step 5: Commit** `feat(manage): add read-only hints API with customer reminders`.

### Task 3: Luật cho nhân viên và chủ quán

**Files:**
- Modify: `apps/manage_api/hints_api.py`
- Test: `apps/manage_api/tests/test_hints.py`

**Interfaces:**
- Consumes: `Hint`, `rank`, `build_hints_api` (Task 2).
- Produces: `def operator_hints(db: Session, user: User, now: datetime, zone: ZoneInfo) -> list[Hint]`; nhánh `owner`/`staff` trong route gọi hàm này.

| kind | id | điều kiện | sev / mood | href |
|---|---|---|---|---|
| `booking_table_busy` | `busy:<booking_id>` | CONFIRMED, `now < start_at <= now + 30'`, bàn có phiên ACTIVE | warn / warn | `#/bookings` |
| `booking_noshow_ready` | `noshow:<booking_id>` | CONFIRMED, `now >= start_at + noshow_grace_minutes` | warn / warn | `#/bookings` |
| `booking_due` | `due:<booking_id>` | CONFIRMED, `start_at - 15' <= now < start_at + grace`; message có tên bàn, tên khách, giờ hẹn, số phút trễ nếu đã qua giờ | remind / remind | `#/bookings` |
| `long_session` | `long:<session_id>` | phiên ACTIVE, `now - started_at > 300'`; message có tên bàn và thời lượng "N giờ M phút" | remind / remind | `#/` |
| `setup_checkin_wifi` (owner) | `setup:checkin-wifi` | mode `wifi`/`wifi_and_code`, không có mạng | warn / warn | `#/game` |
| `setup_wheel` (owner) | `setup:wheel` | `wheel_enabled` và không `wheel_ready` | warn / warn | `#/game` |
| `setup_tables` (owner) | `setup:tables` | không có bàn | info / guide | `#/tables` |
| `setup_menu` (owner) | `setup:menu` | có bàn, không có `Product` nào | info / guide | `#/menu` |
| `all_clear` | `all-clear:<today>` | danh sách trên rỗng | info / happy | null |

- [ ] **Step 1: Viết test hỏng:**
  - `test_booking_due_then_noshow_for_staff` → lịch đã cọc lúc T: T-16' không có; T-15' có `booking_due` chứa tên bàn và tên khách, không chứa số điện thoại; T+grace có `booking_noshow_ready` và không còn `booking_due`.
  - `test_table_busy_before_booking` → bàn có phiên ACTIVE, lịch bàn đó sau 25': `booking_table_busy` đứng đầu.
  - `test_long_session_after_five_hours` → 300' không có; 301' có, message chứa `"5 giờ"`.
  - `test_owner_setup_hints_and_staff_does_not_get_them` → owner quán trống có `setup_tables`; staff cùng quán không có `setup_*`; có bàn mà không có món → `setup_menu`; mode `wifi` không mạng → `setup_checkin_wifi`; vòng quay bật mà chỉ 1 giải → `setup_wheel`.
  - `test_all_clear_when_nothing_to_do` → chỉ còn `all_clear`, mood `happy`.
  - `test_hints_are_scoped_to_the_signed_in_user_and_venue` → owner quán B không thấy lịch/phiên quán A; khách thứ hai quán A không thấy lịch/voucher của khách đầu.
  - `test_operator_never_gets_plead_mood` → duyệt mọi hint trong các test trên của owner/staff: `mood != "plead"`.
- [ ] **Step 2: Chạy** `-k "booking_due or table_busy or long_session or setup or all_clear or scoped or plead"` → FAIL.
- [ ] **Step 3: Viết `operator_hints`** và nối vào route.
- [ ] **Step 4: Chạy** `.venv/Scripts/python -m pytest apps/manage_api` → PASS.
- [ ] **Step 5: Commit** `feat(manage): add counter and owner reminders to hints API`.

### Task 4: Luật cho admin, tài liệu API, smoke

**Files:**
- Modify: `apps/manage_api/hints_api.py`
- Modify: `docs/architecture/MANAGE_API_SPEC.md` (thêm mục `GET /api/hints`: quyền, hình dạng, bảng `kind`)
- Modify: `scripts/manage_smoke.py` (thêm `step("Tròn Vo: lời nhắc theo vai")` trước bước audit)
- Test: `apps/manage_api/tests/test_hints.py`

**Interfaces:**
- Produces: `def admin_hints(db: Session, now: datetime) -> list[Hint]`; nhánh `platform_admin`.

| kind | điều kiện (chỉ quán ACTIVE; chủ quán = user `owner` có id nhỏ nhất của quán) | sev / mood |
|---|---|---|
| `venue_owner_disabled` | chủ quán `status == "DISABLED"` | warn / warn |
| `venue_owner_temp_password` | chủ quán ACTIVE và `must_change_password` | remind / remind |
| `venue_no_tables` | quán không có bàn | info / guide |
| `all_clear` | không có mục nào | info / happy |

Gộp: một quán → `id = "<kind>:<venue_id>"`, message có tên quán, `href = "#/venues/<id>"`. Nhiều quán → `id = "<kind>:many"`, message có số quán, `href = "#/venues"`. Truy vấn bằng group-by/subquery, không lặp truy vấn theo từng quán.

- [ ] **Step 1: Viết test hỏng:**
  - `test_admin_hints_single_and_grouped` → 1 quán chưa có bàn: `venue_no_tables:<id>`, href `#/venues/<id>`; 3 quán: `venue_no_tables:many`, message chứa `"3"`, href `#/venues`.
  - `test_admin_owner_status_hints` → khoá chủ quán: `venue_owner_disabled` đứng đầu; quán mới tạo (mật khẩu tạm): `venue_owner_temp_password`; quán SUSPENDED không được tính.
  - `test_admin_all_clear`.
- [ ] **Step 2: Chạy** `-k admin` → FAIL.
- [ ] **Step 3: Viết `admin_hints`**, cập nhật spec API, thêm bước smoke: admin có `venue_owner_temp_password` sau khi tạo quán (trước khi chủ quán đổi mật khẩu thì gọi bằng client admin), khách có `greeting`, chủ quán nhận `200`.
- [ ] **Step 4: Chạy** `.venv/Scripts/python -m pytest` → PASS; `.venv/Scripts/python scripts/manage_smoke.py` → mọi bước OK.
- [ ] **Step 5: Commit** `feat(manage): add admin reminders, API docs and smoke step for hints`.

### Task 5: Ảnh Tròn Vo

**Files:**
- Create: `docs/design/mascot/source/{wave,happy,remind,guide,warn,plead}.png` (Gemini vẽ, Claude chép từ thư mục `agy`)
- Create: `scripts/mascot_assets.py`
- Create: `apps/manage_web/src/assets/mascot/{wave,happy,remind,guide,warn,plead,head}.webp`
- Test: `apps/manage_api/tests/test_mascot_assets.py` (nằm trong `testpaths` hiện có)

**Interfaces:**
- Produces: `def cut_sticker(image: Image.Image, white_threshold: int = 235, outline_px: int = 6) -> Image.Image` (RGBA: nền trắng nối với mép ảnh thành trong suốt, chỉ giữ vùng liền lớn nhất, viền trắng `outline_px` quanh hình, cắt sát); `def head_crop(sticker: Image.Image, fraction: float = 0.55) -> Image.Image` (phần trên của hình); CLI `python scripts/mascot_assets.py --src docs/design/mascot/source --out apps/manage_web/src/assets/mascot` xuất WebP cao 256 px (head 96 px, cắt từ `wave`), chất lượng 90, giữ alpha.

- [ ] **Step 1: Vẽ ảnh nguồn (Gemini).** Mỗi mood một ảnh vuông, nền trắng thuần, toàn thân, tham chiếu `docs/design/mascot/concepts/concept-tronvo-v3.png` (giữ đốm mặt, mắt vàng, râu trắng, nét run, áo xanh nỉ cổ vàng, bi số 8 to). Tư thế theo bảng mood trong spec mục 3. Claude xem từng ảnh; ảnh lệch mẫu thì vẽ lại.
- [ ] **Step 2: Viết test hỏng** `test_cut_sticker_makes_background_transparent_with_white_outline`: ảnh 100×100 trắng có hình tròn đen bán kính 20 ở giữa → góc `alpha == 0`; tâm `alpha == 255` màu đen; điểm cách tâm 23 px là trắng đục (viền); `test_head_crop_keeps_top_part`: chiều cao kết quả ≈ 55% đầu vào.
- [ ] **Step 3: Chạy** `.venv/Scripts/python -m pytest apps/manage_api/tests/test_mascot_assets.py` → FAIL.
- [ ] **Step 4: Viết script**, chạy CLI để tạo 7 file WebP.
- [ ] **Step 5: Chạy test** → PASS. Claude xem các WebP trên nền sáng và nền tối (`--bg #e9f0ef` và `#0a2b2d`): không còn quầng trắng bẩn, viền đều.
- [ ] **Step 6: Commit** `feat(manage-web): add Tròn Vo sticker assets and generator script`.

### Task 6: Component web — ảnh, hook, thẻ thoại, tuỳ chọn tắt

**Files:**
- Modify: `apps/manage_web/src/api.ts` (thêm kiểu)
- Create: `apps/manage_web/src/mascotPrefs.ts`, `apps/manage_web/src/useHints.ts`, `apps/manage_web/src/ui/Mascot.tsx`, `apps/manage_web/src/ui/MascotHints.tsx`
- Modify: `apps/manage_web/src/style.css` (lớp `.tronvo-*`)
- Test: `apps/manage_web/src/mascot.test.tsx` (theo khung `mock()` của `m5b.test.tsx`)

**Interfaces:**
- Consumes: `GET /api/hints` (Task 2–4), ảnh Task 5.
- Produces:
  - `api.ts`: `type HintSeverity = 'warn' | 'remind' | 'info'`; `type MascotMood = 'wave' | 'happy' | 'remind' | 'guide' | 'warn' | 'plead'`; `interface Hint { id: string; kind: string; severity: HintSeverity; mood: MascotMood; message: string; action: { label: string; href: string } | null }`; `interface HintsResponse { server_time: string; hints: Hint[] }`.
  - `mascotPrefs.ts`: `venueDay(iso: string): string` (ngày `YYYY-MM-DD` theo `Asia/Ho_Chi_Minh`); `isMuted(userId: number): boolean`; `setMuted(userId: number, muted: boolean): void`; `snoozedIds(userId: number, day: string): Set<string>`; `snooze(userId: number, day: string, id: string): void`; `useMascotMuted(): [boolean, (muted: boolean) => void]` (đọc user từ `useAuth`, đồng bộ giữa component bằng sự kiện `window` `'tronvo-prefs'`). Khoá `localStorage`: `tronvo:muted:<userId>` = `"1"`; `tronvo:snooze:<userId>` = JSON `{ day, ids }`, ngày khác thì coi như rỗng.
  - `useHints.ts`: `useHints(): { hints: Hint[]; serverTime: string | null }` — tải khi mount, rồi mỗi `60_000` ms nếu `!document.hidden`; lỗi thì giữ danh sách cũ, không ném.
  - `Mascot.tsx`: `Mascot({ mood, size = 'full', className }: { mood: MascotMood; size?: 'full' | 'head'; className?: string })` → `<img alt="" ...>` (`size='head'` dùng `head.webp`).
  - `MascotHints.tsx`: `MascotHints()` — lọc mục đã "Để sau"; rỗng → `null`; không tắt → thẻ `.tronvo-card` (`role="status"`, `aria-live="polite"`) có ảnh mood của mục đầu, lời nhắc đầu, nút hành động (thẻ `<a className="btn btn-primary btn-sm">`), nút "Để sau", nút "Xem thêm (n)" mở danh sách các mục còn lại (mỗi mục có nút riêng); đã tắt → chỉ các mục `warn` dạng `.tronvo-alert` không có ảnh.

- [ ] **Step 1: Viết test hỏng** (`// @vitest-environment jsdom`, mock `fetch` trả `/api/hints`):
  - `shows the first hint with its action and a more toggle` → thấy message đầu, link có `href` đúng, nút `Xem thêm (2)`; bấm → thấy 2 message còn lại.
  - `snooze hides only that hint and survives remount` → bấm "Để sau" ở mục đầu → mục đó biến mất, mục kế lên đầu; unmount/render lại → vẫn ẩn.
  - `snooze resets on the next venue day` → snooze với `server_time` `2026-11-30T16:00:00Z`; render lại với `2026-11-30T17:30:00Z` (00:30 VN ngày 01/12) → mục hiện lại.
  - `muted shows only warn hints without the image` → `setMuted(id, true)`: không có `img`, chỉ thấy message severity `warn`.
  - `renders nothing when there are no hints or the request fails`.
  - `polls every minute only while visible` → `vi.useFakeTimers()`, tiến 60 s: gọi lại; đặt `document.hidden = true`, tiến 60 s: không gọi thêm.
- [ ] **Step 2: Chạy** `npm test -- mascot` (trong `apps/manage_web`) → FAIL.
- [ ] **Step 3: Viết các file** theo Interfaces; CSS: thẻ dùng `--surface`, `--line`; mục warn dùng `--warn-bg`/`--warn`; ảnh 88 px (mobile 64 px); hoạt ảnh `tronvo-pop` 300 ms chỉ trong `@media (prefers-reduced-motion: no-preference)`.
- [ ] **Step 4: Chạy** `npm test` → PASS; `npm run build` → không lỗi TypeScript.
- [ ] **Step 5: Commit** `feat(manage-web): add Tròn Vo hint card, polling hook and mute/snooze prefs`.

### Task 7: Gắn Tròn Vo vào trang

**Files:**
- Modify: `apps/manage_web/src/pages/customer/HomePage.tsx`, `pages/shop/ShopDashboardPage.tsx` (trước `<h1>Tổng quan bàn</h1>`), `pages/admin/AdminOverviewPage.tsx`
- Modify: `apps/manage_web/src/ui/components.tsx` (`EmptyState`, `ErrorState`, `ConfirmDialog`)
- Modify: `apps/manage_web/src/pages/customer/ProfilePage.tsx` (công tắc "Hiện Tròn Vo"), `apps/manage_web/src/pages/AppShell.tsx` (nút "Tắt Tròn Vo"/"Bật Tròn Vo" ở `sidebar-foot`)
- Test: `apps/manage_web/src/mascot.test.tsx`

**Interfaces:**
- Consumes: `MascotHints`, `Mascot`, `useMascotMuted` (Task 6).
- Quy tắc: `<MascotHints />` đặt đầu nội dung 3 trang, trong luồng trang. `EmptyState` hiện `Mascot mood="guide"` thay cho `FeltTable` khi không tắt (tắt thì giữ `FeltTable`); `ErrorState` hiện `Mascot mood="warn" size="head"` khi không tắt; `ConfirmDialog` khi `danger` hiện `Mascot mood="warn" size="head"` cạnh mô tả. Chữ hiện có giữ nguyên. Không có người dùng đăng nhập (trang đăng nhập) thì coi như không tắt.

- [ ] **Step 1: Viết test hỏng:**
  - `customer home, shop dashboard and admin overview show the hint card` → render `App` với từng vai (dùng `customer`, `owner`, admin) và mock `/api/hints`: thấy message.
  - `danger confirm dialog shows the warning mascot and keeps its text`.
  - `mute toggle in the sidebar hides mascot images across the app` → bấm "Tắt Tròn Vo": thẻ thoại và ảnh trong `EmptyState` biến mất; nhãn nút thành "Bật Tròn Vo".
  - `customer profile switch mutes Tròn Vo`.
- [ ] **Step 2: Chạy** `npm test -- mascot` → FAIL.
- [ ] **Step 3: Sửa các trang/component.**
- [ ] **Step 4: Chạy** `npm test` (mọi test cũ vẫn đạt, sửa test cũ chỉ khi đổi `EmptyState` làm đổi truy vấn ảnh) và `npm run build` → PASS.
- [ ] **Step 5: Commit** `feat(manage-web): show Tròn Vo on overview pages, empty/error states and danger dialogs`.

### Task 8: Kiểm chứng cuối (Claude)

- [ ] **Step 1:** `.venv/Scripts/python -m pytest` → PASS.
- [ ] **Step 2:** trong `apps/manage_web`: `npm test`, `npm run build` → PASS.
- [ ] **Step 3:** `.venv/Scripts/python scripts/manage_smoke.py` → mọi bước OK (gồm bước Tròn Vo).
- [ ] **Step 4:** Chạy API + web thật, đăng nhập 3 vai, xem trên trình duyệt: thẻ thoại đúng dữ liệu, nút dẫn đúng trang, "Để sau", tắt/bật; theme sáng và tối; rộng 375 px không cuộn ngang; thẻ không che nút tính tiền/check-in. Chụp ảnh làm bằng chứng.
- [ ] **Step 5:** Cập nhật `.agents/PROGRESS.md` (checkpoint + phần chưa kiểm chứng: chưa thử trên điện thoại thật, chưa có thông báo đẩy, chưa có nhắc theo camera, chưa đổi điểm lấy voucher).
- [ ] **Step 6: Commit** `docs: record Tròn Vo milestone evidence and limits`.
