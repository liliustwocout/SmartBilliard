# API phòng quản lý (`apps/manage_api`)

Tách biệt hoàn toàn với API phòng demo ([API_SPEC.md](API_SPEC.md)): cổng 8100, database `data/manage.db`, không dùng chung mã hay cấu hình.
OpenAPI sinh tự động tại `/docs` khi chạy. Tài liệu này ghi **vai trò được phép**, quy ước và các quy tắc nghiệp vụ.

## Quy ước chung

- **Xác thực:** cookie `sb_manage_session` (HttpOnly, SameSite=Lax; `Secure` khi `MANAGE_COOKIE_SECURE=true`), phiên hết hạn sau 12 giờ ở phía máy chủ (168 giờ / 7 ngày với tài khoản khách mời chơi thử).
  Mọi request **ghi** (`POST/PUT/PATCH/DELETE`) cần header `X-CSRF-Token` lấy từ `login`/`register`/`guest`/`me`, và `Origin` (nếu có) phải thuộc danh sách cho phép. Mọi object người dùng trả về đều có `is_guest: bool`.
- **Vai trò:** `platform_admin`, `owner`, `staff`, `customer`. Quyền kiểm tra ở backend trên từng endpoint. Thứ tự lỗi: chưa đăng nhập `401` → sai vai trò `403` → sai quán `404` (không lộ quán khác có tồn tại hay không).
- **Cô lập quán:** mọi đường `/api/venues/{venue_id}/...` chỉ cho người dùng thuộc đúng quán đó; admin nền tảng dùng nhóm `/api/admin`.
- **Thời gian/tiền:** UTC ISO 8601 (đuôi `Z`); VND số nguyên; **backend là nguồn thời gian, giá và tiền** (client không gửi giờ hay số tiền). "Ngày" của quán tính theo `MANAGE_TIMEZONE` (mặc định `Asia/Ho_Chi_Minh`).
- **Idempotency:** `open` (409 nếu bàn đang có phiên), `checkout` (gọi lại trả kết quả đã chốt, `duplicate: true`), `my/checkin` (1 lần/ngày), `spin` (1 kết quả/vé), tạo đặt bàn (chống trùng giờ bằng khoá ghi).
- **Lỗi:** `{"detail": "<thông báo tiếng Việt>"}`; `422` cho dữ liệu sai định dạng.
- **Dữ liệu nhạy cảm:** mật khẩu chỉ lưu dạng scrypt; mật khẩu tạm chỉ trả đúng một lần khi tạo/đặt lại; nhật ký audit không chứa mật khẩu/token.

## Công khai và xác thực

| Phương thức, đường dẫn | Vai trò | Ghi chú |
|---|---|---|
| `GET /api/health` | ai cũng gọi | `{status, app: "manage"}` |
| `GET /api/public/venues/{slug}` | ai cũng gọi | chỉ trả `name`, `slug`; quán tạm ngưng = 404 |
| `GET /api/public/guest` | ai cũng gọi | `{"enabled": bool, "venue_name": str \| null}`; chỉ bật khi `MANAGE_GUEST_VENUE_SLUG` được cấu hình và quán `ACTIVE` |
| `GET /api/public/guest/wheel` | ai cũng gọi | `{"prizes": [{id, name, kind, value}]}` của quán chơi thử, không có tỷ lệ/tồn kho; rỗng khi tắt hoặc chưa đủ ô |
| `POST /api/auth/login` | ai cũng gọi | `{login, password, venue_slug?}`; `venue_slug` chỉ cho khách. Khoá tài khoản 15 phút sau 5 lần sai; giới hạn `MANAGE_IP_MAX_ATTEMPTS` lần/5 phút/IP (lấy IP theo `MANAGE_TRUSTED_PROXIES`). Tài khoản khách mời (`guest-…`) không đăng nhập được bằng mật khẩu (401) |
| `POST /api/auth/register` | ai cũng gọi | khách tự đăng ký **trong một quán**; SĐT chuẩn hoá `0xxxxxxxxx`; dùng chung giới hạn theo IP với `login` |
| `POST /api/auth/guest` | ai cũng gọi | `{nickname}` (2–24 ký tự sau khi gộp khoảng trắng, không ký tự điều khiển Unicode `C*`); 201 cùng dạng `/api/auth/register` (`is_guest: true`), phiên 168 giờ, không áp throttle theo IP mà dùng trần toàn hệ thống theo giờ/ngày (`429`), 404 khi tắt, ghi audit `guest_joined`. Nếu tắt cấu hình hoặc đổi quán chơi thử, phiên khách mời cũ trả `401` |
| `GET /api/auth/me` | đã đăng nhập | trả thêm `csrf_token` và `is_guest` |
| `POST /api/auth/logout` | đã đăng nhập | |
| `POST /api/auth/change-password` | đã đăng nhập | thu hồi phiên ở thiết bị khác; gỡ cờ `must_change_password`; khi đang dùng mật khẩu tạm thì không cần `current_password`; khách mời bị từ chối (`403`) |
| `GET /api/venues/{venue_id}/audit` | chủ quán của đúng quán | nhật ký của quán, lọc `action`, `q`, `date_from`, `date_to`, `limit` ≤ 500; không gồm hoạt động chơi thử, không trả `detail` |

## Admin nền tảng (`/api/admin`, chỉ `platform_admin`)

