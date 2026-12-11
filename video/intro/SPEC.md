# SPEC: SmartBilliard, phim giới thiệu (storyline A)

GOAL:    Chủ quán bi-a xem xong thấy quầy của mình gọn lại: tính giờ, tính tiền, báo cáo đúng, khách quen có lý do quay lại.
OUTPUT:  HyperFrames, 1920 x 1080, 30 fps.
TIME:    81 s x 30 = 2430 khung. Lời đọc (ElevenLabs, eleven_v4, giọng Bella, tiếng Việt) là đồng hồ: mỗi cảnh bắt đầu 0,3 s trước câu của nó.
LOOK:    Nền "nỉ bàn" #0e6b6b -> #0a4f52 (gradient tối 18% ở mép) + sợi nỉ (turbulence 4% opacity). Viền gỗ #6b3f23 dày 22 px.
         Chữ: Barlow Condensed 700 (tiêu đề 96-140 px, tracking 0), Be Vietnam Pro 400/600 (câu phụ 34-40 px).
         Mực #10282a trên giấy #e9f0ef; trên nỉ dùng #ffffff. Điểm nhấn duy nhất vàng bi số 1 #f2c230: một chữ/con số mỗi cảnh.
         Bóng đổ: 0 18px 40px rgba(6,30,32,.35). Không grain, không vignette ngoài mép nỉ.
OBJECTS: bi số 8 (logo thật assets/brand/logo.svg), bi cái trắng, bàn bi-a nhìn từ trên (nỉ + viền gỗ + 6 lỗ), thẻ tranh
         của web (assets/art, khung giấy trắng viền 10 px), điện thoại (khung #10282a bo 64 px, màn ảnh chụp thật), hoá đơn giấy nhiệt.
MOTION:  vào: power3.out 0,5 s; dời/camera: power2.inOut 0,6 s; ra: power2.in 0,35 s; lò xo cho thẻ/huy hiệu: back.out(1.6).
         Một chuyển động chính mỗi lúc; phụ đi sau 4-6 khung, biên độ 60%.
SHOTS:   0-7,3 hook: bi cái lăn ngang (tiếng break), 20:00 bảng điểm, 8 bàn lần lượt sáng "đang chơi", sổ giấy ghi tay (bút chì).
         7,3-19,7 nỗi khổ: 4 thẻ tranh chia ra trên nỉ theo từng câu, thẻ cũ lùi trái nghiêng; cuối cảnh bi vàng lăn qua xoá cảnh.
         19,7-24,2 logo: bi 8 rơi vào giữa (clack), chữ SmartBilliard quét vào, Billy vẫy, câu web "Giải pháp tính giờ, tính tiền cho quán bi-a."
         24,2-33,5 mở bàn: logo bay về góc sidebar (match cut) -> tổng quan bàn thật; đẩy vào Bàn 01 (giá chốt), đồng hồ chạy, kéo ra, 6 huy hiệu "Đang chơi" nảy.
         33,5-42,6 tính tiền: bảng chi tiết Bàn 01 thật; dòng Red Bull sáng; hoá đơn giấy in ra 3 dòng theo lời.
         42,6-49,9 camera: thẻ AiCard của web (Camera / Gợi ý / Xác nhận) chuyển tab theo lời, ghi "Ảnh minh hoạ".
         49,9-56,7 báo cáo: báo cáo 30 ngày thật, biểu đồ lộ dần, lia sang theo bàn rồi tiền mặt/chuyển khoản.
         56,7-65,5 khách: sang nền giấy, điện thoại trượt lên; màn thật đổi theo lời: trang quán, đặt bàn, điểm, vòng quay, ví voucher.
         65,5-73 thi đấu: mã QR trên mép bàn, quét -> trận đang đấu -> Elo #10 / 1012.
         73-81 kết: bi cái đẩy bi 8 vào giữa, chữ quét vào, câu chốt, địa chỉ web giữ 3 s.
BANNED:  nền tối trống với vật nhỏ trôi; glow, hạt; gradient tím/xanh, kính; giấy kem + serif nghiêng + nhãn mono;
         mọi thứ cùng mờ-trượt lên; chữ trôi khi đang đọc; 3 thẻ hàng ngang, lưới KPI dựng tay; logo ghim góc; dashboard bịa.
         Không gọi mô phỏng là camera AI thật: cảnh camera dùng tranh minh hoạ có nhãn. Số liệu màn hình là dữ liệu mẫu, có nhãn "Dữ liệu minh hoạ".
QA:      2 (bàn sáng), 9 (thẻ 1), 16 (thẻ 4), 21 (logo), 27 (đẩy vào Bàn 01), 37 (hoá đơn), 46 (gợi ý), 53 (báo cáo), 61 (điện thoại), 69 (Elo), 79 (thẻ kết).
