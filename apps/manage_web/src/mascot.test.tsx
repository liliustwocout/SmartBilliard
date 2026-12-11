// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import App from './App';
import { setCsrfToken } from './api';
import type { AuthUser, GameState, Hint, HintsResponse } from './api';
import { AuthProvider } from './auth';
import { clampToViewport, placeBubble, setMuted } from './mascotPrefs';
import { HINTS_POLL_MS } from './useHints';
import { ConfirmDialog } from './ui/components';
import { MascotDock } from './ui/MascotDock';
import { MascotHints } from './ui/MascotHints';

function setViewport(width: number, height: number) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: width });
  Object.defineProperty(window, 'innerHeight', { configurable: true, writable: true, value: height });
}

beforeEach(() => {
  window.localStorage.clear();
  setCsrfToken('');
  setViewport(1024, 768);
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const customer: AuthUser = {
  id: 9,
  role: 'customer',
  login: '0901111111',
  display_name: 'Anh Nam',
  must_change_password: false,
  venue: { id: 1, name: 'Quán A', slug: 'quan-a' },
  csrf_token: 'tok',
};

const threeHints: Hint[] = [
  {
    id: 'h1',
    kind: 'spin',
    severity: 'remind',
    mood: 'wave',
    message: 'Bạn đang có 1 lượt quay miễn phí hôm nay.',
    action: { label: 'Quay ngay', href: '#/my/spin' },
  },
  {
    id: 'h2',
    kind: 'checkin',
    severity: 'info',
    mood: 'happy',
    message: 'Check-in tại quán để giữ chuỗi ngày chơi.',
    action: { label: 'Check-in', href: '#/' },
  },
  {
    id: 'h3',
    kind: 'voucher',
    severity: 'warn',
    mood: 'warn',
    message: 'Voucher giảm 10.000đ sắp hết hạn hôm nay.',
    action: null,
  },
];

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

function mockHints(handler: () => Response) {
  const calls: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const key = `${init?.method ?? 'GET'} ${url}`;
    calls.push(key);
    if (key === 'GET /api/auth/me') return json(customer);
    if (key === 'GET /api/hints') return handler();
    return json({ detail: 'not mocked' }, 404);
  }));
  return calls;
}

describe('clampToViewport', () => {
  it('clamps positions outside the viewport within margin', () => {
    const size = { w: 96, h: 96 };
    const viewport = { w: 1024, h: 768 };
    expect(clampToViewport({ x: -50, y: -20 }, size, viewport, 8)).toEqual({ x: 8, y: 8 });
    expect(clampToViewport({ x: 2000, y: 1500 }, size, viewport, 8)).toEqual({ x: 920, y: 664 });
    expect(clampToViewport({ x: 300, y: 400 }, size, viewport, 8)).toEqual({ x: 300, y: 400 });
  });
});

