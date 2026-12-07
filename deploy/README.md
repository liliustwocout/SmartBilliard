# Triển khai phòng quản lý

Bản công khai gồm hai phần:

- **Web** (`apps/manage_web`) chạy trên Vercel, chuyển `/api/*` sang máy chủ API.
- **API** (`apps/manage_api`) chạy trên một VPS Ubuntu bằng systemd + venv, sau nginx. Không dùng Docker để nhẹ trên máy ít RAM và không đổi cấu hình mạng của máy.

Phòng demo (`apps/api`, `apps/web`) không đưa lên mạng.

## Bố cục trên VPS

```
/opt/smartbilliard/
  app    -> releases/<sha>      symlink tới bản đang chạy
  venv   -> venvs/<mã>          symlink tới môi trường Python
  env                           cấu hình (root:smartbilliard, 640), xem vps/env.example
  data/manage.db, data/backups/ chỉ user smartbilliard đọc được
  deployed_sha, failed_sha      trạng thái tự cập nhật
```

## Cài lần đầu

1. `apt-get install --no-install-recommends python3.12-venv`
2. Tạo user hệ thống `smartbilliard` (không đăng nhập được) và các thư mục ở trên. `data/` thuộc user này, quyền 700.
3. Tạo `env` từ `vps/env.example`, thay tên miền thật.
4. Đặt code vào `releases/initial`, venv vào `venvs/initial` (cài `requirements-manage.txt`), rồi tạo hai symlink `app` và `venv`.
5. Chép `vps/*.service` và `vps/*.timer` vào `/etc/systemd/system/`.
6. `install -m 755 vps/update.sh /usr/local/sbin/smartbilliard-update`
7. `systemctl daemon-reload && systemctl enable --now smartbilliard smartbilliard-backup.timer smartbilliard-update.timer`
8. Thêm một site nginx riêng theo `vps/nginx.conf.example`, chạy `nginx -t`, `systemctl reload nginx`, rồi `certbot --nginx -d <tên miền>`.
9. Web: chép `vercel.json.example` thành `apps/manage_web/vercel.json`, thay tên miền và commit file này. Trên Vercel, đặt Root Directory là `apps/manage_web` và kết nối repo, nhánh production là `main`.

Tạo admin (người vận hành tự gõ mật khẩu):

```bash
cd /opt/smartbilliard/app && sudo -u smartbilliard env PYTHONPATH=. \
  MANAGE_DATABASE_URL=sqlite:////opt/smartbilliard/data/manage.db \
  /opt/smartbilliard/venv/bin/python scripts/manage_create_admin.py --login admin
```

## Tự cập nhật API

`smartbilliard-update.timer` chạy mỗi 5 phút. VPS tự hỏi GitHub (repo công khai, không cần token):

1. `main` có commit mới không.
2. Ba job `Tests (ubuntu-latest)`, `Tests (windows-latest)`, `Manage API runtime` của GitHub Actions đã đạt hết chưa.
3. Tải đúng commit đó, sao lưu cơ sở dữ liệu, kiểm schema, đổi symlink, khởi động lại, gọi `/api/health`.

Sao lưu hoặc kiểm schema lỗi thì bản cũ giữ nguyên. Bản mới không khởi động được thì quay về bản trước. Commit lỗi được ghi vào `failed_sha` và không thử lại; muốn thử lại thì xoá file này.

- Xem log: `journalctl -u smartbilliard-update -n 50`
- Chạy ngay: `systemctl start smartbilliard-update`
- Tạm tắt (ví dụ trong ngày thi): `systemctl disable --now smartbilliard-update.timer`

**Quyền:** ai đẩy được code vào `main` thì code đó sẽ chạy trên VPS bằng user `smartbilliard`. Hãy bật bảo vệ nhánh `main` và bật xác thực hai bước cho tài khoản GitHub. Script cập nhật chạy bằng root và **không tự cập nhật từ repo**; khi sửa `vps/update.sh` phải cài lại tay (bước 6).

**Web trên Vercel tự deploy khi `main` đổi** và không đợi CI, nên có thể lên trước API vài phút. Muốn build lại thì dùng Redeploy trên trang Vercel. Không chạy `vercel deploy` trong `apps/manage_web` nữa (Root Directory sẽ bị lặp), và không chạy ở gốc repo khi thư mục còn file riêng chưa commit. Trong ngày thi, không đẩy code vào `main`.

## Quay lui bằng tay

```bash
ls -t /opt/smartbilliard/releases
systemctl disable --now smartbilliard-update.timer
ln -sfn /opt/smartbilliard/releases/<bản cũ> /opt/smartbilliard/app
systemctl restart smartbilliard
```

## Sao lưu và khôi phục

Sao lưu chạy 3:30 sáng (giờ Việt Nam) mỗi ngày và trước mỗi lần cập nhật, giữ 14 bản. Nhiều lần cập nhật trong một ngày sẽ đẩy bản cũ ra sớm. Bản sao nằm **cùng máy**, nên hãy chép ra ngoài định kỳ.

Khôi phục: `systemctl stop smartbilliard`, chép bản sao đè lên `data/manage.db` (giữ chủ sở hữu `smartbilliard`), rồi `systemctl start smartbilliard`.

## Giới hạn

- Chưa có migration: đổi cột trong model thì bộ cập nhật dừng ở bước kiểm schema.
- Chỉ chạy 1 worker (giới hạn đăng nhập đang lưu trong bộ nhớ).
- Đi qua Vercel, API thấy IP của Vercel thay cho IP khách: check-in bằng wifi không dùng được và giới hạn theo IP là chung.
