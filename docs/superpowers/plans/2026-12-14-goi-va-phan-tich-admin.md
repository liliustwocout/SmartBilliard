# Gói theo quán và phân tích admin — kế hoạch triển khai

> Thực hiện: Claude viết trực tiếp trong phiên (người dùng chọn). Không commit khi chưa được bảo.

**Goal:** Quán có gói BASIC/STANDARD/PREMIUM, máy chủ chặn tính năng ngoài gói, admin đổi gói và xem trang phân tích tổng hợp.

**Architecture:** Bảng gói/tính năng cố định trong `apps/manage_api/plans.py`. Một middleware HTTP trong `main.py` ánh xạ đường dẫn `/api/venues/{id}/<rest>` sang feature rồi trả 403 `plan_required` nếu gói hiệu lực của quán thiếu; edge endpoint gọi `ensure_feature` sau khi biết quán. Web đọc `venue.features` từ `/auth/me`.

**Tech Stack:** FastAPI + SQLAlchemy + SQLite; React/TS + Vitest.

**Spec:** `docs/superpowers/specs/2026-12-14-goi-va-phan-tich-admin-design.md`

## Global Constraints

- Mã gói `BASIC`, `STANDARD`, `PREMIUM`; nhãn `Cơ bản`, `Tiêu chuẩn`, `Cao cấp`; giá tháng 100000/200000/500000.
- Feature: `staff_ops`, `report_export`, `loyalty`, `booking`, `matches` (STANDARD); `camera_ai` (PREMIUM).
- CSDL cũ: `venues.plan` mặc định `PREMIUM`; API tạo quán bỏ trống `plan` = `PREMIUM`.
- Hết hạn: sau hết ngày `plan_expires_at` theo `settings.timezone` → hiệu lực `BASIC`.
- 403: `{"detail": "<câu tiếng Việt>", "code": "plan_required", "feature": ..., "required_plan": ...}`.
- Không trả tiền theo quán trong analytics.
- UI tiếng Việt, ưu tiên 375 px.

## Review Focus

- Quán hạ gói khi có phiên ACTIVE: checkout vẫn 200 (test ở Task 2).
- `matches/{id}/highlights` phải tính là `camera_ai`, không phải `matches` (test ở Task 2).
- Người dùng web cũ / test mock không có `venue.features` → coi như đủ tính năng (test ở Task 4).
- `plan_expires_at` không hợp lệ hoặc gói lạ → 422 (test ở Task 1).
- Quán SUSPENDED không tính vào MRR (test ở Task 3).

---

### Task 1: Gói trong CSDL và admin đổi gói

**Files:** Create `apps/manage_api/plans.py`; Modify `models.py`, `schema_upgrade.py`, `admin.py`, `auth.py` (`user_view` thêm `plan`, `effective_plan`, `features` vào `venue`), `main.py` (`GET /api/venues/{id}` thêm `features`), `booking_api.py` (`GET /api/public/venues/{slug}` thêm `features`). Test: `apps/manage_api/tests/test_plans.py`.

**Interfaces (Produces):**
- `PLAN_CODES = ("BASIC","STANDARD","PREMIUM")`, `PLAN_LABELS`, `PLAN_PRICES`, `FEATURE_MIN_PLAN: dict[str,str]`.
- `effective_plan(venue, today: date) -> str`, `features_for(plan: str) -> list[str]`, `venue_plan_view(venue, today) -> dict` (`plan`, `plan_expires_at`, `effective_plan`, `features`).
- `today_local(now_utc, tz) -> date`.
- Admin `VenueCreate.plan: Literal[...] | None`, `plan_expires_at: date | None`; `VenueUpdate` cùng hai trường (dùng `model_fields_set` để phân biệt `null` = bỏ hạn). Audit `venue_plan_changed` với `{"plan": [old,new], "plan_expires_at": [old,new]}`.

Tests: tạo quán không gửi plan → PREMIUM; gửi `STANDARD` + hạn → view đúng; PATCH đổi gói ghi audit; PATCH `plan_expires_at: null` bỏ hạn; plan lạ → 422; quán hết hạn hôm qua → `effective_plan == "BASIC"`; DB cũ thiếu cột được thêm với PREMIUM; `/auth/me` của chủ quán có `venue.features`.

### Task 2: Chặn API theo gói

**Files:** Modify `plans.py` (`feature_for_path(rest: str) -> str | None`, `ensure_feature(db, venue, feature, today)` raise HTTPException 403), `main.py` (middleware), `alert_api.py` + `highlight_api.py` edge handlers gọi `ensure_feature`. Test: `tests/test_plans.py`.

