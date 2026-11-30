# Thiết kế: mascot Tròn Vo cho phòng quản lý

Ngày: 30/11/2026. Trạng thái: **chờ người dùng duyệt**. Phạm vi: `apps/manage_web` + `apps/manage_api`. Phòng demo (`apps/web`, `apps/api`) không có mascot.

Phân công: Claude (Opus 5.5) viết thiết kế, kế hoạch và kiểm thử; Gemini (qua `agy`) viết code và vẽ ảnh. `agy` chạy không giao diện không được chạy lệnh shell, nên Claude chạy test, build, smoke.

## 1. Mục đích

Tròn Vo là mèo tuxedo tròn ú mặc áo xanh nỉ in bi số 8 ([concept-tronvo-v3.png](../../design/mascot/concepts/concept-tronvo-v3.png), đã duyệt). Nó **chào, nhắc việc và cảnh báo** cho ba nhóm người dùng, dựa trên dữ liệu thật trong cơ sở dữ liệu:

- **Khách:** giữ thói quen quay lại quán (check-in, streak, vòng quay, voucher, lịch đặt bàn).
- **Nhân viên, chủ quán:** không bỏ sót khách đặt bàn, không quên tính tiền, phát hiện cấu hình làm hỏng tính năng của khách.
- **Admin:** thấy quán nào chưa thiết lập xong hoặc tài khoản chủ quán có vấn đề.

### Mục tiêu
- Mỗi lời nhắc đúng với dữ liệu tại thời điểm server trả về, có nút đi thẳng tới trang cần làm.
- Người dùng tắt được từng lời nhắc ("Để sau") và tắt hẳn mascot.
- Không che nút thao tác chính (đặc biệt nút tính tiền, check-in).

### Không làm ở bản đầu (non-goals)
- Đổi điểm lấy voucher (chưa có chức năng), báo đăng nhập sai nhiều lần, báo bản sao lưu cũ.
- Nhắc "có khách vào chơi mà quên mở bàn" bằng camera: chờ M7 có camera đã kiểm chứng. **Không giả lập.**
- Thông báo đẩy, SMS, email; lời nhắc chỉ hiện khi đang mở web.
- Chatbot hoặc lời thoại do AI sinh ra. Lời thoại viết sẵn.
- Mascot tự thực hiện thao tác (mở bàn, huỷ, tính tiền). Nút chỉ điều hướng tới trang có sẵn.

### Điều cấm (anti-goals)
- Hiển thị số liệu bịa, hoặc lời nhắc mâu thuẫn với dữ liệu (ví dụ báo còn lượt quay đã hết hạn).
- API lời nhắc ghi vào cơ sở dữ liệu (đổi trạng thái vé, lịch đặt...). Đây là API **chỉ đọc**.
- Lộ dữ liệu quán khác hoặc khách khác.
- Mặt mếu/khóc dùng cho quầy hay admin, hoặc cho cảnh báo nghiêm túc.

## 2. Cách làm đã chọn

| Cách | Ưu | Nhược |
|---|---|---|
| **A. Backend tính lời nhắc (đã chọn)** | Giờ lấy từ server; luật ở một chỗ, test bằng pytest với đồng hồ giả; dùng lại được cho thông báo đẩy hoặc camera sau này | Thêm module backend, test, tài liệu API |
| B. Web tự tính từ API sẵn có | Ít sửa backend | Tính giờ ở trình duyệt; admin vẫn phải sửa backend; luật rải rác |
| C. Câu thoại gắn từng trang | Nhanh nhất | Luật lặp, khó ưu tiên khi nhiều lời nhắc |

Người dùng chọn A.

## 3. Nhân vật và hình ảnh

**Tính cách:** nhanh nhảu, hơi lo xa, quý khách. Giọng theo vai:

