# Giao diện mới cho trang khách hàng và chuyển cảnh cho trang quản lý: kế hoạch triển khai

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Đưa phong cách của landing và trang quay thử (nền nỉ, Billy, số chạy, sao nổ, vòng quay mới, màn trúng thưởng kiểu anime) vào các trang thật của khách hàng; trang admin, chủ quán, nhân viên chỉ thêm chuyển cảnh và phản hồi thao tác mượt hơn, không đổi bố cục.

**Architecture:** Gom các hiệu ứng đang nằm rải trong `GuestJoinPage`, `LandingParts`, `WinOverlay` thành hai module dùng chung (`ui/motion.ts`, `ui/CountUp.tsx`), rồi dùng chúng trong từng trang khách. Mọi hiệu ứng phải tắt khi `prefers-reduced-motion: reduce` và khi chạy test (jsdom không có `matchMedia`). Không đổi API, không thêm thư viện (anime.js 4.5.0 đã có).

**Tech Stack:** React 18 + TypeScript strict, Vite, Vitest + Testing Library (jsdom), anime.js 4.5.0, CSS trong `src/style.css`, View Transitions API (đã bật ở `App.tsx`).

**Spec:** Yêu cầu của người dùng trong phiên 2026-12-07 (không có file spec riêng): "áp dụng những thay đổi giao diện mới vào các trang sử dụng thật của role khách hàng; admin, chủ quán và nhân viên chỉ nâng cấp UX như chuyển cảnh mượt mà". Tham chiếu thiết kế: `#/quay-thu`, `#/play`, landing ở commit `faa88ec`.

## Global Constraints

- Thiết kế cho 375 px trước; nút chính không bị che, nằm trong màn đầu (memory `feedback_mobile_first`).
- Mọi chuyển động tắt khi `prefers-reduced-motion: reduce`; nội dung vẫn hiện đủ, không chờ hoạt ảnh.
- Không đổi API, không đổi dữ liệu trả về, không thêm dependency.
- Kết quả quay vẫn do máy chủ quyết định; giao diện chỉ hiển thị (không chọn ô phía trình duyệt ở trang thật).
- UI tiếng Việt; VND số nguyên, hiển thị `toLocaleString('vi-VN')` + ` ₫`.
- Tôn trọng tuỳ chọn tắt Billy (`useMascotMuted`): khi tắt, không hiện Billy trong hiệu ứng.
- Trước bàn giao mỗi task: `npm test` và `npm run build` trong `apps/manage_web` đều đạt (test `m4.test.tsx` có thể quá giờ khi chạy cả bộ; chạy riêng phải đạt).

## Review Focus

- Bấm "Quay" hoặc bấm vòng hai lần liên tiếp ở `#/my/spin`: chỉ gửi đúng một `POST .../spin` (test ở Task 3).
- Máy chủ trả kết quả chậm hơn thời gian vòng quay (4,2 s): màn trúng thưởng chỉ hiện khi đã có kết quả, không hiện ô trống (test ở Task 3).
- Trang tự làm mới theo chu kỳ (bảng bàn của nhân viên, `POLL_MS`): các dòng, thẻ bàn không chạy lại hiệu ứng vào trang mỗi lần làm mới (kiểm ở Task 7).
- Chế độ tối: chữ trên nền nỉ và thẻ trúng thưởng vẫn đủ tương phản (kiểm tay ở Task 2 và Task 3, ảnh chụp 375 px cả hai chế độ).
- Khách mời (`is_guest`) và khách thường đều qua được mọi trang đã đổi; khách mời vẫn không thấy "Đặt bàn" (test hiện có trong `guest.test.tsx` phải đạt).

---

### Task 1: Module hiệu ứng dùng chung

**Files:**
- Create: `apps/manage_web/src/ui/motion.ts`
- Create: `apps/manage_web/src/ui/CountUp.tsx` (chuyển `CountUp` từ `ui/LandingParts.tsx` sang, `LandingParts` import lại)
- Modify: `apps/manage_web/src/pages/GuestJoinPage.tsx`, `apps/manage_web/src/ui/WinOverlay.tsx`, `apps/manage_web/src/pages/WheelDemoPage.tsx` (bỏ bản sao `lively`, `floatText`, `starBurst`, dùng module mới)
- Test: `apps/manage_web/src/motion.test.tsx`

