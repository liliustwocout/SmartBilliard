# Camera AI trong phòng quản lý — kế hoạch code

> **For agentic workers:** REQUIRED SUB-SKILL: superpowers:executing-plans.

**Goal:** Bấm "Camera AI" ở Tổng quan bàn (web đã deploy) là laptop mở camera/video, chạy AI và báo bàn đang có người chơi.

**Architecture:** Trình duyệt trên laptop gọi thẳng `apps/api` ở `http://127.0.0.1:8000`; `apps/api` chạy ẩn cùng Windows. `apps/manage_api` và VPS không đổi.

**Tech Stack:** FastAPI, React/TypeScript strict, vitest, pytest. Không thêm dependency.

**Spec:** `docs/superpowers/specs/2026-12-08-camera-ai-quan-ly-design.md`

## Global Constraints

- Đọc `AGENTS.md`. UI tiếng Việt. Không tự mở/đóng bàn, không tính tiền từ AI. Không hardcode detection.
- Không commit, không sửa `configs/`, `data/`, `.env`, `apps/web/`, `apps/manage_api/`, `apps/manage_web/public/`.
- Chrome chặn cho tới khi người dùng bấm "Cho phép"; ảnh không tự hỏi quyền, nên luôn `fetch` thành công trước rồi mới render `<img>` luồng hình.
- Khối Camera AI chỉ hiện khi `useMediaQuery('(min-width: 900px)')`. Không gọi `127.0.0.1` khi người dùng chưa từng bấm "Camera AI" trên trình duyệt đó.

## Review Focus

1. Máy không chạy dịch vụ hoặc bị chặn quyền: Tổng quan bàn vẫn dùng bình thường, có câu giải thích.
2. Webcam không mở được: báo lỗi, vẫn chọn được video.
3. Mất kết nối sau khi đã chạy: ẩn nhãn AI trên bàn, không giữ số cũ.
4. Video đã chọn lần trước bị xoá: tự chuyển sang webcam.
5. Quán có nhiều bàn hơn số vùng camera: bàn thừa không có nhãn AI.

---

### Task 1: Dịch vụ AI cho phép web quản lý

**Files:** Modify `apps/api/config.py`, `apps/api/main.py`, `.env.example`, `docs/API_SPEC.md` (nếu không có thì file API_SPEC đang dùng); Test `apps/api/tests/test_web_origin.py` (mới).

**Interfaces produced:**
- `Settings.web_origins: tuple[str, ...] = ()`, đọc từ env `CAMERA_AI_WEB_ORIGINS` (phân tách dấu phẩy, bỏ khoảng trắng và `/` cuối; từ chối `*` bằng `ValueError`).
- Khi `web_origins` không rỗng: Starlette `CORSMiddleware` (đúng các origin đó, methods `GET`,`POST`, headers `content-type`, không credentials); các origin đó cũng qua được middleware chặn ghi.
- `POST /api/camera/webcam` → `{"success": bool, "status": str}`; gọi `runner.switch_source(src)` trong `asyncio.to_thread`, `src = settings.camera_source` nếu là chuỗi số hoặc bắt đầu bằng `rtsp://`, ngược lại `"0"`.

**Tests (assert):** origin được cấu hình: preflight OPTIONS `/api/camera/webcam` trả `access-control-allow-origin` đúng origin; POST với origin đó không bị 403; GET `/api/dashboard` có header CORS. Origin khác (`https://evil.example`): POST trả 403, GET không có header CORS. Không cấu hình: POST từ origin vercel trả 403. `/api/camera/webcam` gọi `switch_source` với `"0"` khi `camera_source` là đường dẫn file, và với `"2"` khi là `"2"` (monkeypatch `app.state.runner.switch_source`, không mở camera thật).

### Task 2: Web — Camera AI trong Tổng quan bàn

**Files:** Create `apps/manage_web/src/cameraAi.ts`, `src/useCameraAi.ts`, `src/ui/CameraAiPanel.tsx`, `src/cameraAi.test.tsx`; Modify `src/pages/shop/ShopDashboardPage.tsx`, `src/ui/components.tsx` (`TableCard`), `src/style.css`.

**`cameraAi.ts`**
- `AI_BASE = 'http://127.0.0.1:8000'`
- `interface AiTable { id: number; ai_activity: string; playing_since: string | null; roi_enabled: boolean }`
- `interface AiSnapshot { camera_ready: boolean; camera_status: string; camera_source: string; tables: AiTable[] }`
- `type AiSource = { kind: 'webcam' } | { kind: 'video'; filename: string }`
- `aiSnapshot(timeoutMs)` GET `/api/dashboard`; `aiVideos()` GET `/api/videos` → `string[]` tên file; `aiOpen(source): Promise<boolean>` (webcam: POST `/api/camera/webcam`; video: POST `/api/videos/activate` JSON `{filename}`; trả `success`); `aiUpload(file): Promise<{filename: string; live_started: boolean}>` POST `/api/videos/upload?filename=…&auto_start=true&auto_evaluate=false`, `Content-Type: application/octet-stream`, timeout 300 s; `aiStop()` POST `/api/camera/stop`; `streamUrl(key: number)` = `${AI_BASE}/api/camera/stream?v=${key}`.
- `aiTableStates(snapshot | null, tableIds: number[]): Set<number>`: id bàn quản lý mà AI thấy đang chơi. `tableIds[i]` ứng với AI table id `i + 1`. Đang chơi = `camera_ready && roi_enabled && (ai_activity === 'PLAYING' || playing_since !== null)`.

