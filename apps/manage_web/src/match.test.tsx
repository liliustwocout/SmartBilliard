// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, MatchView } from './api';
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

const venue = { id: 1, name: 'CLB Demo', slug: 'demo' };
const customer: AuthUser = {
  id: 10, role: 'customer', login: '0901111111', display_name: 'Cơ thủ An',
  must_change_password: false, is_guest: false, venue, csrf_token: 'tok-p1',
};
const opponent: AuthUser = {
  id: 11, role: 'customer', login: '0902222222', display_name: 'Cơ thủ Bình',
  must_change_password: false, is_guest: false, venue, csrf_token: 'tok-p2',
};

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

type RouteHandler = (init?: RequestInit) => Response | Promise<Response>;
function mock(routes: Array<[string, RouteHandler]>) {
  const calls: Array<{ key: string; init?: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push({ key, init });
    const hit = routes.find(([prefix]) => key.startsWith(prefix));
    return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('QR Matching routes and pages', () => {
  it('parses table QR, match live, leaderboard, and shop matches routes', () => {
    expect(parseRoute('#/t/abc123')).toEqual({ name: 'table-qr', code: 'abc123' });
    expect(parseRoute('#/my/match/m-1')).toEqual({ name: 'my-match', id: 'm-1' });
    expect(parseRoute('#/my/rank')).toEqual({ name: 'my-rank' });
    expect(parseRoute('#/my/matches')).toEqual({ name: 'my-matches' });
    expect(parseRoute('#/matches')).toEqual({ name: 'matches' });
  });

  it('creates a match from table QR and submits direct final score without +1', async () => {
    window.location.hash = '#/t/qr01';
    const createdMatch: MatchView = {
      id: 'm-1', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
      game_type: 'pool_8', mode: 'ranked', race_to: 5, status: 'WAITING',
      player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1000, elo_delta: null },
      player2: null, score1: 0, score2: 0, winner_id: null,
      submitted_by: null, submitted_at: null, confirm_deadline_at: null,
      confirm_remaining_seconds: 0, confirmed_by: null, confirm_method: null,
      dispute_reason: null, join_code: 'AB23CD', open_challenge: true,
      created_at: '2026-12-07T08:00:00Z', started_at: null, ended_at: null, expires_at: '2026-12-07T08:15:00Z',
    };
    const inProgress: MatchView = {
      ...createdMatch,
      status: 'IN_PROGRESS',
      player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 1000, elo_delta: null },
    };
    let current = inProgress;

    const calls = mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr01', () => json({ table: { id: 5, name: 'Bàn 01', table_type: 'pool' }, active_match: null })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
      ['POST /api/venues/1/matches/m-1/submit', (init) => {
        const body = JSON.parse(String(init?.body ?? '{}'));
        current = {
          ...inProgress,
          status: 'PENDING_CONFIRM',
          score1: body.score1,
          score2: body.score2,
          submitted_by: customer.id,
          confirm_remaining_seconds: 300,
        };
        return json(current);
      }],
      ['POST /api/venues/1/matches', () => json(createdMatch, 201)],
      ['GET /api/venues/1/matches/m-1', () => json(current)],
    ]);

    render(<App />);
    expect(await screen.findByText('Lập trận mới tại Bàn 01')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Lập phòng chờ QR' }));

    await waitFor(() => expect(window.location.hash).toBe('#/my/match/m-1'));
    expect(await screen.findByText('Kết thúc & nhập tỷ số cuối cùng')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Điểm Cơ thủ An'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Điểm Cơ thủ Bình'), { target: { value: '2' } });
    fireEvent.click(screen.getByRole('button', { name: 'Gửi kết quả cuối cùng' }));

    expect(await screen.findByText(/Chờ xác nhận kết quả: 5 – 2/)).toBeTruthy();
    expect(await screen.findByText(/hệ thống tự chốt sau/i)).toBeTruthy();
    expect(calls.some(c => c.key === 'POST /api/venues/1/matches/m-1/submit')).toBe(true);
  });

  it('lets opponent confirm pending result and shows leaderboard', async () => {
    window.location.hash = '#/my/match/m-2';
    let match: MatchView = {
      id: 'm-2', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
      game_type: 'pool_8', mode: 'ranked', race_to: 5, status: 'PENDING_CONFIRM',
      player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1000, elo_delta: null },
      player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 1000, elo_delta: null },
      score1: 5, score2: 3, winner_id: 10,
      submitted_by: 10, submitted_at: '2026-12-07T08:05:00Z', confirm_deadline_at: '2026-12-07T08:10:00Z',
      confirm_remaining_seconds: 280, confirmed_by: null, confirm_method: null,
      dispute_reason: null, join_code: 'XY12AB', open_challenge: false,
      created_at: '2026-12-07T08:00:00Z', started_at: '2026-12-07T08:01:00Z', ended_at: null, expires_at: null,
    };

    mock([
      ['GET /api/auth/me', () => json(opponent)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:05:20Z', hints: [] })],
      ['GET /api/venues/1/matches/m-2', () => json(match)],
      ['POST /api/venues/1/matches/m-2/confirm', () => {
        match = {
          ...match,
          status: 'COMPLETED',
          confirmed_by: opponent.id,
          confirm_method: 'opponent',
          player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1016, elo_delta: 16 },
          player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 984, elo_delta: -16 },
        };
        return json(match);
      }],
    ]);

    render(<App />);
    const confirmBtn = await screen.findByRole('button', { name: 'Xác nhận kết quả đúng' });
    fireEvent.click(confirmBtn);
    expect(await screen.findByText('Người thắng: Cơ thủ An')).toBeTruthy();
  });
});
