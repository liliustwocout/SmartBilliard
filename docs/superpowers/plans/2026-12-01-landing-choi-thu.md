# Trang giới thiệu và chơi thử — kế hoạch code

**Goal:** Người lạ quét QR, đọc trang giới thiệu, gõ biệt danh, check-in và quay thưởng.

**Architecture:** Khách mời là `User(role="customer")` có `login` dạng `guest-<12 hex>` và `password_hash="!guest"` (không bao giờ khớp), chỉ ở quán `MANAGE_GUEST_VENUE_SLUG`. Không đổi bảng dữ liệu. Web thêm trang giới thiệu và trang nhập biệt danh.

**Tech Stack:** FastAPI + SQLAlchemy + SQLite; React 19 + TypeScript strict + Vite; vitest, pytest.

**Spec:** `docs/superpowers/specs/2026-12-01-landing-choi-thu-design.md`

Thực hiện: Gemini viết code, Claude chạy test và kiểm. Không commit khi chưa được yêu cầu.

## Global Constraints
- UI tiếng Việt, thiết kế 375 px trước, vùng bấm ≥ 44 px, dùng token/component "Nỉ bàn" sẵn có; câu chữ ngắn, không dấu gạch dài.
- Không thêm dependency (`qrcode` đã có). Không đổi bảng trong `models.py`.
- Mặc định tắt chơi thử. Không đưa số liệu chưa đo, tên người hay thông tin cá nhân.
- Câu bắt buộc: "Bản chơi thử: điểm và voucher không có giá trị quy đổi."
- Phần camera trên trang giới thiệu: đang thử nghiệm, demo bằng video trên laptop, chưa dùng để mở bàn hay tính tiền.

## Review Focus
- Tắt `MANAGE_GUEST_VENUE_SLUG` sau khi đã có khách mời: phiên cũ của khách mời phải bị từ chối (401).
- Biệt danh toàn khoảng trắng, quá dài hoặc có ký tự điều khiển: 400 kèm câu tiếng Việt.
- Header `X-Forwarded-For` giả từ nguồn không phải proxy tin cậy: bị bỏ qua.
- Bấm "Vào chơi" hai lần: chỉ tạo một tài khoản (nút khoá khi đang gửi).
- Máy chủ không phản hồi: trang giới thiệu vẫn hiện, chỉ ẩn nút "Chơi thử".

---

### Task 1: Giới hạn đăng nhập sau proxy và giới hạn băm đồng thời

**Files:** Modify `apps/manage_api/{config.py,auth.py,security.py,main.py}`; Test `apps/manage_api/tests/test_guest.py` (mới).

**Interfaces:**
- `ManageSettings.ip_max_attempts: int = 30` (env `MANAGE_IP_MAX_ATTEMPTS`, phải ≥ 1).
- `security.MAX_CONCURRENT_HASHES = 4`; một `threading.BoundedSemaphore` bao quanh mọi lần gọi `hashlib.scrypt`.
- `build_auth(get_db, clock, cookie_secure, *, trusted_proxies=(), ip_max_attempts=30, guest_venue_slug=None, guest_max_per_hour=300, guest_max_per_day=2000)`.
- `throttle` lấy IP bằng `netutil.client_ip(peer, x_forwarded_for, trusted_proxies)`.

**Tests:** sau proxy tin cậy, hai IP trong XFF có hạn mức riêng; không khai proxy tin cậy thì XFF giả không lách được hạn mức; `ip_max_attempts=3` thì lần thứ 4 trả 429; chạy 12 luồng `hash_password` với `hashlib.scrypt` giả đếm số đang chạy, đỉnh ≤ 4.

### Task 2: API khách mời

**Files:** Modify `config.py`, `auth.py`, `game_api.py`, `booking_api.py`, `main.py`, `scripts/manage_smoke.py`, `deploy/docker-compose.yml`, `deploy/.env.example`, tài liệu API phòng quản lý (file `MANAGE_API_SPEC.md`); Test `test_guest.py`.

**Interfaces:**
- Settings: `guest_venue_slug: str | None = None` (`MANAGE_GUEST_VENUE_SLUG`, rỗng = None), `guest_max_per_hour: int = 300` (`MANAGE_GUEST_MAX_PER_HOUR`), `guest_max_per_day: int = 2000` (`MANAGE_GUEST_MAX_PER_DAY`), đều ≥ 1.
- `auth.GUEST_PREFIX = "guest-"`, `auth.GUEST_SESSION_HOURS = 168`, `auth.is_guest(user: User) -> bool` (role customer và login bắt đầu bằng prefix).
- `GET /api/public/guest` → `{"enabled": bool, "venue_name": str | null}`; enabled chỉ khi slug được cấu hình và quán ACTIVE.
- `POST /api/auth/guest` body `{"nickname": str}` → 201, cùng dạng với `/api/auth/register`. 404 khi tắt; 400 nếu biệt danh sau khi gộp khoảng trắng không dài 2–24 ký tự hoặc có ký tự loại Unicode `C*`; 429 khi đủ trần. Trần đếm từ DB theo `users.created_at` của khách mời: 1 giờ và 24 giờ gần nhất. Không áp throttle theo IP. Ghi audit `guest_joined`.
- `public_user()` thêm `"is_guest": bool` (mọi response user, gồm `/auth/me`).
- Cookie và `AuthSession` của khách mời hạn 168 giờ; tài khoản khác giữ 12 giờ.
- `current_principal`: khách mời mà quán của họ không phải quán chơi thử đang cấu hình → 401.
- Check-in: khách mời qua luôn (`method="guest"`) với mọi `checkin_mode` khác `off`; `GET /my/game` trả `needs_code: false` cho khách mời. Khách thường không đổi.
- Tạo lịch đặt bàn: khách mời → 403 "Bản chơi thử không đặt bàn."