| Đường dẫn | Ghi chú |
|---|---|
| `GET /overview` | số quán/tài khoản |
| `GET /analytics?days=7\|30\|90` | chỉ số tổng hợp: `venues_by_plan` (quán ACTIVE theo gói hiệu lực), `suspended`, `mrr` (tổng giá tháng theo gói của quán ACTIVE, chưa trừ giảm giá trả trước), `expiring_soon` (hạn trong 14 ngày), `expired`, `inactive` (không có phiên bắt đầu trong 7 ngày), `series` theo ngày giờ Việt Nam (`new_venues`, `sessions`, `new_customers`), `venues` (gói, hạn, phiên gần nhất, `sessions_30d`). Không trả tiền bán hàng của quán. `days` khác → `422` |
| `GET/POST /venues`, `GET/PATCH /venues/{id}` | tạo quán kèm chủ quán (mật khẩu tạm một lần), nhận `plan` (`BASIC`/`STANDARD`/`PREMIUM`, bỏ trống = `PREMIUM`) và `plan_expires_at` (ngày `YYYY-MM-DD`, không bắt buộc); `PATCH` đổi tên/`ACTIVE`↔`SUSPENDED` (tạm ngưng thu hồi mọi phiên), `plan`, `plan_expires_at` (`null` = bỏ hạn; đổi gói ghi audit `venue_plan_changed`). Thông tin quán có thêm `plan`, `plan_expires_at`, `effective_plan`, `features` |
| `POST /venues/{id}/owner/reset-password` | mật khẩu tạm mới, thu hồi phiên |
| `GET /venues/{id}/customers?q=` | tìm không dấu |
| `PATCH /users/{id}/status` | khoá/mở khoá chủ quán, nhân viên, khách (không áp dụng cho admin) |
| `GET /audit?limit=` | nhật ký hoạt động |

Quà chơi thử: `GET /api/admin/guest-wheel` trả `{enabled, venue_name, wheel_enabled, prizes, total_bp}`; `PUT` nhận `{wheel_enabled, prizes}` cùng luật với `PUT /wheel` của chủ quán, trả 404 khi chế độ chơi thử tắt.

## Gói của quán

Ba gói: `BASIC` (Cơ bản), `STANDARD` (Tiêu chuẩn), `PREMIUM` (Cao cấp); gói cao gồm gói thấp. Bảng tính năng ở `apps/manage_api/plans.py`. Gói hiệu lực = gói đã gán nếu chưa qua hết ngày `plan_expires_at` (giờ Việt Nam), ngược lại `BASIC`. CSDL cũ tự thêm cột với gói `PREMIUM`.

| Feature | Gói tối thiểu | Đường dẫn sau `/api/venues/{id}/` bị chặn |
|---|---|---|
| `staff_ops` | STANDARD | `shifts*`, `attendance*`, `my/attendance*`, `reports/timesheet*`, `handovers*`, `staff-settings`, `payroll*`, `my/payslips*` |
| `report_export` | STANDARD | `reports/export.csv` |
| `tax` | STANDARD | `tax/*` |
| `loyalty` | STANDARD | `my/game`, `my/checkin`, `my/spins*`, `game-settings`, `networks`, `wheel`, `checkin-code`, `game-stats` |
| `booking` | STANDARD | `booking-settings`, `opening-hours`, `availability`, `bookings*`, `my/bookings*` |
| `matches` | STANDARD | `matches*`, `my/matches`, `leaderboard`, `match-settings`, `tables/{id}/qr*`, `tables/by-code/*` |
| `camera_ai` | PREMIUM | `alert-settings`, `alerts*`, `highlights*`, `my/highlights`, `matches/{id}/highlights`, `edge-agents*`; Edge agent (`/api/edge/*`) của quán thiếu gói cũng bị chặn |

Thiếu gói → `403` `{"detail": "...", "code": "plan_required", "feature": "...", "required_plan": "..."}`. Quầy (bàn, mở bàn, tính tiền, món, khách tại quầy, lịch sử, báo cáo doanh thu, tài khoản nhân viên) dùng được ở mọi gói; hạ gói không đụng phiên đang chơi. `GET /api/auth/me`, `GET /api/venues/{id}` có `venue.features`; `GET /api/public/venues/{slug}` có `features`.

## Vận hành quán (`/api/venues/{venue_id}`)

Ký hiệu: **O** chủ quán, **S** nhân viên, **C** khách.

