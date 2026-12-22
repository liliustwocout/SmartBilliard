# Lương nhân viên và thuế hộ kinh doanh

Ngày: 22/12/2026. Trạng thái: người dùng đã duyệt ngày 22/12/2026.

Ký hiệu trong tài liệu: **[Người dùng]** là điều người dùng đã yêu cầu; **[Đề xuất]** là lựa chọn của người viết, sửa được khi duyệt; **[Chưa đối chiếu]** là quy định mới đọc qua nguồn thứ cấp.

## Vì sao

[Người dùng] Cần phần tính lương cho nhân viên và phần thuế cho quán theo quy định mới nhất của Việt Nam; chủ quán xuất được Excel hoặc có sẵn bản Word.

App đã có chấm công, bảng công và doanh thu tách tiền giờ/tiền món, nhưng chủ quán vẫn phải tự cộng lương và tự đoán số thuế.

## Mục tiêu

- Mỗi tháng chủ quán có bảng lương đúng từ dữ liệu chấm công, chốt được và không tự đổi sau khi chốt.
- Nhân viên xem được phiếu lương của chính mình.
- Chủ quán biết doanh thu đang ở đâu so với mốc 1 tỷ, ước tính số thuế và hạn nộp.
- Xuất Excel để làm việc tiếp, xuất Word để in và ký.

## Không làm

- Không nộp tờ khai, không phát hành hoá đơn điện tử, không đăng ký BHXH thay chủ quán.
- Không tính cho công ty (GTGT khấu trừ, thuế TNDN). Chỉ hộ kinh doanh. [Đề xuất]
- Không chuyển tiền lương. App chỉ ghi "đã trả".
- Không tính thuế cho kỳ 2026: tính năng dùng từ kỳ tính thuế 2027. Năm 2026 chỉ hiện tổng doanh thu để chủ quán đối chiếu. [Đề xuất] Lý do: 2026 có thêm chính sách giảm 20% tỷ lệ GTGT đến 31/12/2026, làm riêng cho vài ngày cuối năm không đáng.
- Không sửa phòng demo `apps/api`, `apps/web`.

## Điều tuyệt đối tránh

- Số trên bảng lương đã chốt thay đổi vì sửa chấm công, đổi đơn giá hoặc cập nhật mức luật.
- Có mục "phạt tiền" trừ lương. Bộ luật Lao động Điều 127 cấm phạt tiền, cắt lương thay kỷ luật. [Chưa đối chiếu]
- Trình bày số ước tính như số thuế chính thức.
- Nhân viên này xem được lương nhân viên khác; quán này xem được dữ liệu quán khác.

## Hiện trạng liên quan

- `staff_profiles`: hình thức lương (`per_shift`, `monthly`, `hourly`) và đơn giá.
- `attendance_logs`: giờ vào/ra (UTC), `work_date` theo giờ quán, đơn giá chụp lúc vào ca, `estimated_pay_vnd` (chủ quán ghi đè được).
- `GET /reports/timesheet`: tạm tính lương. **Lỗi:** lương tháng tính đủ cả tháng chỉ cần có 1 ca; đơn giá tháng lấy từ hồ sơ hiện tại chứ không lấy đơn giá chụp theo ca.
- `play_sessions`: `table_amount`, `items_amount`, `voucher_discount`, `total_amount`. Báo cáo tính theo ngày kết thúc phiên, giờ quán, sau voucher.
- `products`, `session_items`: chưa có nhóm thuế.
- Cọc đặt bàn đang là giả lập, nên cọc bị mất không tính vào doanh thu thuế. Khi có thanh toán thật phải xem lại.

## Các cách đã cân nhắc

