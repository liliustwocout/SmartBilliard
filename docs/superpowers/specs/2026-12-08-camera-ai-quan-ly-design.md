# Camera AI là một chức năng của phòng quản lý (chạy trên laptop)

Trạng thái: chờ duyệt.

## Mục đích

Camera và video không còn là một phòng demo riêng. Chúng là một phần của web quản lý đang deploy; laptop đóng vai mini PC, xử lý AI tại chỗ. Chỉ cần dùng trên chính laptop đó.

## Người dùng thấy gì

Trang "Tổng quan bàn" (chủ quán, nhân viên):

```
[ Camera AI ]  ← bấm một lần là chạy
[ Camera AI · đang chạy: cam1_01.mp4 ]   [Webcam] [Tải video] [Dừng]
[ hình trực tiếp có khung nhận diện            ]

 Bàn 1  Trống               Bàn 2  Đang chơi 00:12
 AI: thấy đang chơi         AI: thấy đang chơi
 [Mở bàn]                   [Tính tiền]
```

- Bàn trống mà AI thấy đang chơi: thẻ bàn nổi lên, người trực bấm "Mở bàn".
- AI không tự mở, không tự đóng, không tính tiền. Giờ và tiền vẫn do máy chủ quản lý.
- Máy không chạy AI (điện thoại, máy khác): trang giữ nguyên như hiện nay, không báo lỗi.
- Bàn số 1, 2… của vùng camera ứng với bàn theo thứ tự trong danh sách quán.

## Cách làm

Trình duyệt trên laptop gọi thẳng dịch vụ AI tại `127.0.0.1:8000` (chính là `apps/api` đang có). Video không rời máy, không đưa lên VPS.

- `apps/api`: cho phép thêm đúng một nguồn web (địa chỉ Vercel, đặt bằng biến môi trường) được đọc và điều khiển; thêm API chuyển sang webcam nếu chưa có.
- `apps/manage_web`: thêm khối Camera AI và nhãn AI trên thẻ bàn; hỏi trạng thái khoảng 2 giây một lần.
- Không phải gõ lệnh: dịch vụ AI tự chạy ẩn khi đăng nhập Windows (cài một lần trên laptop này, gỡ được), như mini PC cắm điện là chạy. Lúc chờ không mở camera.
- Bấm "Camera AI" trên web là tự làm hết: nối dịch vụ, mở nguồn (nguồn dùng lần trước, mặc định webcam), chạy AI, hiện hình.
- Không dùng cách để trang web tự khởi chạy chương trình (giao thức `smartbilliard://`): trình duyệt hỏi xác nhận và khó biết đã chạy chưa.
- `apps/manage_api` và VPS: không đổi.

## Các cách đã cân nhắc

- Trình duyệt gọi thẳng laptop (chọn): ít việc nhất, không lộ dịch vụ AI ra Internet.
- Laptop gửi kết quả lên VPS: xem được từ xa, nhưng thêm xác thực thiết bị và API mới; không cần vì chỉ dùng trên laptop.
- Chạy cả web quản lý trên laptop: không còn là bản đang deploy.

## Không làm đợt này

Vẽ vùng bàn (ROI) trong web quản lý (vẫn làm một lần bằng công cụ cũ trên laptop, như lúc lắp máy); xem camera từ xa; nhiều camera; AI tự mở bàn.

## Rủi ro phải thử đầu tiên

Chrome có thể chặn hoặc hỏi quyền khi trang HTTPS gọi `127.0.0.1`, kể cả luồng hình. Thử việc này trước khi làm giao diện. Nếu bị chặn, quay lại bàn cách khác.

## Kiểm chứng

pytest, `npm test`, build; chạy thật với video trong `data/recordings` trên bản deploy. Chưa có số đo độ chính xác của AI; vùng bàn trong `configs/zones.json` chưa được kiểm khớp với video mẫu.
