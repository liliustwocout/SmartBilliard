// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, MatchView } from './api';
import { parseRoute } from './pages/AppShell';
import { currentHash } from './router';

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

    await waitFor(() => expect(currentHash()).toBe('#/my/match/m-1'));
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

  it('filters game_type options by table_type and submits matching game_type', async () => {
    const baseMatch: MatchView = {
      id: 'm-type', venue_id: 1, table_id: 5, table_name: 'Bàn Demo', session_id: null,
      game_type: 'pool_8', mode: 'ranked', race_to: 5, status: 'WAITING',
      player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1000, elo_delta: null },
      player2: null, score1: 0, score2: 0, winner_id: null,
      submitted_by: null, submitted_at: null, confirm_deadline_at: null,
      confirm_remaining_seconds: 0, confirmed_by: null, confirm_method: null,
      dispute_reason: null, join_code: 'AB23CD', open_challenge: true,
      created_at: '2026-12-07T08:00:00Z', started_at: null, ended_at: null, expires_at: '2026-12-07T08:15:00Z',
    };

    // 1. Bàn pool: chỉ hiện Pool 8/9/10 bi, không disabled
    window.location.hash = '#/t/qr-pool';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-pool', () => json({
        table: { id: 5, name: 'Bàn Pool 01', table_type: 'pool', allowed_game_types: ['pool_8', 'pool_9', 'pool_10'] },
        active_match: null,
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
    ]);
    render(<App />);
    const poolSelect = (await screen.findByLabelText('Thể thức')) as HTMLSelectElement;
    expect(Array.from(poolSelect.options).map(o => o.text)).toEqual(['Pool 8 bi', 'Pool 9 bi', 'Pool 10 bi']);
    expect(poolSelect.disabled).toBe(false);
    cleanup();

    // 2. Bàn carom: chỉ có Carom, disabled, khi submit gửi game_type = 'carom'
    window.location.hash = '#/t/qr-carom';
    const caromCalls = mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-carom', () => json({
        table: { id: 6, name: 'Bàn Carom 01', table_type: 'carom', allowed_game_types: ['carom'] },
        active_match: null,
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
      ['POST /api/venues/1/matches', () => json({ ...baseMatch, table_id: 6, game_type: 'carom' }, 201)],
      ['GET /api/venues/1/matches/m-type', () => json({ ...baseMatch, table_id: 6, game_type: 'carom' })],
    ]);
    render(<App />);
    const caromSelect = (await screen.findByLabelText('Thể thức')) as HTMLSelectElement;
    expect(Array.from(caromSelect.options).map(o => o.text)).toEqual(['Carom']);
    expect(caromSelect.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Lập phòng chờ QR' }));
    await waitFor(() => expect(caromCalls.some(c => c.key === 'POST /api/venues/1/matches')).toBe(true));
    const caromPost = caromCalls.find(c => c.key === 'POST /api/venues/1/matches');
    expect(JSON.parse(String(caromPost?.init?.body ?? '{}')).game_type).toBe('carom');
    cleanup();

    // 3. Bàn snooker: chỉ có Snooker, disabled, khi submit gửi game_type = 'snooker'
    window.location.hash = '#/t/qr-snooker';
    const snookerCalls = mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-snooker', () => json({
        table: { id: 7, name: 'Bàn Snooker 01', table_type: 'snooker', allowed_game_types: ['snooker'] },
        active_match: null,
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
      ['POST /api/venues/1/matches', () => json({ ...baseMatch, table_id: 7, game_type: 'snooker' }, 201)],
      ['GET /api/venues/1/matches/m-type', () => json({ ...baseMatch, table_id: 7, game_type: 'snooker' })],
    ]);
    render(<App />);
    const snookerSelect = (await screen.findByLabelText('Thể thức')) as HTMLSelectElement;
    expect(Array.from(snookerSelect.options).map(o => o.text)).toEqual(['Snooker']);
    expect(snookerSelect.disabled).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Lập phòng chờ QR' }));
    await waitFor(() => expect(snookerCalls.some(c => c.key === 'POST /api/venues/1/matches')).toBe(true));
    const snookerPost = snookerCalls.find(c => c.key === 'POST /api/venues/1/matches');
    expect(JSON.parse(String(snookerPost?.init?.body ?? '{}')).game_type).toBe('snooker');
    cleanup();

    // 4. Bàn other: đủ cả 5 thể thức
    window.location.hash = '#/t/qr-other';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-other', () => json({
        table: { id: 8, name: 'Bàn Khác', table_type: 'other', allowed_game_types: ['pool_8', 'pool_9', 'pool_10', 'carom', 'snooker'] },
        active_match: null,
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
    ]);
    render(<App />);
    const otherSelect = (await screen.findByLabelText('Thể thức')) as HTMLSelectElement;
    expect(Array.from(otherSelect.options).map(o => o.text)).toEqual(['Pool 8 bi', 'Pool 9 bi', 'Pool 10 bi', 'Carom', 'Snooker']);
    expect(otherSelect.disabled).toBe(false);
  });

  it('supports inline QR quick guest entry and enforces guest/friendly rules', async () => {
    // 1. Khách chưa đăng nhập quét QR khi guest_enabled=true -> bấm chơi nhanh ngay tại thẻ và giữ tại #/t/qr-01
    window.location.hash = '#/t/qr-01';
    const guestUser: AuthUser = {
      id: 99, role: 'customer', login: 'guest-abc123', display_name: 'Vãng Lai',
      must_change_password: false, is_guest: true, is_trial: false, venue, csrf_token: 'tok-g',
    };
    let loggedGuest = false;
    const calls = mock([
      ['GET /api/auth/me', () => (loggedGuest ? json(guestUser) : json({ detail: 'Cần đăng nhập.' }, 401))],
      ['GET /api/public/tables/qr-01', () => json({
        venue_id: 1, venue_name: 'CLB Demo', venue_slug: 'demo',
        table_id: 5, table_name: 'Bàn 01', table_type: 'pool',
        allow_friendly: true, guest_enabled: true,
      })],
      ['POST /api/auth/guest', () => { loggedGuest = true; return json(guestUser, 201); }],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-01', () => json({
        table: { id: 5, name: 'Bàn 01', table_type: 'pool', allowed_game_types: ['pool_8', 'pool_9', 'pool_10'] },
        allow_friendly: true,
        active_match: {
          id: 'm-rank', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
          game_type: 'pool_8', mode: 'ranked', race_to: 5, status: 'WAITING',
          player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1000, elo_delta: null },
          player2: null, score1: 0, score2: 0, winner_id: null,
          submitted_by: null, submitted_at: null, confirm_deadline_at: null,
          confirm_remaining_seconds: 0, confirmed_by: null, confirm_method: null,
          dispute_reason: null, join_code: 'AB23CD', open_challenge: true,
          created_at: '2026-12-07T08:00:00Z', started_at: null, ended_at: null, expires_at: null,
        },
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
    ]);

    render(<App />);
    const quickBtn = await screen.findByRole('button', { name: /Chơi nhanh không cần SĐT/ });
    fireEvent.click(quickBtn);
    fireEvent.change(screen.getByLabelText(/Biệt danh/), { target: { value: 'Vãng Lai' } });
    fireEvent.click(screen.getByRole('button', { name: 'Vào bàn chơi Giao hữu' }));

    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/auth/guest')).toBe(true));
    const guestPost = calls.find(c => c.key === 'POST /api/auth/guest');
    expect(JSON.parse(String(guestPost?.init?.body ?? '{}'))).toEqual({ nickname: 'Vãng Lai', venue_slug: 'demo' });

    // Guest nhìn thấy thông báo không vào được trận Tính hạng đang chờ
    expect(await screen.findByText(/Tài khoản chơi nhanh chỉ tham gia được trận Giao hữu/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /Vào trận với/ })).toBeNull();
    cleanup();

    // 2. Khi quán tắt Giao hữu (allow_friendly=false), khách thường chỉ chọn được Tính hạng Elo
    window.location.hash = '#/t/qr-strict';
    mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/tables/by-code/qr-strict', () => json({
        table: { id: 5, name: 'Bàn 01', table_type: 'pool', allowed_game_types: ['pool_8', 'pool_9', 'pool_10'] },
        allow_friendly: false,
        active_match: null,
      })],
      ['GET /api/venues/1/matches/open', () => json({ items: [] })],
    ]);
    render(<App />);
    const modeSelect = (await screen.findByLabelText('Chế độ')) as HTMLSelectElement;
    expect(modeSelect.disabled).toBe(true);
    expect(Array.from(modeSelect.options).map(o => o.value)).toEqual(['ranked']);
  });

  it('supports leaderboard disciplines, search, pagination, history delta, and cap notice', async () => {
    window.location.hash = '#/my/rank';
    const lbCalls = mock([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/leaderboard?discipline=pool', () => json({
        discipline: 'pool', total: 2, offset: 0, limit: 30, has_more: true,
        items: [{
          rank: 1, customer_id: 10, name: 'Cơ thủ An', elo: 1055,
          tier: { code: 'intermediate', name: 'Khá', min_elo: 1050, next_elo: 1150, next_name: 'Bán chuyên' },
          matches_played: 3, wins: 3, losses: 0, win_rate: 100, win_streak: 3, best_streak: 3,
        }],
        me: {
          rank: 1, elo: 1055,
          tier: { code: 'intermediate', name: 'Khá', min_elo: 1050, next_elo: 1150, next_name: 'Bán chuyên' },
          matches_played: 3, wins: 3, losses: 0, win_rate: 100, win_streak: 3, best_streak: 3,
        },
      })],
      ['GET /api/venues/1/leaderboard?discipline=all&limit=30&offset=1', () => json({
        discipline: 'all', total: 2, offset: 1, limit: 30, has_more: false,
        items: [{
          rank: 2, customer_id: 11, name: 'Cơ thủ Bình', elo: 984,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 0, losses: 1, win_rate: 0, win_streak: 0, best_streak: 0,
        }],
        me: {
          rank: 1, elo: 1016,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 1, losses: 0, win_rate: 100, win_streak: 1, best_streak: 1,
        },
      })],
      ['GET /api/venues/1/leaderboard', () => json({
        discipline: 'all', total: 2, offset: 0, limit: 30, has_more: true,
        items: [{
          rank: 1, customer_id: 10, name: 'Cơ thủ An', elo: 1016,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 1, losses: 0, win_rate: 100, win_streak: 1, best_streak: 1,
        }],
        me: {
          rank: 1, elo: 1016,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 1, losses: 0, win_rate: 100, win_streak: 1, best_streak: 1,
        },
      })],
      ['GET /api/venues/1/my/matches', () => json({
        active_match: null,
        rating: {
          rank: 1, elo: 1016,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 1, losses: 0, win_rate: 100, win_streak: 1, best_streak: 1,
        },
        items: [{
          id: 'm-done', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
          game_type: 'pool_8', discipline: 'pool', mode: 'ranked', race_to: 5, status: 'COMPLETED',
          rating_status: 'applied',
          player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1016, elo_delta: 16 },
          player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 984, elo_delta: -16 },
          score1: 5, score2: 2, winner_id: 10,
          submitted_by: 10, submitted_at: '2026-12-07T08:05:00Z', confirm_deadline_at: null,
          confirm_remaining_seconds: 0, confirmed_by: 11, confirm_method: 'opponent',
          dispute_reason: null, join_code: 'AB23CD', open_challenge: true,
          created_at: '2026-12-07T08:00:00Z', started_at: '2026-12-07T08:01:00Z', ended_at: '2026-12-07T08:06:00Z', expires_at: null,
        }],
      })],
      ['GET /api/venues/1/matches/m-cap', () => json({
        id: 'm-cap', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
        game_type: 'pool_8', discipline: 'pool', mode: 'ranked', race_to: 5, status: 'COMPLETED',
        rating_status: 'daily_pair_cap',
        player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1016, elo_delta: null },
        player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 984, elo_delta: null },
        score1: 5, score2: 4, winner_id: 10,
        submitted_by: 10, submitted_at: '2026-12-07T09:05:00Z', confirm_deadline_at: null,
        confirm_remaining_seconds: 0, confirmed_by: 11, confirm_method: 'opponent',
        dispute_reason: null, join_code: 'CD34EF', open_challenge: false,
        created_at: '2026-12-07T09:00:00Z', started_at: '2026-12-07T09:01:00Z', ended_at: '2026-12-07T09:06:00Z', expires_at: null,
      })],
    ]);

    render(<App />);
    expect(await screen.findByText(/Cơ thủ An \(Bạn\)/)).toBeTruthy();
    fireEvent.click(await screen.findByRole('button', { name: 'Xem thêm' }));
    expect(await screen.findByText('Cơ thủ Bình')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Pool' }));
    expect((await screen.findAllByText('1055')).length).toBeGreaterThanOrEqual(1);
    expect(lbCalls.some(c => c.key.includes('discipline=pool'))).toBe(true);

    // Lịch sử thi đấu hiện +16 Elo ngay ngoài danh sách
    window.location.hash = '#/my/matches';
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(await screen.findByText('+16 Elo')).toBeTruthy();

    // Trận vượt giới hạn 3 trận/ngày hiện giải thích rõ
    window.location.hash = '#/my/match/m-cap';
    fireEvent(window, new HashChangeEvent('hashchange'));
    expect(await screen.findByText(/đã đủ giới hạn 3 trận tính hạng\/ngày/)).toBeTruthy();
  });

  it('lets owner view shop leaderboard, toggle QR settings, and correct a completed match', async () => {
    const ownerUser: AuthUser = {
      id: 2, role: 'owner', login: 'owner_demo', display_name: 'Chủ CLB',
      must_change_password: false, is_guest: false, venue, csrf_token: 'tok-owner',
    };
    window.location.hash = '#/matches';
    let matchRow: MatchView = {
      id: 'm-10', venue_id: 1, table_id: 5, table_name: 'Bàn 01', session_id: null,
      game_type: 'pool_8', discipline: 'pool', mode: 'ranked', race_to: 5, status: 'COMPLETED',
      rating_status: 'applied',
      player1: { id: 10, name: 'Cơ thủ An', is_guest: false, elo: 1016, elo_delta: 16 },
      player2: { id: 11, name: 'Cơ thủ Bình', is_guest: false, elo: 984, elo_delta: -16 },
      score1: 5, score2: 2, winner_id: 10,
      submitted_by: 10, submitted_at: '2026-12-07T08:05:00Z', confirm_deadline_at: null,
      confirm_remaining_seconds: 0, confirmed_by: 11, confirm_method: 'opponent',
      dispute_reason: null, join_code: 'AB23CD', open_challenge: true,
      created_at: '2026-12-07T08:00:00Z', started_at: '2026-12-07T08:01:00Z', ended_at: '2026-12-07T08:06:00Z', expires_at: null,
    };
    let settings = {
      allow_friendly: true, allow_guest_qr: false,
      platform_guest_venue: false, effective_guest_qr: false, updated_at: null,
    };

    const calls = mock([
      ['GET /api/auth/me', () => json(ownerUser)],
      ['GET /api/hints', () => json({ server_time: '2026-12-07T08:00:00Z', hints: [] })],
      ['GET /api/venues/1/matches', () => json({ items: [matchRow] })],
      ['GET /api/venues/1/leaderboard', () => json({
        discipline: 'all', total: 1, offset: 0, limit: 30, has_more: false,
        items: [{
          rank: 1, customer_id: 10, name: 'Cơ thủ An', elo: 1016,
          tier: { code: 'amateur', name: 'Phong trào', min_elo: 950, next_elo: 1050, next_name: 'Khá' },
          matches_played: 1, wins: 1, losses: 0, win_rate: 100, win_streak: 1, best_streak: 1,
        }],
        me: null,
      })],
      ['GET /api/venues/1/match-settings', () => json(settings)],
      ['PUT /api/venues/1/match-settings', (init) => {
        const b = JSON.parse(String(init?.body ?? '{}'));
        settings = { ...settings, ...b, effective_guest_qr: b.allow_friendly && b.allow_guest_qr };
        return json(settings);
      }],
      ['POST /api/venues/1/matches/m-10/correct', (init) => {
        const b = JSON.parse(String(init?.body ?? '{}'));
        matchRow = { ...matchRow, score1: b.score1, score2: b.score2, winner_id: 11 };
        return json(matchRow);
      }],
    ]);

    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Điều chỉnh' }));
    fireEvent.change(screen.getByLabelText('Điểm Cơ thủ An'), { target: { value: '2' } });
    fireEvent.change(screen.getByLabelText('Điểm Cơ thủ Bình'), { target: { value: '5' } });
    fireEvent.change(screen.getByLabelText('Lý do điều chỉnh'), { target: { value: 'Khách báo lại tỷ số' } });
    fireEvent.click(screen.getByRole('button', { name: 'Lưu tỷ số & tính lại Elo' }));
    await waitFor(() => expect(calls.some(c => c.key === 'POST /api/venues/1/matches/m-10/correct')).toBe(true));

    fireEvent.click(screen.getByRole('tab', { name: 'Bảng xếp hạng' }));
    expect(await screen.findByText('Cơ thủ An')).toBeTruthy();

    fireEvent.click(screen.getByRole('tab', { name: 'Cài đặt QR' }));
    const guestSwitch = await screen.findByLabelText(/Cho phép khách chơi nhanh qua QR/);
    fireEvent.click(guestSwitch);
    fireEvent.click(screen.getByRole('button', { name: 'Lưu cài đặt' }));
    await waitFor(() => expect(calls.some(c => c.key === 'PUT /api/venues/1/match-settings')).toBe(true));
    const putCall = calls.find(c => c.key === 'PUT /api/venues/1/match-settings');
    expect(JSON.parse(String(putCall?.init?.body ?? '{}'))).toEqual({ allow_friendly: true, allow_guest_qr: true });
  });
});