**Interfaces:**
- Produces:
  - `lively(): boolean` — `true` khi có `window.matchMedia` và không bật giảm chuyển động.
  - `floatText(host: HTMLElement | null, text: string): void` — chữ bay lên rồi tự gỡ.
  - `starBurst(host: HTMLElement | null, count?: number): void` — sao bung quanh `host`, mặc định 10.
  - `shake(el: HTMLElement | null): void` — rung ngang 450 ms.
  - `hop(el: HTMLElement | null): void` — nhảy lên (dùng cho Billy).
  - `CountUp({ value, from? }: { value: number; from?: number })` — giữ nguyên hành vi hiện có.

- [ ] **Step 1: Viết test thất bại** `motion.test.tsx`:
  - `lively()` trả `false` trong jsdom (không có `matchMedia`).
  - `floatText(div, '+5 XP')` và `starBurst(div)` không thêm phần tử con nào khi `lively()` là `false`.
  - `render(<CountUp value={120000} />)` hiện ngay `120.000`.
- [ ] **Step 2:** `npx vitest run src/motion.test.tsx` → FAIL (module chưa có).
- [ ] **Step 3:** Tạo `ui/motion.ts`, `ui/CountUp.tsx`; sửa ba file đang có bản sao để import từ đây.
- [ ] **Step 4:** `npx vitest run src/motion.test.tsx src/pricing.test.tsx src/wheelDemo.test.tsx src/guest.test.tsx` → PASS.
- [ ] **Step 5:** Commit `refactor(manage): share motion helpers and CountUp`.

### Task 2: Khung trang khách (`CustomerShell`)

**Files:**
- Modify: `apps/manage_web/src/pages/customer/CustomerShell.tsx`
- Modify: `apps/manage_web/src/style.css` (khối mới "Khung khách: nền nỉ")
- Test: `apps/manage_web/src/mobile.test.tsx` (thêm 1 test)

**Interfaces:**
- Consumes: không.
- Produces: class `cx-nav-indicator` (thanh trượt dưới mục đang chọn), biến CSS `--cx-nav-index`.

- [ ] **Step 1: Viết test thất bại** trong `mobile.test.tsx`: ở `#/my/wallet`, thanh điều hướng có phần tử `.cx-nav-indicator` với `style` chứa `--cx-nav-index: 3` (khách thường, 5 mục: home=0, book=1, spin=2, wallet=3, profile=4); với khách mời (4 mục) ở `#/my/wallet` là `--cx-nav-index: 2`.
- [ ] **Step 2:** Chạy test → FAIL.
- [ ] **Step 3:** Thêm `<span className="cx-nav-indicator" style={{ '--cx-nav-index': index }} />` trong `<nav>`; CSS: thanh trên đầu nav trượt bằng `translate` theo chỉ số (transition 0,35 s); thanh trên cùng (`customer-top`) dùng nền nỉ như `.play`; nút "Vòng quay" ở giữa nav là bi tròn vàng có viền đèn nhấp nháy khi còn lượt (dùng lại keyframe `bulb`). Không đổi nhãn, `href`, `aria-current`.
- [ ] **Step 4:** `npx vitest run src/mobile.test.tsx src/guest.test.tsx` → PASS.
- [ ] **Step 5:** Kiểm tay 375 px sáng và tối: nav không che nội dung cuối trang, tên quán đọc rõ trên nền nỉ.
- [ ] **Step 6:** Commit `feat(manage): felt header and sliding nav for customer shell`.

### Task 3: Trang quay thưởng thật (`SpinPage`) dùng màn trúng thưởng anime

**Files:**
- Modify: `apps/manage_web/src/ui/WinOverlay.tsx`
- Modify: `apps/manage_web/src/pages/customer/SpinPage.tsx` (bỏ `Modal` và `.confetti`, dùng `WinOverlay`)
- Test: `apps/manage_web/src/mobile.test.tsx:325-364`, `apps/manage_web/src/m5b.test.tsx` (thêm 2 test)

