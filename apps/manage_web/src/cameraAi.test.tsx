// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, TableRow } from './api';
import { AI_BASE, aiTableStates } from './cameraAi';
import type { AiSnapshot } from './cameraAi';

function stubMatchMedia(isDesktop: boolean) {
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: query.includes('min-width: 900px') ? isDesktop : query.includes('899px') ? !isDesktop : false,
    media: query,
    addEventListener() {},
    removeEventListener() {},
  }));
}

beforeEach(() => {
  window.localStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.location.hash = '';
  setCsrfToken('');
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const venue = { id: 1, name: 'Quán A', slug: 'quan-a' };
const owner: AuthUser = { id: 2, role: 'owner', login: 'o', display_name: 'Chủ quán A', must_change_password: false, venue, csrf_token: 'tok' };
const staff: AuthUser = { id: 3, role: 'staff', login: 's', display_name: 'Nhân viên A', must_change_password: false, venue, csrf_token: 'tok' };
const table1: TableRow = { id: 10, name: 'Bàn 1', table_type: 'pool', hourly_rate: 60000, status: 'ACTIVE', session: null };
const table2: TableRow = { id: 20, name: 'Bàn 2', table_type: 'pool', hourly_rate: 60000, status: 'ACTIVE', session: null };
const table2Open: TableRow = {
  ...table2,
  session: {
    id: 's-20',
    table_id: 20,
    table_name: 'Bàn 2',
    status: 'ACTIVE',
    started_at: '2026-12-08T00:50:00Z',
    ended_at: null,
    rate_snapshot: 60000,
    customer_id: null,
    void_reason: null,
    elapsed_seconds: 600,
    billable_minutes: 10,
    amount_vnd: 10000,
    table_amount: 10000,
    items_amount: 0,
    deposit_applied: 0,
    amount_due: 10000,
    voucher_discount: 0,
  },
};
const revenue = { date: '2026-12-08', total_vnd: 0, session_count: 0, by_table: [] };
const defaultDecision = {
  presence_seconds: 5,
  confidence_enter: 0.6,
  confidence_exit: 0.45,
  unbilled_alert_seconds: 120,
  playing_hold_grace_seconds: 15,
};
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type RouteHandler = (init?: RequestInit) => Response | Promise<Response>;

function mockFetch(aiRoutes: Array<[string, RouteHandler]> = [], tables: TableRow[] = [table1, table2], user: AuthUser = staff) {
  const calls: Array<{ key: string; url: string; method: string; init?: RequestInit }> = [];
  const routes: Array<[string, RouteHandler]> = [
    ...aiRoutes,
    ['GET /api/auth/me', () => json(user)],
    ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-08T01:00:00Z', tables })],
    ['GET /api/venues/1/sessions', () => json({ total: 0, items: [] })],
    ['GET /api/venues/1/revenue/today', () => json(revenue)],
    ['GET /api/hints', () => json({ server_time: '2026-12-08T01:00:00Z', hints: [] })],
    [`POST ${AI_BASE}/api/alerts/billed-tables`, () => json({ table_ids: [] })],
  ];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const method = init?.method ?? 'GET';
    const key = `${method} ${url}`;
    calls.push({ key, url, method, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('aiTableStates', () => {
  it('returns empty map when snapshot is null or camera is not ready', () => {
    expect(aiTableStates(null, [10, 20])).toEqual(new Map());
    const notReady: AiSnapshot = {
      camera_ready: false,
      camera_status: 'STOPPED',
      camera_source: '0',
      tables: [{ id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: true }],
    };
    expect(aiTableStates(notReady, [10, 20])).toEqual(new Map());
  });

  it('ignores ai_activity PLAYING when playing_since is null and maps playing/unbilled', () => {
    const onlyActivity: AiSnapshot = {
      camera_ready: true,
      camera_status: 'CONNECTED',
      camera_source: '0',
      tables: [{ id: 1, ai_activity: 'PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false }],
    };
    expect(aiTableStates(onlyActivity, [10, 20, 30])).toEqual(new Map());

    const mixed: AiSnapshot = {
      camera_ready: true,
      camera_status: 'CONNECTED',
      camera_source: '0',
      tables: [
        { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: false, unbilled_alert: true },
        { id: 2, ai_activity: 'NOT_PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: false },
        { id: 3, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: true },
      ],
    };
    expect(aiTableStates(mixed, [10, 20, 30, 40])).toEqual(new Map([
      [20, 'playing'],
      [30, 'unbilled'],
    ]));
  });
});

describe('Camera AI in ShopDashboardPage', () => {
  it('never calls 127.0.0.1:8000 before the user clicks Camera AI', async () => {
    stubMatchMedia(true);
    const calls = mockFetch();
    render(<App />);
    expect(await screen.findByRole('button', { name: /^(Mở|Tính tiền) Bàn 1\b/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Camera AI' })).toBeTruthy();
    expect(calls.some(c => c.url.startsWith(AI_BASE))).toBe(false);
  });

  it('hides Camera AI on phones and makes no AI requests even when saved flag is on', async () => {
    stubMatchMedia(false);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    const calls = mockFetch();
    render(<App />);
    expect(await screen.findByRole('button', { name: /^(Mở|Tính tiền) Bàn 1\b/ })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Camera AI' })).toBeNull();
    expect(calls.some(c => c.url.startsWith(AI_BASE))).toBe(false);
  });

  it('opens webcam when service is STOPPED, shows stream and AI badge on table 1 without auto-opening any table', async () => {
    stubMatchMedia(true);
    let running = false;
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json(running ? {
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: false },
          { id: 2, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
        ],
      } : {
        camera_ready: false,
        camera_status: 'STOPPED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'cam1_01.mp4' }] })],
      [`POST ${AI_BASE}/api/camera/webcam`, () => {
        running = true;
        return json({ success: true, status: 'CONNECTED' });
      }],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));

    const img = (await screen.findByAltText('Hình trực tiếp từ Camera AI')) as HTMLImageElement;
    expect(img.src).toContain(`${AI_BASE}/api/camera/stream?v=`);
    expect(calls.some(c => c.key === `POST ${AI_BASE}/api/camera/webcam`)).toBe(true);

    const card1 = await screen.findByRole('button', { name: /^Mở Bàn 1\b/ });
    const card2 = screen.getByRole('button', { name: /^Mở Bàn 2\b/ });
    await waitFor(() => expect(within(card1).getByText('AI: có người')).toBeTruthy());
    expect(card1.getAttribute('data-ai')).toBe('playing');
    expect(within(card2).queryByText('AI: có người')).toBeNull();
    expect(card2.getAttribute('data-ai')).toBeNull();

    expect(calls.some(c => c.method === 'POST' && c.url.includes('/tables/') && c.url.endsWith('/open'))).toBe(false);
  });

  it('shows connect error and keeps table cards and open buttons usable when AI fetch throws', async () => {
    stubMatchMedia(true);
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => Promise.reject(new TypeError('Failed to fetch'))],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));

    expect(await screen.findByText(/Không nối được Camera AI trên máy này/)).toBeTruthy();
    expect(await screen.findByRole('button', { name: /^(Mở|Tính tiền) Bàn 1\b/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: /^(Mở|Tính tiền) Bàn 2\b/ })).toBeTruthy();
    expect(screen.getAllByRole('button', { name: /^Mở Bàn \d/ })).toHaveLength(2);
  });

  it('falls back to webcam when saved video returns 404', async () => {
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.source', JSON.stringify({ kind: 'video', filename: 'deleted.mp4' }));
    let running = false;
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json(running ? {
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      } : {
        camera_ready: false,
        camera_status: 'STOPPED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`POST ${AI_BASE}/api/videos/activate`, () => json({ detail: 'Không tìm thấy video' }, 404)],
      [`POST ${AI_BASE}/api/camera/webcam`, () => {
        running = true;
        return json({ success: true, status: 'CONNECTED' });
      }],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));

    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/camera/webcam`)).toBe(true));
    expect(calls.some(c => c.key === `POST ${AI_BASE}/api/videos/activate`)).toBe(true);
  });

  it('shows webcam error when webcam returns success:false while keeping existing video picker usable', async () => {
    stubMatchMedia(true);
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: false,
        camera_status: 'STOPPED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'cam1_01.mp4' }] })],
      [`POST ${AI_BASE}/api/camera/webcam`, () => json({ success: false, status: 'ERROR' })],
      [`POST ${AI_BASE}/api/videos/activate`, () => json({ success: true, status: 'CONNECTED', filename: 'cam1_01.mp4' })],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));

    expect(await screen.findByText(/Không mở được webcam/)).toBeTruthy();
    const select = screen.getByLabelText('Video có sẵn') as HTMLSelectElement;
    expect(select.disabled).toBe(false);

    fireEvent.change(select, { target: { value: 'cam1_01.mp4' } });
    await waitFor(() => expect(calls.some(c => c.key === `POST ${AI_BASE}/api/videos/activate`)).toBe(true));
  });

  it('shows no AI badge when ai_activity is PLAYING but playing_since is null', async () => {
    stubMatchMedia(true);
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
          { id: 2, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');

    const card1 = await screen.findByRole('button', { name: /^Mở Bàn 1\b/ });
    expect(within(card1).queryByText('AI: có người')).toBeNull();
    expect(within(card1).queryByText('AI: chưa mở')).toBeNull();
    expect(card1.getAttribute('data-ai')).toBeNull();
  });

  it('shows unbilled warning only on a free table and hides all AI labels on opened tables', async () => {
    stubMatchMedia(true);
    const table3Open: TableRow = {
      ...table2Open,
      id: 30,
      name: 'Bàn 3',
      session: {
        ...table2Open.session!,
        id: 's-30',
        table_id: 30,
        table_name: 'Bàn 3',
      },
    };
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: true },
          { id: 2, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: true },
          { id: 3, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: false },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], [table1, table2Open, table3Open]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');

    const card1 = await screen.findByRole('button', { name: /^Mở Bàn 1\b/ });
    const card2 = screen.getByRole('button', { name: /^Tính tiền Bàn 2\b/ });
    const card3 = screen.getByRole('button', { name: /^Tính tiền Bàn 3\b/ });
    await waitFor(() => expect(within(card1).getByText('AI: chưa mở')).toBeTruthy());
    expect(card1.getAttribute('data-ai')).toBe('unbilled');

    expect(within(card2).queryByText('AI: có người')).toBeNull();
    expect(within(card2).queryByText('AI: chưa mở')).toBeNull();
    expect(card2.getAttribute('data-ai')).toBeNull();

    expect(within(card3).queryByText('AI: có người')).toBeNull();
    expect(within(card3).queryByText('AI: chưa mở')).toBeNull();
    expect(card3.getAttribute('data-ai')).toBeNull();
  });

  it('keeps CameraAiPanel slim on #/ with owner-only links to #/camera-ai and no duplicated settings or alert fetches', async () => {
    stubMatchMedia(true);
    const staffCalls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], [table1, table2], staff);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');

    expect(screen.getByRole('button', { name: 'Webcam / RTSP' })).toBeTruthy();
    expect(screen.queryByText('Chỉnh độ nhạy AI')).toBeNull();
    expect(screen.queryByRole('link', { name: 'Mở trung tâm Camera AI' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Chỉnh vùng bàn' })).toBeNull();
    expect(screen.queryByRole('link', { name: 'Cài đặt AI' })).toBeNull();
    expect(staffCalls.some(c => c.url.includes('/api/settings') || c.url.includes('/api/alerts/status'))).toBe(false);

    cleanup();
    window.localStorage.clear();
    const ownerCalls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], [table1, table2], owner);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');

    expect(screen.getByRole('link', { name: 'Mở trung tâm Camera AI' }).getAttribute('href')).toBe('#/camera-ai');
    expect(screen.getByRole('link', { name: 'Chỉnh vùng bàn' }).getAttribute('href')).toBe('#/camera-ai/roi');
    expect(screen.getByRole('link', { name: 'Cài đặt AI' }).getAttribute('href')).toBe('#/camera-ai/settings');
    expect(screen.queryByText('Chỉnh độ nhạy AI')).toBeNull();
    expect(screen.queryByText('Chế độ mở bàn')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Gửi thử Telegram' })).toBeNull();
    expect(ownerCalls.some(c => c.url.includes('/api/settings') || c.url.includes('/api/alerts/status'))).toBe(false);
  });

  it('loads settings in #/camera-ai/settings and saves only changed presence_seconds', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let currentDecision = { ...defaultDecision };
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: currentDecision, decision_defaults: defaultDecision })],
      [`POST ${AI_BASE}/api/settings`, init => {
        const body = JSON.parse(String(init?.body)) as { decision: Partial<typeof defaultDecision> };
        currentDecision = { ...currentDecision, ...body.decision };
        return json({ decision: currentDecision, decision_defaults: defaultDecision });
      }],
    ], [table1, table2], owner);

    render(<App />);
    const presenceInput = (await screen.findByLabelText('Thấy chơi bao lâu thì báo (giây)')) as HTMLInputElement;
    expect(presenceInput.value).toBe('5');
    expect(calls.filter(c => c.key === `GET ${AI_BASE}/api/settings`)).toHaveLength(1);

    fireEvent.change(presenceInput, { target: { value: '12' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu độ nhạy' }));

    expect(await screen.findByText('Đã lưu độ nhạy AI, có hiệu lực ngay.')).toBeTruthy();
    const postCall = calls.find(c => c.key === `POST ${AI_BASE}/api/settings`);
    expect(postCall).toBeTruthy();
    expect(JSON.parse(String(postCall?.init?.body))).toEqual({ decision: { presence_seconds: 12 } });
  });

  it('sends confidence_exit along with confidence_enter when lowered below current confidence_exit', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let currentDecision = { ...defaultDecision, confidence_enter: 0.6, confidence_exit: 0.45 };
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: currentDecision, decision_defaults: defaultDecision })],
      [`POST ${AI_BASE}/api/settings`, init => {
        const body = JSON.parse(String(init?.body)) as { decision: Partial<typeof defaultDecision> };
        currentDecision = { ...currentDecision, ...body.decision };
        return json({ decision: currentDecision, decision_defaults: defaultDecision });
      }],
    ], [table1, table2], owner);

    render(<App />);
    const confInput = (await screen.findByLabelText('Độ chắc chắn tối thiểu (%)')) as HTMLInputElement;
    expect(confInput.value).toBe('60');
    fireEvent.change(confInput, { target: { value: '40' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu độ nhạy' }));

    expect(await screen.findByText('Đã lưu độ nhạy AI, có hiệu lực ngay.')).toBeTruthy();
    const postCall = calls.find(c => c.key === `POST ${AI_BASE}/api/settings`);
    expect(JSON.parse(String(postCall?.init?.body))).toEqual({
      decision: { confidence_enter: 0.4, confidence_exit: 0.4 },
    });
  });

  it('shows Vietnamese validation error and does not POST when value is out of range', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: defaultDecision, decision_defaults: defaultDecision })],
      [`POST ${AI_BASE}/api/settings`, () => json({ decision: defaultDecision, decision_defaults: defaultDecision })],
    ], [table1, table2], owner);

    render(<App />);
    const presenceInput = await screen.findByLabelText('Thấy chơi bao lâu thì báo (giây)');
    fireEvent.change(presenceInput, { target: { value: '601' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu độ nhạy' }));

    expect(await screen.findByText('Giá trị phải từ 1 đến 600.')).toBeTruthy();
    expect(calls.some(c => c.key === `POST ${AI_BASE}/api/settings`)).toBe(false);
  });

  it('resets sensitivity via POST /api/settings using decision_defaults without calling /api/settings/reset', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    const customDecision = {
      presence_seconds: 15,
      confidence_enter: 0.75,
      confidence_exit: 0.55,
      unbilled_alert_seconds: 300,
      playing_hold_grace_seconds: 30,
    };
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: customDecision, decision_defaults: defaultDecision })],
      [`POST ${AI_BASE}/api/settings`, () => json({ decision: defaultDecision, decision_defaults: defaultDecision })],
    ], [table1, table2], owner);

    render(<App />);
    await screen.findByLabelText('Thấy chơi bao lâu thì báo (giây)');

    fireEvent.click(screen.getByRole('button', { name: 'Về mặc định' }));
    expect(await screen.findByText('Đã đặt lại độ nhạy AI về mặc định.')).toBeTruthy();
    const postCall = calls.find(c => c.key === `POST ${AI_BASE}/api/settings`);
    expect(JSON.parse(String(postCall?.init?.body))).toEqual({ decision: defaultDecision });
    expect(calls.some(c => c.url.includes('/api/settings/reset'))).toBe(false);
  });
});

describe('Camera AI global alerts, auto-open mode, and Telegram controls', () => {
  it('shows unbilled alerts on another page (#/history), hides on "Để sau", and opens table from card', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/history';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let currentTables: TableRow[] = [table1, table2];
    const calls = mockFetch([
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-08T01:10:00Z', tables: currentTables })],
      ['POST /api/venues/1/tables/10/open', () => {
        currentTables = [{ ...table1, session: { ...table2Open.session!, id: 's-10', table_id: 10, table_name: 'Bàn 1' } }, table2];
        return json({ id: 's-10' });
      }],
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:05:00Z', roi_enabled: true, unbilled_alert: true },
          { id: 2, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:06:00Z', roi_enabled: true, unbilled_alert: true },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], currentTables, staff);

    render(<App />);

    expect(await screen.findByRole('heading', { name: 'Lịch sử phiên' })).toBeTruthy();
    expect(await screen.findByText('Bàn 1 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.getByText('Bàn 2 đang chơi mà chưa mở')).toBeTruthy();
    const alerts = screen.getAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(within(alerts[0]).getByText(/Camera AI thấy đang chơi từ \d{2}:\d{2}\./)).toBeTruthy();

    fireEvent.click(within(alerts[1]).getByRole('button', { name: 'Để sau' }));
    expect(screen.queryByText('Bàn 2 đang chơi mà chưa mở')).toBeNull();
    expect(screen.getByText('Bàn 1 đang chơi mà chưa mở')).toBeTruthy();

    fireEvent.click(within(alerts[0]).getByRole('button', { name: 'Mở bàn' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/tables/10/open')).toBe(true));
    await waitFor(() => expect(screen.queryByText('Bàn 1 đang chơi mà chưa mở')).toBeNull());
  });

  it('caps unbilled alert stack to 3 cards and displays "+n bàn khác"', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/history';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    const fiveTables: TableRow[] = [1, 2, 3, 4, 5].map(n => ({
      id: n * 10,
      name: `Bàn ${n}`,
      table_type: 'pool',
      hourly_rate: 60000,
      status: 'ACTIVE',
      session: null,
    }));
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [1, 2, 3, 4, 5].map(n => ({
          id: n,
          ai_activity: 'PLAYING',
          playing_since: '2026-12-08T01:05:00Z',
          roi_enabled: true,
          unbilled_alert: true,
        })),
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], fiveTables, staff);

    render(<App />);

    expect(await screen.findByText('Bàn 1 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.getByText('Bàn 2 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.getByText('Bàn 3 đang chơi mà chưa mở')).toBeTruthy();
    expect(screen.queryByText('Bàn 4 đang chơi mà chưa mở')).toBeNull();
    expect(screen.queryByText('Bàn 5 đang chơi mà chưa mở')).toBeNull();
    expect(screen.getByText('+2 bàn khác')).toBeTruthy();
  });

  it('never auto-POSTs open in confirm mode across multiple poll ticks', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'confirm');
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: true },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      ['POST /api/venues/1/tables/10/open', () => json({ id: 's-10' })],
    ], [table1, table2], staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });

    expect(calls.filter(c => c.key === `GET ${AI_BASE}/api/dashboard`).length).toBeGreaterThanOrEqual(4);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/10/open')).toHaveLength(0);
  });

  it('auto mode POSTs open exactly once across multiple polls and shows notice even for staff on another page', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.location.hash = '#/history';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'auto');
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [
          { id: 1, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: false },
          { id: 2, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      ['POST /api/venues/1/tables/10/open', () => json({ id: 's-10' })],
    ], [table1, table2], staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });

    expect(calls.filter(c => c.key === `GET ${AI_BASE}/api/dashboard`).length).toBeGreaterThanOrEqual(4);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/10/open')).toHaveLength(1);
    expect(screen.getByText('AI đã tự mở Bàn 1')).toBeTruthy();
    expect(screen.getAllByText('AI đang tự mở bàn').length).toBeGreaterThanOrEqual(1);
    expect(screen.getByRole('button', { name: 'Xem bàn' })).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Đóng' }));
    expect(screen.queryByText('AI đã tự mở Bàn 1')).toBeNull();
  });

  it('does not re-POST open after checkout while AI still sees playing, and unlocks only after camera_ready with playing_since null continuously', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'auto');
    let currentTables: TableRow[] = [table1, table2Open];
    let aiLost = false;
    let table2PlayingSince: string | null = '2026-12-08T01:00:00Z';

    const calls = mockFetch([
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-08T01:10:00Z', tables: currentTables })],
      ['POST /api/venues/1/tables/20/open', () => {
        currentTables = [table1, table2Open];
        return json({ id: 's-20-new' });
      }],
      [`GET ${AI_BASE}/api/dashboard`, () => {
        if (aiLost) return Promise.reject(new TypeError('Failed to fetch'));
        return json({
          camera_ready: true,
          camera_status: 'CONNECTED',
          camera_source: '0',
          tables: [
            { id: 1, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
            {
              id: 2,
              ai_activity: table2PlayingSince ? 'PLAYING' : 'NOT_PLAYING',
              playing_since: table2PlayingSince,
              roi_enabled: true,
              unbilled_alert: Boolean(table2PlayingSince),
            },
          ],
        });
      }],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], currentTables, staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Thanh toán xong nhưng khách vẫn đứng ở bàn 2 (AI vẫn thấy playing_since) -> không tự mở lại
    currentTables = [table1, table2];
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Mất kết nối AI không được mở khoá
    aiLost = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Nối lại với playing_since null nhưng thiếu decision_config (mặc định 30s) -> chưa mở khoá ngay
    aiLost = false;
    table2PlayingSince = null;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Chưa đủ 30s liên tục -> vẫn khoá
    await act(async () => { await vi.advanceTimersByTimeAsync(26000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Đủ >= 30s liên tục -> mở khoá
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).not.toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Lượt khách mới vào chơi -> tự mở đúng 1 lần
    table2PlayingSince = '2026-12-08T01:20:00Z';
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(1);
  });

  it('does not auto-reopen a just-paid table when playing_since is null briefly then AI sees playing again', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'auto');
    let currentTables: TableRow[] = [table1, table2Open];
    let table2PlayingSince: string | null = null;

    const calls = mockFetch([
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-08T01:10:00Z', tables: currentTables })],
      ['POST /api/venues/1/tables/20/open', () => {
        currentTables = [table1, table2Open];
        return json({ id: 's-20-reopen' });
      }],
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        decision_config: { presence_seconds: 5 },
        tables: [
          { id: 1, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
          {
            id: 2,
            ai_activity: table2PlayingSince ? 'PLAYING' : 'NOT_PLAYING',
            playing_since: table2PlayingSince,
            roi_enabled: true,
            unbilled_alert: false,
          },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], currentTables, staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);

    // Thanh toán bàn 2: memory mới nên playing_since là null ngay, nhưng chưa đủ (5 + 15 = 20s)
    currentTables = [table1, table2];
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Sau vài giây AI lại thấy khách cũ đang đánh nốt -> đếm lại, không tự mở
    table2PlayingSince = '2026-12-08T01:12:00Z';
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);
  });

  it('unlocks after continuous empty for (presence_seconds + 15)s (resetting when camera is not ready) and auto-opens exactly once', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    window.localStorage.setItem('sb.cameraAi.mode', 'auto');
    let currentTables: TableRow[] = [table1, table2Open];
    let cameraReady = true;
    let table2PlayingSince: string | null = null;

    const calls = mockFetch([
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-12-08T01:10:00Z', tables: currentTables })],
      ['POST /api/venues/1/tables/20/open', () => {
        currentTables = [table1, table2Open];
        return json({ id: 's-20-next' });
      }],
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: cameraReady,
        camera_status: cameraReady ? 'CONNECTED' : 'CONNECTING',
        camera_source: '0',
        decision_config: { presence_seconds: 5 },
        tables: [
          { id: 1, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
          {
            id: 2,
            ai_activity: table2PlayingSince ? 'PLAYING' : 'NOT_PLAYING',
            playing_since: table2PlayingSince,
            roi_enabled: true,
            unbilled_alert: false,
          },
        ],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], currentTables, staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);

    // Thanh toán bàn 2, trống 12s (< 20s)
    currentTables = [table1, table2];
    await act(async () => { await vi.advanceTimersByTimeAsync(5100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(12000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);

    // Camera tạm không sẵn sàng -> đếm lại từ đầu
    cameraReady = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    cameraReady = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);

    // Sau khi sẵn sàng lại mới được 16s (< 20s) -> vẫn khoá dù tổng thời gian từ lúc thanh toán > 20s
    await act(async () => { await vi.advanceTimersByTimeAsync(16000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Đủ >= 20s liên tục -> mở khoá
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).not.toContain(20);
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(0);

    // Khách mới vào chơi -> tự mở đúng một lần qua nhiều lượt poll
    table2PlayingSince = '2026-12-08T01:25:00Z';
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(calls.filter(c => c.key === 'POST /api/venues/1/tables/20/open')).toHaveLength(1);
    expect(JSON.parse(window.localStorage.getItem('sb.cameraAi.locked') ?? '[]')).toContain(20);
  });

  it('hides mode selector and Telegram block for staff on #/, and requires owner confirmation in #/camera-ai to enable auto mode', async () => {
    stubMatchMedia(true);
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], [table1, table2], staff);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');
    expect(screen.queryByText('Chế độ mở bàn từ AI')).toBeNull();
    expect(screen.queryByText('Tự động mở bàn')).toBeNull();
    expect(screen.queryByText(/Telegram:/)).toBeNull();

    cleanup();
    window.localStorage.clear();
    window.location.hash = '#/camera-ai';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/camera/status`, () => json({
        enabled: true, running: true, status: 'CONNECTED', source_type: 'webcam',
        camera_id: 'cam1', camera_source: '0',
        fps: 24, inference_fps: 20, source_fps: 25, target_fps: 30,
        models: { person: { name: 'yolov8n-pose', loaded: true, backend: 'onnx_cpu' }, cue: { name: 'cue', loaded: false, backend: 'DISABLED', validated: false } },
        paused_tables: [], inference_paused: false,
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ], [table1, table2], owner);

    render(<App />);
    await screen.findByRole('heading', { name: 'Chế độ mở bàn từ AI' });
    expect(screen.queryByText(/AI chưa được kiểm chứng ngoài thực tế/)).toBeNull();

    fireEvent.click(screen.getByLabelText('Tự động mở bàn'));
    expect(await screen.findByText(/AI chưa được kiểm chứng ngoài thực tế và có thể mở nhầm bàn/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Huỷ' }));
    expect(window.localStorage.getItem('sb.cameraAi.mode')).not.toBe('auto');

    fireEvent.click(screen.getByLabelText('Tự động mở bàn'));
    fireEvent.click(await screen.findByRole('button', { name: 'Bật tự động mở bàn' }));
    expect(window.localStorage.getItem('sb.cameraAi.mode')).toBe('auto');
    expect(screen.getAllByText('AI đang tự mở bàn').length).toBeGreaterThanOrEqual(1);
  });

  it('shows Telegram status for owner in #/camera-ai/settings, hides test button when unconfigured, and reports real test result without faking success', async () => {
    stubMatchMedia(true);
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: defaultDecision, decision_defaults: defaultDecision })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: false, telegram_configured: false, cloud_relay_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
    ], [table1, table2], owner);

    render(<App />);
    expect(await screen.findByText(/Chưa cấu hình kênh gửi từ máy AI/)).toBeTruthy();
    expect(screen.getByText('ALERT_TELEGRAM_BOT_TOKEN')).toBeTruthy();
    expect(screen.getByText('ALERT_TELEGRAM_CHAT_ID')).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Gửi tin thử' })).toBeNull();

    cleanup();
    window.localStorage.clear();
    window.location.hash = '#/camera-ai/settings';
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let testOk = false;
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`GET ${AI_BASE}/api/settings`, () => json({ decision: defaultDecision, decision_defaults: defaultDecision })],
      [`GET ${AI_BASE}/api/alerts/status`, () => json({ enabled: true, telegram_configured: true, telegram_chat_id_hint: '***890', cloud_relay_configured: false })],
      [`GET ${AI_BASE}/api/alerts/logs`, () => json({ items: [] })],
      [`GET ${AI_BASE}/api/highlights/status`, () => json({
        enabled: false, encoder_ready: true, encoder_source: 'ffmpeg', encoder_status: 'READY',
        buffer_seconds: 45, default_pre_seconds: 20, default_post_seconds: 5, cooldown_seconds: 10,
        buffer: { frame_count: 0, bytes_used: 0, span_seconds: 0, oldest_mono: null, newest_mono: null },
      })],
      [`GET ${AI_BASE}/api/highlights`, () => json({ items: [] })],
      [`POST ${AI_BASE}/api/alerts/test`, () => json(testOk
        ? { ok: true, results: [{ channel: 'telegram', status: 'SENT', attempts: 1, error_message: null }] }
        : { ok: false, results: [{ channel: 'telegram', status: 'FAILED', attempts: 1, error_message: 'Bad token' }] })],
    ], [table1, table2], owner);

    render(<App />);
    expect(await screen.findByText(/Sẵn sàng \(\*\*\*890\)/)).toBeTruthy();
    const testBtn = screen.getByRole('button', { name: 'Gửi tin thử' });

    fireEvent.click(testBtn);
    expect(await screen.findByText('Gửi thử thất bại: Bad token')).toBeTruthy();
    expect(screen.queryByText(/thành công/)).toBeNull();

    testOk = true;
    fireEvent.click(testBtn);
    expect(await screen.findByText('Đã gửi tin thử từ máy AI thành công.')).toBeTruthy();
  });

  it('syncs billed-tables on connect and reconnect, and never calls 127.0.0.1 for platform_admin', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let aiLost = false;
    const billedPayloads: number[][] = [];

    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => {
        if (aiLost) return Promise.reject(new TypeError('Failed to fetch'));
        return json({
          camera_ready: true,
          camera_status: 'CONNECTED',
          camera_source: '0',
          tables: [
            { id: 1, ai_activity: 'NOT_PLAYING', playing_since: null, roi_enabled: true, unbilled_alert: false },
            { id: 2, ai_activity: 'PLAYING', playing_since: '2026-12-08T01:00:00Z', roi_enabled: true, unbilled_alert: false },
          ],
        });
      }],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
      [`POST ${AI_BASE}/api/alerts/billed-tables`, init => {
        const body = JSON.parse(String(init?.body)) as { table_ids: number[] };
        billedPayloads.push(body.table_ids);
        return json({ table_ids: body.table_ids });
      }],
    ], [table1, table2Open], staff);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });
    expect(billedPayloads).toEqual([[2]]);

    // Mất kết nối rồi nối lại -> gửi lại billed-tables
    aiLost = true;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    aiLost = false;
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(billedPayloads).toEqual([[2], [2]]);

    cleanup();
    vi.useRealTimers();
    const admin: AuthUser = { id: 1, role: 'platform_admin', login: 'admin', display_name: 'Admin', must_change_password: false, venue: null, csrf_token: 'tok' };
    const adminCalls = mockFetch([
      ['GET /api/admin/overview', () => json({ venues: { active: 1, suspended: 0 }, users: { owner: 1, staff: 1, customer: 0 } })],
    ], [], admin);
    render(<App />);
    expect(await screen.findByText('Admin')).toBeTruthy();
    expect(adminCalls.some(c => c.url.startsWith(AI_BASE))).toBe(false);
  });
});

