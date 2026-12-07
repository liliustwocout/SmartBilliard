// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, MatchView, VenueHighlightClipItem } from './api';
import { parseRoute } from './pages/AppShell';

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

const venue = { id: 1, name: 'CLB Demo', slug: 'demo' };
const owner: AuthUser = {
  id: 2, role: 'owner', login: 'owner', display_name: 'Chủ Quán',
  must_change_password: false, venue, csrf_token: 'tok-owner',
};
const player: AuthUser = {
  id: 10, role: 'customer', login: '0901111111', display_name: 'Cơ thủ An',
  must_change_password: false, is_guest: false, venue, csrf_token: 'tok-p1',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mock(routes: Array<[string, (init?: RequestInit) => Response]>) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('Cloud Highlight UI & Edge settings', () => {
  it('parses highlight routes cleanly', () => {
    expect(parseRoute('#/highlights')).toEqual({ name: 'highlights' });
    expect(parseRoute('#/my/highlights')).toEqual({ name: 'my-highlights' });
    expect(parseRoute('#/h/tok123')).toEqual({ name: 'public-highlight', token: 'tok123' });
  });

  it('owner creates edge agent, sees key once, and toggles highlight with confirmation', async () => {
    window.location.hash = '#/highlights';
    let agents = [] as Array<{ id: number; name: string; status: string; highlight_enabled: boolean; last_seen_at: string | null; created_at: string }>;
    const calls = mock([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/edge-agents', () => json({ items: agents })],
      ['POST /api/venues/1/edge-agents', () => {
        const created = {
          id: 7, name: 'MiniPC Quầy', status: 'ACTIVE', highlight_enabled: false,
          last_seen_at: null, created_at: '2026-12-07T08:00:00Z',
        };
        agents = [created];
        return json({ agent: created, edge_key: 'sb_edge_once_123456' }, 201);
      }],
      ['PATCH /api/venues/1/edge-agents/7', () => {
        agents = [{ ...agents[0], highlight_enabled: true }];
        return json(agents[0]);
      }],
      ['GET /api/venues/1/highlights', () => json({ items: [] })],
    ]);

    render(<App />);
    fireEvent.change(await screen.findByLabelText('Tên máy tại quán'), { target: { value: 'MiniPC Quầy' } });
    fireEvent.click(screen.getByRole('button', { name: 'Tạo khoá Edge' }));

    expect((await screen.findByTestId('edge-key')).textContent).toBe('sb_edge_once_123456');
    fireEvent.click(await screen.findByRole('button', { name: 'Đã lưu, đóng lại' }));

    const sw = await screen.findByRole('switch', { name: /Cho phép lưu đệm/i });
    fireEvent.click(sw);
    fireEvent.click(await screen.findByRole('button', { name: 'Xác nhận bật' }));

    await waitFor(() => expect(calls.some(c => c.key === 'PATCH /api/venues/1/edge-agents/7')).toBe(true));
  });

  it('player requests highlight inside active match and sees clip card', async () => {
    window.location.hash = '#/my/match/m-hl';
    const match: MatchView = {
      id: 'm-hl', venue_id: 1, table_id: 3, table_name: 'Bàn 03', session_id: null,
      game_type: 'pool_8', mode: 'ranked', race_to: 5, status: 'IN_PROGRESS',
      player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1000, elo_delta: null },
      player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 1000, elo_delta: null },
      score1: 2, score2: 1, winner_id: null, submitted_by: null, submitted_at: null,
      confirm_deadline_at: null, confirm_remaining_seconds: 0, confirmed_by: null,
      confirm_method: null, dispute_reason: null, join_code: 'HL1234', open_challenge: false,
      created_at: '2026-12-07T08:00:00Z', started_at: '2026-12-07T08:01:00Z', ended_at: null, expires_at: null,
    };
    let clips: VenueHighlightClipItem[] = [];

    mock([
      ['GET /api/auth/me', () => json(player)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:02:00Z', hints: [] })],
      ['GET /api/venues/1/matches/m-hl/highlights', () => json({ items: clips })],
      ['GET /api/venues/1/matches/m-hl', () => json(match)],
      ['GET /api/venues/1/highlights/availability', () => json({ enabled: true })],
      ['POST /api/venues/1/highlights/request', () => {
        const item: VenueHighlightClipItem = {
          id: 'clip-1', venue_id: 1, table_id: 3, table_name: 'Bàn 03', match_id: 'm-hl',
          session_id: null, status: 'READY', pre_seconds: 20, post_seconds: 3,
          duration_seconds: 20.5, size_bytes: 2048000, share_token: null, error_message: null,
          requested_at: '2026-12-07T08:02:00Z', completed_at: '2026-12-07T08:02:10Z',
          expires_at: '2026-12-14T08:02:00Z', video_url: '/api/venues/1/highlights/clip-1/video',
        };
        clips = [item];
        return json(item, 202);
      }],
    ]);

    render(<App />);
    const btn = await screen.findByRole('button', { name: 'Lưu Highlight (20s vừa qua)' });
    fireEvent.click(btn);
    expect(await screen.findByText('Clip 20.5s')).toBeTruthy();
  });
});