**Interfaces:**
- Consumes: `lively`, `hop` (Task 1).
- Produces: `WinOverlay` thêm props `title?: string` (dùng làm `aria-label` của dialog, mặc định như cũ), `children?: ReactNode` (chi tiết dưới thẻ quà), `secondary?: { href: string; label: string }`, `showMascot?: boolean` (mặc định `true`).

- [ ] **Step 1: Sửa test hiện có** ở `mobile.test.tsx`: dialog vẫn tìm bằng tên `'Chúc mừng bạn!'` và `'Lần này chưa may mắn'`; thay kiểm `.confetti` bằng: trúng thì dialog có class `win-good`, hụt thì `win-miss`; vẫn có `img.tronvo-img` khi Billy không tắt.
- [ ] **Step 2: Viết test mới** ở `m5b.test.tsx`:
  - `'sends one spin request even when the wheel and the button are both clicked'`: bấm nút "Quay (1 lượt)" rồi bấm `.wheel-disc` và nút "Quay vòng may mắn" ở tâm → chỉ 1 lần `POST /api/venues/1/my/spins/41/spin`.
  - `'shows the win screen only after the server answers'`: mock `POST` trả về sau khi đã chạy hết `vi.advanceTimersByTime(5000)`; trước lúc trả về không có `role="dialog"`; sau khi trả về thì có dialog `'Chúc mừng bạn!'`, `getByTestId('prize-result').textContent === 'Giảm 10.000 ₫'`, có mã `WXYZ7788` và liên kết "Xem ví" tới `#/my/wallet`.
- [ ] **Step 3:** Chạy hai file test → FAIL.
- [ ] **Step 4:** Mở rộng `WinOverlay` theo Interfaces; `SpinPage` hiển thị `WinOverlay` khi `revealed !== null` với `title`, `lucky = revealed.prize.kind !== 'nothing'`, `children` = mã voucher + hạn dùng / tổng điểm / lời nhắc check-in (giữ `data-testid="prize-result"`), `secondary = { href: '#/my/wallet', label: 'Xem ví' }`, `showMascot = !muted`. Chặn bấm lặp bằng điều kiện `spinning === null` (đã có cho `onSpin`, thêm cho nút).
- [ ] **Step 5:** `npx vitest run src/m5b.test.tsx src/mobile.test.tsx` → PASS.
- [ ] **Step 6:** Kiểm tay 375 px: thẻ quà, mã voucher và hai nút nằm trong một màn, không phải cuộn; chế độ tối đọc rõ.
- [ ] **Step 7:** Commit `feat(manage): anime win screen on the customer spin page`.

### Task 4: Trang chủ khách (`HomePage`): điểm chạy và ăn mừng check-in

**Files:**
- Modify: `apps/manage_web/src/pages/customer/HomePage.tsx`, `apps/manage_web/src/style.css`
- Test: `apps/manage_web/src/m5.test.tsx` (thêm 1 test)

**Interfaces:**
- Consumes: `CountUp`, `floatText`, `starBurst`, `hop` (Task 1).

- [ ] **Step 1: Viết test thất bại** `'check-in updates the points through CountUp and keeps the toast'`: `POST .../my/checkin` trả `{ points_added: 10, streak_bonus: 5, ... }`, lần `GET .../my/game` sau đó trả `points: 125`; kỳ vọng `getByTestId('points').textContent === '125'` (CountUp hiện số cuối ngay trong jsdom) và toast `'Check-in thành công: +15 điểm…'` vẫn hiện như cũ. Test này FAIL trước khi `data-testid="points"` được chuyển sang phần tử `CountUp` nếu Step 3 đổi cấu trúc; nếu đã đạt ngay thì giữ làm test hồi quy.
- [ ] **Step 2:** Chạy → ghi nhận kết quả.
- [ ] **Step 3:** Điểm trong thẻ thành viên dùng `CountUp` (giữ `data-testid="points"` trên phần tử chứa số); khi check-in thành công: `floatText` "+N điểm" (N = `points_added + (streak_bonus ?? 0)`) trên nút, `starBurst` quanh thẻ, Billy trong `MascotDock` không đổi; các bi trong `.rack` của ngày mới bật lên (CSS `off-pop`); thanh tiến độ chạy tới phần trăm mới (transition `width` 0,8 s).
- [ ] **Step 4:** `npx vitest run src/m5.test.tsx src/guest.test.tsx` → PASS.
- [ ] **Step 5:** Commit `feat(manage): animated points and check-in celebration on customer home`.