| Cách | Được | Mất |
|---|---|---|
| **A. Tính trong app, xuất Excel/Word (chọn)** | Số chốt có nhật ký, nhân viên xem phiếu lương trên điện thoại, cảnh báo mốc 1 tỷ liên tục | Phải tự duy trì bảng mức luật |
| B. Chỉ xuất Excel có công thức | Làm nhanh, chủ quán tự sửa | Không khoá được số, dễ sửa hỏng công thức, không có phiếu lương trên app |
| C. Đẩy số liệu sang phần mềm kế toán | Không phải theo dõi luật | Phụ thuộc bên thứ ba, chủ quán trả thêm tiền, không dùng được ngay |

## Bảng mức luật

Một module Python thuần `apps/manage_api/legal_rules.py`, không phụ thuộc FastAPI. Mỗi mức có: giá trị, `effective_from`, `effective_to`, văn bản, `verified` (đã đối chiếu văn bản gốc hay chưa). Hàm tra theo ngày; không có mức phù hợp thì báo lỗi, không lấy mức gần nhất.

Kỳ lương đã chốt lưu bản chụp các mức đã dùng.

Còn mức nào `verified = false` thì màn hình và file xuất ghi "Ước tính, mức luật chưa đối chiếu văn bản gốc".

### Mức cho lương [Chưa đối chiếu]

| Mức | Giá trị | Văn bản |
|---|---|---|
| Lương tối thiểu 2026, vùng I–IV (tháng) | 5.310.000 / 4.730.000 / 4.140.000 / 3.700.000 | NĐ 293/2025 |
| Lương tối thiểu 2026, vùng I–IV (giờ) | 25.500 / 22.700 / 20.000 / 17.800 | NĐ 293/2025 |
| Lương tối thiểu từ 01/01/2027 (tháng) | 5.700.000 / 5.080.000 / 4.450.000 / 4.040.000 | NĐ 399/2026 |
| Lương tối thiểu từ 01/01/2027 (giờ) | 27.400 / 24.400 / 21.400 / 19.400 | NĐ 399/2026 |
| Giờ đêm | 22:00–06:00, cộng ít nhất 30% | BLLĐ Điều 98, 106 |
| Tăng ca | 150% ngày thường, 200% ngày nghỉ tuần, 300% ngày lễ; tăng ca đêm cộng thêm 20% | BLLĐ Điều 98 |
| Giới hạn tăng ca | 40 giờ/tháng, 200 giờ/năm (300 trong một số trường hợp) | BLLĐ Điều 107 |
| Bảo hiểm, nhân viên | 10,5% (hưu trí 8, y tế 1,5, thất nghiệp 1) | Luật BHXH 2024, NĐ 188/2025, NĐ 374/2025 |
| Bảo hiểm, quán | 21,5%; từ 01/02/2027 đến 31/12/2027 là 21,3% | như trên, NĐ 424/2026 |
| Sàn lương đóng bảo hiểm | mức tham chiếu 2.530.000 | NĐ 161/2026 |
| Trần lương đóng BHXH, BHYT | 50.600.000 | 20 lần mức tham chiếu |
| Trần lương đóng BHTN | 20 lần lương tối thiểu vùng | Luật Việc làm 2025 |
| Biểu thuế TNCN tháng | đến 10 triệu 5%; 10–30 triệu 10%; 30–60 triệu 20%; 60–100 triệu 30%; trên 100 triệu 35% | Luật 109/2025 |
| Giảm trừ | bản thân 15.500.000; mỗi người phụ thuộc 6.200.000 | Luật 109/2025 |
| Khấu trừ 10% | không có hợp đồng hoặc hợp đồng dưới 3 tháng, trả từ 5.000.000/lần | NĐ 253/2026 |

### Mức cho thuế quán [Chưa đối chiếu]