| Đường dẫn | Vai trò | Ghi chú |
|---|---|---|
| `GET /` | mọi vai trò trong quán, admin | thông tin quán |
| `GET /tables` | O S | kèm phiên đang chạy, tiền tạm tính do máy chủ tính; phiên mở từ lịch đặt có `prepaid` (cọc đã trả), `deposit_applied`, `amount_due` |
| `PATCH /sessions/{id}/prepaid` | O / S(`checkout`) | `{amount}` ≥ 0: tổng tiền khách trả trước tại quầy của phiên đang chơi; `POST /tables/{id}/open` nhận `prepaid`; phiên trả `prepaid`, `collect_now` (thu thêm), `change_due` (trả lại); hoá đơn và doanh thu không đổi |
| `PATCH /sessions/{id}/items/{item_id}` | O / S(`operate_tables`) | `{quantity}` 0..99: đổi số lượng món đã gọi (0 = bỏ dòng), audit `item_quantity_changed` |
| `POST /tables`, `PATCH /tables/{id}` | O | giá giờ 0–10.000.000; không ngừng dùng bàn đang chơi |
| `POST /tables/{id}/open` | O / S(`operate_tables`) | chốt giá giờ (`rate_snapshot`); 409 nếu đã có phiên; truyền `prepaid > 0` yêu cầu thêm quyền `checkout`; kiểm tra đã vào ca nếu bật `require_clock_in_to_operate` |
| `POST /sessions/{id}/move` | O / S(`operate_tables`) | `{table_id}`: chuyển phiên ACTIVE sang bàn trống cùng quán; giữ `started_at`, `rate_snapshot` (giá lúc mở bàn), món, trả trước; 400 cùng bàn, 409 bàn bận/ngừng/phiên đã chốt; audit `session_moved` |
| `GET /sessions/{id}/quote?voucher_id=` | O / S(`operate_tables`) | xem trước tiền, món, cọc, voucher khả dụng |
| `POST /sessions/{id}/checkout` | O / S(`checkout`) | `{payment_method: cash\|transfer, voucher_id?}`; làm tròn lên theo phút; trừ voucher rồi cọc |
| `POST /sessions/{id}/void` | O / S(`void_session`) | chỉ phiên đang chơi, bắt buộc lý do; ghi audit và bắn Telegram nếu bật |
| `PATCH /sessions/{id}/start` | O / S(`backdate_session`) | lùi giờ bắt đầu tối đa 24 giờ; ghi audit và bắn Telegram nếu bật |
| `POST/DELETE /sessions/{id}/items`, `PATCH /sessions/{id}/customer` | O / S(`operate_tables`) | chỉ khi phiên còn `ACTIVE` |
| `GET /sessions/{id}/invoice` | O / S(`checkout`) | chỉ phiên đã thanh toán |
| `GET /sessions` | O / S(`view_today_revenue`\|`view_reports`) | nhân viên chỉ thấy hôm nay (trừ khi có `view_reports`); kèm `opened_by_name`, `closed_by_name`; hỗ trợ lọc `staff_id`, `status`, `table_id`, `date_from`, `date_to` |
| `GET /revenue/today` | O / S(`view_today_revenue`) | doanh thu hôm nay (giờ của quán) |
| `GET /products` | O S | có `tax_group` |
| `POST /products`, `PATCH /products/{id}` | O / S(`manage_menu`) | `tax_group`: `SERVICE`\|`FOOD_SERVICE`\|`GOODS`\|`null`; PATCH gửi `null` là bỏ nhóm. Nhóm được chụp vào dòng hoá đơn lúc thêm món; dòng cũ chưa có bản chụp dùng nhóm hiện tại của món |
| `GET /customers`, `POST /customers`, `PATCH /customers/{id}/status`, `POST /customers/{id}/reset-password` | đọc: O S; tạo: O / S(`manage_customers`); khoá/reset: O | khách tạo tại quầy nhận mật khẩu tạm |

## Quản lý nhân viên, phân quyền, ca làm, chấm công & giao ca (`/api/venues/{venue_id}`)

- **Phân quyền chi tiết (tương thích ngược):** lưu ở bảng riêng `staff_profiles` (giữ nguyên schema `users`). Có 3 chức danh mẫu: `attendant` (Phục vụ: `operate_tables`, `manage_bookings`, `manage_matches`), `cashier` (Thu ngân — mặc định cho nhân viên cũ: thêm `checkout`, `manage_customers`, `view_today_revenue`), `shift_manager` (Quản lý ca: thêm `void_session`, `view_reports`), cộng `custom` khi chủ quán bật/tắt thêm quyền (`backdate_session`, `manage_menu`). `/api/auth/me` và `/api/auth/login` trả kèm `permissions` và `position` cho `owner`/`staff`.
- **Tính công & lương tham chiếu:** 3 hình thức (`per_shift` mặc định theo ca cố định, `monthly` lương cứng tháng, `hourly` theo phút thực tế làm tròn tới 1.000 ₫), cho phép `wage_rate = 0` nếu chỉ chấm công. Mức lương được chốt snapshot lúc vào ca.