### Task 5: Ví (`WalletPage`)

**Files:**
- Modify: `apps/manage_web/src/pages/customer/WalletPage.tsx`, `apps/manage_web/src/style.css`
- Test: test ví hiện có (tìm bằng `grep -l "my/wallet" src/*.test.tsx`)

**Interfaces:**
- Consumes: `CountUp` (Task 1).

- [ ] **Step 1:** Số điểm và số voucher ở `.wallet-hero` dùng `CountUp`; vé voucher (`.voucher-ticket`) xếp vào lần lượt (CSS `page-in`, trễ theo `:nth-child`), phần cuống `.voucher-stub` có đường răng cưa và đổi màu theo loại (`discount_vnd` vàng, `free_minutes` xanh).
- [ ] **Step 2:** Chạy test ví hiện có → PASS (giá trị `data-testid="voucher-code"` không đổi).
- [ ] **Step 3:** Kiểm tay 375 px.
- [ ] **Step 4:** Commit `feat(manage): wallet hero count-up and voucher tickets`.

### Task 6: Các trang khách còn lại và trang đăng nhập khách

**Files:**
- Modify: `apps/manage_web/src/pages/customer/CustomerAuthPage.tsx` (dùng khung `.play`: nền nỉ, `PoolBalls`, Billy, thẻ form bên phải trên máy tính)
- Modify: `apps/manage_web/src/style.css` (BookPage: ô giờ được chọn bật lên; MyBookings, MyHistory, Profile: danh sách vào lần lượt)
- Test: test đăng nhập khách hiện có (`grep -l "customer-entry\|#/c/" src/*.test.tsx`)

- [ ] **Step 1:** Đổi bố cục `CustomerAuthPage` sang khung `.play` (giữ nguyên nhãn ô nhập, nút, thông báo lỗi để test cũ đạt).
- [ ] **Step 2:** CSS cho BookPage, MyBookings, MyHistory, Profile; không đổi JSX ngoài class.
- [ ] **Step 3:** Chạy test khách hiện có → PASS.
- [ ] **Step 4:** Kiểm tay 375 px: form đăng nhập và nút chính nằm trong màn đầu.
- [ ] **Step 5:** Commit `feat(manage): felt sign-in page and list motion for customer pages`.

### Task 7: Admin, chủ quán, nhân viên: chỉ chuyển cảnh mượt

**Files:**
- Modify: `apps/manage_web/src/style.css`, `apps/manage_web/src/pages/AppShell.tsx` (chỉ thêm thanh chỉ mục đang chọn trong menu bên)

- [ ] **Step 1:** Đặt `view-transition-name: app-main` cho `.main` và `none` cho thanh bên, để khi đổi trang chỉ vùng nội dung trượt/mờ (0,3 s), menu và đầu trang đứng yên.
- [ ] **Step 2:** Menu bên: thanh chỉ mục đang chọn trượt tới mục mới (transition `top`/`height` như `.ledger-hl`).
- [ ] **Step 3:** Kiểm làm mới định kỳ ở bảng bàn (`ShopDashboardPage`, `POLL_MS`): mở DevTools, chờ 2 chu kỳ, các thẻ bàn và dòng bảng không chạy lại `page-in`/`row-in`. Nếu có, đổi các hiệu ứng vào trang sang chỉ chạy một lần mỗi lần gắn trang (giữ `key` ổn định, không gắn lại phần tử).
- [ ] **Step 4:** `npm test` (toàn bộ) và `npm run build` → đạt.
- [ ] **Step 5:** Commit `feat(manage): smoother page transitions for staff and admin`.

### Task 8: Bàn giao

- [ ] **Step 1:** `.venv/Scripts/python -m pytest` (không đổi backend, phải đạt như cũ), `npm test`, `npm run build`, `scripts/manage_smoke.py` sau build.
- [ ] **Step 2:** Ghi một mục vào `.agents/PROGRESS.md`: đã làm gì, đã kiểm ở kích thước nào, phần chưa kiểm trên điện thoại thật.
- [ ] **Step 3:** Commit, hỏi người dùng trước khi push/merge.
