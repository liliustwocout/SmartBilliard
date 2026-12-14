# Gói theo quán và trang phân tích cho admin

Ngày: 14/12/2026. Trạng thái: chờ người dùng duyệt.

## Vì sao

Trang giới thiệu đang bán 3 gói (Cơ bản 100.000 ₫, Tiêu chuẩn 200.000 ₫, Cao cấp 500.000 ₫/tháng) nhưng máy chủ chưa biết quán dùng gói nào; quán nào cũng dùng được mọi tính năng. Trang Tổng quan của admin chỉ có 5 con số đếm. Mục tiêu: cho thấy SmartBilliard là nền tảng nhiều quán bán theo gói (phục vụ PSI 2026), admin cấp/đổi gói được và nhìn được tình hình nền tảng.

## Mục tiêu

- Mỗi quán có một gói và ngày hết hạn (không bắt buộc). Admin đổi được; mọi lần đổi ghi nhật ký.
- Máy chủ chặn tính năng ngoài gói (403), không chỉ ẩn nút. Gói và quyền vai trò nhân viên là hai phép kiểm độc lập, phải qua cả hai.
- Web ẩn mục ngoài gói và hiện thẻ "Nâng cấp gói để dùng" khi vào thẳng đường dẫn.
- Trang Tổng quan của admin thành trang phân tích chỉ số tổng hợp.

## Không làm

- Không thu tiền thuê bao, không hoá đơn gói, không tự gia hạn.
- Admin không xem doanh thu của từng quán (người dùng chọn: chỉ chỉ số tổng hợp). Không có tổng doanh thu bán hàng toàn hệ thống.
- Không khoá dịch vụ Camera AI chạy trên laptop quán (`apps/api`, cổng 8000): nó không đi qua máy chủ quản lý. Chỉ ẩn trên web và chặn API của máy chủ quản lý.
- Không đổi phòng demo `apps/api`/`apps/web`.

## Điều tuyệt đối tránh

- Hạ gói hoặc hết hạn làm mất dữ liệu, hoặc chặn chốt phiên đang chơi / tính tiền.
- Quán hiện có bị mất tính năng sau khi cập nhật.
- Tin `venue_id`/gói do trình duyệt gửi lên.

## Gói và tính năng

Mã gói: `BASIC` (Cơ bản), `STANDARD` (Tiêu chuẩn), `PREMIUM` (Cao cấp). Gói cao gồm mọi tính năng của gói thấp hơn. Bảng gói/tính năng đặt ở một chỗ trong backend (ví dụ `apps/manage_api/plans.py`), giá tháng lấy theo `PLANS` trong `apps/manage_web/src/ui/LandingParts.tsx`.

| Tính năng (feature) | Gói tối thiểu | API bị chặn khi thiếu | Mục web |
|---|---|---|---|
| Quầy: bàn, giá, mở bàn, tính tiền, món, hoá đơn, menu, khách tại quầy, lịch sử, doanh thu hôm nay, báo cáo doanh thu, tài khoản nhân viên, nhật ký | BASIC | — | luôn có |
| `staff_ops`: ca làm, lịch trực, chấm công, bảng công, giao ca | STANDARD | `/shifts/*`, `/attendance*`, `/my/attendance/*`, `/reports/timesheet*`, `/handovers*`, `/staff-settings` | tab ca/chấm công/giao ca ở `#/staff`, `#/my-shifts` |
| `report_export`: xuất CSV báo cáo | STANDARD | `/export.csv` của báo cáo | nút xuất CSV |
| `loyalty`: tích điểm, check-in, vòng quay, voucher | STANDARD | `game_api` (trừ phần đọc cần cho tính tiền nếu có), `/checkin-code` | `#/game`, `#/checkin-code`, mục khách tương ứng |
| `booking`: đặt bàn online, cọc | STANDARD | `booking_api` (kể cả `/my/bookings*`, `/availability`) | `#/bookings`, đặt bàn ở trang khách |
| `matches`: thi đấu QR, xếp hạng | STANDARD | `match_api` | `#/matches`, thi đấu ở trang khách |
| `camera_ai`: Camera AI, cảnh báo, highlight, Edge agent | PREMIUM | `alert_api`, `highlight_api` (kể cả `/api/edge/*` gắn quán) | `#/camera-ai`, `#/alerts`, `#/highlights`, khối Camera AI ở quầy |

Tài khoản nhân viên (tạo, đổi quyền, đặt lại mật khẩu) có ở mọi gói vì quầy cần người vận hành; phần "quản lý nhân viên" bán ở gói Tiêu chuẩn là ca làm, chấm công, giao ca (quyết định của Claude).

Đường dẫn công khai (`/api/public/*`) của tính năng ngoài gói trả 404 như quán không bật tính năng đó.

## Lưu trữ

- Thêm cột `venues.plan TEXT NOT NULL DEFAULT 'PREMIUM'` và `venues.plan_expires_at` (ngày, có thể rỗng) qua `ADDED_COLUMNS` trong `schema_upgrade.py`, để CSDL cũ tự nâng cấp và quán hiện có thành Cao cấp. Kiểm giá trị hợp lệ trong code.
- Ngày hết hạn lưu dạng ngày lịch (giờ Việt Nam, theo `settings.timezone`); hết hạn tính sau hết ngày đó.

## Quy tắc

