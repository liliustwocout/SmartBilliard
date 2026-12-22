import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useAuth } from '../auth';
import type { AuthUser, Role } from '../api';
import { useMascotMuted } from '../mascotPrefs';
import { hasPermission } from '../staffMeta';
import { hasFeature, NAV_FEATURE, venuePlanLine } from '../plans';
import { useMediaQuery } from '../useMediaQuery';
import { Button, Field, Modal, useToast } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { InstallGuide } from '../ui/InstallGuide';
import { MascotDock } from '../ui/MascotDock';
import { ThemeToggle } from '../ui/ThemeToggle';

export type Route =
  | { name: 'home' } | { name: 'login' } | { name: 'play' } | { name: 'wheel-demo' } | { name: 'venues' } | { name: 'venue'; id: number } | { name: 'audit' } | { name: 'guest-wheel' } | { name: 'tables' } | { name: 'history' } | { name: 'staff' } | { name: 'my-shifts' } | { name: 'menu' } | { name: 'customers' } | { name: 'bookings' } | { name: 'matches' } | { name: 'highlights' } | { name: 'alerts' } | { name: 'camera-ai'; tab?: 'live' | 'roi' | 'settings' } | { name: 'my-bookings' } | { name: 'my-history' } | { name: 'my-book' } | { name: 'my-spin' } | { name: 'my-wallet' } | { name: 'my-profile' } | { name: 'my-match'; id: string } | { name: 'my-rank' } | { name: 'my-matches' } | { name: 'my-highlights' } | { name: 'public-highlight'; token: string } | { name: 'table-qr'; code: string } | { name: 'game' } | { name: 'checkin-code' } | { name: 'reports' } | { name: 'tax' }
  | { name: 'customer-entry'; slug: string } | { name: 'design' };