| Đường dẫn | Vai trò / Quyền | Ghi chú |
|---|---|---|
| `GET /staff?q=&status=&position=` | O | tìm không dấu theo tên/login/SĐT; trả thêm hồ sơ, phân quyền, `is_locked_login`, `active_sessions_count`, `last_seen_at`, `on_shift` |
| `POST /staff`, `PATCH /staff/{id}` | O | tạo/cập nhật hồ sơ, chức danh, mức lương, phân quyền, khoá/mở khoá (khoá thu hồi mọi phiên) |
| `POST /staff/{id}/reset-password` | O | đặt mật khẩu tạm mới, thu hồi mọi phiên |
| `POST /staff/{id}/unlock` | O | mở khoá đăng nhập sai (`locked_until`) mà không phải đổi mật khẩu |
| `POST /staff/{id}/revoke-sessions` | O | ép đăng xuất nhân viên khỏi mọi thiết bị |
| `GET/PUT /staff-settings` | O | `attendance_mode` (`any`\|`wifi`), dung sai đi trễ/về sớm, `require_clock_in_to_operate`, `handover_variance_alert_vnd` |
| `GET/POST /shifts/templates`, `PATCH /shifts/templates/{tid}` | đọc: O S; ghi: O | khung ca mẫu hỗ trợ qua nửa đêm (`end_minute <= 1800`) |
| `GET/POST /shifts/schedules`, `POST /shifts/schedules/copy-week`, `DELETE /shifts/schedules/{sid}` | đọc: O S; ghi: O | phân ca tuần, chống trùng giờ kể cả ca qua đêm, chép lịch từ tuần trước; chặn xoá ca đã chấm công |
| `GET /my/attendance/status`, `POST /my/attendance/clock-in`, `POST /my/attendance/clock-out` | S (đọc: O S) | chấm công vào/tan ca; xác minh IP qua `VenueNetwork` khi `attendance_mode=wifi`; tối đa 1 ca `OPEN`/nhân viên (unique partial index + atomic `UPDATE`) |
| `GET /attendance`, `POST /attendance/manual`, `PATCH /attendance/{aid}` | đọc: O S; ghi: O | chủ quán xem toàn bộ, chấm công hộ hoặc sửa giờ (bắt buộc `adjust_reason`, ghi audit); ghi trả thêm `payroll_locked` khi kỳ lương của ngày đó đã chốt |
| `GET /reports/timesheet`, `GET /reports/timesheet.csv` | O | tổng hợp bảng công & tạm tính lương chính (lương tháng = đơn giá ÷ ngày công chuẩn × số ngày làm); CSV UTF-8 BOM chống chèn công thức |
| `GET/PUT /payroll/settings` | O | `region` (`"1"`..`"4"`), `holidays` (danh sách `YYYY-MM-DD`, tối đa 60) |
| `GET/PUT /payroll/staff/{uid}` | O | thông tin tính lương: `contract` (`none`\|`lt1m`\|`m1_3`\|`ge3m`), `full_time`, `standard_days`, `insured`, `insurance_salary`, `dependants`, `no_withholding`, `night_included`; mức đóng dưới mức tối thiểu → 400 |
| `GET /payroll/{yyyy-mm}` | O | kỳ `DRAFT` tính lại từ chấm công, không ghi CSDL; kỳ `FINALIZED`/`PAID` đọc bản chụp. Trả `totals`, `issues` (`block`\|`warn`), `items`, `rules`, `rules_verified`. Trước `2026-07` hoặc tháng chưa tới → 400 |
| `PATCH /payroll/{yyyy-mm}/entries/{uid}` | O | chỉ gửi phần đổi: `paid_leave_days`, `add_rest_dates`, `remove_rest_dates`, `approve`, `unapprove` (khoá `log_id:loại:ngày:phút_đêm:phút`, lấy nguyên từ `overtime[].key`; sửa giờ công làm khoá cũ hết hiệu lực) |
| `POST /payroll/{yyyy-mm}/adjustments`, `DELETE .../{id}` | O | `kind`: `BONUS`, `ALLOWANCE`, `CORRECTION` (được âm), `ADVANCE`, `DAMAGE`; hai loại `CORRECTION`, `DAMAGE` bắt buộc ghi lý do. Không có loại phạt tiền |
| `POST /payroll/{yyyy-mm}/finalize` | O | `{acknowledged: [issues[].id]}` là các lưu ý chủ quán đã xem; còn việc phải xử lý → 409 `payroll_blocked`, còn lưu ý chưa xác nhận → 409 `payroll_warnings`, đều kèm `issues`; gọi đồng thời chỉ một lần thành công |
| `POST /payroll/{yyyy-mm}/reopen`, `.../mark-paid` | O | mở lại kỳ `FINALIZED` cần `reason`; kỳ `PAID` không mở lại; chưa hết tháng thì `mark-paid` → 409. Mọi thao tác ghi audit, không ghi số tiền |
| `GET /payroll/{yyyy-mm}/export.xlsx`, `export.docx`, `payslips.docx?user_id=` | O | bảng lương Excel (3 trang), bảng ký nhận A4 ngang, phiếu lương mỗi người một trang; kỳ nháp có dòng "BẢN NHÁP"; `Cache-Control: no-store` |
| `GET /my/payslips`, `GET /my/payslips/{yyyy-mm}.docx` | S | chỉ phiếu đã chốt của chính mình, không có phần quán đóng |
| `GET/PUT /tax/profile` | O | `taxpayer_name`, `tax_code`, `business_address`, `pit_method` (`REVENUE`\|`INCOME`), `reduction_confirmed` |
| `GET /tax/{year}` | O | ước tính thuế hộ kinh doanh, từ 2026 tới năm hiện tại, ngoài khoảng → 400. Năm 2026 `computed=false`, chỉ có tổng doanh thu. Trả `months`, `revenue` (theo nhóm thuế), `total_vnd`, `threshold_vnd`, `estimate`, `projected_estimate`, `forecast`, `paid`, `due` (âm là nộp thừa), `deadlines` (trong tháng 1 gồm cả hạn chưa qua của năm trước), `forecast.deadlines` (hạn của quý dự kiến vượt mốc), `rules_verified`. Còn món chưa phân nhóm thì `estimate` và `due` là `null`, món nằm trong `unclassified` |
| `POST /tax/revenue-entries`, `DELETE .../{id}` | O | doanh thu ngoài app: `month`, `tax_group`, `amount` (được 0), `note`; trả lại số liệu cả năm |
| `POST /tax/cost-entries`, `DELETE .../{id}` | O | chi phí: `month`, `category` (`RENT`\|`UTILITIES`\|`PURCHASE`\|`REPAIR`\|`OTHER`), `amount`, `has_invoice`, `note`; chỉ chi phí có hoá đơn và lương đã chốt được trừ |
| `POST /tax/payments`, `DELETE .../{id}` | O | thuế đã nộp, chỉ ghi lại, không chuyển tiền: `year`, `quarter`, `tax` (`VAT`\|`PIT`), `amount`, `paid_on`, `note` |
| `GET /tax/{year}/export.xlsx`, `export.docx?quarter=1..4` | O | Excel 3 trang (doanh thu theo tháng, cách tính, hoá đơn) và bảng kê Word; quý chưa tới → 400. **Không phải tờ khai chính thức**; app không nộp thay. `Cache-Control: no-store`. Audit `tax_entry_changed`, `tax_profile_updated`, `tax_exported` không ghi số tiền |
| `GET /handovers/current`, `POST /handovers/open`, `POST /handovers/{hid}/close`, `GET /handovers`, `POST /handovers/{hid}/review` | mở/chốt/xem: O / S(`checkout`); duyệt: O | mô hình **1 két thu ngân chung theo quán** (unique partial index `status = 'OPEN'` theo `venue_id`); tự tổng hợp tiền mặt/chuyển khoản trong ca; phát cảnh báo Telegram `SHIFT_CASH_VARIANCE` nếu `|variance_vnd| > handover_variance_alert_vnd` |

