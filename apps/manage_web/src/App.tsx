import { lazy, Suspense, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { AuthProvider, useAuth } from './auth';
import type { AuthUser } from './api';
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
import { GamePage } from './pages/shop/GamePage';
import { HighlightSettingsPage } from './pages/shop/HighlightSettingsPage';
import { ReportsPage } from './pages/shop/ReportsPage';
import { BookingsPage } from './pages/shop/BookingsPage';
import { CustomersPage } from './pages/shop/CustomersPage';
import { MenuPage } from './pages/shop/MenuPage';
import { ShopMatchesPage } from './pages/shop/ShopMatchesPage';
import { StaffPage } from './pages/shop/StaffPage';
import { HistoryPage } from './pages/shop/HistoryPage';
import { ShopDashboardPage } from './pages/shop/ShopDashboardPage';
import { TablesManagePage } from './pages/shop/TablesManagePage';
import { DesignPage } from './pages/DesignPage';
import { GuestJoinPage } from './pages/GuestJoinPage';
import { WheelDemoPage } from './pages/WheelDemoPage';
import { LoginPage } from './pages/LoginPage';
import { Skeleton, ToastProvider } from './ui/components';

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
  if (route.name === 'history') return <HistoryPage />;
  if (route.name === 'bookings') return <BookingsPage />;
  if (route.name === 'matches') return <ShopMatchesPage />;
  if (route.name === 'checkin-code') return <CheckinCodePage />;
  if (route.name === 'game' && user.role === 'owner') return <GamePage />;
  if (route.name === 'highlights' && user.role === 'owner') return <HighlightSettingsPage />;
  if (route.name === 'reports' && user.role === 'owner') return <ReportsPage />;
  if (route.name === 'customers') return <CustomersPage />;
  if (route.name === 'tables' && user.role === 'owner') return <TablesManagePage />;
  if (route.name === 'menu' && user.role === 'owner') return <MenuPage />;
  if (route.name === 'staff' && user.role === 'owner') return <StaffPage />;
  return <ShopDashboardPage />;
}

function customerPage(route: Route, isGuest: boolean): CustomerPage {
  if (route.name === 'my-spin') return 'spin';
  if (route.name === 'my-wallet') return 'wallet';
  if (route.name === 'my-profile' || route.name === 'my-rank' || route.name === 'my-matches' || route.name === 'my-highlights') return 'profile';
  if (!isGuest) {
    if (route.name === 'my-book') return 'book';
    if (route.name === 'my-bookings' || route.name === 'my-history') return 'profile';
  }
  return 'home';
}

function Router() {
  const { state } = useAuth();
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    // Đổi trang có chuyển cảnh mượt (View Transitions) khi trình duyệt hỗ trợ và người dùng không chọn giảm chuyển động.
    const onChange = () => {
      const next = parseRoute(window.location.hash);
      const doc = document as Document & { startViewTransition?: (update: () => void) => unknown };
      const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? true;
      if (doc.startViewTransition && !still) doc.startViewTransition(() => flushSync(() => setRoute(next)));
      else setRoute(next);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);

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
    if (route.name === 'play') return <GuestJoinPage />;
    return <Suspense fallback={<div className="main" role="status" aria-label="Đang tải"><Skeleton height={240} /></div>}><LandingPage /></Suspense>;
  }
  if (state.user.must_change_password) return <ChangePasswordPage />;
  if (state.user.role === 'customer') {
    const isGuest = Boolean(state.user.is_guest);
    const profileBack = { href: '#/my/profile', label: 'Cá nhân' };
    const showBack = (!isGuest && (route.name === 'my-bookings' || route.name === 'my-history')) || route.name === 'my-rank' || route.name === 'my-matches' || route.name === 'my-highlights';
    return (
      <CustomerShell page={customerPage(route, isGuest)} back={showBack ? profileBack : undefined}>
        {route.name === 'table-qr' ? <TableMatchEntryPage code={route.code} />
          : route.name === 'my-match' ? <MatchLivePage matchId={route.id} />
          : route.name === 'my-rank' ? <LeaderboardPage />
          : route.name === 'my-matches' ? <MatchHistoryPage />
          : route.name === 'my-highlights' ? <MyHighlightsPage />
          : !isGuest && route.name === 'my-bookings' ? <MyBookingsPage />
          : !isGuest && route.name === 'my-history' ? <MyHistoryPage />
          : !isGuest && route.name === 'my-book' ? <BookPage />
          : route.name === 'my-spin' ? <SpinPage />
          : route.name === 'my-wallet' ? <WalletPage />
          : route.name === 'my-profile' ? <ProfilePage />
          : <HomePage />}
      </CustomerShell>
    );
  }
  if (route.name === 'table-qr') {
    return <AppShell route={route}><TableMatchEntryPage code={route.code} /></AppShell>;
  }
  return <AppShell route={route}><Page route={route} user={state.user} /></AppShell>;
}

export default function App() {
  return <ToastProvider><AuthProvider><Router /></AuthProvider></ToastProvider>;
}
