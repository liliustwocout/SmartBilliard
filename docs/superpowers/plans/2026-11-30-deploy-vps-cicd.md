# Deploy phòng quản lý lên VPS + CI/CD tự động — kế hoạch

Ngày 30/11/2026. Người dùng giao Claude tự quyết thiết kế ("dự án mang đi sự kiện sáng tạo và khởi nghiệp"). Thực hiện theo cách cũ: Gemini viết code/cấu hình, Claude kiểm.

## Mục tiêu
- Phòng quản lý (`apps/manage_api` + `apps/manage_web`) chạy công khai tại `https://<tên-miền>` bằng HTTPS.
- Mỗi lần có code mới vào `main` **và CI đạt** thì tự build và deploy; deploy lỗi thì tự quay về bản trước.
- Ổn định cho ngày thi: dữ liệu không mất khi deploy lại, có sao lưu, có cách quay lui bằng tay.

## Không làm
- Không đưa **phòng demo** (`apps/api`, `apps/web`) lên VPS: nó là phòng thí nghiệm camera chạy nội bộ (ADR 0001), chỉ nghe loopback.
- Không chuyển sang PostgreSQL ở đợt này (SQLite một tiến trình đủ cho pilot/sự kiện).
- Không Kubernetes, không nhiều máy chủ.

