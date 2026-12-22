import type { AuthUser, PlanCode } from './api';
import type { Route } from './pages/AppShell';

export type { PlanCode };
export type Feature = 'staff_ops' | 'report_export' | 'loyalty' | 'booking' | 'matches' | 'tax' | 'camera_ai';

export const PLAN_CODES: PlanCode[] = ['BASIC', 'STANDARD', 'PREMIUM'];
export const PLAN_LABEL: Record<PlanCode, string> = { BASIC: 'Cơ bản', STANDARD: 'Tiêu chuẩn', PREMIUM: 'Cao cấp' };
/** Giá bán theo tháng, khớp PLANS ở ui/LandingParts.tsx và plans.py ở máy chủ. */
export const PLAN_PRICE: Record<PlanCode, number> = { BASIC: 100000, STANDARD: 200000, PREMIUM: 500000 };
export const PLAN_TONE: Record<PlanCode, 'neutral' | 'info' | 'warn'> = { BASIC: 'neutral', STANDARD: 'info', PREMIUM: 'warn' };

export const FEATURE_PLAN: Record<Feature, PlanCode> = {
  staff_ops: 'STANDARD', report_export: 'STANDARD', loyalty: 'STANDARD', booking: 'STANDARD', matches: 'STANDARD', tax: 'STANDARD', camera_ai: 'PREMIUM',
};
export const FEATURE_LABEL: Record<Feature, string> = {
  staff_ops: 'Ca làm, chấm công, giao ca',
  report_export: 'Xuất báo cáo CSV',
  loyalty: 'Tích điểm, check-in, vòng quay',
  booking: 'Đặt bàn online',
  matches: 'Thi đấu QR',
  tax: 'Thuế hộ kinh doanh',
  camera_ai: 'Camera AI, cảnh báo, highlight',
};

/** Cách viết giữa câu (giữ nguyên CSV, QR, Camera AI). */
export const FEATURE_PHRASE: Record<Feature, string> = {
  staff_ops: 'ca làm, chấm công, giao ca',
  report_export: 'xuất báo cáo CSV',
  loyalty: 'tích điểm, check-in, vòng quay',
  booking: 'đặt bàn online',
  matches: 'thi đấu QR',
  tax: 'ước tính thuế hộ kinh doanh',
  camera_ai: 'Camera AI, cảnh báo, highlight',
};

/** Tính năng mỗi gói có (gói cao gồm gói thấp). */
export function featuresOf(plan: PlanCode): Feature[] {
  const rank = PLAN_CODES.indexOf(plan);
  return (Object.keys(FEATURE_PLAN) as Feature[]).filter(f => PLAN_CODES.indexOf(FEATURE_PLAN[f]) <= rank);
}

/** Tính năng mất đi khi đổi từ gói này sang gói kia. */
export function featuresLost(from: PlanCode, to: PlanCode): Feature[] {
  const kept = new Set(featuresOf(to));
  return featuresOf(from).filter(f => !kept.has(f));
}

/** Máy chủ cũ (hoặc dữ liệu thử) không gửi `features` thì coi như đủ tính năng; máy chủ vẫn là nơi chặn thật. */
export function hasFeature(user: AuthUser | null | undefined, feature: Feature): boolean {
  const features = user?.venue?.features;
  return !Array.isArray(features) || features.includes(feature);
}

/** Trang của quán thuộc tính năng nào (không có = mọi gói). */
export function routeFeature(route: Route): Feature | null {
  switch (route.name) {
    case 'bookings': case 'my-book': case 'my-bookings': return 'booking';
    case 'matches': case 'my-match': case 'my-rank': case 'my-matches': case 'table-qr': return 'matches';
    case 'game': case 'checkin-code': case 'my-spin': case 'my-wallet': return 'loyalty';
    case 'highlights': case 'alerts': case 'camera-ai': case 'my-highlights': return 'camera_ai';
    case 'my-shifts': return 'staff_ops';
    case 'tax': return 'tax';
    default: return null;
  }
}

/** Mục menu (href) thuộc tính năng nào. */
export const NAV_FEATURE: Record<string, Feature> = {
  '#/bookings': 'booking', '#/matches': 'matches', '#/checkin-code': 'loyalty', '#/game': 'loyalty',
  '#/highlights': 'camera_ai', '#/camera-ai': 'camera_ai', '#/alerts': 'camera_ai', '#/my-shifts': 'staff_ops', '#/tax': 'tax',
  '#/my/book': 'booking', '#/my/spin': 'loyalty', '#/my/wallet': 'loyalty',
};

/** Dòng "Gói Tiêu chuẩn · đến 31/12/2026" cho chủ quán; hết hạn thì nói rõ đang chạy như Cơ bản. */
export function venuePlanLine(user: AuthUser): string | null {
  const venue = user.venue;
  if (!venue?.plan) return null;
  const plan = venue.plan as PlanCode;
  const until = venue.plan_expires_at ? venue.plan_expires_at.split('-').reverse().join('/') : null;
  if (venue.effective_plan && venue.effective_plan !== plan) return `Gói ${PLAN_LABEL[plan]} hết hạn ${until} · đang dùng ${PLAN_LABEL[venue.effective_plan as PlanCode]}`;
  return `Gói ${PLAN_LABEL[plan]}${until ? ` · đến ${until}` : ''}`;
}