**Tests:** tắt mặc định (public trả `enabled:false`, POST 404); tạo được, `is_guest` true, role customer đúng quán; quán khác trả 404 như luật cũ; đăng nhập bằng `guest-…` với mật khẩu bất kỳ, kể cả `!guest`, bị 401; quán tạm ngưng thì tắt; bốn trường hợp biệt danh sai ("   ", 1 ký tự, 25 ký tự, có `\x07`); trần giờ và trần ngày (dùng clock giả); phiên còn sống sau 13 giờ; tắt cấu hình thì 401 (tạo app thứ hai trên cùng DB); check-in ở chế độ `wifi` và `code` được, lần hai `already_checked_in`, chế độ `off` vẫn 409; khách thường ở chế độ `code` không có mã vẫn 403; đặt bàn 403; khi vòng quay sẵn sàng thì check-in có `ticket_id` và quay được. Smoke thêm một bước: tạo app bật chơi thử, khách mời vào → check-in → quay.

### Task 3: Trang giới thiệu và chơi thử trên web

**Files:** Create `apps/manage_web/src/pages/LandingPage.tsx`, `pages/GuestJoinPage.tsx`, `guest.test.tsx`; Modify `App.tsx`, `auth.tsx`, `api.ts`, `style.css`, `pages/AppShell.tsx`, `pages/customer/{CustomerShell,HomePage,ProfilePage}.tsx`, `README.md` (mục phòng quản lý) và các test cũ đang giả định `/` là trang đăng nhập.

**Interfaces:**
- Consumes: API ở Task 2.
- `AuthUser.is_guest?: boolean`; `useAuth().joinGuest(nickname: string): Promise<void>`.
- `parseRoute`: thêm `{name:'login'}` cho `#/login`, `{name:'play'}` cho `#/play`.
- Chưa đăng nhập: `customer-entry` → `CustomerAuthPage`; `login` → `LoginPage`; `play` → `GuestJoinPage`; còn lại → `LandingPage`. Đăng nhập hoặc vào chơi thành công từ `#/login`, `#/play` thì đổi hash về `#/`.
- Đăng xuất: nhân viên/chủ quán/admin về `#/login`; khách thường giữ `#/c/<slug>`; khách mời về `#/`.

**Trang giới thiệu** (thứ tự): tên SmartBilliard; h1 "Tính giờ, tính tiền cho quán bi-a."; nút chính "Chơi thử" (link `#/play`, chỉ hiện khi `/api/public/guest` trả `enabled`; lỗi mạng thì ẩn, không hiện lỗi), thấy được ở 375×667 không cần cuộn; 3 bước chơi (biệt danh, check-in, quay thưởng); quán dùng được gì (mở bàn, tính tiền, đặt lịch online, báo cáo, tích điểm; ghi cọc đặt bàn là giả lập); khối camera theo Global Constraints; mã QR của `window.location.origin + '/'` (cách vẽ giống `CustomersPage.tsx`); link "Đăng nhập cho quán" → `#/login`. Không gọi `/api/public/guest` ở trang khác ngoài giới thiệu và `#/play`.

**Trang chơi thử:** một ô "Biệt danh" (maxLength 24), nút "Vào chơi" có trạng thái đang gửi, lỗi từ API hiện dưới ô, ghi chú bắt buộc, link về trang giới thiệu. Chơi thử đang tắt thì hiện "Chơi thử đang tắt." và link về.

**Giao diện khách mời:** thanh đáy 4 mục (bỏ "Đặt bàn"); luôn hiện câu bắt buộc; `#/my/book`, `#/my/bookings`, `#/my/history` hiện `HomePage`; `HomePage` ẩn ô Đặt bàn, Lịch sử chơi, lịch sắp tới và câu nhắc wifi; `ProfilePage` ẩn mã đăng nhập `guest-…`, liên kết lịch đặt/lịch sử và thẻ mật khẩu; "Đăng xuất" mở `ConfirmDialog` nguy hiểm với mô tả "Đăng xuất sẽ mất tài khoản chơi thử, gồm điểm và voucher."

**Tests (`guest.test.tsx`):** `/` ẩn danh hiện trang giới thiệu và không có ô mật khẩu; enabled thì có "Chơi thử", disabled hoặc fetch lỗi thì không có; `#/login` hiện form đăng nhập; vào chơi gửi đúng `{nickname}`, bấm hai lần chỉ một POST, thành công vào trang khách; lỗi 429 hiện câu của API; khách mời không có link "Đặt bàn", có câu bắt buộc; đăng xuất khách mời cần xác nhận; khách thường vẫn đủ 5 mục.

## Kiểm chứng cuối (Claude)
`.venv/Scripts/python -m pytest`; `npm test` và `npm run build` trong `apps/manage_web`; `scripts/manage_smoke.py`; chạy thật với DB tạm, đi hết luồng ở 375 px. Chưa thử: tải đông người trên VPS, điện thoại thật.