| Mức | Giá trị | Văn bản |
|---|---|---|
| Ngưỡng không nộp GTGT, TNCN | doanh thu năm đến 1.000.000.000 | NĐ 68/2026, sửa bởi NĐ 141/2026 |
| `SERVICE`: tiền giờ bi-a | GTGT 5%, TNCN 2% | danh mục ngành nghề, chưa rõ số văn bản đang hiệu lực |
| `FOOD_SERVICE`: ăn uống phục vụ tại quán | GTGT 3%, TNCN 1,5% | như trên |
| `GOODS`: bán hàng hoá | GTGT 1%, TNCN 0,5% | như trên |
| Chọn cách tính TNCN | doanh thu trên 1 đến 10 tỷ, từ kỳ 2027 | Luật 33/2026 |
| TNCN theo thu nhập | 15% (trên 1 đến 3 tỷ), 17% (trên 3 đến 50 tỷ), 20% (trên 50 tỷ) | NĐ 68/2026 |
| Giảm 30% TNCN | kỳ 2026 và 2027, doanh thu đến 10 tỷ, đủ điều kiện | NQ 43/2026, NĐ 398/2026 |

## Đợt 1: Lương

### Thông tin thêm cho mỗi nhân viên

Bảng mới `staff_payroll_profiles` (không đổi bảng cũ):

- Loại hợp đồng: không có, dưới 1 tháng, từ 1 đến dưới 3 tháng, từ 3 tháng.
- Toàn thời gian hoặc bán thời gian; số ngày công chuẩn mỗi tháng (mặc định 26).
- Tham gia bảo hiểm (có/không) và mức lương đóng. App gợi ý, chủ quán quyết định: hợp đồng từ 1 tháng thì gợi ý có, trừ người bán thời gian lương dưới mức tham chiếu.
- Số người phụ thuộc; có cam kết không khấu trừ 10% hay không.
- Đơn giá đã gồm phụ cấp đêm hay chưa (mặc định: chưa).

Cài đặt theo quán: vùng lương tối thiểu, danh sách ngày lễ. Ngày lễ do chủ quán nhập vì lịch nghỉ Tết công bố theo từng năm.

### Cách tính một phiếu lương

1. **Lương chính.** Theo ca và theo giờ: tổng `estimated_pay_vnd` của ca đã đóng, giữ nguyên số chủ quán đã ghi đè. Theo tháng: tổng (đơn giá chụp theo ngày làm ÷ ngày công chuẩn), cộng ngày nghỉ có lương do chủ quán nhập, không vượt một tháng lương. Cách này sửa lỗi tính đủ tháng và xử lý được việc đổi đơn giá giữa tháng.
2. **Đơn giá giờ quy đổi.** Theo giờ: chính đơn giá. Theo ca: đơn giá ÷ số giờ ca đã phân, không có lịch thì chia số giờ làm thực tế. Theo tháng: đơn giá ÷ (ngày công chuẩn × 8).
3. **Phụ cấp đêm.** Số phút nằm trong 22:00–06:00 × đơn giá giờ × 30%. Bỏ qua nếu đơn giá đã gồm phụ cấp đêm.
4. **Tăng ca.** App đề xuất phần vượt 8 giờ/ngày, phần vượt 48 giờ/tuần (không tính hai lần), giờ làm ngày lễ và ngày nghỉ tuần do chủ quán đánh dấu. Chủ quán duyệt từng dòng thì mới tính. Phần nào lương chính đã trả 100% thì chỉ cộng phần chênh.
5. **Khoản cộng:** thưởng, phụ cấp.
6. **Bảo hiểm** phần nhân viên; hiện riêng phần quán đóng.
7. **TNCN.** Hợp đồng từ 3 tháng: biểu luỹ tiến. Còn lại: 10% trên khoản trả từ 5 triệu, trừ khi có cam kết.
8. **Khoản trừ:** tạm ứng, bồi thường thiệt hại. Bồi thường không quá 30% lương thực trả sau bảo hiểm và thuế (Điều 102).
9. **Thực nhận.** Không được âm; nếu âm app báo lỗi và yêu cầu chuyển bớt tạm ứng sang kỳ sau.

Tiền là số nguyên VND. Mỗi dòng làm tròn nửa lên tới 1 đồng; giữ cách làm tròn 1.000 đồng/ca đang có của lương giờ. Tỷ lệ lưu bằng số nguyên phần vạn, không dùng số thực.

