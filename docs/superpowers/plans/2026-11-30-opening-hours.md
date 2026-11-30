# Giờ mở cửa cho đặt bàn — thiết kế ngắn và kế hoạch

Ngày 30/11/2026. Người dùng duyệt thiết kế; mặc định **07:00–22:00 mỗi ngày**. Gemini viết code, Claude kiểm.

## Mục đích
Chủ quán giới hạn giờ khách được đặt bàn online; khách không đặt được ngoài giờ mở cửa.

## Quyết định
- Giờ theo từng thứ (Thứ 2 … Chủ nhật = weekday 0…6 theo giờ quán), bước 30 phút, mỗi ngày có cờ "Nghỉ".
- Cho phép đóng sau nửa đêm: `close_minute` tối đa 1800 (06:00 hôm sau). 24 giờ = 0 → 1440.
- Chưa cài → mặc định 07:00–22:00 mọi ngày (`DEFAULT_OPEN_MINUTE = 420`, `DEFAULT_CLOSE_MINUTE = 1320`). Quán cũ cũng theo mặc định này.
- Lịch đặt phải nằm trọn trong một ca mở (ca của ngày bắt đầu, hoặc phần qua nửa đêm của ca hôm trước).
- Lưu giờ mới không tự huỷ lịch đã có; trả về số lịch sắp tới nằm ngoài giờ mới để quầy liên hệ khách.
- Chỉ áp dụng cho khách đặt online; quầy vẫn mở bàn bất kỳ lúc nào.
- Ngoài phạm vi: ngày nghỉ đặc biệt theo ngày cụ thể.

## Backend
- Bảng mới `venue_opening_hours(venue_id, weekday, closed, open_minute, close_minute)` khoá chính (venue_id, weekday); ràng buộc `0 <= open < close <= 1800`, bội số 30. Không có dòng → mặc định. (`create_all` tạo bảng mới cho DB cũ, không cần migration.)
- Module `apps/manage_api/opening_hours.py` gồm hàm thuần: `windows_for_date(schedule, date, zone) -> list[(start_utc, end_utc)]` (ca của ngày đó + phần tràn từ ca hôm trước), `fits_open_window(schedule, start_utc, end_utc, zone) -> bool`, `next_open_date(schedule, from_date, days) -> str | None`.
- `GET /api/venues/{id}/opening-hours` (mọi vai trong quán), `PUT` (chủ quán) nhận đủ 7 ngày, trả lịch đã lưu + `outside_bookings` (số lịch PENDING/CONFIRMED sắp tới không còn nằm trong giờ mới). Ghi audit `opening_hours_updated`.
- `GET /availability` thêm `open_windows` (UTC) cho ngày được hỏi, `closed_today: bool`, `next_open_date`.
- `POST /my/bookings` từ chối 400 khi lịch không nằm trọn trong giờ mở cửa, thông báo kèm giờ mở của ngày đó (hoặc "Quán nghỉ ngày này").
- Test: mặc định 07–22; đặt 21:30 trong 60 phút bị chặn; ca qua nửa đêm 08:00–02:00 cho phép 01:00–02:00 hôm sau; ngày nghỉ; PUT chỉ chủ quán, validate; `outside_bookings`; availability trả cửa sổ đúng. Fixture test đặt bàn cũ và smoke đặt giờ 24h để không phụ thuộc giờ chạy.

## Frontend
- Khách (BookPage): chỉ hiện khung giờ nằm trong `open_windows`; khung mà thời lượng đang chọn vượt giờ đóng thì disabled; ngày nghỉ: "Quán nghỉ ngày này" + nút tới `next_open_date`; dòng nhỏ "Giờ mở cửa hôm nay: 07:00–22:00".
- Chủ quán (BookingsPage): `<details className="disclosure">` "Giờ mở cửa" cạnh luật cọc; 7 hàng (tên thứ, công tắc Nghỉ, chọn giờ mở/đóng dạng select bước 30 phút, giờ đóng có nhãn "(hôm sau)" khi qua nửa đêm), nút "Áp dụng giờ Thứ 2 cho cả tuần", Lưu; sau lưu hiện toast và cảnh báo nếu `outside_bookings > 0`. Thiết kế 375 px trước, vùng bấm 44 px.
- Test Vitest cho cả hai phần.

## Kiểm chứng
pytest toàn bộ, `npm test`, `npm run build`, `scripts/manage_smoke.py`, trình duyệt DB tạm 375 px + desktop; cập nhật MANAGE_API_SPEC, PROGRESS.