## Đặt bàn và cọc giả lập

Cọc đi qua `PaymentProvider`; hiện chỉ có `mock` (**không thu tiền thật**, `MANAGE_PAYMENT_PROVIDER=mock`).

| Đường dẫn | Vai trò | Ghi chú |
|---|---|---|
| `GET/PUT /booking-settings` | đọc: O S C; ghi: O | cọc, thời gian giữ chỗ, hạn hoàn cọc, thời gian chờ khách |
| `GET/PUT /opening-hours` | đọc: O S C; ghi: O | giờ mở cửa theo thứ (`weekday` 0=Thứ 2…6=Chủ nhật, giờ quán), bước 30 phút, `0 <= open_minute < close_minute <= 1800` (cho phép qua nửa đêm), cờ `closed`; mặc định 07:00–22:00 (`is_default: true` khi chưa cài). `PUT` nhận đủ 7 ngày, không tự huỷ lịch đã có, trả thêm `outside_bookings` (số lịch `PENDING` còn hạn / `CONFIRMED` sắp tới nằm ngoài giờ mới) và ghi audit `opening_hours_updated` |
| `GET /availability?date=` | C | khoảng bận của từng bàn (không lộ ai đặt), kèm `open_windows` (UTC), `closed_today`, `next_open_date`, `hours_text` |
| `GET/POST /my/bookings` | C | bước 30 phút, tối đa 14 ngày tới, tối đa 3 lịch chưa diễn ra; `POST` trả `400` nếu lịch không nằm trọn trong một ca mở cửa (hoặc ngày nghỉ; chỉ áp dụng đặt online, không chặn quầy mở bàn); khách mời đi theo nhánh mô phỏng, xem "Bản chơi thử" |
| `POST /my/bookings/{id}/deposit/mock-pay` | C | giả lập trả cọc → `CONFIRMED`; giữ chỗ quá hạn → `EXPIRED` |
| `POST /my/bookings/{id}/cancel` | C | trước hạn hoàn cọc: hoàn; muộn: mất cọc |
| `GET /my/sessions` | C | lịch sử chơi của chính mình |
| `GET /bookings`, `POST /bookings/{id}/check-in\|no-show\|cancel` | O S | `GET` mặc định (`scope=upcoming`): lịch chờ cọc/đã nhận trong 3 giờ gần đây và mọi lịch `CONFIRMED` chưa xử lý (kể cả quá giờ hẹn); nhận bàn ≥ 30 phút trước giờ hẹn mở phiên gắn lịch; quầy huỷ luôn hoàn cọc |

## Gamification

| Đường dẫn | Vai trò | Ghi chú |
|---|---|---|
| `GET/PUT /game-settings` | O | chế độ check-in, điểm, mốc chuỗi ngày, thưởng đảm bảo tối thiểu/tối đa mỗi ngày |
| `GET/PUT /networks` | O | IP/CIDR của quán (tối đa 10; từ chối dải quá rộng) |
| `GET/PUT /wheel` | O | tổng tỷ lệ đúng 100%, cần ô "chúc may mắn" |
nKhách chơi thử không dùng và không làm đổi kế hoạch thưởng theo ngày (không đảm bảo, không giới hạn số quà/ngày); tỷ lệ và tồn kho vẫn áp dụng. Thống kê "lượt quay hôm nay" vì vậy không đếm khách chơi thử.
| `GET /game-stats` | O | check-in/quay hôm nay, thưởng đảm bảo đã phát |
| `GET /checkin-code` | O S | mã đổi theo chu kỳ (kỳ trước vẫn dùng được thêm một kỳ) |
| `GET /my/game`, `POST /my/checkin`, `POST /my/spins/{ticket_id}/spin` | C | kết quả quay do máy chủ quyết định bằng `secrets`. Khách mời có `needs_code: false` và check-in qua luôn (`method: "guest"`) với mọi `checkin_mode`, kể cả `off`. Khi hôm nay đã check-in, khách mời gửi `{"extra_day": true}` để giả lập thêm một ngày liền trước (cộng chuỗi, điểm, một lượt quay; tối đa 30 ngày, sau đó `409`). Khách thường bị bỏ qua trường này |

## Báo cáo (chủ quán & nhân viên có quyền `view_reports`)