export function parseRoute(hash: string, dev = import.meta.env.DEV): Route {
  // Trang của khách mang tên quán (#/c/<quán>/my/...); bỏ phần đó khi chọn trang.
  const path = hash.replace(/^#/, '').replace(/^\/c\/[a-z0-9-]+(?=\/my\/)/, '');
  if (path === '/login') return { name: 'login' };
  if (path === '/play') return { name: 'play' };
  if (path === '/quay-thu') return { name: 'wheel-demo' };
  if (path === '/venues') return { name: 'venues' };
  const venue = /^\/venues\/(\d+)$/.exec(path);
  if (venue) return { name: 'venue', id: Number(venue[1]) };
  if (path === '/audit') return { name: 'audit' };
  if (path === '/guest-wheel') return { name: 'guest-wheel' };
  if (path === '/tables') return { name: 'tables' };
  if (path === '/history') return { name: 'history' };
  if (path === '/bookings') return { name: 'bookings' };
  if (path === '/matches') return { name: 'matches' };
  if (path === '/highlights') return { name: 'highlights' };
  if (path === '/alerts') return { name: 'alerts' };
  if (path === '/camera-ai') return { name: 'camera-ai', tab: 'live' };
  if (path === '/camera-ai/roi') return { name: 'camera-ai', tab: 'roi' };
  if (path === '/camera-ai/settings') return { name: 'camera-ai', tab: 'settings' };
  if (path === '/my/bookings') return { name: 'my-bookings' };
  if (path === '/my/history') return { name: 'my-history' };
  if (path === '/my/book') return { name: 'my-book' };
  if (path === '/my/spin') return { name: 'my-spin' };
  if (path === '/my/wallet') return { name: 'my-wallet' };
  if (path === '/my/profile') return { name: 'my-profile' };
  if (path === '/my/rank') return { name: 'my-rank' };
  if (path === '/my/matches') return { name: 'my-matches' };
  if (path === '/my/highlights') return { name: 'my-highlights' };
  const pubHighlight = /^\/h\/([A-Za-z0-9_-]+)$/.exec(path);
  if (pubHighlight) return { name: 'public-highlight', token: pubHighlight[1] };
  const myMatch = /^\/my\/match\/([A-Za-z0-9-]+)$/.exec(path);
  if (myMatch) return { name: 'my-match', id: myMatch[1] };
  const tableQr = /^\/t\/([A-Za-z0-9_-]+)$/.exec(path);
  if (tableQr) return { name: 'table-qr', code: tableQr[1] };
  if (path === '/game') return { name: 'game' };
  if (path === '/reports') return { name: 'reports' };
  if (path === '/checkin-code') return { name: 'checkin-code' };
  const entry = /^\/c\/([a-z0-9]+(?:-[a-z0-9]+)*)$/.exec(path);
  if (entry) return { name: 'customer-entry', slug: entry[1] };
  if (path === '/staff') return { name: 'staff' };
  if (path === '/my-shifts') return { name: 'my-shifts' };
  if (path === '/menu') return { name: 'menu' };
  if (path === '/tax') return { name: 'tax' };
  if (path === '/customers') return { name: 'customers' };
  if (dev && path === '/design') return { name: 'design' };
  return { name: 'home' };
}

interface NavItem {
  href: string;
  label: string;
  active: (route: Route) => boolean;
  roles?: Role[];
  canAccess?: (user: AuthUser) => boolean;
  devOnly?: boolean;
  group?: string;
}

const NAV: NavItem[] = [
  { href: '#/', label: 'Tổng quan', active: r => r.name === 'home' },
  { href: '#/venues', group: 'Hệ thống', label: 'Quán', roles: ['platform_admin'], active: r => r.name === 'venues' || r.name === 'venue' },
  { href: '#/guest-wheel', group: 'Hệ thống', label: 'Quà quay thử', roles: ['platform_admin'], active: r => r.name === 'guest-wheel' },
  { href: '#/tables', group: 'Thiết lập quán', label: 'Bàn và giá', roles: ['owner'], active: r => r.name === 'tables' },
  { href: '#/my-shifts', group: 'Vận hành', label: 'Ca & Chấm công', roles: ['staff'], active: r => r.name === 'my-shifts' },
  { href: '#/bookings', group: 'Vận hành', label: 'Đặt bàn', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'manage_bookings'), active: r => r.name === 'bookings' },
  { href: '#/matches', group: 'Vận hành', label: 'Thi đấu QR', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'manage_matches'), active: r => r.name === 'matches' },
  { href: '#/checkin-code', group: 'Vận hành', label: 'Mã check-in', roles: ['owner', 'staff'], active: r => r.name === 'checkin-code' },
  { href: '#/game', group: 'Thiết lập quán', label: 'Tích điểm, quay thưởng', roles: ['owner'], active: r => r.name === 'game' },
  { href: '#/highlights', group: 'Thiết lập quán', label: 'Highlight & Edge', roles: ['owner'], active: r => r.name === 'highlights' },
  { href: '#/camera-ai', group: 'Thiết lập quán', label: 'Camera AI', roles: ['owner'], active: r => r.name === 'camera-ai' },
  { href: '#/alerts', group: 'Thiết lập quán', label: 'Cảnh báo Telegram', roles: ['owner'], active: r => r.name === 'alerts' },
  { href: '#/customers', group: 'Vận hành', label: 'Khách hàng', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'manage_customers'), active: r => r.name === 'customers' },
  { href: '#/menu', group: 'Thiết lập quán', label: 'Menu dịch vụ', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'manage_menu'), active: r => r.name === 'menu' },
  { href: '#/staff', group: 'Thiết lập quán', label: 'Nhân viên', roles: ['owner'], active: r => r.name === 'staff' },
  { href: '#/tax', group: 'Thiết lập quán', label: 'Thuế', roles: ['owner'], active: r => r.name === 'tax' },
  { href: '#/reports', label: 'Báo cáo', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'view_reports'), active: r => r.name === 'reports' },
  { href: '#/history', group: 'Vận hành', label: 'Lịch sử phiên', roles: ['owner', 'staff'], canAccess: u => hasPermission(u, 'view_today_revenue') || hasPermission(u, 'view_reports'), active: r => r.name === 'history' },
  { href: '#/audit', group: 'Hệ thống', label: 'Nhật ký', roles: ['platform_admin', 'owner'], active: r => r.name === 'audit' },
  { href: '#/design', group: 'Công cụ', label: 'Giao diện mẫu', devOnly: true, active: r => r.name === 'design' },
];

