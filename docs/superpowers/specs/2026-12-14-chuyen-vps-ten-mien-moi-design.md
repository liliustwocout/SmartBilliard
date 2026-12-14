# Chuyển SmartBilliard sang tên miền mới trên VPS, bỏ Vercel, gộp dự án Bi-a-Manage cũ

Ngày: 14/12/2026. Trạng thái: người dùng duyệt hướng đi (bỏ Vercel, tự deploy khi `main` đổi); các bước xoá trên VPS chờ xác nhận riêng.

## Vì sao

- Người dùng mua `smartbilliard.io.vn` và muốn web + API ở cùng tên miền trên VPS `180.93.116.58`, không dùng Vercel.
- VPS đang chạy thêm dự án cũ Bi-a-Manage (`bidachuquyet.io.vn`, Node + pm2 + MySQL `cuemaster`) của chính quán Bi a Chú Quyết. Dự án này được thay bằng SmartBilliard; dữ liệu khách chuyển vào quán `bi-a-chu-quyet` đã có trên SmartBilliard.

## Hiện trạng (khảo sát chỉ đọc)

- Ubuntu 24.04, RAM 961 MB + swap 4 GB, đĩa trống 5,9 GB. Node 22, certbot có sẵn.
- SmartBilliard: `/opt/smartbilliard`, systemd `smartbilliard` 127.0.0.1:8100, nginx site `smartbilliard` cho `180-93-116-58.sslip.io` (chỉ `/api`), tự cập nhật bằng `smartbilliard-update.timer` (5 phút, đợi CI). Đang chạy `baec47b` (đã có gói theo quán).
- Bi-a-Manage: `/var/www/Bi-a-Manage`, pm2 `lilius-backend` 127.0.0.1:4000, nginx site `bida`, MySQL `cuemaster`, file cũ `/var/lib/lilius/db.json`.
- Dữ liệu cũ: 57 khách + 2 admin (số điện thoại `+84…`, mật khẩu scrypt Node), ví 4.271 điểm (khách 3.971), 343 check-in (05/08–09/11/2026), 756 dòng sổ điểm, 413 lượt quay, 12 dải IP, 7 quà. 1 quà chưa đổi (hiện vật, đã hết hạn 24/10). **Cột `raw_password` lưu mật khẩu chữ thường của 14 tài khoản.**

## Mục tiêu

1. `https://smartbilliard.io.vn` (và `www.` chuyển về) phục vụ web `apps/manage_web` và `/api` từ VPS. Một nguồn duy nhất, cookie cùng site.
2. Commit mới trên `main` đạt CI → VPS tự cập nhật **cả API và web** (build web trên VPS). Lỗi thì giữ bản cũ.
3. Khách Bi-a-Manage đăng nhập trang quán `#/c/bi-a-chu-quyet` bằng số điện thoại và mật khẩu cũ, thấy đúng điểm, chuỗi ngày và lịch sử check-in.
4. Gỡ Bi-a-Manage khỏi VPS sau khi người dùng kiểm tra xong, có bản lưu trữ đầy đủ (không có mật khẩu chữ thường).
5. `bidachuquyet.io.vn` và `180-93-116-58.sslip.io` chuyển hướng 301 sang tên miền mới.

## Không làm / tránh

- Không chuyển `raw_password`, phiên đăng nhập, OTP, thiết bị, cờ rủi ro, nhật ký admin, 2 admin cũ (giữ trong bản lưu trữ).
- Không ghi đè vòng quay hiện có của quán; 7 quà cũ chỉ liệt kê trong báo cáo để chủ quán tự nhập lại nếu muốn.
- Không chuyển 10 lượt quay chưa dùng và lịch sử 413 lượt quay: `spin_tickets` của SmartBilliard bắt buộc gắn một check-in và hết hạn ≤ 14 ngày, các lượt cũ đã quá hạn. Ghi rõ trong báo cáo.
- Không xoá gì trên VPS khi chưa có bản lưu trữ đã tải về laptop và người dùng xác nhận.
- Build web không chạy bằng root; `npm ci --ignore-scripts`.

## Thiết kế

### Deploy (repo `deploy/`)

