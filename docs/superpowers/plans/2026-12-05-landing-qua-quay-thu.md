# Quà quay thử và trang giới thiệu Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Admin chỉnh quà chơi thử; trang giới thiệu có chuyển động.
**Architecture:** API đặt trong `game_api.py` để dùng chung luật vòng quay; khung sửa ô quà tách ra dùng chung; trang giới thiệu lazy-load.
**Tech Stack:** FastAPI, React 19, `motion`.
**Spec:** docs/superpowers/specs/2026-12-05-landing-qua-quay-thu-design.md

## Review Focus
- Chơi thử tắt: admin thấy thông báo, PUT trả 404, trang giới thiệu ẩn vòng quay.
- Chủ quán/nhân viên gọi API admin: 403.
- Quà hết hàng: khách chơi thử ra "Chúc may mắn", tồn kho không âm.
- Trình duyệt không có IntersectionObserver: nội dung vẫn hiện.
- Giảm chuyển động: không có hoạt ảnh lặp.

## Tasks
- [ ] 1. API: `GET|PUT /api/admin/guest-wheel`, `GET /api/public/guest/wheel`, miễn giới hạn ngày cho khách chơi thử. Test: `apps/manage_api/tests/test_guest_wheel.py`.
- [ ] 2. Web admin: `ui/PrizeEditor.tsx` (tách từ GamePage), `pages/admin/AdminGuestWheelPage.tsx`, route `#/guest-wheel`. Test: `src/guestWheel.test.tsx`.
- [ ] 3. Landing: `npm install motion`, `ui/Reveal.tsx`, viết lại `LandingPage.tsx` và CSS, lazy-load.
- [ ] 4. pytest, npm test, npm run build, smoke, xem thật ở 375 px; cập nhật API_SPEC, PROGRESS.