**`useCameraAi()`** → `{ phase: 'off'|'connecting'|'on'|'lost'; snapshot: AiSnapshot|null; error: string; streamKey: number; videos: string[]; start(); open(source: AiSource); upload(file: File); stop() }`
- localStorage `sb.cameraAi.on` = `'1'` sau khi nối được; có cờ này thì tự `start()` khi vào trang. `sb.cameraAi.source` = JSON `AiSource`, mặc định webcam.
- `start()`: `aiSnapshot(60000)` (chờ người dùng bấm "Cho phép"); nếu `camera_status === 'STOPPED'` thì mở nguồn đã lưu; nguồn video mở lỗi (ném lỗi hoặc false) → thử webcam.
- Khi `on`/`lost`: hỏi `aiSnapshot(4000)` mỗi 2000 ms, không chồng request; lỗi → `lost`, `snapshot = null`; thành công lại → `on`.
- `stop()`: `aiStop()`, xoá cờ `sb.cameraAi.on`, về `off`.
- Mỗi lần mở nguồn thành công hoặc nối lại: tăng `streamKey`.

**`CameraAiPanel`** (nhận kết quả hook làm props)
- `off`: một nút "Camera AI". `connecting`: "Đang nối Camera AI… Nếu Chrome hỏi quyền, bấm Cho phép."
- Lỗi nối: "Không nối được Camera AI trên máy này. Bấm \"Cho phép\" khi Chrome hỏi quyền; nếu đã chặn, bật lại ở biểu tượng cạnh địa chỉ trang."
- Mở nguồn thất bại: "Không mở được webcam. Hãy cắm camera hoặc chọn một video." (video: "Không mở được video này.")
- `lost`: "Mất kết nối Camera AI, đang thử lại…"
- `on`: ảnh `alt="Hình trực tiếp từ Camera AI"`, nút "Webcam", "Tải video" (input file `accept="video/*"`, ẩn), ô chọn "Video có sẵn", nút "Dừng". Dòng nhỏ: "AI chỉ báo. Bạn là người mở bàn và tính tiền." Link "Chỉnh vùng bàn" tới `AI_BASE` mở tab mới.

**`TableCard`**: thêm prop `aiPlaying?: boolean`; khi true hiện dòng "AI: thấy đang chơi" và `data-ai="playing"` trên `article` (CSS: viền nổi bật khi `data-state="free"`). Dùng `Button`, `Card`, biến màu có sẵn.

**`ShopDashboardPage`**: chỉ khi màn rộng, đặt panel trên lưới bàn (trong component con để hook không chạy trên điện thoại); id đưa vào `aiTableStates` là `visible.map(t => t.id)`.

**Tests (assert)** — stub `fetch` và `matchMedia` theo kiểu `shop.test.tsx`/`mobile.test.tsx`:
- Chưa bấm: không có request nào tới `127.0.0.1:8000`.
- Điện thoại (matchMedia false): không có nút "Camera AI", không request AI dù cờ đã lưu.
- Bấm khi dịch vụ STOPPED: gọi POST `/api/camera/webcam`, hiện ảnh, chỉ bàn đầu có "AI: thấy đang chơi" khi AI table 1 `ai_activity: 'PLAYING'`; không có POST mở bàn nào tự gửi.
- `fetch` AI ném lỗi: hiện câu "Không nối được Camera AI…", thẻ bàn và nút "Mở bàn" vẫn còn.
- Nguồn lưu là video bị 404: gọi `/api/camera/webcam`.
- Webcam trả `success:false`: hiện "Không mở được webcam…", ô "Video có sẵn" vẫn dùng được.
- `aiTableStates`: `camera_ready:false` → rỗng; 3 bàn quản lý nhưng AI 1 bàn → tối đa 1 id.

### Task 3: Tự chạy cùng Windows

**Files:** Create `scripts/camera_ai_service.py`, `scripts/camera_ai_autostart.py`, `apps/api/tests/test_camera_ai_service.py`; Modify `README.md`.

- `camera_ai_service.py`: `service_env(base: Mapping[str,str]) -> dict[str,str]` đặt mặc định (không ghi đè giá trị đã có) `DATABASE_URL=sqlite:///<ROOT>/data/camera_ai.db` (dạng posix), `CAMERA_SOURCE=0`, `CAMERA_AI_WEB_ORIGINS=https://smartbilliard-manage.vercel.app,http://127.0.0.1:5174,http://localhost:5174`; **luôn** đặt `AUTO_OPEN_ENABLED=false`, `CAMERA_ENABLED=false`. `main()`: nếu cổng 127.0.0.1:8000 đã có người nghe thì thoát 0; `os.chdir(ROOT)`; khi `sys.stdout is None` (pythonw) ghi log ra `data/camera_ai.log` (mở chế độ ghi đè); chạy `uvicorn.run("apps.api.main:app", host="127.0.0.1", port=8000)`. Env phải đặt trước khi import app.
- `camera_ai_autostart.py install|remove`: tạo/xoá shortcut `SmartBilliard Camera AI.lnk` trong `%APPDATA%\Microsoft\Windows\Start Menu\Programs\Startup`, target `.venv\Scripts\pythonw.exe`, arguments là đường dẫn có ngoặc kép tới `camera_ai_service.py`, working directory ROOT; tạo bằng PowerShell `WScript.Shell`, truyền đường dẫn qua biến môi trường (đường dẫn có dấu cách không được làm hỏng lệnh). `remove` khi chưa cài không lỗi.
- **Tests:** `service_env` ép `AUTO_OPEN_ENABLED=false` kể cả khi base là `true`; giữ `CAMERA_SOURCE` đã có.

## Kiểm chứng (Claude chạy)

`pytest`; `npm test`, `npm run build` trong `apps/manage_web`; `scripts/manage_smoke.py`; chạy thật: dịch vụ AI + web quản lý cục bộ (DB tạm) + video trong `data/recordings`. Deploy chỉ khi người dùng đồng ý.