| Vai | Giọng | Ví dụ |
|---|---|---|
| Khách | Vui, gần gũi, xưng "Tròn Vo", gọi "bạn" | "Hôm nay chưa check-in nè! Giữ chuỗi 6 ngày nhé." |
| Nhân viên, chủ quán | Ngắn, rõ việc | "Bàn 3: khách Minh đặt 19:00, đã trễ 10 phút, chưa nhận bàn." |
| Admin | Trung tính | "Quán Bi-a Sao Mai: chủ quán chưa đổi mật khẩu tạm." |

Không đưa số điện thoại khách vào lời nhắc; chỉ tên hiển thị.

**Bộ biểu cảm (6 ảnh):** giữ đúng hình đã duyệt (đốm mặt, mắt vàng, râu trắng, nét run kiểu sticker, bi số 8 to).

| Mã `mood` | Biểu cảm | Dùng cho |
|---|---|---|
| `wave` | Mắt mở, cười, vẫy tay | Chào |
| `happy` | Cười híp mắt, hai tay giơ lên | Chúc mừng, mọi thứ ổn |
| `remind` | Mắt tròn, miệng chữ o | Nhắc việc |
| `guide` | Chỉ tay sang bên, mặt tự tin | Hướng dẫn thiết lập |
| `warn` | Nghiêm, tai cụp nhẹ, giơ một tay "dừng" | Cảnh báo (quầy, admin, khách) |
| `plead` | Mếu, nước mắt | **Chỉ khách**: sắp đứt streak, voucher sắp hết hạn |

Ảnh do Gemini vẽ, dựa trên `concept-tronvo-v3.png`. Xử lý thành tài sản web:
- Tách nền trắng, thêm **viền trắng kiểu sticker** (để nét viền đen vẫn nổi trên theme tối).
- Xuất WebP nền trong suốt, cao 256 px, đặt tại `apps/manage_web/src/assets/mascot/<mood>.webp`; thêm `head.webp` (chỉ phần đầu, 96 px) cho chỗ nhỏ, vì thân đầy đủ dưới 64 px thì số 8 bị mờ.
- Script xử lý: `scripts/mascot_assets.py` (Pillow), đầu vào là ảnh gốc trong `docs/design/mascot/source/`, chạy lại được. Ảnh gốc commit; không commit ảnh mèo thật người dùng gửi.

## 4. Backend: API lời nhắc

### Endpoint
`GET /api/hints` trong module mới `apps/manage_api/hints_api.py`, gắn vào `main.py`.

- Cần đăng nhập (dùng `current_principal`). Người dùng `must_change_password` nhận danh sách rỗng.
- Quán lấy từ `principal.user.venue_id`; không nhận `venue_id` từ client nên không thể xem quán khác.
- **Chỉ đọc**: không gọi `expire_tickets`, `expire_stale`, `settings_for`/`game_for` (các hàm này có thể ghi). Hết hạn được tính bằng so sánh `expires_at > now`; thiếu dòng cài đặt thì dùng giá trị mặc định như module gốc nhưng không ghi.
- Thời gian lấy từ `clock` của app (test dùng đồng hồ giả). Giờ địa phương theo `settings.timezone`.
- Không chép lại luật: `streak_view`, `wheel_ready`, `level_for` hiện là hàm lồng trong `build_game_api`. Đưa các hàm thuần (không chạm DB) ra cấp module trong `game_api.py` rồi dùng lại ở cả hai nơi, không đổi hành vi (test game hiện có phải vẫn đạt). Giá trị mặc định khi thiếu dòng cài đặt (`noshow_grace_minutes` 30, `refund_before_minutes` 60, `checkin_mode` "wifi", `wheel_enabled` true, mốc streak mặc định) cũng lấy từ một chỗ chung, không gõ lại số.

### Hình dạng phản hồi
```json
{
  "server_time": "2026-11-30T12:00:00Z",
  "hints": [
    {
      "id": "spin:42",
      "kind": "spin_ticket",
      "severity": "remind",
      "mood": "remind",
      "message": "Bạn còn 1 lượt quay, hết hạn lúc 23:59 hôm nay.",
      "action": {"label": "Quay ngay", "href": "#/my/spin"}
    }
  ]
}
```
- `id` ổn định theo sự việc (gồm id thực thể hoặc ngày), để "Để sau" chỉ ẩn đúng sự việc đó.
- `severity`: `warn` > `remind` > `info`. Danh sách đã sắp xếp: theo severity, rồi theo độ gấp (thời điểm sớm hơn trước). Tối đa 5 mục.
- `action` có thể `null`. `href` chỉ trỏ tới route sẵn có trong `manage_web`.
- Lời thoại tiếng Việt do backend tạo; giờ hiển thị `HH:MM` theo giờ quán.