- `update.sh`: sau khi giải nén commit, build web bằng user dịch vụ: chép `apps/manage_web` vào thư mục tạm, `npm ci --ignore-scripts --no-audit --no-fund` (cache `node_modules` theo hash `package-lock.json` ở `$BASE/node_cache/<hash>`), `npm run build` với `NODE_OPTIONS=--max-old-space-size=512`, `nice`. Kết quả chép vào `$RELEASE/web`. Build lỗi → `fail`, giữ bản cũ. Symlink `app` đổi nguyên tử nên web và API lên cùng lúc.
- nginx site mới `smartbilliard` cho `smartbilliard.io.vn`: `root /opt/smartbilliard/app/web`, `try_files $uri /index.html`, `/api/` proxy 8100, cache dài cho `/assets/`, không cache `index.html`/`sw.js`/manifest. `www` và hai tên miền cũ → 301.
- `env`: `MANAGE_ALLOWED_HOSTS=smartbilliard.io.vn,www.smartbilliard.io.vn,127.0.0.1,localhost`, `MANAGE_EXTRA_ORIGINS=https://smartbilliard.io.vn`.
- Xoá `apps/manage_web/vercel.json`, `deploy/vercel.json.example`; README deploy viết lại phần web.
- Người dùng gỡ project trên Vercel (hoặc ngắt kết nối Git) sau khi tên miền mới chạy.

### Chuyển dữ liệu

- `scripts/legacy_export_cuemaster.sh` (chạy trên VPS bằng root): đọc `.env` của Bi-a-Manage, xuất các bảng cần thiết ra một JSON (`JSON_ARRAYAGG` của MySQL 8), **không có `raw_password`**, quyền 600.
- `scripts/import_cuemaster.py --json … --venue-slug bi-a-chu-quyet [--apply]`: mặc định chạy thử (in báo cáo, không ghi). `--apply` ghi trong một giao dịch, sao lưu DB trước (dùng `manage_backup`). Chạy lại không nhân đôi (mỗi bản ghi mang `ref` từ id cũ).
  - Khách: `login = normalize_phone(phone_e164)`, `display_name`, `created_at`, mật khẩu đổi từ `scrypt$<salt b64url>$<key b64url>` sang `scrypt$16384$8$1$<salt b64>$<key b64>` (Node mặc định N=16384, r=8, p=1, khoá 64 byte). Khách trùng số điện thoại đã có ở quán: giữ tài khoản SmartBilliard (mật khẩu hiện tại), chỉ cộng dữ liệu cũ.
  - Điểm: mỗi dòng `wallet_ledger` có `points_delta ≠ 0` → `point_ledger` (`reason = legacy`, `ref = legacy:<id cũ>`, giữ `created_at`). `customer_game.points` cộng thêm số dư cũ; kiểm tổng sổ = số dư cũ cho từng khách, lệch thì dừng.
  - Check-in: `check_ins` → `checkins` (`day = business_date`, `method = legacy`, `ip = observed_ip`); trùng ngày với check-in đã có thì bỏ qua. `customer_game.best_streak = max(...)`, `last_checkin_day` = ngày mới nhất, `streak` = chuỗi cũ (sẽ tự về 0 ở lần check-in tới nếu đứt).
  - Wifi: `venue_networks` cũ (đang bật) → thêm CIDR chưa có.
  - Ghi audit `legacy_import` (số lượng, không có dữ liệu cá nhân).
- Test: `apps/manage_api/tests/test_import_cuemaster.py` với JSON giả: chạy thử không ghi; `--apply` đúng số; mật khẩu cũ đăng nhập được qua API; chạy lại không đổi; trùng số điện thoại gộp; tổng sổ lệch thì dừng.

### Thứ tự trên VPS (mỗi bước xoá cần người dùng xác nhận)

1. Người dùng trỏ DNS: `A smartbilliard.io.vn → 180.93.116.58`, `CNAME www → smartbilliard.io.vn`.
2. Merge PR deploy; cài lại `update.sh` vào `/usr/local/sbin` (bằng tay, root); thêm nginx site + `certbot --nginx -d smartbilliard.io.vn -d www.smartbilliard.io.vn`; sửa `env`; đợi bản tự cập nhật đầu tiên có `web/`.
3. Xuất JSON + lưu trữ Bi-a-Manage (`/root/archive/bi-a-manage-<ngày>.tar.gz`: mysqldump bỏ `raw_password`, code không có `node_modules`, `.env`, nginx `bida`, `db.json`), tải về laptop.
4. Chạy thử import trên bản sao `manage.db`, rồi `--apply` trên bản thật. Người dùng đăng nhập thử vài khách cũ.
5. (Xác nhận) Dừng và xoá pm2 `lilius-backend`, nginx `bida` → 301, xoá `/var/www/Bi-a-Manage`, drop DB `cuemaster`, gỡ MySQL và pm2 (giữ Node để build web).
6. Người dùng gỡ Vercel.

## Các cách đã cân nhắc (web)

1. **Build web trên VPS trong `update.sh`** (chọn): không cần token, một chỗ deploy, dùng Node có sẵn; tốn ~1 phút CPU mỗi lần, có swap.
2. Build trong GitHub Actions, VPS tải artifact: artifact cần token để tải; Release công khai thì thêm bước phát hành.
3. Giữ Vercel, chỉ trỏ tên miền: người dùng không muốn.