| Đường dẫn | Ghi chú |
|---|---|
| `GET /reports/revenue?date_from&date_to&group=day\|week\|month` | tối đa 366 ngày; doanh thu = tổng hoá đơn (sau voucher, trước trừ cọc) theo ngày chốt phiên; kèm `by_table`, `by_staff` (hiệu suất mở/chốt/huỷ/thu theo nhân viên), `top_items`, `sessions_by_start_hour` |
| `GET /reports/export.csv?date_from&date_to` | **chỉ chủ quán (`owner`)**; UTF-8 có BOM; ô bắt đầu bằng `= + - @` được thêm dấu nháy để chống chèn công thức; ghi audit `report_exported` |

## Lời nhắc Billy (`GET /api/hints`)

- **Mục đích:** trả về danh sách lời nhắc theo ngữ cảnh cho linh vật **Billy**.
- **Xác thực và phạm vi:** mọi người dùng đã đăng nhập (`platform_admin`, `owner`, `staff`, `customer`); quán được lấy trực tiếp từ tài khoản (không nhận tham số `venue_id`). Tài khoản đang bắt buộc đổi mật khẩu (`must_change_password = true`) nhận danh sách rỗng `[]`.
- **Đảm bảo chỉ đọc:** chỉ thực hiện truy vấn `SELECT`, tuyệt đối không ghi DB (không tạo bản ghi cài đặt mặc định, không tự quét hay đổi trạng thái vé quay/voucher/đặt bàn quá hạn).
- **Định dạng trả về:** `{"server_time": "<UTC ISO 8601 đuôi Z>", "hints": [{"id", "kind", "severity", "mood", "message", "action"}]}` (với `action` là `{"label", "href"}` hoặc `null`).
- **Thứ tự và giới hạn:** sắp xếp theo mức độ `warn` > `remind` > `info`, sau đó theo độ gấp (thời điểm sớm hơn trước, không có thời điểm xếp sau), lấy tối đa **5** lời nhắc.

| Vai trò | `kind` | Mức độ / biểu cảm | Điều kiện & ngưỡng |
|---|---|---|---|
| C | `booking_pending_deposit` | `warn` / `warn` | lịch `PENDING` còn hạn giữ chỗ |
| C | `booking_soon` | `remind` / `remind` | lịch `CONFIRMED` sắp bắt đầu trong **60 phút** và chưa kết thúc |
| C | `streak_at_risk` | `remind` / `remind` (`plead` từ **18:00** giờ quán) | check-in khả dụng, hôm nay chưa check-in và chuỗi ≥ 2 ngày |
| C | `checkin_today` | `remind` / `remind` | check-in khả dụng, hôm nay chưa check-in và chuỗi < 2 ngày |
| C | `spin_ticket` | `remind` / `happy` | vòng quay bật, đủ điều kiện và có vé `UNUSED` còn hạn |
| C | `voucher_expiring` | `remind` / `plead` | voucher `UNUSED` sắp hết hạn trong **24 giờ** |
| C | `greeting` | `info` / `wave` | lời chào theo buổi (luôn xếp sau cùng, `action: null`) |
| O S | `booking_table_busy` | `warn` / `warn` | lịch `CONFIRMED` bắt đầu trong **30 phút** nhưng bàn đang có phiên `ACTIVE` |
| O S | `booking_noshow_ready` | `warn` / `warn` | lịch `CONFIRMED` đã quá giờ hẹn + thời gian chờ (`noshow_grace_minutes`) |
| O S | `booking_due` | `remind` / `remind` | lịch `CONFIRMED` trong khoảng **15 phút** trước giờ hẹn đến trước ngưỡng không đến |
| O S | `long_session` | `remind` / `remind` | phiên `ACTIVE` đã mở quá **300 phút** |
| O | `setup_checkin_wifi` | `warn` / `warn` | chế độ check-in cần wifi nhưng chưa cài đặt dải IP mạng |
| O | `setup_wheel` | `warn` / `warn` | vòng quay đang bật nhưng chưa đủ điều kiện hoạt động |
| O | `setup_tables` | `info` / `guide` | quán chưa có bàn nào |
| O | `setup_menu` | `info` / `guide` | quán đã có bàn nhưng chưa có món nào trong menu |
| O | `staff_open_shift_long` | `warn` / `warn` | nhân viên có ca chấm công `OPEN` quá **14 giờ** nghi quên tan ca |
| O | `handover_pending_review` | `remind` / `remind` | biên bản giao ca `SUBMITTED` bị lệch tiền két chờ chủ quán đối soát |
| O | `tax_threshold` | `info` (70%), `remind` (90%), `warn` (100%) | từ năm 2027, gói có `tax`: doanh thu năm chạm **70%**, **90%**, **100%** mốc phải nộp thuế; mở `#/tax` |
| O | `staff_temp_password` | `info` / `guide` | nhân viên `ACTIVE` chưa đổi mật khẩu tạm |
| S | `shift_clock_in_due` | `remind` / `remind` | có lịch phân ca sắp tới (trước 15 phút – sau 120 phút) chưa chấm công vào ca |
| S | `shift_clock_out_due` | `remind` / `remind` | ca chấm công `OPEN` đã quá giờ kết thúc ca phân ≥ 15 phút (hoặc mở ≥ 12 giờ) |
| O S | `all_clear` | `info` / `happy` | không có lời nhắc nào ở trên (`action: null`) |
| Admin | `venue_owner_disabled` | `warn` / `warn` | quán `ACTIVE` có chủ quán (`owner` nhỏ nhất) đang bị khoá (`DISABLED`); gom nhóm `many` nếu ≥ 2 quán |
| Admin | `venue_owner_temp_password` | `remind` / `remind` | quán `ACTIVE` có chủ quán `ACTIVE` chưa đổi mật khẩu tạm; gom nhóm `many` nếu ≥ 2 quán |
| Admin | `venue_no_tables` | `info` / `guide` | quán `ACTIVE` chưa có bàn nào; gom nhóm `many` nếu ≥ 2 quán |
| Admin | `all_clear` | `info` / `happy` | không có mục nào ở trên (`action: null`) |

