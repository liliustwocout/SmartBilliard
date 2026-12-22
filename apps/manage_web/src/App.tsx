import { lazy, Suspense, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { AuthProvider, useAuth } from './auth';
import type { AuthUser } from './api';
import { CameraAiProvider } from './cameraAiContext';
import { useMediaQuery } from './useMediaQuery';
import { AiAlertStack } from './ui/AiAlertStack';
import { AppShell, parseRoute } from './pages/AppShell';
import type { Route } from './pages/AppShell';
import { AdminAuditPage } from './pages/admin/AdminAuditPage';
import { AdminGuestWheelPage } from './pages/admin/AdminGuestWheelPage';
import { AdminOverviewPage } from './pages/admin/AdminOverviewPage';
import { AdminVenueDetailPage } from './pages/admin/AdminVenueDetailPage';
import { AdminVenuesPage } from './pages/admin/AdminVenuesPage';
import { ChangePasswordPage } from './pages/ChangePasswordPage';
import { BookPage } from './pages/customer/BookPage';
import { CustomerAuthPage } from './pages/customer/CustomerAuthPage';
import { CustomerShell } from './pages/customer/CustomerShell';
import type { CustomerPage } from './pages/customer/CustomerShell';
import { MyBookingsPage } from './pages/customer/MyBookingsPage';
import { MyHistoryPage } from './pages/customer/MyHistoryPage';
import { HomePage } from './pages/customer/HomePage';
import { LeaderboardPage } from './pages/customer/LeaderboardPage';
import { MatchHistoryPage } from './pages/customer/MatchHistoryPage';
import { MatchLivePage } from './pages/customer/MatchLivePage';
import { MyHighlightsPage } from './pages/customer/MyHighlightsPage';
import { ProfilePage } from './pages/customer/ProfilePage';
import { PublicHighlightPage } from './pages/PublicHighlightPage';
import { SpinPage } from './pages/customer/SpinPage';
import { TableMatchEntryPage } from './pages/customer/TableMatchEntryPage';
import { WalletPage } from './pages/customer/WalletPage';
import { CheckinCodePage } from './pages/shop/CheckinCodePage';
import { AlertsPage } from './pages/shop/AlertsPage';
import { CameraAiPage } from './pages/shop/CameraAiPage';
import { GamePage } from './pages/shop/GamePage';
import { HighlightSettingsPage } from './pages/shop/HighlightSettingsPage';
import { ReportsPage } from './pages/shop/ReportsPage';
import { BookingsPage } from './pages/shop/BookingsPage';
import { CustomersPage } from './pages/shop/CustomersPage';
import { MenuPage } from './pages/shop/MenuPage';
import { MyShiftsPage } from './pages/shop/MyShiftsPage';
import { ShopMatchesPage } from './pages/shop/ShopMatchesPage';
import { StaffPage } from './pages/shop/StaffPage';
import { TaxPage } from './pages/shop/TaxPage';
import { HistoryPage } from './pages/shop/HistoryPage';
import { ShopDashboardPage } from './pages/shop/ShopDashboardPage';
import { TablesManagePage } from './pages/shop/TablesManagePage';
import { hasPermission } from './staffMeta';
import { DesignPage } from './pages/DesignPage';
import { GuestJoinPage } from './pages/GuestJoinPage';
import { WheelDemoPage } from './pages/WheelDemoPage';
import { LoginPage } from './pages/LoginPage';
import { Skeleton, ToastProvider } from './ui/components';
import { UpgradeCard } from './ui/UpgradeCard';
import { hasFeature, routeFeature } from './plans';
import { ROUTE_EVENT, currentHash, installRouter, syncVenuePrefix, toPath, upgradeLegacyHash } from './router';

// Tải riêng: thư viện chuyển động chỉ cần cho trang giới thiệu.
const LandingPage = lazy(() => import('./pages/LandingPage').then(m => ({ default: m.LandingPage })));

function Page({ route, user }: { route: Route; user: AuthUser }) {
  // Giao diện chỉ là lối vào; quyền thật do backend kiểm tra từng endpoint.
  if (route.name === 'design') return <DesignPage />;
  if (user.role === 'platform_admin') {
    if (route.name === 'venues') return <AdminVenuesPage />;
    if (route.name === 'venue') return <AdminVenueDetailPage key={route.id} venueId={route.id} />;
    if (route.name === 'audit') return <AdminAuditPage />;
    if (route.name === 'guest-wheel') return <AdminGuestWheelPage />;
    return <AdminOverviewPage />;
  }
  const feature = routeFeature(route);
  if (feature && !hasFeature(user, feature)) return <UpgradeCard feature={feature} />;
  if (route.name === 'audit' && user.role === 'owner' && user.venue) return <AdminAuditPage venueId={user.venue.id} />;
  if (route.name === 'my-shifts' && user.role === 'staff') return <MyShiftsPage />;
  if (route.name === 'history' && (hasPermission(user, 'view_today_revenue') || hasPermission(user, 'view_reports'))) return <HistoryPage />;
  if (route.name === 'bookings' && hasPermission(user, 'manage_bookings')) return <BookingsPage />;
  if (route.name === 'matches' && hasPermission(user, 'manage_matches')) return <ShopMatchesPage />;
  if (route.name === 'checkin-code') return <CheckinCodePage />;
  if (route.name === 'game' && user.role === 'owner') return <GamePage />;
  if (route.name === 'highlights' && user.role === 'owner') return <HighlightSettingsPage />;
  if (route.name === 'camera-ai' && user.role === 'owner') return <CameraAiPage initialTab={route.tab} />;
  if (route.name === 'alerts' && user.role === 'owner') return <AlertsPage />;
  if (route.name === 'reports' && hasPermission(user, 'view_reports')) return <ReportsPage />;
  if (route.name === 'customers' && hasPermission(user, 'manage_customers')) return <CustomersPage />;
  if (route.name === 'tables' && user.role === 'owner') return <TablesManagePage />;
  if (route.name === 'menu' && hasPermission(user, 'manage_menu')) return <MenuPage />;
  if (route.name === 'staff' && user.role === 'owner') return <StaffPage />;
  if (route.name === 'tax' && user.role === 'owner') return <TaxPage />;
  return <ShopDashboardPage />;
}

function customerPage(route: Route): CustomerPage {
  if (route.name === 'my-spin') return 'spin';
  if (route.name === 'my-wallet') return 'wallet';
  if (route.name === 'my-book') return 'book';
  if (route.name === 'my-profile' || route.name === 'my-rank' || route.name === 'my-matches' || route.name === 'my-highlights' || route.name === 'my-bookings' || route.name === 'my-history') return 'profile';
  return 'home';
}

function Router() {
  const { state } = useAuth();
  const isDesktop = useMediaQuery('(min-width: 900px)');
  const [route, setRoute] = useState<Route>(() => { upgradeLegacyHash(); return parseRoute(currentHash()); });
  useEffect(() => {
    // Đổi trang có chuyển cảnh mượt (View Transitions) khi trình duyệt hỗ trợ và người dùng không chọn giảm chuyển động.
    const onChange = () => {
      const next = parseRoute(currentHash());
      const doc = document as Document & { startViewTransition?: (update: () => void) => unknown };
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
      // Trang mới luôn bắt đầu từ đầu trang, đổi trong cùng một khung hình để không bị nhảy.
      const show = () => { flushSync(() => setRoute(next)); document.documentElement.scrollTop = 0; };
      if (doc.startViewTransition && !still) doc.startViewTransition(show);
      else show();
    };
    const uninstall = installRouter();
    window.addEventListener(ROUTE_EVENT, onChange);
    return () => { window.removeEventListener(ROUTE_EVENT, onChange); uninstall(); };
  }, []);

  // Khách đã đăng nhập: địa chỉ luôn mang tên quán. replaceState không tạo thêm lịch sử hay chuyển cảnh.
  const venueSlug = state.status === 'ready' && state.user.role === 'customer' ? state.user.venue?.slug : undefined;
  useEffect(() => {
    const hash = currentHash();
    if (!venueSlug || !(hash === '' || hash === '#/' || hash.startsWith('#/my/') || hash.startsWith('#/c/'))) return;
    const page = /\/my\/.*$/.exec(hash)?.[0] ?? '';
    const next = `#/c/${venueSlug}${page}`;
    if (next !== hash) window.history.replaceState(window.history.state, '', toPath(next));
  }, [venueSlug, route]);

  // Chủ quán, nhân viên: địa chỉ mang tên quán (/q/<quán>/history); đăng xuất thì gỡ ra.
  const staffSlug = state.status === 'ready' && (state.user.role === 'owner' || state.user.role === 'staff') ? state.user.venue?.slug : undefined;
  useEffect(() => {
    if (state.status === 'loading') return;
    syncVenuePrefix(staffSlug);
  }, [staffSlug, route, state.status]);

  if (state.status === 'loading') {
    return <div className="main" role="status" aria-label="Đang tải"><Skeleton width={220} height={32} /><Skeleton height={160} /></div>;
  }
  // Trang quay thử không cần tài khoản: ai cũng mở được, kể cả đang đăng nhập.
  if (route.name === 'wheel-demo') return <WheelDemoPage />;
  if (route.name === 'public-highlight') return <PublicHighlightPage token={route.token} />;
  if (state.status === 'anonymous') {
    if (route.name === 'table-qr') return <TableMatchEntryPage code={route.code} />;
    if (route.name === 'customer-entry') return <CustomerAuthPage slug={route.slug} offline={state.offline} />;
    if (route.name === 'login') return <LoginPage offline={state.offline} />;
    // Hết phiên khi đang ở trang khách của một quán: mời đăng nhập lại đúng quán đó.
    const lastVenue = /^#\/c\/([a-z0-9-]+)\/my\//.exec(currentHash())?.[1];
    if (lastVenue) return <CustomerAuthPage slug={lastVenue} offline={state.offline} />;
    if (route.name === 'play') return <GuestJoinPage />;
    return <Suspense fallback={<div className="main" role="status" aria-label="Đang tải"><Skeleton height={240} /></div>}><LandingPage /></Suspense>;
  }
  if (state.user.must_change_password) return <ChangePasswordPage />;
  if (state.user.role === 'customer') {
    const profileBack = { href: '#/my/profile', label: 'Cá nhân' };
    const showBack = route.name === 'my-bookings' || route.name === 'my-history' || route.name === 'my-rank' || route.name === 'my-matches' || route.name === 'my-highlights';
    const missing = routeFeature(route);
    return (
      <CustomerShell page={customerPage(route)} back={showBack ? profileBack : undefined}>
        {missing && !hasFeature(state.user, missing) ? <UpgradeCard feature={missing} customer />
          : route.name === 'table-qr' ? <TableMatchEntryPage code={route.code} />
          : route.name === 'my-match' ? <MatchLivePage matchId={route.id} />
          : route.name === 'my-rank' ? <LeaderboardPage />
          : route.name === 'my-matches' ? <MatchHistoryPage />
          : route.name === 'my-highlights' ? <MyHighlightsPage />
          : route.name === 'my-bookings' ? <MyBookingsPage />
          : route.name === 'my-history' ? <MyHistoryPage />
          : route.name === 'my-book' ? <BookPage />
          : route.name === 'my-spin' ? <SpinPage />
          : route.name === 'my-wallet' ? <WalletPage />
          : route.name === 'my-profile' ? <ProfilePage />
          : <HomePage />}
      </CustomerShell>
    );
  }
  const shell = (
    <AppShell route={route}>
      {route.name === 'table-qr' ? <TableMatchEntryPage code={route.code} /> : <Page route={route} user={state.user} />}
    </AppShell>
  );
  if (isDesktop && (state.user.role === 'owner' || state.user.role === 'staff') && state.user.venue && hasFeature(state.user, 'camera_ai')) {
    return (
      <CameraAiProvider
        key={state.user.venue.id}
        venueId={state.user.venue.id}
        isOwner={state.user.role === 'owner'}
        canOperate={hasPermission(state.user, 'operate_tables')}
      >
        {shell}
        <AiAlertStack />
      </CameraAiProvider>
    );
  }
  return shell;
}

export default function App() {
  return <ToastProvider><AuthProvider><Router /></AuthProvider></ToastProvider>;
}
