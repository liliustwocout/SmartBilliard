# Xem camera thật và video tải lên trên web — kế hoạch

Ngày 30/11/2026. Người dùng giao Claude tự quyết ("dự án mang đi sự kiện sáng tạo và khởi nghiệp"). Làm **sau** kế hoạch deploy (`2026-11-30-deploy-vps-cicd.md`), vì cần máy chủ có tên miền. Gemini viết code, Claude kiểm.

## Mục tiêu
- Trong phòng quản lý, chủ quán/nhân viên chọn nguồn để xem:
  - **Video tải lên**: phát, tua tới, tua lui tự do.
  - **Camera trực tiếp**: xem gần thời gian thực, và **tua lại** những phút/giờ vừa qua.
- Xem được cả tại quán lẫn từ xa qua tên miền (giám khảo xem được trên điện thoại).
- Thiết kế điện thoại trước (375 px), thao tác tua bằng một tay.

## Không làm (đợt này)
- Không nhận diện AI trên luồng, không tự mở bàn, không tự tính tiền (AGENTS.md; mốc M7 riêng). Màn hình xem phải ghi rõ "Xem camera — chưa có nhận diện AI".
- Không xử lý nhiều quán × nhiều camera quy mô lớn; mục tiêu là 1–4 camera cho sự kiện/pilot.
- Không đưa phòng demo lên mạng.

## Điều không được để xảy ra
- Luồng camera công khai không cần đăng nhập, hoặc lộ mật khẩu RTSP.
- Mở cổng camera của quán ra Internet.
- Ghi hình mà không ai biết: ghi hình **tắt mặc định**, bật phải có xác nhận của chủ quán, và màn hình luôn hiện "Đang ghi hình · lưu 24 giờ".

## Ràng buộc đã kiểm
- Camera nằm sau router của quán → VPS không thể chủ động kéo luồng về. Cần **máy ở quán chủ động đẩy lên** (kết nối đi ra, không mở cổng).
- Mã có sẵn trên `main`: `services/vision/adapters.py` đọc USB/RTSP/file, ẩn mật khẩu (`sanitize_uri`); phòng demo phát MJPEG và có upload video. MJPEG không tua được và tốn băng thông, nên không dùng cho web công khai.

## Kiến trúc chọn
```
[Camera IP/USB] --(LAN)--> [Edge agent ở quán: ffmpeg]
        --(SRT/RTSP đẩy ra, mã hoá)--> [MediaMTX trên VPS]
             ├─ WebRTC (WHEP) ............ xem trực tiếp, trễ < 1 giây
             ├─ Ghi fMP4 theo đoạn 10 phút  (chỉ khi bật ghi hình, xoá sau 24h)
             └─ Playback API (list/get) ... tua lại theo mốc thời gian
[manage_api] cấp quyền (MediaMTX gọi authHTTP → kiểm tra phiên đăng nhập + vai trò + quán)
[manage_web] trang "Camera" : chọn nguồn, trình phát, thanh thời gian
Video tải lên: manage_api lưu đĩa VPS → phát qua Caddy có HTTP Range → <video> tua tự nhiên
```

| Câu hỏi | Chọn | Lý do / phương án bị loại |
|---|---|---|
| Máy chủ media | **MediaMTX** (1 file chạy, có sẵn nhận RTSP/SRT, phát WebRTC/HLS, ghi hình, API tua lại, gọi HTTP để xác thực) | Tự viết bằng Python/OpenCV: tốn công, khó tua; dịch vụ cloud trả phí: phụ thuộc bên ngoài |
| Đẩy từ quán | `ffmpeg -rtsp_transport tcp -i <rtsp> -c copy -f mpegts srt://<vps>:8890?streamid=publish:<path>&passphrase=…` (USB: mã hoá H.264 `veryfast`, 720p, 15 fps) | SRT chịu mạng 4G/wifi chập chờn tốt; `-c copy` không tốn CPU khi camera đã là H.264 |
| Xem trực tiếp | WebRTC (WHEP) qua `<video>`; dự phòng HLS khi mạng chặn UDP | Trễ thấp, chạy trên điện thoại |
| Tua lại camera | Bật ghi hình theo từng camera → MediaMTX ghi fMP4; web lấy danh sách đoạn qua `/list`, phát đoạn bằng `/get?start=…&duration=…` (proxy qua manage_api để kiểm quyền) | Thanh thời gian 24 giờ gần nhất |
| Lưu trữ | Giữ 24 giờ (`recordDeleteAfter: 24h`), giới hạn theo dung lượng ổ; 720p ~1–1,5 Mbps ≈ 11–16 GB/camera/ngày | Đủ cho sự kiện, cần kiểm ổ VPS trước |
| Video tải lên | Giới hạn 1 GB, MP4/MOV/WebM; sau tải lên chạy `ffmpeg -c copy -movflags +faststart` (không mã hoá lại) để tua mượt; lưu trong volume, phát bằng URL ký thời hạn ngắn | Không cần máy chủ media cho video tĩnh |
| Quyền | Chủ quán: thêm/sửa camera, bật/tắt ghi hình, tải/xoá video. Nhân viên: xem trực tiếp, tua lại, xem video. Khách: không. Admin: không xem hình của quán | Dữ liệu hình ảnh là nhạy cảm |
| Bí mật | Mỗi camera có `publish_key` riêng (chỉ chủ quán thấy một lần khi tạo, lưu dạng băm); địa chỉ RTSP thật **chỉ nằm ở edge agent**, không gửi lên VPS | Không lộ mật khẩu camera |