Phiếu lương minh hoạ (30.000 đ/giờ, 100 giờ, trong đó 40 giờ đêm, không tham gia bảo hiểm):

```
Lương chính      100 giờ × 30.000        3.000.000
Phụ cấp đêm      40 giờ × 30.000 × 30%     360.000
Tạm ứng          15/01                    −500.000
--------------------------------------------------
Thực nhận                                2.860.000
```

### Chốt kỳ lương

- Mỗi quán một kỳ cho mỗi tháng: `DRAFT` → `FINALIZED` → `PAID`.
- `DRAFT` luôn tính lại từ chấm công. Chốt là chép toàn bộ dòng tiền và mức luật vào bảng riêng.
- Không chốt được khi còn ca chưa đóng hoặc thực nhận âm. Lương dưới mức tối thiểu hoặc tăng ca quá giới hạn thì cảnh báo, chủ quán phải xác nhận mới chốt.
- Mở lại kỳ `FINALIZED` cần lý do. Kỳ `PAID` không mở lại; sai lệch đưa vào kỳ sau bằng một dòng điều chỉnh có ghi chú.
- Sửa chấm công thuộc kỳ đã chốt: vẫn cho sửa, app báo kỳ đó đã chốt và số lương không đổi.
- Chốt, mở lại, đánh dấu đã trả và xuất file đều ghi `audit_log`.

### Màn hình (thiết kế ở 375 px trước)

Tab "Bảng lương" trong trang Nhân viên, chỉ chủ quán:

```
‹ Tháng 01/2027 ›              [Nháp]
Tổng thực trả            18.450.000 đ
Quán đóng bảo hiểm        2.130.000 đ
! 2 việc cần xử lý trước khi chốt    ›
-------------------------------------
An · Thu ngân            5.210.000  ›
Bình · Phục vụ           2.860.000  ›
-------------------------------------
[        Chốt lương tháng 01        ]
[ Xuất Excel ]         [ Xuất Word ]
```

Bấm một nhân viên để xem từng dòng tiền, thêm thưởng/tạm ứng, duyệt tăng ca. Nhân viên thấy phiếu lương đã chốt của mình trong "Ca & Chấm công"; không thấy kỳ nháp.

## Đợt 2: Thuế

### Dữ liệu

- `products.tax_group`: `GOODS`, `FOOD_SERVICE`, `SERVICE` hoặc trống. `session_items.tax_group_snapshot` chụp lúc thêm món; dòng cũ lấy theo nhóm hiện tại của món. Hai cột thêm qua `ADDED_COLUMNS`.
- `venue_tax_profiles`: tên người nộp thuế, mã số thuế, địa chỉ kinh doanh, cách tính TNCN (doanh thu/thu nhập), xác nhận đủ điều kiện giảm 30%.
- `tax_revenue_entries`: doanh thu ngoài app hoặc cơ sở khác cùng mã số thuế, theo tháng và nhóm. Ngưỡng 1 tỷ tính trên tổng doanh thu của một mã số thuế.
- `tax_cost_entries`: chi phí theo tháng và loại, có hoá đơn hay không; chỉ dùng để tính theo thu nhập. Quỹ lương đã chốt tự đưa vào.
- `tax_payments`: số đã nộp theo quý, do chủ quán ghi.

### Cách tính