describe('placeBubble', () => {
  it('places bubble above the cat on a 375px screen when bottom-right does not fit beside', () => {
    const res = placeBubble(
      { x: 287, y: 590, w: 72, h: 72 },
      { w: 320, h: 140 },
      { w: 375, h: 812 },
    );
    expect(res.side).toBe('above');
    expect(res.left).toBeGreaterThanOrEqual(8);
    expect(res.left + 320).toBeLessThanOrEqual(367);
    expect(res.top).toBeGreaterThanOrEqual(8);
    expect(res.top + 140).toBeLessThanOrEqual(812 - 8);
  });

  it('places bubble to the left of the cat on desktop when there is horizontal room', () => {
    const res = placeBubble(
      { x: 1100, y: 600, w: 96, h: 96 },
      { w: 320, h: 140 },
      { w: 1280, h: 760 },
    );
    expect(res.side).toBe('left');
    expect(res.left).toBeGreaterThanOrEqual(8);
    expect(res.left + 320).toBeLessThanOrEqual(1100 - 8 + 1);
    expect(res.top).toBeGreaterThanOrEqual(8);
    expect(res.top + 140).toBeLessThanOrEqual(760 - 8);
  });

  it('keeps bubble fully inside viewport when cat is at top-left', () => {
    const desktop = placeBubble(
      { x: 10, y: 10, w: 96, h: 96 },
      { w: 320, h: 140 },
      { w: 1280, h: 760 },
    );
    expect(desktop.side).toBe('right');
    expect(desktop.left).toBeGreaterThanOrEqual(8);
    expect(desktop.left + 320).toBeLessThanOrEqual(1280 - 8);
    expect(desktop.top).toBeGreaterThanOrEqual(8);
    expect(desktop.top + 140).toBeLessThanOrEqual(760 - 8);

    const mobile = placeBubble(
      { x: 10, y: 10, w: 72, h: 72 },
      { w: 320, h: 140 },
      { w: 375, h: 812 },
    );
    expect(mobile.side).toBe('below');
    expect(mobile.left).toBeGreaterThanOrEqual(8);
    expect(mobile.left + 320).toBeLessThanOrEqual(375 - 8);
    expect(mobile.top).toBeGreaterThanOrEqual(8);
    expect(mobile.top + 140).toBeLessThanOrEqual(812 - 8);
  });
});