## Giao diện (điện thoại trước)
```
┌ Camera ─────────────────────┐
│ [Cam 1 ▾]  [Trực tiếp|Video]│  ← chọn nguồn
│ ┌─────────────────────────┐ │
│ │        khung hình        │ │  ● TRỰC TIẾP  / ⏺ Đang ghi · lưu 24h
│ └─────────────────────────┘ │
│ ◀10s  ▶/❚❚  10s▶   1x ▾     │  ← nút 44 px
│ ├──────────●────────┤ 14:32 │  ← kéo để tua; camera: 24h gần nhất
│ [Về trực tiếp]              │
└─────────────────────────────┘
```
Chạm đúp trái/phải để tua ±10 giây; xoay ngang để xem toàn màn hình; phím ←/→ trên máy tính.

## Edge agent ở quán
- Thư mục `edge/`: script Python nhỏ đọc `edge/config.toml` (danh sách camera: tên, RTSP hoặc chỉ số USB, path trên VPS, publish_key) → mỗi camera một tiến trình `ffmpeg`, tự chạy lại khi rớt (backoff), log ẩn mật khẩu bằng `sanitize_uri`.
- Chạy trên laptop/mini PC ở quán (Windows hoặc Linux); có hướng dẫn chạy như dịch vụ.
- Ngày sự kiện: laptop + webcam USB hoặc 1 camera IP + 4G phát wifi; **phương án dự phòng là video tải lên** nếu mạng hội trường hỏng.

## Các task (theo thứ tự giá trị cho sự kiện)
1. **Video tải lên + tua** (không cần phần cứng): bảng `media_videos`; API upload (stream ra đĩa, kiểm loại/dung lượng, faststart), danh sách, xoá, URL phát ký ngắn hạn; Caddy phục vụ thư mục video có Range; trang "Camera" tab Video với trình phát + thanh tua + chạm đúp. Test API (quyền, giới hạn, quán khác = 404) và Vitest.
2. **MediaMTX trên VPS**: thêm service vào `deploy/docker-compose.yml`, cấu hình `mediamtx.yml` (SRT ingest, WebRTC, playback, authHTTP về manage_api, không ghi mặc định), mở cổng 8890/udp (SRT) và 8189/udp (WebRTC); Caddy proxy WHEP/playback dưới `/media/*`.
3. **Quản lý camera trong phòng quản lý**: bảng `cameras` (tên, path, publish_key băm, bật ghi hình, thời gian giữ); API CRUD (chủ quán), endpoint `authHTTP` cho MediaMTX (publish cần đúng key; read cần phiên đăng nhập owner/staff đúng quán); audit khi bật/tắt ghi hình.
4. **Edge agent** `edge/`: config, chạy ffmpeg, tự phục hồi, ẩn mật khẩu; test đơn vị cho dựng lệnh và backoff; hướng dẫn cài.
5. **Xem trực tiếp trên web**: tab Trực tiếp dùng WHEP (fallback HLS), trạng thái kết nối, nhãn "TRỰC TIẾP", thông báo rõ khi camera mất tín hiệu.
6. **Tua lại camera**: bật ghi hình (hộp thoại xác nhận nêu thời gian lưu và nghĩa vụ thông báo cho khách), thanh thời gian 24 giờ từ `/list`, phát đoạn qua proxy kiểm quyền, nút "Về trực tiếp".
7. **Kiểm chứng**: webcam thật → edge agent → VPS → điện thoại 4G xem trực tiếp và tua lại; đo độ trễ, băng thông, dung lượng ghi/giờ; thử rớt mạng 30 giây xem tự nối lại; cập nhật tài liệu, ADR "0006 xem camera", PROGRESS, ghi rõ phần chưa kiểm.

## Còn mở (cần trước task 2)
- Cấu hình VPS (CPU/RAM/ổ cứng, băng thông) để chốt số camera và thời gian lưu.
- Quán/sự kiện có đồng ý ghi hình không; nếu chưa, chỉ làm xem trực tiếp + video tải lên (task 1–5), để tua lại camera (task 6) ở chế độ tắt.