## Cấu hình môi trường

`MANAGE_DATABASE_URL`, `MANAGE_TIMEZONE`, `MANAGE_API_PORT`, `MANAGE_WEB_PORT`, `MANAGE_COOKIE_SECURE`, `MANAGE_ALLOWED_HOSTS`, `MANAGE_EXTRA_ORIGINS`,
`MANAGE_PAYMENT_PROVIDER` (chỉ `mock`), `MANAGE_TRUSTED_PROXIES` (CIDR của reverse proxy được tin `X-Forwarded-For`),
`MANAGE_IP_MAX_ATTEMPTS` (mặc định 30, ≥ 1), `MANAGE_GUEST_VENUE_SLUG` (mặc định rỗng/tắt), `MANAGE_GUEST_MAX_PER_HOUR` (mặc định 300, ≥ 1), `MANAGE_GUEST_MAX_PER_DAY` (mặc định 2000, ≥ 1). Giá trị sai làm máy chủ **không khởi động**.
Highlight storage: `MANAGE_HIGHLIGHT_STORAGE_DIR` (mặc định `data/manage_highlights`), `MANAGE_HIGHLIGHT_TTL_DAYS` (mặc định 7), `MANAGE_HIGHLIGHT_MAX_CLIP_MB` (mặc định 15), `MANAGE_HIGHLIGHT_MAX_VENUE_MB` (mặc định 500).

## QR Matching & Xếp hạng Elo (`/api/venues/{id}/...` & `/api/public/tables/{code}`)
- `GET /api/public/tables/{code}`: trả `venue_id`, `venue_name`, `venue_slug`, `table_id`, `table_name`, `table_type`, `allow_friendly`, `guest_enabled` (không lộ dữ liệu người chơi).
- `GET /api/venues/{id}/match-settings` (`owner`/`staff`), `PUT /api/venues/{id}/match-settings` (`owner`, audit `match_settings_changed`): bật/tắt `allow_friendly` và `allow_guest_qr` (cho phép khách quét QR vào chơi nhanh không cần SĐT qua `POST /api/auth/guest` kèm `venue_slug`; khách QR-only bị chặn check-in/quay thưởng với 403).
- `GET /api/venues/{id}/tables/{table_id}/qr` (owner/staff), `POST .../qr/rotate` (owner, audit `table_qr_rotated`).
- `GET /api/venues/{id}/tables/by-code/{code}`: tra cứu bàn + trận đang mở trên bàn (sau khi tự hết hạn phòng chờ 15 phút và tự chốt `PENDING_CONFIRM` quá 5 phút); `table` trả kèm `allowed_game_types` phù hợp với `table_type`, kèm `allow_friendly`.
- `GET /api/venues/{id}/matches/open`, `POST /api/venues/{id}/matches`, `POST /api/venues/{id}/matches/{mid}/join`, `POST /api/venues/{id}/matches/join-by-code`: ghép trận; 1 bàn tối đa 1 trận hoạt động (`one_active_match_per_table`); khách thử nền tảng (`is_trial`) đi theo nhánh mô phỏng (xem "Bản chơi thử"), khách chơi nhanh QR tại quán chỉ chơi `friendly`; `POST /matches` kiểm tra `allow_friendly` và `game_type` khớp `table_type` (`pool` → `pool_8`/`pool_9`/`pool_10`, `carom` → `carom`, `snooker` → `snooker`, `other` → tất cả; trả 400 nếu không phù hợp).
- `PATCH /api/venues/{id}/matches/{mid}/score`, `POST .../submit` (nhập thẳng tỷ số cuối cùng, đặt `confirm_deadline_at = +5 phút`), `POST .../confirm` (idempotent, cộng Elo tổng quán & Elo theo bộ môn qua `match_rating_ledger`, tối đa 3 trận ranked/cặp/ngày), `POST .../dispute`, `POST .../cancel`. `match_view` trả thêm `discipline`, `rating_status` (`applied` | `friendly` | `guest` | `daily_pair_cap`) và `player.tier`.
- `GET /api/venues/{id}/leaderboard` (`discipline=all|pool|carom|snooker`, `q`, `limit`, `offset`; trả `total`, `has_more`, `tier`, `win_rate`, bảo đảm `me.rank == item.rank`), `GET /api/venues/{id}/my/matches` (kèm `rank`, `tier`, `win_rate`, `by_discipline`), `GET /api/venues/{id}/matches` (owner/staff), `POST /api/venues/{id}/matches/{mid}/resolve` (owner/staff, audit), `POST /api/venues/{id}/matches/{mid}/correct` (owner, audit `match_corrected_completed` / `match_voided_completed`, tính lại toàn bộ Elo quán theo thứ tự thời gian).