describe('MascotDock', () => {
  it('dock auto-opens the bubble with the first hint and pages through the rest', async () => {
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);

    const dialog = await screen.findByRole('dialog', { name: 'Billy nói' });
    expect(dialog.textContent).toContain(threeHints[0].message);
    expect(screen.getByRole('link', { name: 'Quay ngay' }).getAttribute('href')).toBe('#/my/spin');

    const next = screen.getByRole('button', { name: 'Lời nhắc tiếp theo' });
    expect(next.textContent).toBe('1/3 ›');

    fireEvent.click(next);
    expect(screen.getByText(threeHints[1].message)).toBeTruthy();
    expect(next.textContent).toBe('2/3 ›');

    fireEvent.click(next);
    expect(screen.getByText(threeHints[2].message)).toBeTruthy();
    expect(next.textContent).toBe('3/3 ›');

    fireEvent.click(next);
    expect(screen.getByText(threeHints[0].message)).toBeTruthy();
    expect(next.textContent).toBe('1/3 ›');
  });

  it('closing the bubble keeps the cat and a later visit does not auto-open for seen hints', async () => {
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    const { unmount } = render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Đóng bong bóng' }));
    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Billy' })).toBeTruthy();

    unmount();
    const calls = mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);
    await waitFor(() => expect(calls).toContain('GET /api/hints'));
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Billy' }));
    expect(screen.getByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
    expect(screen.getByText(threeHints[0].message)).toBeTruthy();
  });

  it('dragging moves the cat and saves the position without toggling', async () => {
    setViewport(1024, 768);
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    const { container } = render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
    const dock = container.querySelector('.tronvo-dock') as HTMLElement;
    const cat = screen.getByRole('button', { name: 'Billy' });
    const startLeft = dock.style.left;
    const startTop = dock.style.top;

    fireEvent.pointerDown(cat, { clientX: 500, clientY: 500, pointerId: 1 });
    fireEvent.pointerMove(cat, { clientX: 400, clientY: 420, pointerId: 1 });
    fireEvent.pointerUp(cat, { clientX: 400, clientY: 420, pointerId: 1 });

    expect(dock.style.left).not.toBe(startLeft);
    expect(dock.style.top).not.toBe(startTop);
    const saved = window.localStorage.getItem(`tronvo:pos:${customer.id}`);
    expect(saved).toBeTruthy();
    expect(JSON.parse(saved!)).toEqual({
      x: parseInt(dock.style.left, 10),
      y: parseInt(dock.style.top, 10),
    });
    expect(screen.getByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
  });

  it('arrow keys move the cat', async () => {
    setViewport(1024, 768);
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: [] } satisfies HintsResponse));
    const { container } = render(<AuthProvider><MascotDock /></AuthProvider>);

    const cat = await screen.findByRole('button', { name: 'Billy' });
    const dock = container.querySelector('.tronvo-dock') as HTMLElement;
    const before = parseInt(dock.style.left, 10);

    cat.focus();
    fireEvent.keyDown(cat, { key: 'ArrowLeft' });
    expect(parseInt(dock.style.left, 10)).toBe(before - 16);
  });

  it('hide button mutes Billy and the dock disappears', async () => {
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Ẩn Billy' }));
    expect(screen.queryByRole('button', { name: 'Billy' })).toBeNull();
    expect(window.localStorage.getItem(`tronvo:muted:${customer.id}`)).toBe('1');
  });

  it('snooze hides only that hint and survives remount', async () => {
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    const { unmount } = render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByText(threeHints[0].message)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Để sau' }));
    expect(screen.queryByText(threeHints[0].message)).toBeNull();
    expect(screen.getByText(threeHints[1].message)).toBeTruthy();

    unmount();
    const calls = mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);
    await waitFor(() => expect(calls).toContain('GET /api/hints'));
    fireEvent.click(screen.getByRole('button', { name: 'Billy' }));
    expect(await screen.findByText(threeHints[1].message)).toBeTruthy();
    expect(screen.queryByText(threeHints[0].message)).toBeNull();
  });

  it('snooze resets on the next venue day', async () => {
    mockHints(() => json({ server_time: '2026-11-30T16:00:00Z', hints: threeHints } satisfies HintsResponse));
    const { unmount } = render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByText(threeHints[0].message)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Để sau' }));
    expect(screen.queryByText(threeHints[0].message)).toBeNull();

    unmount();
    const calls = mockHints(() => json({ server_time: '2026-11-30T17:30:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);
    await waitFor(() => expect(calls).toContain('GET /api/hints'));
    fireEvent.click(screen.getByRole('button', { name: 'Billy' }));
    expect(await screen.findByText(threeHints[0].message)).toBeTruthy();
  });

  it('polls every minute only while visible', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const originalHidden = Object.getOwnPropertyDescriptor(document, 'hidden');
    try {
      const calls = mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
      const hintCount = () => calls.filter(c => c === 'GET /api/hints').length;

      const { unmount } = render(<AuthProvider><MascotDock /></AuthProvider>);
      expect(await screen.findByText(threeHints[0].message)).toBeTruthy();
      expect(hintCount()).toBe(1);

      await act(async () => {
        await vi.advanceTimersByTimeAsync(HINTS_POLL_MS);
      });
      expect(hintCount()).toBe(2);

      Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(HINTS_POLL_MS);
      });
      expect(hintCount()).toBe(2);

      unmount();
    } finally {
      if (originalHidden) {
        Object.defineProperty(document, 'hidden', originalHidden);
      } else {
        delete (document as unknown as { hidden?: boolean }).hidden;
      }
      vi.useRealTimers();
    }
  });

  it('ignores a malformed hints payload', async () => {
    const calls = mockHints(() => json({ total_vnd: 1000 }));
    render(<AuthProvider><MascotDock /></AuthProvider>);
    await waitFor(() => {
      expect(calls).toContain('GET /api/auth/me');
      expect(calls).toContain('GET /api/hints');
    });
    await act(async () => { await new Promise(resolve => setTimeout(resolve, 0)); });
    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();
    expect(screen.getByRole('button', { name: 'Billy' })).toBeTruthy();
  });

  it('on phones only warn hints auto-open the bubble', async () => {
    setViewport(375, 812);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));

    const remindHint = threeHints[0];
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: [remindHint] } satisfies HintsResponse));
    const { unmount } = render(<AuthProvider><MascotDock /></AuthProvider>);

    await waitFor(() => {
      const cat = screen.getByRole('button', { name: 'Billy' });
      expect(cat.querySelector('.tronvo-badge')?.textContent).toBe('1');
    });
    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();
    expect(window.localStorage.getItem(`tronvo:seen:${customer.id}`)).toBeNull();

    unmount();
    window.localStorage.clear();

    const warnHint = threeHints[2];
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: [warnHint] } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);

    const dialog = await screen.findByRole('dialog', { name: 'Billy nói' });
    expect(dialog.textContent).toContain(warnHint.message);
  });

  it('swiping the bubble down closes it', async () => {
    setViewport(375, 812);
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query === '(max-width: 767px)',
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    const warnHint = threeHints[2];
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: [warnHint] } satisfies HintsResponse));
    const { container } = render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByRole('dialog', { name: 'Billy nói' })).toBeTruthy();
    const handle = container.querySelector('.tronvo-handle') as HTMLElement;
    expect(handle).toBeTruthy();

    fireEvent.pointerDown(handle, { clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(handle, { clientY: 180, pointerId: 1 });
    fireEvent.pointerUp(handle, { clientY: 180, pointerId: 1 });

    expect(screen.queryByRole('dialog', { name: 'Billy nói' })).toBeNull();
  });

  it('bubble controls have 44px tap targets', async () => {
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: threeHints } satisfies HintsResponse));
    render(<AuthProvider><MascotDock /></AuthProvider>);

    expect(await screen.findByRole('dialog', { name: 'Billy nói' })).toBeTruthy();

    const controls = [
      screen.getByRole('button', { name: 'Lời nhắc tiếp theo' }),
      screen.getByRole('button', { name: 'Đóng bong bóng' }),
      screen.getByRole('link', { name: 'Quay ngay' }),
      screen.getByRole('button', { name: 'Để sau' }),
      screen.getByRole('button', { name: 'Ẩn Billy' }),
    ];
    for (const control of controls) {
      expect(control.classList.contains('tronvo-tap')).toBe(true);
    }
  });
});