### Luật lời nhắc bản đầu

Ngưỡng là hằng số đặt tên rõ ở đầu `hints_api.py` (không thêm biến môi trường ở bản đầu).

**Khách** (`role = customer`):

| kind | Điều kiện | severity / mood | Hành động |
|---|---|---|---|
| `booking_pending_deposit` | Lịch PENDING, `expires_at > now` | warn / warn | Hoàn tất cọc → `#/my/bookings` |
| `booking_soon` | Lịch CONFIRMED, bắt đầu trong 60 phút tới (hoặc đã bắt đầu nhưng chưa quá `end_at`, chưa nhận bàn). Nếu còn trước mốc hoàn cọc thì nói rõ giờ cuối được huỷ còn hoàn cọc | remind / remind | `#/my/bookings` |
| `streak_at_risk` | Check-in bật, chuỗi hiện tại ≥ 2, lần cuối là hôm qua, hôm nay chưa check-in. Từ 18:00 giờ quán dùng mood `plead`, trước đó `remind`. Nếu check-in hôm nay chạm mốc thưởng thì nói số điểm thưởng | remind | Check-in → `#/` |
| `checkin_today` | Check-in bật, hôm nay chưa check-in, không thuộc `streak_at_risk` | remind / remind | `#/` |
| `spin_ticket` | Có vé UNUSED, `expires_at > now`, vòng quay bật và hợp lệ (`wheel_ready`) | remind / happy | Quay ngay → `#/my/spin` |
| `voucher_expiring` | Voucher UNUSED hết hạn trong 24 giờ tới | remind / plead | `#/my/wallet` |
| `greeting` | Luôn có, đứng cuối: chào theo buổi + tên hiển thị | info / wave | không |

**Nhân viên và chủ quán** (`role in owner, staff`):

| kind | Điều kiện | severity / mood | Hành động |
|---|---|---|---|
| `booking_table_busy` | Lịch CONFIRMED bắt đầu trong 30 phút tới mà bàn đang có phiên ACTIVE | warn / warn | `#/bookings` |
| `booking_noshow_ready` | Lịch CONFIRMED, `now >= start_at + noshow_grace_minutes` | warn / warn | Xử lý → `#/bookings` |
| `booking_due` | Lịch CONFIRMED, `start_at - 15 phút <= now < start_at + grace` | remind / remind | Nhận bàn → `#/bookings` |
| `long_session` | Phiên ACTIVE chạy quá 5 giờ | remind / remind | `#/` (mở bàn đó) |
| `setup_checkin_wifi` *(chủ quán)* | Chế độ check-in `wifi` hoặc `wifi_and_code` nhưng chưa có mạng nào | warn / warn | `#/game` |
| `setup_wheel` *(chủ quán)* | Vòng quay bật nhưng không hợp lệ (< 2 giải hoặc không có ô "không trúng") | warn / warn | `#/game` |
| `setup_tables` *(chủ quán)* | Chưa có bàn | info / guide | `#/tables` |
| `setup_menu` *(chủ quán)* | Đã có bàn nhưng chưa có món nào | info / guide | `#/menu` |
| `all_clear` | Không có mục nào ở trên | info / happy | không |

**Admin** (`role = platform_admin`), gộp toàn hệ thống, tối đa 5 mục:

| kind | Điều kiện | severity / mood | Hành động |
|---|---|---|---|
| `venue_owner_disabled` | Quán ACTIVE mà tài khoản chủ quán bị khoá | warn / warn | `#/venues/<id>` |
| `venue_owner_temp_password` | Chủ quán chưa đổi mật khẩu tạm | remind / remind | `#/venues/<id>` |
| `venue_no_tables` | Quán ACTIVE chưa có bàn nào | info / guide | `#/venues/<id>` |
| `all_clear` | Không có mục nào | info / happy | không |