1. Doanh thu theo nhóm: tiền giờ vào `SERVICE`, món vào nhóm của món. Lấy phiên `PAID`, theo ngày kết thúc giờ quán, đúng như báo cáo doanh thu.
2. Voucher `free_minutes` chỉ trừ tiền giờ. Voucher `discount_vnd` chia theo tỷ trọng các nhóm trong hoá đơn, phần lẻ dồn vào nhóm lớn nhất, để tổng luôn bằng `total_amount`.
3. Doanh thu năm đến 1 tỷ: số thuế 0, nhắc thông báo doanh thu.
4. Trên 1 tỷ: GTGT = toàn bộ doanh thu từng nhóm × tỷ lệ.
5. TNCN theo doanh thu = phần vượt 1 tỷ × tỷ lệ. Phần vượt chia cho các nhóm theo tỷ trọng doanh thu. **[Đề xuất, chưa tìm thấy quy định]**
6. TNCN theo thu nhập = (doanh thu − chi phí có hoá đơn − quỹ lương) × thuế suất, không âm.
7. Đủ điều kiện thì TNCN của kỳ 2027 nhân 70%.
8. Còn phải nộp = số luỹ kế từ đầu năm − số đã nộp. Nhờ vậy quán vượt mốc giữa năm vẫn thấy cả phần GTGT của các quý trước.

Ví dụ kiểm thử: tiền giờ 1,1 tỷ, đồ uống phục vụ tại quán 400 triệu. GTGT = 55.000.000 + 12.000.000 = 67.000.000. TNCN trước giảm = 366.666.667 × 2% + 133.333.333 × 1,5% = 9.333.333; sau giảm 30% là 6.533.333.

Món chưa phân nhóm vẫn vào tổng doanh thu để so mốc, nhưng app chưa hiện số thuế cho tới khi phân nhóm xong. Màn hình đưa thẳng tới danh sách món còn thiếu.

### Cảnh báo và lịch

- Cảnh báo khi doanh thu luỹ kế đạt 70%, 90% và 100% của 1 tỷ, kèm ngày dự kiến chạm mốc theo tốc độ 60 ngày gần nhất. [Đề xuất]
- Khi vượt mốc: nhắc đăng ký hoá đơn điện tử trong 30 ngày sau kỳ tính thuế.
- Lịch hạn: thông báo doanh thu 31/01 (hộ đến 1 tỷ); tờ khai quý vào ngày cuối tháng đầu quý sau (hộ trên 1 đến 50 tỷ). App hiện ngày theo quy định và ghi chú khi rơi vào cuối tuần, không tự dời.

### Màn hình

Trang `#/tax`, chỉ chủ quán, nằm trong nhóm "Quản lý":

```
Thuế 2027
[########------]  712 triệu / 1 tỷ
Dự kiến chạm mốc: tháng 10/2027
-------------------------------------
Nếu vượt mốc, ước tính cả năm
  GTGT                    51.200.000
  TNCN theo doanh thu        940.000
  TNCN theo thu nhập       3.100.000
-------------------------------------
Hạn gần nhất: 31/01/2028            ›
4 món chưa phân nhóm thuế           ›
[ Xuất Excel ]         [ Xuất Word ]
```

(Số trong khung chỉ để minh hoạ bố cục.)

## Xuất Excel và Word

[Người dùng] Chủ quán xuất được Excel hoặc có sẵn bản Word. "Docs" được hiểu là file `.docx`, mở được bằng Word và Google Docs. [Đề xuất]

| File | Định dạng | Nội dung |
|---|---|---|
| Bảng lương tháng | `.xlsx` | trang Bảng lương, Chi tiết công, Trích nộp bảo hiểm và thuế |
| Bảng lương ký nhận | `.docx` | A4 ngang, cột ký tên |
| Phiếu lương | `.docx` | mỗi nhân viên một trang, hoặc tải riêng một người |
| Số liệu thuế | `.xlsx` | doanh thu theo tháng và nhóm, cách tính, danh sách hoá đơn |
| Bảng kê thuế quý | `.docx` | tóm tắt số liệu và công thức để đưa kế toán |
| Thông báo doanh thu, tờ khai | `.docx` | điền sẵn vào mẫu chính thức |