describe('MascotHints', () => {
  it('muted shows only warn hints without the image', async () => {
    setMuted(9, true);
    const warnHint: Hint = {
      id: 'w1',
      kind: 'booking_expire',
      severity: 'warn',
      mood: 'warn',
      message: 'Đặt bàn của bạn sắp hết thời gian giữ chỗ.',
      action: { label: 'Xem đặt bàn', href: '#/my/book' },
    };
    const remindHint: Hint = {
      id: 'r1',
      kind: 'spin',
      severity: 'remind',
      mood: 'remind',
      message: 'Bạn có 1 lượt quay chưa dùng.',
      action: null,
    };
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints: [warnHint, remindHint] } satisfies HintsResponse));
    render(<AuthProvider><MascotHints /></AuthProvider>);

    expect(await screen.findByText(warnHint.message)).toBeTruthy();
    expect(screen.queryByText(remindHint.message)).toBeNull();
    expect(document.querySelector('img')).toBeNull();
    expect(document.querySelector('.tronvo-alert')).toBeTruthy();
  });
});

describe('MascotHints collapsed', () => {
  it('groups several warnings into one row that opens to the full list', async () => {
    setMuted(9, true);
    const warn = (id: string, message: string): Hint => ({ id, kind: 'booking_noshow_ready', severity: 'warn', mood: 'warn', message, action: { label: 'Xử lý', href: '#/bookings' } });
    const hints = [warn('a', 'Bàn 01: khách A đã quá giờ hẹn.'), warn('b', 'Bàn 04: khách B đã quá giờ hẹn.'), warn('c', 'Bàn 01: khách C đã quá giờ hẹn.')];
    mockHints(() => json({ server_time: '2026-11-30T12:00:00Z', hints } satisfies HintsResponse));
    render(<AuthProvider><MascotHints /></AuthProvider>);

    const group = (await screen.findByText(/^3 việc cần xử lý/)).closest('details')!;
    expect(group.open).toBe(false);
    expect(document.querySelectorAll('.tronvo-alert')).toHaveLength(0);
    expect(group.querySelectorAll('li')).toHaveLength(3);
    expect(group.querySelectorAll('a[href="#/bookings"]')).toHaveLength(3);
  });
});

