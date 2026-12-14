// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { AI_BASE, aiTableStates, resolveCameraTableMapping } from './cameraAi';
import type { AiCalibrationConfig, AiSnapshot } from './cameraAi';
import type { AuthUser } from './api';
import { currentHash } from './router';

type RouteMock = [string, (init?: RequestInit) => Response | Promise<Response>];

const venue = { id: 1, name: 'CLB Test', slug: 'clb-test' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'owner-a', display_name: 'Chủ A', must_change_password: false, venue, csrf_token: 'tok' };
const staff: AuthUser = { id: 4, role: 'staff', login: 'nv-1', display_name: 'Thu ngân 1', must_change_password: false, venue, csrf_token: 'tok' };

function json(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
}

function stubMatchMedia(desktop: boolean) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({
    matches: query.includes('min-width') ? desktop : false,
    media: query,
    addEventListener: () => {},
    removeEventListener: () => {},
    addListener: () => {},
    removeListener: () => {},
    dispatchEvent: () => false,
  })) as unknown as typeof window.matchMedia;
}

const sampleTables = [
  { id: 10, name: 'Bàn VIP 1', table_type: 'pool', hourly_rate: 80000, status: 'ACTIVE', session: null },
  { id: 20, name: 'Bàn Thường 2', table_type: 'pool', hourly_rate: 60000, status: 'ACTIVE', session: null },
];

function mockEnv(user: AuthUser, extra: RouteMock[] = []) {
  const calls: Array<{ key: string; url: string; init?: RequestInit }> = [];
  const routes: RouteMock[] = [
    ...extra,
    ['GET /api/auth/me', () => json(user)],
    ['GET /api/hints', () => json({ hints: [] })],
    ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-12T10:00:00Z', tables: sampleTables })],
    ['GET /api/venues/1/revenue/today', () => json({ date: '2026-12-12', total_vnd: 0, session_count: 0, by_table: [] })],
    ['GET /api/venues/1/my/attendance/status', () => json({ is_staff: false })],
    [`POST ${AI_BASE}/api/alerts/billed-tables`, () => json({ table_ids: [] })],
    [`GET ${AI_BASE}/api/camera/status`, () => json({
      enabled: true, running: true, status: 'CONNECTED', source_type: 'video',
      camera_id: 'cam1', camera_source: 'cam1_01.mp4',
      fps: 24.5, inference_fps: 18.0, source_fps: 25.0, target_fps: 30.0,
      models: {
        person: { name: 'yolov8n-pose', loaded: true, backend: 'onnx_cpu' },
        cue: { name: 'yolov8n-cue', loaded: false, backend: 'DISABLED', validated: false },
      },
      paused_tables: [], inference_paused: false,
    })],
    [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'cam1_01.mp4' }] })],
  ];

  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = (init?.method ?? 'GET').toUpperCase();
    const pathOnly = url.split('?')[0];
    const key = `${method} ${pathOnly}`;
    calls.push({ key, url, init });
    const match = routes.find(([pattern]) => pattern === key);
    if (!match) return json({ detail: `unmocked ${key}` }, 404);
    return match[1](init);
  }));
  return calls;
}