Nếu một loại có nhiều sự việc (ví dụ 4 quán chưa có bàn), gộp thành một mục kèm số lượng, hành động trỏ về `#/venues`.

## 5. Frontend

### Thành phần
- `ui/Mascot.tsx`: ảnh theo `mood` (`<img alt="">` vì nội dung nằm ở chữ), hai cỡ `full` và `head`.
- `ui/MascotHints.tsx`: thẻ thoại gồm ảnh Tròn Vo bên trái, bong bóng thoại hiện lời nhắc đầu tiên, nút hành động, nút "Để sau", và "Xem thêm (n)" mở rộng các mục còn lại. `role="status"`, `aria-live="polite"`.
- `useHints.ts`: gọi `GET /api/hints` khi vào trang và mỗi 60 giây khi tab đang hiện (`document.hidden` thì bỏ qua), theo cách `ShopDashboardPage` đang poll.

### Vị trí (thẻ nằm trong luồng trang, không nổi đè lên nội dung)
- Khách: đầu `HomePage`.
- Nhân viên, chủ quán: đầu `ShopDashboardPage` (Tổng quan), trên lưới bàn.
- Admin: đầu `AdminOverviewPage`.
- Ngoài ra, ảnh Tròn Vo (không gọi API) trong `EmptyState`, `ErrorState`, và trong `ConfirmDialog` khi `danger` (mood `warn`), giữ nguyên chữ hiện có.

### Tắt lời nhắc
- "Để sau": lưu `id` vào `localStorage` theo người dùng và ngày giờ quán; ẩn đến hết ngày.
- "Tắt Tròn Vo" (khách: trang Cá nhân; quầy và admin: chân thanh bên): ẩn thẻ thoại. Mục `warn` vẫn hiện dưới dạng dòng cảnh báo gọn không có ảnh, vì đây là lỗi làm hỏng việc thật. Ảnh trong trạng thái trống/lỗi/hộp thoại cũng ẩn.
- Lưu trên trình duyệt, không đồng bộ giữa thiết bị.

### Hiển thị
- Dùng token màu sẵn có (`--warn-bg`, `--info-bg`...), đúng cả theme sáng và tối, rộng 375 px không cuộn ngang.
- Hoạt ảnh nhún nhẹ khi xuất hiện, tắt khi `prefers-reduced-motion: reduce`.

## 6. Kiểm thử và bằng chứng

**Backend** (`apps/manage_api/tests/test_hints.py`, SQLite tạm, đồng hồ giả):
- Mỗi luật: một ca có lời nhắc, một ca biên không có (ví dụ vé vừa hết hạn, lịch đúng mốc 15 phút, chuỗi = 1).
- API chỉ đọc: sau khi gọi, vé đã quá hạn vẫn `UNUSED`, lịch PENDING quá hạn vẫn `PENDING`, không tạo dòng `game_settings`/`customer_game`.
- Phạm vi: khách chỉ thấy dữ liệu của mình; nhân viên chỉ thấy quán mình; nhân viên không nhận mục `setup_*`; chưa đăng nhập → 401; `must_change_password` → rỗng.
- Thứ tự severity, giới hạn 5 mục, gộp mục admin.
- Mood `plead` không bao giờ xuất hiện với quầy/admin.

**Frontend** (Vitest): thẻ hiện lời nhắc đầu và "Xem thêm"; "Để sau" ẩn đúng mục và còn ẩn sau khi tải lại; tắt Tròn Vo vẫn hiện dòng `warn`; danh sách rỗng không hiện gì.

**Trước bàn giao:** `.venv/Scripts/python -m pytest`, `npm test` và `npm run build` trong `apps/manage_web`, `scripts/manage_smoke.py` (thêm một bước gọi `/api/hints`). Claude xem thật trên trình duyệt ba vai, sáng/tối, 375 px. Cập nhật `docs/architecture/MANAGE_API_SPEC.md` và `.agents/PROGRESS.md`. Ghi rõ phần chưa kiểm chứng.