describe('Camera AI video seek controls', () => {
  it('hides video seek bar when webcam is active (playback is null)', async () => {
    stubMatchMedia(true);
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: '0',
        playback: null,
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [] })],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    await screen.findByAltText('Hình trực tiếp từ Camera AI');

    expect(screen.queryByLabelText('Tua video')).toBeNull();
    expect(screen.queryByRole('button', { name: '+10s' })).toBeNull();
    expect(screen.queryByRole('button', { name: '−10s' })).toBeNull();
  });

  it('POSTs exact seconds on +10s and immediately updates displayed playback time', async () => {
    stubMatchMedia(true);
    let playback = { position: 25, duration: 120 };
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: 'recordings/match.mp4',
        playback,
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'match.mp4' }] })],
      [`POST ${AI_BASE}/api/videos/seek`, init => {
        const body = JSON.parse(String(init?.body)) as { seconds: number };
        playback = { position: body.seconds, duration: 120 };
        return json({ success: true, playback });
      }],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    const slider = (await screen.findByLabelText('Tua video')) as HTMLInputElement;
    expect(slider.value).toBe('25');
    expect(screen.getByText('00:25 / 02:00')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '+10s' }));

    await waitFor(() => expect(calls.filter(c => c.key === `POST ${AI_BASE}/api/videos/seek`)).toHaveLength(1));
    const seekCall = calls.find(c => c.key === `POST ${AI_BASE}/api/videos/seek`);
    expect(JSON.parse(String(seekCall?.init?.body))).toEqual({ seconds: 35 });
    expect(await screen.findByText('00:35 / 02:00')).toBeTruthy();
    expect(slider.value).toBe('35');
  });

  it('keeps dragged value during poll ticks and POSTs seek only once on release', async () => {
    vi.useFakeTimers();
    stubMatchMedia(true);
    window.localStorage.setItem('sb.cameraAi.on', '1');
    let playback = { position: 20, duration: 120 };
    const calls = mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: 'recordings/match.mp4',
        playback,
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'match.mp4' }] })],
      [`POST ${AI_BASE}/api/videos/seek`, init => {
        const body = JSON.parse(String(init?.body)) as { seconds: number };
        playback = { position: body.seconds, duration: 120 };
        return json({ success: true, playback });
      }],
    ]);

    render(<App />);
    await act(async () => { await vi.advanceTimersByTimeAsync(100); });

    const slider = screen.getByLabelText('Tua video') as HTMLInputElement;
    expect(slider.value).toBe('20');

    fireEvent.pointerDown(slider);
    fireEvent.change(slider, { target: { value: '45' } });
    fireEvent.change(slider, { target: { value: '60' } });
    expect(calls.filter(c => c.key === `POST ${AI_BASE}/api/videos/seek`)).toHaveLength(0);

    // Poll returns an updated position while dragging -> must not overwrite slider value
    playback = { position: 24, duration: 120 };
    await act(async () => { await vi.advanceTimersByTimeAsync(2100); });
    expect(slider.value).toBe('60');
    expect(calls.filter(c => c.key === `POST ${AI_BASE}/api/videos/seek`)).toHaveLength(0);

    fireEvent.change(slider, { target: { value: '75' } });
    fireEvent.pointerUp(slider);
    await act(async () => { await vi.advanceTimersByTimeAsync(50); });

    const seekCalls = calls.filter(c => c.key === `POST ${AI_BASE}/api/videos/seek`);
    expect(seekCalls).toHaveLength(1);
    expect(JSON.parse(String(seekCalls[0].init?.body))).toEqual({ seconds: 75 });
    expect(screen.getByText('01:15 / 02:00')).toBeTruthy();
  });

  it('formats >= 1 hour as h:mm:ss and shows Vietnamese error when seek fails', async () => {
    stubMatchMedia(true);
    mockFetch([
      [`GET ${AI_BASE}/api/dashboard`, () => json({
        camera_ready: true,
        camera_status: 'CONNECTED',
        camera_source: 'recordings/long.mp4',
        playback: { position: 3665, duration: 7200 },
        tables: [],
      })],
      [`GET ${AI_BASE}/api/videos`, () => json({ videos: [{ filename: 'long.mp4' }] })],
      [`POST ${AI_BASE}/api/videos/seek`, () => json({ detail: 'Chỉ tua được khi đang phát video.' }, 409)],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Camera AI' }));
    expect(await screen.findByText('1:01:05 / 2:00:00')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: '−10s' }));
    expect(await screen.findByText('Không tua được video.')).toBeTruthy();
  });
});