## Quyết định (Claude tự chọn)
| Việc | Chọn | Lý do |
|---|---|---|
| Hệ điều hành VPS | Ubuntu 22.04/24.04 LTS, Docker Engine + Compose plugin | Phổ biến, dễ cài lại |
| Đóng gói | 1 image `smartbilliard-manage` (multi-stage: Node build `manage_web` → Python 3.11-slim chạy `uvicorn ... --workers 1`) | Một artefact, phiên bản theo commit SHA |
| Reverse proxy + HTTPS | **Caddy** (tự xin/gia hạn Let's Encrypt) phục vụ `dist/` tĩnh và chuyển `/api/*` vào API | Ít cấu hình nhất, HTTPS tự động |
| Kho image | GitHub Container Registry (`ghcr.io/liliustwocout/smartbilliard-manage:<sha>`) | Có sẵn với GitHub Actions |
| Kích hoạt deploy | Workflow mới `deploy.yml` chạy khi workflow `Phase 2 checks` **kết thúc thành công** trên `main` (`workflow_run`), cộng nút chạy tay (`workflow_dispatch`) | Không deploy code đỏ |
| Cách đẩy lên VPS | SSH bằng khoá riêng cho deploy (user `deploy`, chỉ quyền docker) → `docker compose pull && up -d` với `IMAGE_TAG=<sha>` | Đơn giản, không mở thêm cổng |
| Dữ liệu | Volume `manage-data` chứa `manage.db`; **sao lưu trước mỗi deploy** bằng `scripts/manage_backup.py` + cron hằng ngày giữ 14 bản | Deploy không đụng dữ liệu |
| Kiểm tra sau deploy | `curl https://<tên-miền>/api/health` (5 lần, cách 5 giây) phải trả `app=manage` | Phát hiện bản hỏng |
| Quay lui | Tự động: chạy lại tag trước (`/opt/smartbilliard/.last_good`); tay: `workflow_dispatch` với tag cũ | Ngày thi không có thời gian sửa nóng |

## Cấu hình production (đã có sẵn trong `config.py`, chỉ cần đặt biến)
`MANAGE_DATABASE_URL=sqlite:////data/manage.db`, `MANAGE_ALLOWED_HOSTS=<tên-miền>`, `MANAGE_EXTRA_ORIGINS=https://<tên-miền>`, `MANAGE_COOKIE_SECURE=true`, `MANAGE_TRUSTED_PROXIES=<dải mạng docker của Caddy>`, `MANAGE_PAYMENT_PROVIDER=mock`, `MANAGE_TIMEZONE=Asia/Ho_Chi_Minh`. File `.env` production chỉ nằm trên VPS (`/opt/smartbilliard/.env`, quyền 600), không commit.

## Rủi ro đã biết
- **Không có migration**: `create_all` chỉ tạo bảng mới, không thêm cột vào bảng cũ. Đợt này chấp nhận (DB production bắt đầu mới); task 6 thêm bước dừng deploy nếu model đổi cột mà chưa có migration, và ghi nhu cầu Alembic vào "Phần chưa làm".
- Một worker uvicorn: giới hạn khoá đăng nhập/throttle đang ở bộ nhớ tiến trình — đúng với 1 worker, không được tăng worker.
- Chống dò mật khẩu đã có (khoá 5 lần/15 phút); thêm rate limit ở Caddy cho `/api/auth/*`.

## Người dùng cần cung cấp (Claude không tự nhập bí mật)
1. Tên miền đã trỏ A-record về IP VPS, và địa chỉ IP/SSH của VPS (OS).
2. Tạo trên VPS user `deploy` + khoá SSH riêng (hướng dẫn trong `deploy/README.md`), rồi **tự** thêm vào GitHub → Settings → Environments → `production`: `VPS_HOST`, `VPS_USER`, `VPS_SSH_KEY`, `VPS_KNOWN_HOSTS`, `DOMAIN`.
3. Lần đầu: chạy `docker compose exec api python scripts/manage_create_admin.py ...` để tạo admin (mật khẩu do người dùng gõ).

## Các task
1. **Dockerfile + .dockerignore** (`deploy/manage.Dockerfile`): build `manage_web`, cài `requirements.lock.txt` (không kèm phần vision/GPU nếu tách được: tạo `requirements-manage.txt` chỉ gồm FastAPI/SQLAlchemy/uvicorn/pydantic… mà `apps/manage_api` thật sự import), chạy user không phải root, `HEALTHCHECK`. Kiểm: `docker build` cục bộ, chạy container + `scripts/manage_smoke.py` trỏ vào nó.
2. **Compose + Caddy** (`deploy/docker-compose.yml`, `deploy/Caddyfile`): service `api` (image theo `IMAGE_TAG`, volume `/data`, env file), `caddy` (cổng 80/443, `dist` lấy từ image qua volume chung hoặc image Caddy riêng build cùng workflow), header bảo mật (HSTS, X-Content-Type-Options, frame-ancestors none), gzip/zstd, cache dài cho `/assets/*`, rate limit `/api/auth/*`. Kiểm: chạy compose cục bộ với tên miền `localhost`.
3. **Script deploy trên VPS** (`deploy/deploy.sh`): khoá file chống chạy chồng, backup DB, `pull`, `up -d`, health check, ghi `.last_good` hoặc rollback; in log rõ ràng. Kiểm: chạy 2 lần liên tiếp, giả lỗi health để thấy rollback.
4. **Workflow `deploy.yml`**: `on: workflow_run (Phase 2 checks, completed, branches main)` + `workflow_dispatch(tag)`; `if: conclusion == success`; `concurrency: deploy-production`; build & push GHCR (tag SHA + `latest`); SSH chạy `deploy.sh <sha>`; kiểm tra lại health từ runner; tóm tắt kết quả vào job summary. Quyền token tối thiểu (`packages: write`, `contents: read`).
5. **Tài liệu `deploy/README.md`**: chuẩn bị VPS (Docker, firewall chỉ mở 22/80/443, fail2ban), tạo user deploy, đặt secret GitHub, lần đầu tạo admin, sao lưu/khôi phục, quay lui tay, xem log.
6. **Bảo vệ dữ liệu khi model đổi**: test so sánh schema SQLAlchemy với DB production đã sao lưu (chạy trong `deploy.sh` trước `up`): nếu thiếu cột thì dừng deploy và báo; ghi Alembic vào việc sau.
7. **Kiểm chứng end-to-end**: merge một thay đổi nhỏ vào `main` → CI xanh → deploy tự chạy → health đạt → đăng nhập 3 vai trên điện thoại thật qua HTTPS; cố tình deploy image hỏng trên nhánh thử để xác nhận rollback. Cập nhật README, ADR mới "0005 production deploy", PROGRESS.
