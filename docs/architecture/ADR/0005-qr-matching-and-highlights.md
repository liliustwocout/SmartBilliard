# ADR 0005 — QR Matching và Cắt Video Highlight (Local + Edge ↔ Cloud)

Ngày: 07/12/2026. Trạng thái: đã chấp nhận.

## Bối cảnh

- Phòng quản lý (`apps/manage_api`, `apps/manage_web`) cần bổ sung chức năng **Thi đấu QR và xếp hạng Elo** tại bàn mà không phá vỡ cô lập tenant hay làm thay đổi cột các bảng SQLite hiện có (để `scripts/manage_schema_check.py` luôn tương thích với `data/manage.db` đang vận hành).
- Đồng thời, hệ thống cần tính năng **Cắt Video Highlight** cho cả bản demo chạy cục bộ (`apps/api`, `apps/web`) lẫn người chơi qua QR Matching trên phòng quản lý (`apps/manage_api`, `apps/manage_web`), nhưng VPS quản lý có giới hạn RAM (200–300 MB) và camera quán nằm sau NAT/router.

## Quyết định

1. **QR Matching nằm hoàn toàn trong Phòng quản lý:**
   - Chỉ thêm 4 bảng mới (`table_qr_tokens`, `matches`, `player_ratings`, `match_rating_ledger`), không sửa cột các bảng cũ.
   - Tài khoản chơi thử (`is_guest`) được tham gia trận `friendly` (không tính Elo); chỉ tài khoản SĐT thường được chơi `ranked` (giới hạn 3 trận ranked/cặp/ngày).
   - Cơ thủ không bị buộc bấm `+1` sau từng ván: chỉ cần nhập thẳng tỷ số cuối cùng (`POST /matches/{id}/submit`), chuyển `PENDING_CONFIRM`; đối thủ có 5 phút để bấm Xác nhận hoặc Báo sai tỷ số (`DISPUTED`), hết 5 phút không phản đối thì hệ thống tự chốt và cộng Elo idempotent qua sổ `match_rating_ledger`.
   - Độc lập hoàn toàn với tính tiền `PlaySession`.

2. **Highlight tách lõi Edge (`services/highlight/`) khỏi Cloud (`apps/manage_api`):**
   - **Bộ đệm vòng gọn RAM (`FrameRingBuffer`)**: lưu tối đa 45 giây khung JPEG nén (≤ 720p, trần 64 MB RAM) ngay khi camera/video chạy, kể cả khi AI inference tạm dừng vì mọi bàn đã mở phiên.
   - **Encoder chuẩn trình duyệt**: xuất MP4 H.264 (`libx264`, `yuv420p`, `-movflags +faststart`) qua `ffmpeg` (tìm theo thứ tự: config → `PATH` → `imageio-ffmpeg` tuỳ chọn). Không dùng `cv2.VideoWriter` `mp4v` để đảm bảo phát được trên iOS Safari và Android Chrome. Mặc định tắt (`enabled = false`) và luôn kích hoạt thủ công theo yêu cầu (*"Lưu 20s vừa qua"*).
   - **Kết nối Edge ↔ Cloud một chiều outbound**: Edge agent tại quán dùng `edge_key` (`Authorization: Bearer`, lưu hash SHA-256) poll `GET /api/edge/highlight-jobs`, cắt clip cục bộ, rồi stream raw `video/mp4` qua `POST /api/edge/highlight-jobs/{id}/upload` (không cần `python-multipart` trong `requirements-manage.txt`).
   - **Lưu trữ Cloud qua `ClipStorage`**: triển khai `LocalDiskClipStorage` với TTL 7 ngày và giới hạn dung lượng (15 MB/clip, 500 MB/quán), sẵn sàng thay thế bằng R2/S3 về sau mà không đổi API.