export const ROLE_LABEL: Record<Role, string> = {
  platform_admin: 'Quản trị hệ thống', owner: 'Chủ quán', staff: 'Nhân viên', customer: 'Khách',
};

export function mobileTabsFor(role: Role): string[] {
  if (role === 'platform_admin') return ['#/', '#/venues', '#/audit'];
  if (role === 'owner' || role === 'staff') return ['#/', '#/history', '#/reports'];
  return [];
}

/** Nhóm mục mở từ tab "Quản lý" trên điện thoại (chủ quán, nhân viên). */
export const MANAGE_GROUP = 'Thiết lập quán';

function mobileTabLabel(item: NavItem, role: Role): string {
  if (item.href === '#/' && role !== 'platform_admin') return 'Bàn';
  if (item.href === '#/history') return 'Lịch sử';
  return item.label;
}

function TabIcon({ href, role }: { href: string; role?: Role }) {
  let glyph: ReactNode;
  if (href === '#/' && role === 'platform_admin') {
    glyph = (
      <>
        <rect x="3.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="3.5" width="7" height="7" rx="1.5" />
        <rect x="3.5" y="13.5" width="7" height="7" rx="1.5" />
        <rect x="13.5" y="13.5" width="7" height="7" rx="1.5" />
      </>
    );
  } else if (href === '#/') {
    glyph = (
      <>
        <rect x="3" y="5.5" width="18" height="13" rx="2.5" />
        <circle cx="9.5" cy="12" r="1.7" />
        <circle cx="14.5" cy="12" r="1.7" />
      </>
    );
  } else if (href === '#/bookings') {
    glyph = <path d="M4 6.5h16V20H4zM4 10.5h16M8.5 3.5v5M15.5 3.5v5" />;
  } else if (href === '#/customers') {
    glyph = (
      <>
        <circle cx="10" cy="8.5" r="3.5" />
        <path d="M3.5 19.5c.6-3.6 3.2-5.5 6.5-5.5s5.9 1.9 6.5 5.5M17.5 11.5a2.5 2.5 0 1 0 0-5M20.5 19.5c-.3-2.3-1.6-3.9-3.5-4.6" />
      </>
    );
  } else if (href === '#/checkin-code') {
    glyph = (
      <>
        <rect x="4" y="4" width="6" height="6" rx="1" />
        <rect x="14" y="4" width="6" height="6" rx="1" />
        <rect x="4" y="14" width="6" height="6" rx="1" />
        <path d="M14 14h2.5v2.5M19.5 14v6h-5.5" />
      </>
    );
  } else if (href === '#/history') {
    glyph = <path d="M6 3.5h12v17l-2-1.4-2 1.4-2-1.4-2 1.4-2-1.4-2 1.4zM9 8h6M9 11.5h6M9 15h3.5" />;
  } else if (href === '#/reports') {
    glyph = <path d="M4 20h16M6.5 20v-6M11 20V9M15.5 20v-8M20 20V5" />;
  } else if (href === 'manage') {
    glyph = <path d="M4 7h9M17 7h3M4 17h3M11 17h9M15 4.5v5M9 14.5v5" />;
  } else if (href === '#/venues') {
    glyph = <path d="M4 9.5 5.5 4.5h13L20 9.5M5 9.5V20h14V9.5M9.5 20v-5.5h5V20" />;
  } else if (href === '#/audit') {
    glyph = <path d="M6 4h12a1.5 1.5 0 0 1 1.5 1.5v13A1.5 1.5 0 0 1 18 20H6a1.5 1.5 0 0 1-1.5-1.5v-13A1.5 1.5 0 0 1 6 4zM8.5 9h7M8.5 13h7M8.5 17h4.5" />;
  } else {
    glyph = <path d="M4 7h16M4 12h16M4 17h16" />;
  }
  return (
    <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {glyph}
    </svg>
  );
}