- Gói hiệu lực = gói đã gán nếu chưa hết hạn, ngược lại = `BASIC`. Quầy (BASIC) không bao giờ bị khoá.
- Hạ gói/hết hạn: giữ nguyên dữ liệu, không đụng phiên đang chơi; chỉ API của tính năng ngoài gói trả 403 với mã lỗi riêng (ví dụ `detail: "plan_required"` kèm `feature`, `required_plan`) để web hiện thẻ nâng cấp.
- Admin không thuộc quán nên không bị kiểm gói. Chế độ chơi thử (`trial.py`) giữ nguyên.
- Đổi gói/ngày hết hạn ghi audit `venue_plan_changed` (gói cũ, gói mới, hạn cũ, hạn mới).

## API

- `POST /api/admin/venues`: nhận `plan` (bắt buộc trên form; bỏ trống ở API = `PREMIUM` để tương thích test/smoke cũ) và `plan_expires_at`.
- `PATCH /api/admin/venues/{id}`: nhận `plan`, `plan_expires_at` (gửi `null` để bỏ hạn).
- Thông tin quán trong `view()` admin và `GET /api/auth/me` thêm `plan`, `plan_expires_at`, `effective_plan`, `features` (danh sách feature đang có).
- Thông tin quán công khai cho trang khách `#/c/<slug>` thêm `features` để ẩn đặt bàn/thi đấu/tích điểm.
- `GET /api/admin/analytics?days=7|30|90` (chỉ admin), trả:
  - `venues_by_plan`: số quán ACTIVE theo gói hiệu lực; số quán tạm ngưng.
  - `mrr`: tổng giá tháng (giá bán theo tháng, không giảm giá trả trước) của các quán ACTIVE theo gói hiệu lực; ghi rõ là dự kiến.
  - `expiring_soon`: quán hết hạn trong 14 ngày tới; `expired`: quán đã hết hạn (đang chạy như Cơ bản).
  - `inactive`: quán ACTIVE không có phiên chơi nào bắt đầu trong 7 ngày.
  - `series`: theo từng ngày trong khoảng: số quán mới, số phiên chơi toàn hệ thống, số khách mới toàn hệ thống. Không có tiền.
  - `venues`: mỗi quán tên, slug, trạng thái, gói, gói hiệu lực, hạn, lần hoạt động gần nhất (phiên gần nhất), số phiên trong 30 ngày. Không có tiền.
- Cập nhật `docs/architecture/MANAGE_API_SPEC.md`.

## Giao diện

- **Tổng quan admin (`#/`)**: hàng thẻ chỉ số (quán theo 3 gói, doanh thu thuê bao dự kiến/tháng, sắp hết hạn, không hoạt động 7 ngày); bộ chọn 7/30/90 ngày; biểu đồ phiên chơi và quán mới theo ngày (dùng `ui/BarChart.tsx` có sẵn); bảng quán có thể sắp xếp, chạm hàng mở `#/venues/<id>`. Ở 375 px thẻ xếp 2 cột, bảng thành danh sách thẻ. Số 0 và dữ liệu rỗng có trạng thái riêng.
- **Danh sách quán / chi tiết quán**: hiện nhãn gói và hạn; chi tiết có khối "Gói" để đổi gói và hạn (xác nhận trước khi hạ gói, nói rõ quán mất tính năng nào). Form tạo quán có chọn gói, chọn sẵn Cơ bản.
- **Chủ quán / nhân viên**: menu ẩn mục ngoài gói; vào thẳng đường dẫn thì thấy thẻ "Tính năng thuộc gói <tên>. Liên hệ SmartBilliard để nâng cấp." Thông tin gói hiện ở trang Cá nhân / Thêm. Khi API trả `plan_required` (ví dụ gói vừa bị hạ), web hiện thẻ này thay vì lỗi chung. Gợi ý Billy không nhắc tính năng ngoài gói nếu làm được rẻ.
- **Trang khách**: ẩn đặt bàn, thi đấu, tích điểm/quay khi quán không có.

## Các cách đã cân nhắc

1. **Cột gói trên `venues` + bảng gói/tính năng cố định trong code** (chọn). Ít thay đổi, khớp schema_upgrade hiện có, đủ cho demo nhiều quán.
2. Bảng `plans`/`entitlements` trong CSDL, admin tự sửa tính năng từng gói. Linh hoạt hơn nhưng thêm màn hình và rủi ro cấu hình sai; chưa cần.
3. Chỉ ẩn trên web. Rẻ nhất nhưng gọi API thẳng vẫn dùng được, trái nguyên tắc kiểm ở backend.

## Kiểm thử bắt buộc

- API: ma trận 3 gói × owner/staff cho từng feature (403 `plan_required` / được phép); quán hết hạn chạy như BASIC; hạ gói khi có phiên đang chơi vẫn tính tiền được; CSDL cũ được nâng cấp thành PREMIUM; đổi gói ghi audit; analytics đúng số trên dữ liệu tạo trong test, chặn non-admin, không có trường tiền theo quán.
- Web: menu ẩn theo gói, thẻ nâng cấp, form đổi gói, trang phân tích render với dữ liệu giả.
- Trước bàn giao: `pytest`, `npm test`, `npm run build` (manage_web), `scripts/manage_smoke.py`.

## Để người làm tự quyết

Tên file/hàm, cách gắn kiểm gói vào router (dependency theo feature), bố cục chi tiết, màu nhãn gói (theo `tone` của `PLANS`).
