# Triển khai phòng quản lý

Bản công khai gồm hai phần:

Web (`apps/manage_web`) và API (`apps/manage_api`) chạy chung trên một VPS Ubuntu, cùng tên miền `smartbilliard.io.vn`:

- **API** chạy bằng systemd + venv ở 127.0.0.1:8100, nginx chuyển `/api/` vào.
- **Web** được build trên VPS trong mỗi lần cập nhật (`releases/<sha>/web`), nginx phục vụ file tĩnh.

API Không dùng Docker để nhẹ trên máy ít RAM và không đổi cấu hình mạng của máy.

Phòng demo (`apps/api`, `apps/web`) không đưa lên mạng.

## Bố cục trên VPS

```
/opt/smartbilliard/
  app    -> releases/<sha>      symlink tới bản đang chạy
  venv   -> venvs/<mã>          symlink tới môi trường Python
  env                           cấu hình (root:smartbilliard, 640), xem vps/env.example
  data/manage.db, data/backups/ chỉ user smartbilliard đọc được
  deployed_sha, failed_sha      trạng thái tự cập nhật
  webbuild/, npm-cache/         chỗ build web (giữ node_modules), thuộc user smartbilliard
  web.env                       (tuỳ chọn) biến VITE_* lúc build web, ví dụ VITE_TEAM_NAME
```

## Cài lần đầu

1. `apt-get install --no-install-recommends python3.12-venv nodejs npm` (Node ≥ 20 để build web)
2. Tạo user hệ thống `smartbilliard` (không đăng nhập được) và các thư mục ở trên. `data/` thuộc user này, quyền 700.
3. Tạo `env` từ `vps/env.example`, thay tên miền thật.
4. Đặt code vào `releases/initial`, venv vào `venvs/initial` (cài `requirements-manage.txt`), rồi tạo hai symlink `app` và `venv`.
5. Chép `vps/*.service` và `vps/*.timer` vào `/etc/systemd/system/`.
6. `install -m 755 vps/update.sh /usr/local/sbin/smartbilliard-update` (sửa `update.sh` hay `smartbilliard-update.service` thì phải cài lại bước này và bước 5, rồi `systemctl daemon-reload`)
7. `systemctl daemon-reload && systemctl enable --now smartbilliard smartbilliard-backup.timer smartbilliard-update.timer`
8. Trỏ DNS: bản ghi `A` của `smartbilliard.io.vn` và `www` về IP của VPS.
9. Thêm một site nginx riêng theo `vps/nginx.conf.example`, chạy `nginx -t`, `systemctl reload nginx`, rồi `certbot --nginx -d smartbilliard.io.vn -d www.smartbilliard.io.vn`.
10. `systemctl start smartbilliard-update` để build web lần đầu (cần `main` có commit mới hơn `deployed_sha`; nếu không, xoá `deployed_sha`).

Tạo admin (người vận hành tự gõ mật khẩu):

```bash
cd /opt/smartbilliard/app && sudo -u smartbilliard env PYTHONPATH=. \
  MANAGE_DATABASE_URL=sqlite:////opt/smartbilliard/data/manage.db \
  /opt/smartbilliard/venv/bin/python scripts/manage_create_admin.py --login admin
```

## Tự cập nhật (API và web)

`smartbilliard-update.timer` chạy mỗi 5 phút. VPS tự hỏi GitHub (repo công khai, không cần token):

1. `main` có commit mới không.
2. Ba job `Tests (ubuntu-latest)`, `Tests (windows-latest)`, `Manage API runtime` của GitHub Actions đã đạt hết chưa.
3. Tải đúng commit đó, build web (`npm ci --ignore-scripts` khi `package-lock.json` đổi, rồi `vite build`), sao lưu cơ sở dữ liệu, kiểm schema, đổi symlink, khởi động lại, gọi `/api/health`. Web và API lên cùng lúc vì cùng nằm trong `releases/<sha>`.

Build web, sao lưu hoặc kiểm schema lỗi thì bản cũ giữ nguyên. Bản mới không khởi động được thì quay về bản trước. Commit lỗi được ghi vào `failed_sha` và không thử lại; muốn thử lại thì xoá file này.

- Xem log: `journalctl -u smartbilliard-update -n 50`
- Chạy ngay: `systemctl start smartbilliard-update`
- Tạm tắt (ví dụ trong ngày thi): `systemctl disable --now smartbilliard-update.timer`

**Quyền:** ai đẩy được code vào `main` thì code đó sẽ chạy trên VPS bằng user `smartbilliard`. Hãy bật bảo vệ nhánh `main` và bật xác thực hai bước cho tài khoản GitHub. Script cập nhật chạy bằng root và **không tự cập nhật từ repo**; khi sửa `vps/update.sh` phải cài lại tay (bước 6).

Trong ngày thi, không đẩy code vào `main` (hoặc tạm tắt timer).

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
- Build web trên máy 1 GB RAM mất khoảng 1–2 phút và dùng swap; dịch vụ cập nhật giới hạn 900 MB.