describe('Billy app integration', () => {
  beforeEach(() => {
    window.localStorage.clear();
    HTMLDialogElement.prototype.showModal = function () { this.setAttribute('open', ''); };
    HTMLDialogElement.prototype.close = function () { this.removeAttribute('open'); };
    vi.stubGlobal('matchMedia', (query: string) => ({
      matches: query.includes('reduced-motion'),
      media: query,
      addEventListener() {},
      removeEventListener() {},
    }));
    window.location.hash = '';
    setCsrfToken('');
  });

  const owner: AuthUser = {
    id: 2,
    role: 'owner',
    login: 'owner-a',
    display_name: 'Chủ A',
    must_change_password: false,
    venue: { id: 1, name: 'Quán A', slug: 'quan-a' },
    csrf_token: 'tok',
  };

  const admin: AuthUser = {
    id: 1,
    role: 'platform_admin',
    login: 'admin',
    display_name: 'Quản trị',
    must_change_password: false,
    venue: null,
    csrf_token: 'tok',
  };

  const minimalGame: GameState = {
    points: 100,
    level: { name: 'Bạc', next_at: 500 },
    streak: 2,
    best_streak: 4,
    checked_in_today: true,
    checkin_mode: 'wifi',
    checkin_points: 10,
    needs_code: false,
    calendar: [],
    next_milestone: null,
    tickets: [],
    wheel: { enabled: false, prizes: [], daily_guarantee: false },
    vouchers: [],
    ledger: [],
  };

  type Route = [string, (init?: RequestInit) => Response];
  function mockRoutes(routes: Route[]) {
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      const key = `${init?.method ?? 'GET'} ${url}`;
      const hit = routes.find(([prefix]) => key.startsWith(prefix));
      return hit ? hit[1](init) : json({ detail: 'not mocked' }, 404);
    }));
  }

  it('dock shows on every signed-in page but not on the login page', async () => {
    window.location.hash = '#/history';
    mockRoutes([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/sessions', () => json({ total: 0, items: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] } satisfies HintsResponse)],
    ]);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Billy' })).toBeTruthy();

    cleanup();
    window.location.hash = '#/login';
    mockRoutes([
      ['GET /api/auth/me', () => json({ detail: 'Cần đăng nhập' }, 401)],
    ]);
    render(<App />);
    expect(await screen.findByRole('button', { name: 'Đăng nhập' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Billy' })).toBeNull();
  });

  it('customer home, shop dashboard and admin overview show the dock', async () => {
    const customerHint: Hint = {
      id: 'c1',
      kind: 'spin',
      severity: 'remind',
      mood: 'wave',
      message: 'Nhắc riêng cho khách hôm nay.',
      action: null,
    };
    window.location.hash = '#/';
    mockRoutes([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [customerHint] } satisfies HintsResponse)],
    ]);
    render(<App />);
    const customerMsg = await screen.findByText(customerHint.message);
    expect(customerMsg.closest('.tronvo-chat')).toBeTruthy();

    cleanup();
    const ownerHint: Hint = {
      id: 'o1',
      kind: 'tables',
      severity: 'remind',
      mood: 'remind',
      message: 'Nhắc riêng cho chủ quán hôm nay.',
      action: null,
    };
    window.location.hash = '#/';
    mockRoutes([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-11-30T12:00:00Z', tables: [] })],
      ['GET /api/venues/1/revenue/today', () => json({ date: '2026-11-30', total_vnd: 0, session_count: 0, by_table: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [ownerHint] } satisfies HintsResponse)],
    ]);
    render(<App />);
    const ownerMsg = await screen.findByText(ownerHint.message);
    expect(ownerMsg.closest('.tronvo-chat')).toBeTruthy();

    cleanup();
    const adminHint: Hint = {
      id: 'a1',
      kind: 'venues',
      severity: 'info',
      mood: 'guide',
      message: 'Nhắc riêng cho quản trị hệ thống.',
      action: null,
    };
    window.location.hash = '#/';
    mockRoutes([
      ['GET /api/auth/me', () => json(admin)],
      ['GET /api/admin/overview', () => json({ venues: { active: 2, suspended: 0 }, users: { owner: 2, staff: 3, customer: 10 } })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [adminHint] } satisfies HintsResponse)],
    ]);
    render(<App />);
    const adminMsg = await screen.findByText(adminHint.message);
    expect(adminMsg.closest('.tronvo-chat')).toBeTruthy();
  });

  it('danger confirm dialog shows the warning mascot and keeps its text', () => {
    render(
      <ConfirmDialog
        open
        danger
        title="Huỷ phiên"
        description="Không hoàn tác được"
        confirmLabel="Huỷ phiên"
        onConfirm={vi.fn()}
        onCancel={vi.fn()}
      />,
    );
    expect(screen.getByText('Không hoàn tác được')).toBeTruthy();
    expect(document.querySelector('img.tronvo-head')).toBeTruthy();
  });

  it('mute toggle in the sidebar hides mascot images across the app', async () => {
    const remindHint: Hint = {
      id: 'r-owner',
      kind: 'setup',
      severity: 'remind',
      mood: 'remind',
      message: 'Bạn có bàn cần kiểm tra giá giờ.',
      action: null,
    };
    window.location.hash = '#/';
    mockRoutes([
      ['GET /api/auth/me', () => json(owner)],
      ['GET /api/venues/1/tables', () => json({ server_time: '2026-11-30T12:00:00Z', tables: [] })],
      ['GET /api/venues/1/revenue/today', () => json({ date: '2026-11-30', total_vnd: 0, session_count: 0, by_table: [] })],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [remindHint] } satisfies HintsResponse)],
    ]);
    render(<App />);

    expect(await screen.findByText(remindHint.message)).toBeTruthy();
    expect(await screen.findByText('Quán chưa có bàn nào')).toBeTruthy();
    expect(document.querySelector('.tronvo-dock')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: 'Tắt Billy' }));
    expect(document.querySelector('.tronvo-dock')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Billy' })).toBeNull();
    expect(document.querySelector('img.tronvo-img')).toBeNull();
    expect(screen.getByRole('button', { name: 'Bật Billy' })).toBeTruthy();
  });

  it('customer profile switch mutes Billy', async () => {
    window.location.hash = '#/my/profile';
    mockRoutes([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] } satisfies HintsResponse)],
    ]);
    render(<App />);

    const toggle = (await screen.findByLabelText('Hiện Billy')) as HTMLInputElement;
    expect(toggle.checked).toBe(true);
    fireEvent.click(toggle);
    expect(toggle.checked).toBe(false);
    expect(window.localStorage.getItem(`tronvo:muted:${customer.id}`)).toBe('1');
  });

  it('customer dock starts above the bottom bars', async () => {
    setViewport(1280, 760);
    window.location.hash = '#/';
    mockRoutes([
      ['GET /api/auth/me', () => json(customer)],
      ['GET /api/venues/1/my/game', () => json(minimalGame)],
      ['GET /api/venues/1/my/bookings', () => json([])],
      ['GET /api/hints', () => json({ server_time: '2026-11-30T12:00:00Z', hints: [] } satisfies HintsResponse)],
    ]);
    const { container } = render(<App />);

    await screen.findByRole('button', { name: 'Billy' });
    const dock = container.querySelector('.tronvo-dock') as HTMLElement;
    expect(dock.style.top).toBe(`${760 - 96 - 160}px`);
  });
});