/** Gom mục theo nhóm (giữ thứ tự xuất hiện); mục không có group đứng riêng ở đầu/cuối như trước. */
function buildSections(items: NavItem[]): Array<{ group: string | null; items: NavItem[] }> {
  const sections: Array<{ group: string | null; items: NavItem[] }> = [];
  for (const item of items) {
    const group = item.group ?? null;
    const existing = group ? sections.find(s => s.group === group) : undefined;
    if (existing) existing.items.push(item);
    else sections.push({ group, items: [item] });
  }
  return sections;
}

function NavGroup({ name, items, route, onToggle }: { name: string; items: NavItem[]; route: Route; onToggle?: () => void }) {
  const hasActive = items.some(i => i.active(route));
  const [open, setOpen] = useState(hasActive);
  const expanded = open || hasActive; // nhóm chứa trang đang xem luôn mở
  return (
    <div className="nav-group" data-open={expanded}>
      <button type="button" className="nav-group-head" aria-expanded={expanded} onClick={() => { setOpen(!open); onToggle?.(); }}>
        <span>{name}</span><span className="nav-caret" aria-hidden="true">▾</span>
      </button>
      <div className="nav-group-items">
        {items.map(item => <a key={item.href} href={item.href} aria-current={item.active(route) ? 'page' : undefined}>{item.label}</a>)}
      </div>
    </div>
  );
}

function SelfPasswordModal({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { changePassword } = useAuth();
  const toast = useToast();
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (open) { setCurrent(''); setNext(''); setConfirm(''); setError(''); }
  }, [open]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!current) { setError('Nhập mật khẩu hiện tại.'); return; }
    if (next.length < 10) { setError('Mật khẩu mới cần ít nhất 10 ký tự.'); return; }
    if (next !== confirm) { setError('Hai lần nhập mật khẩu mới chưa khớp.'); return; }
    setBusy(true); setError('');
    try {
      await changePassword(current, next);
      toast('success', 'Đã đổi mật khẩu. Các thiết bị khác đã được đăng xuất.');
      onClose();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal open={open} title="Đổi mật khẩu" onClose={onClose}>
      <form className="stack" onSubmit={submit} noValidate>
        <Field label="Mật khẩu hiện tại" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} />
        <Field label="Mật khẩu mới" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} hint="Ít nhất 10 ký tự, không toàn số." />
        <Field label="Nhập lại mật khẩu mới" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} error={error || undefined} />
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <Button variant="ghost" onClick={onClose}>Huỷ</Button>
          <Button type="submit" variant="primary" loading={busy}>Lưu mật khẩu mới</Button>
        </div>
      </form>
    </Modal>
  );
}

