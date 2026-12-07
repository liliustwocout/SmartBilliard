# Quà quay thử trong admin và làm đẹp trang giới thiệu (thiết kế ngắn)

Ngày 05/12/2026. Trạng thái: **đã duyệt trong trò chuyện**.

## Mục đích
Quản trị hệ thống tự chỉnh quà của vòng quay chơi thử; trang giới thiệu đẹp hơn trên điện thoại của giám khảo.

## Cách đã cân nhắc (trang giới thiệu)
| Cách | Đánh đổi | |
|---|---|---|
| A. Chỉ CSS | Nhẹ nhất, hiệu ứng đơn giản | Loại |
| B. Thư viện `motion`, tự viết vài component | Thêm một thư viện, tải riêng cho trang giới thiệu | **Chọn** |
| C. GSAP + Lenis | Nặng, cuộn mượt ít tác dụng trên điện thoại | Loại |

## Quyết định
- Admin có mục "Quà quay thử": sửa ô quà và bật/tắt vòng quay của quán `MANAGE_GUEST_VENUE_SLUG`; luật kiểm tra giống trang chủ quán.
- Khách chơi thử không bị giới hạn/đảm bảo số quà mỗi ngày và không tính vào kế hoạch ngày; tỷ lệ và tồn kho vẫn áp dụng. Khách thật giữ nguyên.
- Trang giới thiệu: menu nổi, hero mặt bàn nỉ, 3 bước, ô tính năng, xem trước vòng quay (quà thật, không hiện tỷ lệ), camera ghi "đang thử nghiệm", mã QR. Thiết kế 375 px trước, tôn trọng `prefers-reduced-motion`, không thêm số liệu chưa đo.