## 7. Các quyết định Claude tự chọn (người dùng xem lại)

1. Lời nhắc chỉ ở trang Tổng quan/Trang chủ của từng vai, không ở mọi trang.
2. Ngưỡng: phiên dài 5 giờ; nhắc khách trước giờ đặt 60 phút; nhắc quầy trước 15 phút; cảnh báo bàn bận trước 30 phút; voucher sắp hết hạn trong 24 giờ; mặt mếu cho streak từ 18:00.
3. "Để sau" ẩn đến hết ngày; tắt Tròn Vo vẫn giữ dòng cảnh báo `warn`.
4. Nút hành động chỉ điều hướng, không tự thao tác.
5. Thêm biểu cảm `warn` và `guide` mới; `plead` chỉ dành cho khách.
6. Không thêm bảng hay cột mới trong cơ sở dữ liệu.

## 8. Để người viết code tự quyết
Tên hàm và cách tách hàm trong `hints_api.py`, CSS chi tiết của thẻ thoại, câu chữ cụ thể (giữ giọng ở mục 3), cách gộp truy vấn admin miễn là không N+1 theo số quán quá mức.

## 9. Điều chỉnh 30/11/2026: Tròn Vo nổi trên màn hình

Người dùng đổi cách hiển thị: **không dùng thẻ nằm trong trang**. Tròn Vo là một con mèo nổi ở lớp trên cùng, nói bằng bong bóng chat, luôn có mặt trên mọi trang sau khi đăng nhập, **kéo đi được** và **tắt được**. Thay cho mục 5 "Vị trí" và phần "Tắt lời nhắc".

- `MascotDock` gắn một lần trong `AppShell` (admin, chủ quán, nhân viên) và `CustomerShell` (khách); không có ở trang đăng nhập, đổi mật khẩu, `#/design`, phòng demo.
- Vị trí mặc định: góc phải dưới (desktop cách mép 16 px; màn hình < 768 px đặt cao hơn thanh điều hướng đáy và thanh đặt bàn của khách). `position: fixed`, `z-index: 60` (cao nhất trong app); hộp thoại `<dialog>` vẫn nằm trên vì thuộc top layer của trình duyệt. Toast nâng lên `z-index: 70` để không bị mèo che.
- Kéo bằng chuột/cảm ứng (Pointer Events) trên ảnh mèo; giữ trong khung nhìn; lưu vị trí theo người dùng trong `localStorage`; khi cửa sổ đổi cỡ thì kẹp lại vào khung nhìn. Bàn phím: mèo là một nút; phím mũi tên di chuyển 16 px khi đang focus. Nhấp (không kéo) vào mèo: mở/đóng bong bóng.
- Bong bóng chat cạnh mèo (tự đổi bên trái/phải, trên/dưới theo vị trí để không tràn màn hình): tên "Tròn Vo", lời nhắc hiện tại, nút hành động, "Để sau", nút chuyển lời nhắc kế tiếp ("1/3 ›"), nút × đóng bong bóng. Bong bóng tự mở khi có lời nhắc mới (id chưa thấy và chưa "Để sau"); đóng bằng × thì mèo vẫn ở đó, có chấm số lượng lời nhắc chưa xem.
- Biểu cảm mèo theo lời nhắc đang hiện; không có lời nhắc thì mood `wave`.
- Tắt hẳn: nút "Ẩn Tròn Vo" trong bong bóng, hoặc nút ở thanh bên/trang Cá nhân (giữ nguyên). Khi tắt, mèo biến mất; lời nhắc `warn` vẫn hiện dạng dòng cảnh báo gọn ở đầu trang Tổng quan/Trang chủ (như trước). Bật lại ở thanh bên/Cá nhân.
- Ảnh trong EmptyState/ErrorState/ConfirmDialog giữ nguyên như mục 5.