- Thư viện mới: `openpyxl` 3.1.5 và `python-docx` 1.2.0 (kéo theo `lxml`, `et_xmlfile`), ghim trong `requirements-manage.txt` và `requirements.lock.txt`. Thư viện chuẩn của Python không tạo được hai định dạng này một cách hợp lý.
- Ô tiền là số thật có định dạng, không phải chữ. Tổng do backend tính và ghi thành giá trị: file có công thức sẽ hiện ô trống khi xem trước trên điện thoại vì chưa được tính.
- Chữ do người dùng nhập luôn ghi kiểu chuỗi, không để Excel hiểu thành công thức.
- Kỳ lương chưa chốt vẫn xuất được, có dòng "BẢN NHÁP" ở đầu trang.
- Phản hồi có `Cache-Control: no-store`. Tạo file trong bộ nhớ, không lưu lên đĩa máy chủ.

**Mẫu chính thức** là file `.docx` đặt trong repo kèm ngày hiệu lực và số văn bản. Mẫu 01/TKN-CNKD ban hành theo Thông tư 18/2026 được cho là đã thay bằng mẫu của Thông tư 50/2026, nên không ghi cứng. Chỉ bật từng mẫu sau khi có file tải từ nguồn chính thức; chưa có thì nút không hiện và chủ quán dùng bảng kê.

## Quyền và gói

- `payroll/*` thuộc `staff_ops`; `tax/*` thuộc tính năng mới `tax`. Cả hai từ gói Tiêu chuẩn. [Đề xuất]
- Bảng lương và thuế: chỉ chủ quán. Quản lý ca không xem được. Admin nền tảng không xem được, theo quyết định cũ là admin chỉ xem số tổng hợp.
- `my/payslips`: nhân viên chỉ đọc phiếu của chính mình.

## API chính (dưới `/api/venues/{id}`)

- `GET /payroll/{yyyy-mm}`; `POST .../finalize`, `/reopen`, `/mark-paid`
- `GET|PUT /payroll/settings`, `GET|PUT /payroll/staff/{user_id}`; `POST|DELETE /payroll/{yyyy-mm}/adjustments`; `PUT /payroll/{yyyy-mm}/entries/{user_id}` (ngày nghỉ, duyệt tăng ca)
- `GET /payroll/{yyyy-mm}/export.xlsx`, `/export.docx`, `/payslips.docx`
- `GET /my/payslips`, `GET /my/payslips/{yyyy-mm}.docx`
- `GET /tax/{year}`; `GET|PUT /tax/profile`; thêm/sửa/xoá `/tax/revenue-entries`, `/tax/cost-entries`, `/tax/payments`
- `GET /tax/{year}/export.xlsx`, `/export.docx`
- `PATCH /products/{id}` nhận thêm `tax_group`

Phần tính là hàm thuần trong `payroll.py` và `tax.py`; `payroll_api.py`, `tax_api.py`, `exports.py` chỉ đọc dữ liệu và trả kết quả.

## Kiểm thử

- Hàm lương: ca qua nửa đêm, giờ đêm ở đúng mốc 22:00 và 06:00, tháng 2, đổi đơn giá giữa tháng, lương tháng chỉ làm 1 ca (hồi quy), đúng mốc 5 triệu, đúng ranh từng bậc thuế, chuyển mức bảo hiểm ngày 01/02/2027, trần đóng bảo hiểm.
- Hàm thuế: đúng 1 tỷ và 1 tỷ + 1 đồng, ví dụ 1,5 tỷ ở trên, chia voucher khớp tổng, vượt mốc giữa năm.
- Chốt lương: hai lệnh chốt cùng lúc chỉ tạo một kỳ; sửa chấm công sau chốt không đổi số.
- Quyền: quán khác, nhân viên khác, quản lý ca, thiếu gói.
- Xuất file: mở lại bằng thư viện và so từng số với API; tên có dấu tiếng Việt; tên bắt đầu bằng `=`.
- Nâng cấp CSDL cũ không mất dữ liệu; `manage_schema_check.py` đạt.
- Giao diện: xem ở 375 px rồi desktop. Mở file thật bằng Excel, Word và Google Docs trên điện thoại.

## Cần xác nhận trước khi phát hành