Quy tắc `feature_for_path` (theo thứ tự, so tiền tố của phần sau `/api/venues/{id}/`): `matches/<id>/highlights`, `highlights`, `my/highlights`, `edge-agents`, `alert-settings`, `alerts` → camera_ai; `shifts`, `attendance`, `my/attendance`, `reports/timesheet`, `handovers`, `staff-settings` → staff_ops; `reports/export.csv` → report_export; `my/game`, `my/checkin`, `my/spins`, `game-settings`, `networks`, `wheel`, `checkin-code`, `game-stats` → loyalty; `booking-settings`, `opening-hours`, `availability`, `my/bookings`, `bookings` → booking; `tables/<id>/qr`, `tables/by-code`, `matches`, `my/matches`, `leaderboard`, `match-settings` → matches.

Tests: bảng tham số `feature_for_path`; quán BASIC gọi `/shifts/templates`, `/game-settings`, `/bookings`, `/matches`, `/alert-settings` → 403 `plan_required`; STANDARD gọi `/alert-settings` → 403, `/bookings` → 200; PREMIUM đủ; BASIC vẫn mở bàn/checkout; hạ gói khi đang có phiên ACTIVE → checkout 200.

### Task 3: API phân tích admin

**Files:** Modify `admin.py` (`GET /api/admin/analytics?days=7|30|90`, khác → 422). Test: `tests/test_admin_analytics.py`.

Trả: `days`, `venues_by_plan {BASIC,STANDARD,PREMIUM}` (ACTIVE theo gói hiệu lực), `suspended`, `mrr`, `expiring_soon` (hạn trong 0..14 ngày tới, list `{id,name,plan,plan_expires_at}`), `expired` (list), `inactive` (ACTIVE không có phiên bắt đầu 7 ngày qua, list `{id,name,last_activity}`), `series: [{date, new_venues, sessions, new_customers}]` đủ `days` ngày tính theo giờ VN, `venues: [{id,name,slug,status,plan,effective_plan,plan_expires_at,last_activity,sessions_30d}]`.

Tests: dữ liệu 3 quán (BASIC/STANDARD/PREMIUM) + 1 SUSPENDED, vài phiên; kiểm `mrr == 800000`, đếm theo gói, `sessions` cộng trong series, không có khoá chứa `amount`/`revenue`; chủ quán gọi → 403.

### Task 4: Web — gói cho admin, ẩn mục, thẻ nâng cấp

**Files:** Create `apps/manage_web/src/plans.ts` (`PlanCode`, `Feature`, `PLAN_LABEL`, `hasFeature(user, f)`, `FEATURE_PLAN`), `src/ui/UpgradeCard.tsx`; Modify `api.ts` (`AuthUser.venue` thêm `plan?`, `effective_plan?`, `features?`; `VenueSummary` thêm trường gói; `ApiError.code`), `pages/AppShell.tsx` (nav item `feature?`), `App.tsx` (route ngoài gói → `UpgradeCard`), admin `AdminVenuesPage.tsx` (form tạo có chọn gói, nhãn gói trong danh sách), `AdminVenueDetailPage.tsx` (khối Gói: chọn gói, hạn, xác nhận khi hạ), trang khách ẩn đặt bàn/thi đấu/tích điểm khi thiếu, `StaffPage` ẩn tab ca/chấm công/giao ca. Test: `src/plans.test.tsx`.

Tests: `hasFeature` khi không có `features` → true; menu chủ quán BASIC không có `Đặt bàn`, `Camera AI`; vào `#/camera-ai` với BASIC → thấy "Cao cấp" và "nâng cấp"; admin đổi gói gửi PATCH đúng body.

### Task 5: Web — trang phân tích admin

**Files:** Modify `pages/admin/AdminOverviewPage.tsx`, `api.ts` (`AdminAnalytics`); dùng `ui/BarChart.tsx`. Test: thêm vào `src/admin.test.tsx`.

Tests: render với dữ liệu giả hiện `Doanh thu thuê bao dự kiến`, `800.000 ₫`, số quán theo gói, đổi 7/30/90 gọi lại API với `days`.

### Task 6: Kiểm tra, tài liệu

- Cập nhật `docs/architecture/MANAGE_API_SPEC.md`, README đoạn gói, `.agents/PROGRESS.md`.
- Chạy `.venv/Scripts/python -m pytest apps/manage_api`, `npm test`, `npm run build` (apps/manage_web), `scripts/manage_smoke.py`; xem trên trình duyệt 375 px và desktop với DB tạm.
