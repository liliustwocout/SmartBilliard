# Trang giới thiệu và chơi thử bằng biệt danh (thiết kế ngắn)

Ngày 01/12/2026. Trạng thái: **chờ duyệt**.

## Mục đích
Ngày thi, AI chạy trên laptop với video có sẵn. Web công khai để ban giám khảo và người dùng đọc giới thiệu rồi chơi thử tích điểm, quay thưởng trên điện thoại của họ. Người dùng đã chọn: **chỉ nhập biệt danh**.

- Thành công: quét QR → đọc trang giới thiệu → gõ biệt danh → check-in → quay, không cần số điện thoại hay mật khẩu.
- Không làm: camera hoặc video trên web, bảng xếp hạng, đổi điểm lấy quà, chế độ chơi thử cho nhiều quán.
- Không được xảy ra: quán thật bị tạo tài khoản ẩn danh; trang nói quá về AI; cả hội trường bị chặn vì dùng chung IP.

## Cách làm đã cân nhắc
| Cách | Đánh đổi | |
|---|---|---|
| API riêng tạo khách mời cho một quán được cấu hình | Thêm vài API và nhánh giao diện, không đổi bảng dữ liệu | **Chọn** |
| Một tài khoản dùng chung cho mọi người | Nhanh nhất, nhưng điểm, lượt quay và voucher lẫn vào nhau | Loại |
| Web tự bịa số điện thoại và mật khẩu rồi gọi API đăng ký cũ | Không sửa backend, nhưng tạo dữ liệu giả trông như thật và vẫn vướng giới hạn đăng ký | Loại |

## Trang giới thiệu
Người chưa đăng nhập mở `/` thấy trang giới thiệu; đăng nhập của quán chuyển sang `#/login`. Link riêng của quán cho khách giữ nguyên. Thiết kế cho 375 px trước, dùng giao diện "Nỉ bàn" và Tròn Vo sẵn có.

```
┌ SmartBilliard ───────────────┐
│ Tính giờ, tính tiền cho      │
│ quán bi-a.                   │
│ [ Chơi thử ]                 │  ← nút chính, thấy ngay không cần cuộn
│ Chơi thế nào: 1 biệt danh    │
│   2 check-in   3 quay thưởng │
│ Quán dùng được gì: mở bàn,   │
│   tính tiền, đặt lịch, báo   │
│   cáo, tích điểm             │
│ Nhận diện bằng camera:       │
│   đang thử nghiệm            │
│ [Mã QR của trang này]        │
│ Đăng nhập cho quán           │
└──────────────────────────────┘
```
Phần camera ghi đúng thực tế: đang thử nghiệm, demo bằng video trên laptop, **chưa dùng để mở bàn hay tính tiền**. Không đưa số liệu chưa đo, tên hay thông tin cá nhân.

## Chơi thử
- Cấu hình `MANAGE_GUEST_VENUE_SLUG` chỉ ra đúng một quán demo. Để trống (mặc định) thì chế độ này tắt: API trả 404 và trang giới thiệu ẩn nút "Chơi thử".
- `GET /api/public/guest` cho biết chế độ có bật không và tên quán. `POST /api/auth/guest` nhận biệt danh (2–24 ký tự, bỏ khoảng trắng thừa, không ký tự điều khiển), tạo khách có tên đăng nhập ngẫu nhiên `guest-…` và **không có mật khẩu dùng được**.
- Phiên của khách mời kéo dài 7 ngày (tài khoản thường 12 giờ).
- Khách mời bấm check-in không cần wifi hay mã, được ghi phương thức `guest`. Các luật khác giữ nguyên: mỗi ngày một check-in, một lượt quay; tỷ lệ, tồn kho và voucher do backend quyết định.
- Giao diện khách mời có Trang chủ, Vòng quay, Ví, Cá nhân. Ẩn đặt bàn, lịch sử chơi, đổi mật khẩu; backend cũng từ chối khách mời đặt bàn. Đăng xuất phải xác nhận vì sẽ mất tài khoản.
- Luôn hiện dòng "Bản chơi thử: điểm và voucher không có giá trị quy đổi."
- Chủ quán demo cấu hình giải thưởng và bật vòng quay bằng màn hình sẵn có.

## Chống nghẽn và lạm dụng
- Sau proxy, API hiện thấy mọi người chung một IP. Lấy IP theo `MANAGE_TRUSTED_PROXIES`. Đi qua Vercel thì IP vẫn có thể trùng nhau, nên mức "30 lượt đăng nhập và đăng ký trong 5 phút" chuyển thành cấu hình, đặt cao hơn khi chạy thật. Khoá tài khoản sau 5 lần sai giữ nguyên.
- Tạo khách mời có trần riêng cho cả hệ thống: 300 lượt mỗi giờ và 2.000 khách mời mỗi ngày (cấu hình được). Không giới hạn theo IP.
- Kiểm tối đa 4 mật khẩu cùng lúc để RAM không tăng vọt.
- Chấp nhận: một người đổi trình duyệt hoặc xoá cookie sẽ tạo được tài khoản mới để quay thêm.

## Kiểm chứng
- Test API: tắt mặc định; chỉ đúng quán demo; không đăng nhập được bằng mật khẩu vào tài khoản khách mời; check-in một lần mỗi ngày; không đặt được bàn; trần tạo tài khoản; khách thường vẫn theo luật check-in cũ; IP sau proxy.
- Test web và xem thật ở 375 px: trang giới thiệu → chơi thử → quay.
- Thử tải trên máy chủ thật trước ngày thi (ví dụ 100 người vào trong một phút). Chưa thử thì ghi là chưa kiểm.

## Để người làm tự quyết
Tên component, bố cục chi tiết, câu chữ (theo skill `humanizer`).

## Ngoài bản này
Cài lên VPS và nối Vercel là việc riêng, đang chờ duyệt.