export function AppShell({ route, children }: { route: Route; children: ReactNode }) {
  const { state, logout } = useAuth();
  const [muted, setMuted] = useMascotMuted();
  const isMobile = useMediaQuery('(max-width: 899px)');
  const [sheet, setSheet] = useState<'more' | 'manage' | null>(null);
  const sheetOpen = sheet !== null;
  const setSheetOpen = (open: boolean) => { if (!open) setSheet(null); };
  const [pwdOpen, setPwdOpen] = useState(false);
  const sheetRef = useRef<HTMLDialogElement>(null);
  const navRef = useRef<HTMLElement>(null);
  const [indicator, setIndicator] = useState<{ top: number; height: number } | null>(null);
  const [navTick, setNavTick] = useState(0);

  const user = state.status === 'ready' ? state.user : null;
  const items = NAV.filter(
    item =>
      (!item.devOnly || import.meta.env.DEV)
      && (!item.roles || (user && item.roles.includes(user.role)))
      && (!item.canAccess || (user && item.canAccess(user)))
      && (!NAV_FEATURE[item.href] || hasFeature(user, NAV_FEATURE[item.href])),
  );
  const planLine = user && user.role === 'owner' ? venuePlanLine(user) : null;
  const tabHrefs = user ? mobileTabsFor(user.role).filter(href => !NAV_FEATURE[href] || hasFeature(user, NAV_FEATURE[href])) : [];
  const tabSet = new Set(tabHrefs);
  const tabItems = tabHrefs
    .map(href => items.find(i => i.href === href))
    .filter((i): i is NavItem => Boolean(i));
  // Chủ quán/nhân viên: tab "Quản lý" gom nhóm Thiết lập quán; "Thêm" giữ mọi mục còn lại.
  const operator = user?.role === 'owner' || user?.role === 'staff';
  const manageItems = operator ? items.filter(i => i.group === MANAGE_GROUP && !tabSet.has(i.href)) : [];
  const manageSet = new Set(manageItems.map(i => i.href));
  const moreItems = items.filter(i => !tabSet.has(i.href) && !manageSet.has(i.href));
  const sheetItems = sheet === 'manage' ? manageItems : moreItems;
  const activeItem = items.find(i => i.active(route));
  const activeTab = tabItems.find(i => i.active(route));
  const manageActive = manageItems.some(i => i.active(route));
  const mobilePageLabel = activeTab && user ? mobileTabLabel(activeTab, user.role) : activeItem?.label;
  const moreActive = !activeTab && !manageActive;
  const routeKey = route.name === 'venue' ? `venue:${route.id}` : route.name === 'customer-entry' ? `c:${route.slug}` : route.name;

  useEffect(() => { setSheetOpen(false); }, [routeKey, isMobile]);
  useLayoutEffect(() => {
    if (isMobile) {
      setIndicator(null);
      return;
    }
    const measure = () => {
      const active = navRef.current?.querySelector<HTMLElement>('a[aria-current="page"]');
      if (!active) { setIndicator(null); return; }
      const next = { top: active.offsetTop, height: active.offsetHeight };
      setIndicator(prev => (prev && prev.top === next.top && prev.height === next.height ? prev : next));
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [routeKey, isMobile, user?.role, navTick]);
  useEffect(() => {
    const dialog = sheetRef.current;
    if (!dialog) return;
    if (sheetOpen && !dialog.open) dialog.showModal?.();
    if (!sheetOpen && dialog.open) dialog.close?.();
  }, [sheetOpen, isMobile]);

  const closeSheet = () => setSheetOpen(false);

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand">
          <BrandBall />
          <span>SmartBilliard</span>
          {isMobile && mobilePageLabel && <span className="sidebar-page">{mobilePageLabel}</span>}
        </div>
        {!isMobile && (
          <>
            <nav className="nav" ref={navRef} aria-label="Điều hướng chính">
              {indicator && <span className="side-indicator" aria-hidden="true" style={{ top: indicator.top, height: indicator.height }} />}
              {buildSections(items).map(section => section.group
                ? <NavGroup key={section.group} name={section.group} items={section.items} route={route} onToggle={() => setNavTick(n => n + 1)} />
                : section.items.map(item => <a key={item.href} href={item.href} aria-current={item.active(route) ? 'page' : undefined}>{item.label}</a>))}
            </nav>
            <div className="sidebar-foot">
              {user && (
                <div className="hide-sm">
                  <strong style={{ color: '#fff' }}>{user.display_name}</strong>
                  <div>{ROLE_LABEL[user.role]}{user.venue ? ` · ${user.venue.name}` : ''}</div>
                  {planLine && <div className="plan-line">{planLine}</div>}
                </div>
              )}
              <Button variant="ghost" size="sm" aria-pressed={muted} onClick={() => setMuted(!muted)}>
                {muted ? 'Bật Billy' : 'Tắt Billy'}
              </Button>
              <ThemeToggle />
              {user && <Button variant="ghost" size="sm" onClick={() => setPwdOpen(true)}>Đổi mật khẩu</Button>}
              <Button variant="ghost" size="sm" onClick={() => void logout()}>Đăng xuất</Button>
            </div>
          </>
        )}
      </aside>
      <main className="main">{children}</main>
      {isMobile && user && (
        <>
          <nav className="shell-tabs" aria-label="Điều hướng nhanh">
            {tabItems.map(item => (
              <a key={item.href} href={item.href} aria-current={item.active(route) ? 'page' : undefined}>
                <TabIcon href={item.href} role={user.role} />
                <span>{mobileTabLabel(item, user.role)}</span>
              </a>
            ))}
            {manageItems.length > 0 && (
              <button
                type="button"
                aria-haspopup="dialog"
                aria-expanded={sheet === 'manage'}
                aria-current={manageActive ? 'page' : undefined}
                onClick={() => setSheet('manage')}
              >
                <TabIcon href="manage" />
                <span>Quản lý</span>
              </button>
            )}
            <button
              type="button"
              aria-haspopup="dialog"
              aria-expanded={sheet === 'more'}
              aria-current={moreActive ? 'page' : undefined}
              onClick={() => setSheet('more')}
            >
              <TabIcon href="more" />
              <span>Thêm</span>
            </button>
          </nav>
          <dialog
            ref={sheetRef}
            className="sheet"
            aria-label={sheet === 'manage' ? 'Quản lý' : 'Thêm'}
            onClose={closeSheet}
            onCancel={closeSheet}
            onClick={e => { if (e.target === e.currentTarget) closeSheet(); }}
            onKeyDown={e => { if (e.key === 'Escape') closeSheet(); }}
          >
            {sheetOpen && (
              <div className="sheet-body">
                <div className="sheet-head">
                  {sheet === 'manage' ? (
                    <div className="sheet-user">
                      <strong>Quản lý quán</strong>
                      {user.venue && <span>{user.venue.name}</span>}
                    </div>
                  ) : (
                    <div className="sheet-user">
                      <strong>{user.display_name}</strong>
                      <span>{ROLE_LABEL[user.role]}{user.venue ? ` · ${user.venue.name}` : ''}</span>
                      {planLine && <span className="plan-line">{planLine}</span>}
                    </div>
                  )}
                  <Button variant="ghost" className="sheet-close" aria-label="Đóng" onClick={closeSheet}>✕</Button>
                </div>
                {sheetItems.length > 0 && (
                  <nav className="sheet-nav" aria-label={sheet === 'manage' ? 'Quản lý quán' : 'Mục khác'}>
                    {buildSections(sheetItems).map(section => section.group ? (
                      <div key={section.group} className="sheet-group">
                        <div className="sheet-group-label">{section.group}</div>
                        {section.items.map(item => (
                          <a key={item.href} href={item.href} aria-current={item.active(route) ? 'page' : undefined} onClick={closeSheet}>
                            {item.label}
                          </a>
                        ))}
                      </div>
                    ) : (
                      section.items.map(item => (
                        <a key={item.href} href={item.href} aria-current={item.active(route) ? 'page' : undefined} onClick={closeSheet}>
                          {item.label}
                        </a>
                      ))
                    ))}
                  </nav>
                )}
                {sheet === 'more' && <InstallGuide />}
                {sheet === 'more' && <div className="sheet-settings">
                  <ThemeToggle />
                  <Button variant="ghost" aria-pressed={muted} onClick={() => setMuted(!muted)}>
                    {muted ? 'Bật Billy' : 'Tắt Billy'}
                  </Button>
                  <Button variant="ghost" onClick={() => { closeSheet(); setPwdOpen(true); }}>Đổi mật khẩu</Button>
                  <Button variant="ghost" onClick={() => { closeSheet(); void logout(); }}>Đăng xuất</Button>
                </div>}
              </div>
            )}
          </dialog>
        </>
      )}
      <SelfPasswordModal open={pwdOpen} onClose={() => setPwdOpen(false)} />
      {route.name !== 'design' && <MascotDock bottomOffset={isMobile ? 150 : undefined} />}
    </div>
  );
}