## Highlight Edge ↔ Cloud
- `GET|POST /api/venues/{id}/edge-agents`, `PATCH /api/venues/{id}/edge-agents/{aid}` (owner): tạo khoá Edge (hiện 1 lần, lưu SHA-256), bật/tắt `highlight_enabled` (tắt mặc định) hoặc thu hồi khoá.
- `GET /api/venues/{id}/highlights/availability`, `POST /api/venues/{id}/highlights/request` (202 `QUEUED`; `customer` phải đang trong trận trên bàn; cooldown 15 giây & 15 clip/giờ/bàn; TTL 7 ngày).
- `GET /api/venues/{id}/highlights` (quầy), `GET /my/highlights` (khách), `GET /matches/{mid}/highlights`, `GET /highlights/{cid}/video` (`FileResponse` hỗ trợ HTTP Range 206), `POST /highlights/{cid}/share`, `DELETE /highlights/{cid}`.
- `GET /api/public/highlights/{share_token}`, `GET /api/public/highlights/{share_token}/video`: xem & tải công khai khi bật chia sẻ và chưa hết hạn.
- Edge outbound (`Authorization: Bearer <edge_key>`): `GET /api/edge/highlight-jobs` (claim atomic `QUEUED` → `PROCESSING`), `POST /api/edge/highlight-jobs/{id}/upload` (stream `video/mp4` thô, kiểm tra magic bytes `ftyp` + giới hạn dung lượng), `POST /api/edge/highlight-jobs/{id}/fail`.

## Bản chơi thử (tài khoản `guest-…`)
Khách mời gọi **cùng các endpoint của khách** và nhận cùng dạng JSON, nhưng đặt bàn, cọc, trận đấu, Elo, highlight và lịch sử chơi là **mô phỏng**, lưu riêng trong bảng `guest_trials` (một dòng JSON mỗi khách, giữ 20 mục mới nhất mỗi loại). Không có dòng nào vào `bookings`, `matches`, `player_ratings`, `play_sessions` hay `venue_highlight_clips`, nên quầy, bảng xếp hạng thật, lịch bàn và báo cáo không thấy. Check-in, điểm, lượt quay và voucher vẫn ở bảng gamification của quán thử; `GET /game-stats` và `GET /customers` bỏ qua tài khoản khách mời.

Điều kiện được bỏ qua: giờ mở cửa, trùng giờ, giới hạn số lịch; mã QR bàn (mã bất kỳ mở được một bàn); đối thủ (máy); camera và máy Edge (video minh hoạ dựng sẵn `apps/manage_api/assets/trial_highlight.mp4`, `READY` sau 3 giây). Quán thử chưa có bàn thì dùng 3 bàn ảo (id âm). `GET /leaderboard` trả thêm `sample: true` cùng các cơ thủ mẫu.

Nút giả lập, chỉ khách mời (khách thường `403`):

| Endpoint | Việc |
|---|---|
| `POST /my/trial/matches/{id}/opponent-join \| opponent-submit \| opponent-confirm \| staff-resolve` | thay đối thủ hoặc quầy |
| `POST /my/trial/bookings/{id}/check-in \| checkout` | quầy nhận bàn; tính tiền (trừ cọc, tự dùng một voucher còn hạn) |
| `POST /my/trial/sessions` | thêm một lượt chơi 60 phút đã tính tiền |

## Cảnh báo vận hành qua Telegram Bot API
- Biến môi trường tuỳ chọn trên Manage API: `MANAGE_TELEGRAM_BOT_TOKEN`, `MANAGE_TELEGRAM_BOT_USERNAME`, `MANAGE_TELEGRAM_WEBHOOK_SECRET`, `MANAGE_TELEGRAM_API_BASE`. Thuần thư viện chuẩn `urllib.request`, không thêm dependency vào `requirements-manage.txt`.
- Cấu hình & kênh theo quán (chỉ `owner`):
  - `GET|PUT /api/venues/{id}/alert-settings`: bật/tắt cảnh báo (tắt mặc định) theo từng sự kiện (`notify_unbilled`, `notify_camera_offline`, `notify_session_void`, `notify_start_backdate`, `notify_match_dispute`), `include_snapshot`, `cooldown_seconds` (`30..86400`), kèm trạng thái bot.
  - `GET /api/venues/{id}/alerts/channels`, `POST .../telegram/link` (tạo mã liên kết `t.me/<bot>?start=<code>` hiệu lực 10 phút), `POST .../telegram/sync` (đối soát `getUpdates` 1 chạm cho môi trường localhost), `POST .../telegram/manual` (thêm trực tiếp bằng `chat_id`), `PATCH|DELETE .../channels/{cid}`.
  - `POST /api/venues/{id}/alerts/test` (503 nếu chưa có bot token, 409 nếu chưa có kênh `ACTIVE`), `GET /api/venues/{id}/alerts/deliveries`.
- Webhook Telegram: `POST /api/webhooks/telegram` — xác thực `X-Telegram-Bot-Api-Secret-Token` bằng `hmac.compare_digest` (403 nếu sai), tự kích hoạt kênh `PENDING` khi nhận `/start <code>`.
- Edge Alert Relay: `POST /api/edge/alerts` (`Authorization: Bearer <edge_key>`, 202 Accepted) — nhận `UNBILLED_PLAY_ALERT`, `CAMERA_OFFLINE`, `CAMERA_RECOVERED` (kèm ảnh JPEG base64 ≤ 400 KB nếu bật), tự giữ tiền tố `[MÔ PHỎNG]` / `[VIDEO DEMO]` và phát qua Telegram của quán.
- Hook vận hành tự động (bất đồng bộ): `POST /sessions/{id}/void` (`SESSION_VOIDED`), `PATCH /sessions/{id}/start` (`SESSION_START_BACKDATED`), `POST /matches/{id}/dispute` (`MATCH_DISPUTED`).
