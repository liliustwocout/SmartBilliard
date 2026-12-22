# ADR 0006 — Tính lương, mức luật theo ngày hiệu lực và xuất Excel/Word

Ngày: 22/12/2026. Trạng thái: đã chấp nhận. Thiết kế: [lương và thuế](../../superpowers/specs/2026-12-22-luong-va-thue-design.md).

## Bối cảnh

- Bảng công cũ chỉ tạm tính tiền công; lương tháng hiện đủ tháng dù mới làm một ca.
- Lương tối thiểu, bảo hiểm và thuế TNCN đổi theo năm, có mức đổi giữa năm (tỷ lệ tai nạn lao động từ 02/2027).
- Chủ quán cần file để ký nhận và đưa kế toán.

## Quyết định

1. **Mức luật là dữ liệu có ngày hiệu lực** (`legal_rules.py`), không nằm trong công thức. Tra theo ngày 1 của tháng lương; không có mức thì báo lỗi chứ không lấy mức gần nhất. Mỗi mức có nguồn và cờ `verified`; còn mức `verified=False` thì UI và file ghi "Ước tính, mức luật chưa đối chiếu văn bản gốc".
2. **Hàm tính lương thuần** (`payroll.py`), không biết CSDL hay HTTP. Tiền là số nguyên, tỷ lệ là phần vạn, trung gian dùng `Fraction`.
3. **Kỳ nháp tính lại mỗi lần xem; chốt thì lưu bản chụp JSON** gồm phiếu lương và mức luật. Sửa chấm công, đơn giá hay bảng mức luật sau đó không đổi kỳ đã chốt.
4. **Duyệt tăng ca gắn với ngày, phút đêm và số phút** (`log_id:loại:ngày:phút_đêm:phút`). Sửa giờ công làm đổi các số này thì lần duyệt cũ hết hiệu lực.
5. **Lương là dữ liệu của quán:** chỉ chủ quán xem; admin nền tảng không có API đọc và nhật ký kỳ lương không ghi số tiền.
6. **Thêm `openpyxl` và `python-docx`** (kéo theo `lxml`, `et_xmlfile`). Thư viện chuẩn không tạo được hai định dạng này một cách hợp lý. File dựng trong bộ nhớ từ chính kết quả API, không lưu đĩa.

7. **Thuế hộ kinh doanh cũng là hàm thuần** (`tax.py`) đọc cùng bảng mức luật; số liệu tính lại mỗi lần xem từ hoá đơn đã thu và các khoản chủ quán nhập, không lưu số thuế.
8. **Nhóm thuế gắn với món và chụp vào dòng hoá đơn lúc thêm.** Còn doanh thu chưa phân nhóm thì không hiện số thuế, thay vì đoán nhóm.
9. **Chỉ tính từ kỳ 2027.** Năm 2026 chỉ hiện tổng doanh thu. App đặt hai cách tính TNCN cạnh nhau và không khuyên chọn cách nào.
10. **Bảng kê, không phải tờ khai.** Mẫu chính thức chỉ thêm khi có file mẫu từ nguồn chính thức.

## Hệ quả

- Phần lương chỉ thêm bảng mới. Phần thuế thêm 4 bảng và 2 cột cho phép trống (`products.tax_group`, `session_items.tax_group_snapshot`), CSDL cũ tự nâng cấp khi khởi động.
- Chưa có: khai theo tháng khi doanh thu trên 50 tỷ, quyết toán năm của cách tính theo thu nhập.
- Luật đổi thì thêm một dòng mức mới kèm test ngày chuyển, không sửa dòng cũ.
- Mức luật đang lấy từ nguồn thứ cấp. Trước khi quán dùng thật cần kế toán hoặc cơ quan thuế xác nhận rồi mới đổi `verified=True`.
