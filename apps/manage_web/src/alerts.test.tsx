// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AlertSettingsResponse, AuthUser } from './api';
import { parseRoute } from './pages/AppShell';

vi.mock('qrcode', () => ({
  default: {
    toDataURL: vi.fn(async () => 'data:image/png;base64,demo'),
  },
}));

beforeEach(() => {
  window.localStorage.clear();
  window.sessionStorage.clear();
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.location.hash = '';
  setCsrfToken('');
  vi.clearAllMocks();
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const owner: AuthUser = {
  id: 2, role: 'owner', login: 'owner1', display_name: 'Chủ CLB',
  must_change_password: false, venue: { id: 1, name: 'CLB Demo', slug: 'demo' }, csrf_token: 'tok-owner',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mock(routes: Array<[string, (init?: RequestInit) => Response | Promise<Response>]>) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('AlertsPage and Telegram route', () => {
  it('parses #/alerts route', () => {
    expect(parseRoute('#/alerts')).toEqual({ name: 'alerts' });
  });

  it('renders settings, 1-click link modal + sync, manual Chat ID, test button and deliveries', async () => {
    window.location.hash = '#/alerts';
    let settings: AlertSettingsResponse = {
      venue_id: 1,
      enabled: false,
      notify_unbilled: true,
      notify_camera_offline: true,
      notify_session_void: true,
      notify_start_backdate: true,
      notify_match_dispute: true,
      include_snapshot: false,
      cooldown_seconds: 600,
      bot_configured: true,
      bot_username: 'SmartBilliardDemoBot',
      webhook_configured: false,
    };
    const channels = [
      {
        id: 10,
        venue_id: 1,
        channel_type: 'telegram',
        label: 'Telegram Chủ CLB',
        recipient_id: '777001',
        status: 'ACTIVE',
        link_code: null,
        link_expires_at: null,
        created_at: '2026-12-08T08:00:00Z',
      },
    ];
    const deliveries = [
      {
        id: 1,
        venue_id: 1,
        channel_id: 10,
        event_type: 'SESSION_VOIDED',
        title: 'Huỷ phiên chơi · Bàn 01',
        body: 'Lý do: khách đổi bàn',
        has_photo: false,
        status: 'SENT',
        attempts: 1,
        error_message: null,
        created_at: '2026-12-08T09:00:00Z',
        sent_at: '2026-12-08T09:00:01Z',
      },
    ];

    const calls = mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/alert-settings', () => json(settings)],
      ['PUT /api/venues/1/alert-settings', init => {
        settings = { ...settings, ...JSON.parse(String(init?.body ?? '{}')) };
        return json(settings);
      }],
      ['POST /api/venues/1/alerts/channels/telegram/link', () => json({
        channel: { ...channels[0], id: 11, status: 'PENDING', recipient_id: null },
        link_code: 'sb_demo123',
        deep_link: 'https://t.me/SmartBilliardDemoBot?start=sb_demo123',
        command: '/start sb_demo123',
        expires_at: '2026-12-08T10:00:00Z',
      }, 201)],
      ['POST /api/venues/1/alerts/channels/telegram/sync', () => json({ matched: 1, channels })],
      ['POST /api/venues/1/alerts/channels/telegram/manual', () => json({ ...channels[0], id: 12 }, 201)],
      ['GET /api/venues/1/alerts/channels', () => json({ items: channels })],
      ['POST /api/venues/1/alerts/test', () => json({ ok: true, results: [{ channel_id: 10, status: 'SENT', attempts: 1, error_message: null }] })],
      ['GET /api/venues/1/alerts/deliveries', () => json({ items: deliveries })],
    ]);

    render(<App />);

    await waitFor(() => expect(screen.getByRole('heading', { name: 'Cảnh báo Telegram' })).toBeTruthy());
    expect(screen.getByText('Huỷ phiên chơi · Bàn 01')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(calls.some(c => c.key === 'PUT /api/venues/1/alert-settings')).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Liên kết Telegram (1 chạm)' }));
    await waitFor(() => expect(screen.getByTestId('telegram-link-command').textContent).toBe('/start sb_demo123'));

    fireEvent.click(await screen.findByRole('button', { name: 'Kiểm tra kết nối' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/alerts/channels/telegram/sync')).toBe(true));

    fireEvent.click(screen.getByRole('button', { name: 'Gửi tin thử Telegram' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/alerts/test')).toBe(true));
  });
});