describe('camera-ai mapping & hub (#/camera-ai)', () => {
  beforeEach(() => {
    window.localStorage.clear();
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    window.location.hash = '#/';
  });

  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    window.localStorage.clear();
  });

  it('resolves custom venue table mapping and falls back cleanly to order', () => {
    const snap: AiSnapshot = {
      camera_ready: true,
      camera_status: 'CONNECTED',
      camera_source: 'cam1_01.mp4',
      tables: [
        { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-12T10:00:00Z', roi_enabled: true, unbilled_alert: true },
        { id: 2, ai_activity: 'UNKNOWN', playing_since: null, roi_enabled: true, unbilled_alert: false },
      ],
    };
    // Mặc định theo thứ tự -> camera 1 vào bàn 10
    expect(resolveCameraTableMapping([10, 20])).toEqual(new Map([[1, 10], [2, 20]]));
    expect(aiTableStates(snap, [10, 20]).get(10)).toBe('unbilled');

    // Tuỳ chỉnh: camera 1 ghép vào bàn 20
    expect(resolveCameraTableMapping([10, 20], { 1: 20 })).toEqual(new Map([[1, 20]]));
    const customStates = aiTableStates(snap, [10, 20], { 1: 20 });
    expect(customStates.get(20)).toBe('unbilled');
    expect(customStates.get(10)).toBeUndefined();
  });

  it('shows desktop-only empty state on phone and hides Camera AI nav from staff', async () => {
    stubMatchMedia(false);
    window.location.hash = '#/camera-ai';
    const calls = mockEnv(owner);
    render(<App />);
    expect(await screen.findByText('Trang này dùng trên máy tính đặt tại quán')).toBeTruthy();
    expect(calls.some(c => c.url.startsWith(AI_BASE))).toBe(false);

    cleanup();
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai';
    mockEnv(staff);
    render(<App />);
    await screen.findByRole('heading', { name: 'Tổng quan bàn' });
    expect(screen.queryByRole('link', { name: 'Camera AI' })).toBeNull();
  });

  it('links Chỉnh vùng bàn to #/camera-ai/roi, shows mapped table name in banner, and avoids reopening webcam when runner is running', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let cameraSource = 'cam1_01.mp4';
    const calls = mockEnv(owner, [
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true, camera_status: 'CONNECTED', camera_source: cameraSource,
        decision_config: { presence_seconds: 8 },
        tables: [{ id: 1, ai_activity: 'UNKNOWN', playing_since: null, roi_enabled: true, roi_calibrated: false, unbilled_alert: false }],
      })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false })],
      [`POST ${AI_BASE}/api/settings`, init => {
        const body = JSON.parse(String(init?.body)) as { camera_source?: string };
        if (body.camera_source) cameraSource = body.camera_source;
        return json({
          camera_source: cameraSource,
          decision: { presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4, unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8 },
          decision_defaults: { presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4, unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8 },
        });
      }],
      [`POST ${AI_BASE}/api/camera/webcam`, () => json({ success: true, status: 'CONNECTED' })],
    ]);

    render(<App />);
    const roiLink = await screen.findByRole('link', { name: 'Chỉnh vùng bàn' });
    expect(roiLink.getAttribute('href')).toBe('#/camera-ai/roi');

    fireEvent.click(screen.getByRole('link', { name: 'Camera AI' }));
    expect(await screen.findByText(/Chưa hoàn tất vùng bàn AI cho 1 bàn/)).toBeTruthy();
    expect(await screen.findByText(/Bàn cam 1 \(Bàn VIP 1\) — chưa vẽ ROI/)).toBeTruthy();
    expect(await screen.findByText(/Video 24\.5 FPS · AI 18\.0 FPS/)).toBeTruthy();

    const rtspField = screen.getByLabelText('Địa chỉ RTSP hoặc số thứ tự Webcam');
    fireEvent.change(rtspField, { target: { value: 'rtsp://192.168.1.9:554/stream' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng nguồn camera' }));

    await waitFor(() => {
      const saveCall = calls.find(c => c.key === `POST ${AI_BASE}/api/settings`);
      expect(JSON.parse(String(saveCall?.init?.body))).toEqual({ camera_source: 'rtsp://192.168.1.9:554/stream' });
    });
    expect(calls.filter(c => c.key === `POST ${AI_BASE}/api/camera/webcam`)).toHaveLength(0);
  });

  it('calls POST /api/camera/webcam once when applying RTSP source while runner is STOPPED', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.location.hash = '#/camera-ai';
    let running = false;
    let cameraSource = '0';
    const calls = mockEnv(owner, [
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: running, camera_status: running ? 'CONNECTED' : 'STOPPED', camera_source: cameraSource,
        decision_config: { presence_seconds: 8 },
        tables: [],
      })],
      [`GET ${AI_BASE}/api/camera/status`, () => json({
        enabled: running, running, status: running ? 'CONNECTED' : 'STOPPED', source_type: 'webcam',
        camera_id: 'cam1', camera_source: cameraSource,
        fps: 0, inference_fps: 0, source_fps: 0, target_fps: 30,
        models: { person: { name: 'yolov8n-pose', loaded: true, backend: 'onnx_cpu' }, cue: { name: 'cue', loaded: false, backend: 'DISABLED', validated: false } },
        paused_tables: [], inference_paused: false,
      })],
      [`POST ${AI_BASE}/api/settings`, init => {
        const body = JSON.parse(String(init?.body)) as { camera_source?: string };
        if (body.camera_source) cameraSource = body.camera_source;
        return json({
          camera_source: cameraSource,
          decision: { presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4, unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8 },
          decision_defaults: { presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4, unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8 },
        });
      }],
      [`POST ${AI_BASE}/api/camera/webcam`, () => {
        running = true;
        return json({ success: true, status: 'CONNECTED' });
      }],
    ]);

    render(<App />);
    const rtspField = await screen.findByLabelText('Địa chỉ RTSP hoặc số thứ tự Webcam');
    fireEvent.change(rtspField, { target: { value: 'rtsp://192.168.1.9:554/stream' } });
    fireEvent.click(screen.getByRole('button', { name: 'Áp dụng nguồn camera' }));

    await waitFor(() => expect(calls.filter(c => c.key === `POST ${AI_BASE}/api/camera/webcam`)).toHaveLength(1));
  });

  it('handles Tab 2 ROI calibration, auto-detect, saving zones and venue table mapping', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.location.hash = '#/camera-ai/roi';

    const initialCfg: AiCalibrationConfig = {
      camera_id: 'cam1',
      calibration_status: 'calibrated',
      coordinate_system: 'normalized',
      tables: [{
        table_id: 1, enabled: true,
        play_polygon: [[0.1, 0.1], [0.4, 0.1], [0.4, 0.4], [0.1, 0.4]],
        standing_polygon: [[0.05, 0.05], [0.45, 0.05], [0.45, 0.45], [0.05, 0.45]],
      }],
    };
    const calls = mockEnv(owner, [
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true, camera_status: 'CONNECTED', camera_source: '0',
        decision_config: { presence_seconds: 8 },
        tables: [{ id: 1, ai_activity: 'UNKNOWN', playing_since: null, roi_enabled: true, roi_calibrated: true, unbilled_alert: false }],
      })],
      [`GET ${AI_BASE}/api/calibration/zones`, () => json({ config: initialCfg, overlaps: [] })],
      [`POST ${AI_BASE}/api/calibration/auto-detect`, () => json({
        method: 'auto', requires_review: true, detected_count: 1, updated_table_ids: [1],
        warnings: ['Kiểm tra lại vùng đứng trước khi lưu.'], preview_data_url: 'data:image/jpeg;base64,AA==',
        captured_at: '2026-12-12T10:00:00Z', config: initialCfg, overlaps: [],
        message: 'Đã phát hiện 1 bàn.',
      })],
      [`POST ${AI_BASE}/api/calibration/zones`, init => json({ config: JSON.parse(String(init?.body)), overlaps: [], message: 'OK' })],
    ]);

    render(<App />);
    expect(await screen.findByText('Hiệu chuẩn vùng bàn (ROI)')).toBeTruthy();
    expect(screen.getByText(/Máy AI hiện theo dõi tối đa 1 bàn \(TABLE_COUNT=1\), trong khi quán có 2 bàn hoạt động/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tự nhận diện bàn' }));
    expect(await screen.findByText('Kiểm tra lại vùng đứng trước khi lưu.')).toBeTruthy();

    const mapSelect = screen.getByLabelText('Bàn của quán nhận tín hiệu');
    fireEvent.change(mapSelect, { target: { value: '20' } });
    expect(window.localStorage.getItem('sb.cameraAi.tableMap.1')).toBe('{"1":20}');

    fireEvent.click(screen.getByRole('button', { name: 'Lưu cấu hình ROI' }));
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/calibration/zones`)).toBe(true));
  });

  it('handles Tab 3 Edge alert toggles, local highlight capture/delete, and advanced reset', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.location.hash = '#/camera-ai/settings';

    let alertState = {
      enabled: false, include_snapshot: false, blur_faces: true,
      telegram_configured: true, telegram_chat_id_hint: '***890', cloud_relay_configured: false,
    };
    let hlEnabled = false;
    let clips = [{
      id: 'clip-1', table_id: 1, session_id: null, status: 'READY',
      pre_seconds: 20, post_seconds: 5, duration_seconds: 25, size_bytes: 102400,
      error_message: null, created_at: '2026-12-12T10:00:00Z',
      video_url: '/api/highlights/clip-1/video', thumb_url: '/api/highlights/clip-1/thumb',
    }];

    const calls = mockEnv(owner, [
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true, camera_status: 'CONNECTED', camera_source: '0',
        decision_config: { presence_seconds: 8 },
        tables: [{ id: 1, ai_activity: 'UNKNOWN', playing_since: null, roi_enabled: true, roi_calibrated: true, unbilled_alert: false }],
      })],
      [`GET ${AI_BASE}/api/settings`, () => json({
        decision: {
          policy: 'SMART_STANCE', presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4,
          max_observation_gap_seconds: 2, absence_grace_seconds: 2, cooldown_seconds: 15,
          unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8, posture_pause_grace_seconds: 6, cue_confidence: 0.45,
        },
        decision_defaults: {
          policy: 'SMART_STANCE', presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4,
          max_observation_gap_seconds: 2, absence_grace_seconds: 2, cooldown_seconds: 15,
          unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8, posture_pause_grace_seconds: 6, cue_confidence: 0.45,
        },
      })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json(alertState)],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`POST ${AI_BASE}/api/alerts/toggle`, init => {
        const patch = JSON.parse(String(init?.body)) as Partial<typeof alertState>;
        alertState = { ...alertState, ...patch };
        return json(alertState);
      }],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: hlEnabled, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 120, bytes_used: 4096, span_seconds: 20, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: clips })],
      [`POST ${AI_BASE}/api/highlights/toggle`, init => {
        const body = JSON.parse(String(init?.body)) as { enabled: boolean };
        hlEnabled = body.enabled;
        return json({
          enabled: hlEnabled, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
          buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
          buffer: { frame_count: 120, bytes_used: 4096, span_seconds: 20, oldest_mono: null, newest_mono: null },
        });
      }],
      [`POST ${AI_BASE}/api/highlights/capture`, () => json(clips[0], 202)],
      [`DELETE ${AI_BASE}/api/highlights/clip-1`, () => {
        clips = [];
        return json({ deleted: true, id: 'clip-1' });
      }],
      [`POST ${AI_BASE}/api/settings/reset`, () => json({
        decision: {
          policy: 'SMART_STANCE', presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4,
          max_observation_gap_seconds: 2, absence_grace_seconds: 2, cooldown_seconds: 15,
          unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8, posture_pause_grace_seconds: 6, cue_confidence: 0.45,
        },
        decision_defaults: {
          policy: 'SMART_STANCE', presence_seconds: 8, confidence_enter: 0.55, confidence_exit: 0.4,
          max_observation_gap_seconds: 2, absence_grace_seconds: 2, cooldown_seconds: 15,
          unbilled_alert_seconds: 180, playing_hold_grace_seconds: 8, posture_pause_grace_seconds: 6, cue_confidence: 0.45,
        },
      })],
    ]);

    render(<App />);
    expect(await screen.findByText('Độ nhạy nhận diện AI')).toBeTruthy();

    fireEvent.click(await screen.findByRole('switch', { name: /Bật gửi cảnh báo từ máy AI/ }));
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/alerts/toggle`)).toBe(true));

    fireEvent.click(await screen.findByRole('switch', { name: /Bật bộ đệm vòng/ }));
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/highlights/toggle`)).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Cắt thử clip' }));
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/highlights/capture`)).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Xoá clip' }));
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận xoá' }));
    await waitFor(() => expect(calls.some(c => c.key === `DELETE ${AI_BASE}/api/highlights/clip-1`)).toBe(true));

    fireEvent.click(screen.getByText('Cài đặt kỹ thuật nâng cao (dành cho kỹ thuật viên)'));
    fireEvent.click(screen.getByRole('button', { name: 'Khôi phục mặc định' }));
    const confirmButtons = await screen.findAllByRole('button', { name: 'Khôi phục mặc định' });
    fireEvent.click(confirmButtons[confirmButtons.length - 1]);
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/settings/reset`)).toBe(true));
  });

  it('syncs operate_tables permission with AiAlertStack and routes Xem camera by role', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'auto');
    window.location.hash = '#/history';
    const limitedStaff: AuthUser = { ...staff, permissions: ['manage_bookings'] };

    const calls = mockEnv(limitedStaff, [
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true, camera_status: 'CONNECTED', camera_source: '0',
        decision_config: { presence_seconds: 8 },
        tables: [{ id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-12T10:00:00Z', roi_enabled: true, roi_calibrated: true, unbilled_alert: true }],
      })],
      ['POST /api/venues/1/tables/10/open', () => json({ id: 's-10' })],
    ]);

    render(<App />);
    expect(await screen.findByText('Bàn VIP 1 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Mở bàn' })).toBeNull();
    expect(calls.some(c => c.key === 'POST /api/venues/1/tables/10/open')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'Xem camera' }));
    expect(currentHash()).toBe('#/');

    cleanup();
    window.localStorage.clear();
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.location.hash = '#/history';
    mockEnv(owner, [
      ['GET /api/venues/1/sessions', () => json({ total: 0, items: [] })],
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true, camera_status: 'CONNECTED', camera_source: '0',
        decision_config: { presence_seconds: 8 },
        tables: [{ id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-12T10:00:00Z', roi_enabled: true, roi_calibrated: true, unbilled_alert: true }],
      })],
    ]);

    render(<App />);
    expect(await screen.findByText('Bàn VIP 1 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Mở bàn' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Xem camera' }));
    expect(currentHash()).toBe('#/camera-ai');
  });

  it('shows links back to #/camera-ai/settings from #/alerts and #/highlights on desktop', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/alerts';
    mockEnv(owner, [
      ['GET /api/venues/1/alert-settings', () => json({
        venue_id: 1, enabled: false, notify_unbilled: true, notify_camera_offline: true,
        notify_session_void: true, notify_start_backdate: true, notify_match_dispute: true,
        include_snapshot: false, cooldown_seconds: 300, bot_configured: false,
        bot_username: null, webhook_configured: false,
      })],
      ['GET /api/venues/1/alerts/channels', () => json({ items: [] })],
      ['GET /api/venues/1/alerts/deliveries', () => json({ items: [] })],
    ]);

    render(<App />);
    const alertsLink = await screen.findByRole('link', { name: /Kiểm tra máy AI tại quán/ });
    expect(alertsLink.getAttribute('href')).toBe('#/camera-ai/settings');

    cleanup();
    window.location.hash = '#/highlights';
    mockEnv(owner, [
      ['GET /api/venues/1/edge-agents', () => json({ items: [] })],
      ['GET /api/venues/1/highlights', () => json({ items: [] })],
    ]);

    render(<App />);
    const hlLink = await screen.findByRole('link', { name: /Kiểm tra Highlight tại máy AI/ });
    expect(hlLink.getAttribute('href')).toBe('#/camera-ai/settings');
  });
});