Chưa đọc được văn bản gốc: thuvienphapluat.vn chặn đọc tự động, bản PDF Nghị định 141 là ảnh quét. Kế toán hoặc cơ quan thuế cần xác nhận:

1. Toàn bộ hai bảng mức ở trên và số văn bản đang hiệu lực của danh mục ngành nghề.
2. Cách chia phần 1 tỷ được trừ khi quán có nhiều nhóm ngành.
3. Tiền tăng ca, làm đêm miễn TNCN toàn bộ hay chỉ phần trả thêm. Tạm tính theo hướng chỉ miễn phần trả thêm.
4. Nghị định hướng dẫn chọn cách tính từ 2027 (đến 13/12/2026 chưa ban hành) và quy định giữ một cách tính trong 2 năm.
5. Điều kiện cụ thể của mức giảm 30% TNCN.
6. Khi vượt 1 tỷ giữa năm, GTGT các quý trước kê khai bổ sung thế nào.
7. Doanh thu tính thuế lấy trước hay sau voucher khuyến mãi. Tạm lấy sau voucher.
8. Công thức tăng ca ban đêm và cách trả ngày lễ cho người hưởng lương theo giờ, theo ngày.
9. Bi-a không thuộc diện chịu thuế tiêu thụ đặc biệt (các nguồn đọc được không liệt kê bi-a).
10. Nghĩa vụ BHXH của chính chủ hộ. App chỉ nhắc, không tính.

## Thứ tự làm

1. Bảng mức luật và hàm tính lương.
2. Kỳ lương, API, màn hình, phiếu lương.
3. Xuất Excel/Word cho lương. Xong đợt 1, dùng được độc lập.
4. Nhóm thuế cho món và hàm tính thuế.
5. Trang Thuế, cảnh báo, lịch hạn, xuất file.
6. Mẫu tờ khai chính thức, khi có file mẫu.

## Nguồn

- [Báo Chính phủ: ba lưu ý thuế hộ kinh doanh 2027](https://baochinhphu.vn/ba-van-de-ve-thue-ho-kinh-doanh-can-luu-y-khi-buoc-sang-nam-2027-102261215101516502.htm)
- [Nhân Dân: đổi cách tính thuế 2027](https://nhandan.vn/go-vuong-khi-ho-kinh-doanh-doi-cach-tinh-thue-nam-2027-post1008531.html)
- [Chính phủ: Nghị định 141/2026](https://xaydungchinhsach.chinhphu.vn/toan-van-nghi-dinh-so-141-2026-nd-cp-nang-nguong-doanh-thu-khong-phai-chiu-thue-len-1-ty-dong-119260504154326455.htm)
- [TAF: thuế hộ kinh doanh](https://taf.vn/thue-ho-kinh-doanh-2026.html)
- [MISA: danh mục ngành nghề](https://helpeshop.misa.vn/kb/danh-muc-nganh-nghe-tinh-thue-gtgt-thue-tncn-cho-hkd-cnkd)
- [Lương tối thiểu 2027](https://fastca.vn/luong-toi-thieu-vung-nghi-dinh-399)
- [Mức đóng BHXH 2027](https://vssid.org/muc-dong-bhxh-bat-buoc-2027/)
- [BHXH với hộ kinh doanh](https://chinhsachonline.chinhphu.vn/chu-ho-kinh-doanh-dong-bhxh-bat-buoc-muc-nao-90315.htm)
- [Khấu trừ 10%](https://vnen.vn/bai-viet/khau-tru-10-thue-tncn-tu-5-trieu)
- [Biểu thuế 5 bậc](https://newca.vn/bieu-thue-tncn-luy-tien-5-bac/)
- [Bộ luật Lao động 2019](https://hoatieu.vn/luat-lao-dong-45-2019-qh14-189872)
- [Mẫu thông báo doanh thu theo Thông tư 18 và 50](http://ketoanthienung.org/tin-tuc/mau-01-tkn-cnkd-theo-thong-tu-so-18-2026-tt-btc.htm)
