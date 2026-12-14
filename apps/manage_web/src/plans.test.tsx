// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import App from './App';
import { ApiError, api, setCsrfToken } from './api';
import type { AdminAnalytics, AuthUser, VenueSummary } from './api';
import { featuresLost, hasFeature, venuePlanLine } from './plans';

beforeEach(() => {
  HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
  HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
  window.location.hash = '';
  setCsrfToken('');
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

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

const basicVenue = { id: 1, name: 'Quán A', slug: 'quan-a', plan: 'BASIC' as const, plan_expires_at: null, effective_plan: 'BASIC' as const, features: [] };
const owner: AuthUser = { id: 2, role: 'owner', login: 'chu', display_name: 'Chủ A', must_change_password: false, csrf_token: 't', venue: basicVenue };
const admin: AuthUser = { id: 1, role: 'platform_admin', login: 'admin', display_name: 'Quản trị', must_change_password: false, venue: null, csrf_token: 't' };
const shopRoutes: Array<[string, (init?: RequestInit) => Response]> = [
  ['GET /api/auth/me', () => json(owner)],
  ['GET /api/venues/1/tables', () => json({ server_time: 't', tables: [] })],
  ['GET /api/venues/1/revenue/today', () => json({ date: 'd', total_vnd: 0, session_count: 0, by_table: [] })],
];

describe('plan helpers', () => {
  it('treats users without a features list as having everything', () => {
    expect(hasFeature({ ...owner, venue: { id: 1, name: 'A', slug: 'a' } }, 'camera_ai')).toBe(true);
    expect(hasFeature(owner, 'camera_ai')).toBe(false);
    expect(hasFeature({ ...owner, venue: { ...basicVenue, features: ['booking'] } }, 'booking')).toBe(true);
  });

  it('lists what a downgrade takes away and describes the plan line', () => {
    expect(featuresLost('PREMIUM', 'STANDARD')).toEqual(['camera_ai']);
    expect(featuresLost('BASIC', 'PREMIUM')).toEqual([]);
    expect(venuePlanLine({ ...owner, venue: { ...basicVenue, plan: 'STANDARD', plan_expires_at: '2026-12-31', effective_plan: 'STANDARD' } }))
      .toBe('Gói Tiêu chuẩn · đến 31/12/2026');
    expect(venuePlanLine({ ...owner, venue: { ...basicVenue, plan: 'PREMIUM', plan_expires_at: '2026-11-01', effective_plan: 'BASIC' } }))
      .toBe('Gói Cao cấp hết hạn 01/11/2026 · đang dùng Cơ bản');
  });

  it('keeps the server error code on ApiError', async () => {
    mock([['GET /api/venues/1/bookings', () => json({ detail: 'Đặt bàn online thuộc gói Tiêu chuẩn.', code: 'plan_required' }, 403)]]);
    const failure = await api('/venues/1/bookings').catch(e => e as ApiError);
    expect(failure).toBeInstanceOf(ApiError);
    expect((failure as ApiError).code).toBe('plan_required');
  });
});

describe('owner on the basic plan', () => {
  it('hides paid features from the menu and shows an upgrade card on direct links', async () => {
    mock(shopRoutes);
    render(<App />);
    await screen.findAllByText('Chủ A');
    expect(screen.getAllByText('Gói Cơ bản').length).toBeGreaterThan(0);
    for (const label of ['Đặt bàn', 'Thi đấu QR', 'Camera AI', 'Cảnh báo Telegram', 'Tích điểm, quay thưởng']) {
      expect(screen.queryByRole('link', { name: label })).toBeNull();
    }
    expect(screen.getByRole('link', { name: 'Bàn và giá' })).toBeTruthy();
    cleanup();
    window.location.hash = '#/camera-ai';
    mock(shopRoutes);
    render(<App />);
    expect(await screen.findByText('Gói Cao cấp')).toBeTruthy();
    expect(screen.getByText(/Liên hệ SmartBilliard để nâng cấp/)).toBeTruthy();
  });
});

describe('admin plans', () => {
  const venue: VenueSummary = {
    id: 7, name: 'Bi-a Đại Nam', slug: 'bi-a-dai-nam', status: 'ACTIVE', created_at: '2026-11-22T03:00:00Z',
    counts: { owners: 1, staff: 0, customers: 0 }, owner: null,
    plan: 'PREMIUM', plan_expires_at: null, effective_plan: 'PREMIUM', features: ['camera_ai'],
  };

  it('asks before a downgrade and sends the new plan', async () => {
    window.location.hash = '#/venues/7';
    const calls = mock([
      ['GET /api/auth/me', () => json(admin)],
      ['GET /api/admin/venues/7/customers', () => json({ total: 0, items: [] })],
      ['GET /api/admin/venues/7', () => json(venue)],
      ['PATCH /api/admin/venues/7', () => json({ ...venue, plan: 'STANDARD', effective_plan: 'STANDARD' })],
    ]);
    render(<App />);
    fireEvent.click(await screen.findByRole('button', { name: 'Đổi gói' }));
    const dialog = screen.getByRole('dialog', { name: /Gói của/ });
    fireEvent.click(within(dialog).getByRole('radio', { name: /Tiêu chuẩn/ }));
    fireEvent.click(within(dialog).getByRole('button', { name: 'Lưu gói' }));
    const confirm = await screen.findByRole('dialog', { name: /Hạ Bi-a Đại Nam xuống gói Tiêu chuẩn/ });
    expect(within(confirm).getByText(/Camera AI, cảnh báo, highlight/)).toBeTruthy();
    fireEvent.click(within(confirm).getByRole('button', { name: 'Hạ gói' }));
    await waitFor(() => expect(calls.some(c => c.key === 'PATCH /api/admin/venues/7')).toBe(true));
    const patch = calls.find(c => c.key === 'PATCH /api/admin/venues/7')!;
    expect(JSON.parse(String(patch.init?.body))).toEqual({ plan: 'STANDARD', plan_expires_at: null });
  });

  it('shows platform analytics and reloads for another range', async () => {
    const data: AdminAnalytics = {
      days: 30, today: '2026-11-22', venues_by_plan: { BASIC: 2, STANDARD: 1, PREMIUM: 1 }, suspended: 0, mrr: 900000,
      expiring_soon: [{ id: 3, name: 'Quán Hai', plan: 'STANDARD', plan_expires_at: '2026-11-30' }], expired: [], inactive: [],
      series: [{ date: '2026-11-22', new_venues: 1, sessions: 4, new_customers: 2 }],
      venues: [{ id: 3, name: 'Quán Hai', slug: 'quan-hai', status: 'ACTIVE', plan: 'STANDARD', effective_plan: 'STANDARD',
        plan_expires_at: '2026-11-30', last_activity: null, sessions_30d: 0 }],
    };
    const calls = mock([
      ['GET /api/auth/me', () => json(admin)],
      ['GET /api/admin/overview', () => json({ venues: { active: 4, suspended: 0 }, users: { owner: 4, staff: 1, customer: 9 } })],
      ['GET /api/admin/analytics', () => json(data)],
    ]);
    render(<App />);
    expect(await screen.findByText('Doanh thu thuê bao dự kiến')).toBeTruthy();
    expect(screen.getByText(/900\.000/)).toBeTruthy();
    expect(screen.getAllByText(/Quán Hai/).length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole('tab', { name: '7 ngày' }));
    await waitFor(() => expect(calls.some(c => c.key === 'GET /api/admin/analytics?days=7')).toBe(true));
  });
});
