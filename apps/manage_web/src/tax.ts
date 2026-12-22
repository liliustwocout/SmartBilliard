export type TaxGroup = 'SERVICE' | 'FOOD_SERVICE' | 'GOODS';
export type PitMethod = 'REVENUE' | 'INCOME';
export type CostCategory = 'RENT' | 'UTILITIES' | 'PURCHASE' | 'REPAIR' | 'OTHER';
export type TaxKind = 'VAT' | 'PIT';
type Groups = Partial<Record<TaxGroup | 'UNCLASSIFIED', number>>;

export interface TaxProfile { taxpayer_name: string; tax_code: string; business_address: string; pit_method: PitMethod; reduction_confirmed: boolean }
export interface TaxEstimate {
  total_vnd: number; over_threshold: boolean; vat: Partial<Record<TaxGroup, number>>; vat_vnd: number;
  pit_revenue: { before_vnd: number; after_vnd: number; available: boolean };
  pit_income: { before_vnd: number; after_vnd: number; profit_vnd: number; rate_bp: number };
}
export interface TaxDeadline { code: string; label: string; due: string; weekend: boolean }
export interface TaxMonth { month: string; groups: Groups; app_groups: Groups; manual_groups: Groups; app_vnd: number; manual_vnd: number }
export interface TaxRevenueEntry { id: number; month: string; tax_group: TaxGroup; amount: number; note: string }
export interface TaxCostEntry { id: number; month: string; category: CostCategory; amount: number; has_invoice: boolean; note: string }
export interface TaxPayment { id: number; quarter: number; tax: TaxKind; amount: number; paid_on: string; note: string }

/** Số liệu do máy chủ tính (GET /tax/{year}); giao diện chỉ hiển thị. */
export interface TaxYear {
  year: number; computed: boolean; through_month: number; rules_verified: boolean; profile: TaxProfile;
  months: TaxMonth[]; revenue: Groups; total_vnd: number; threshold_vnd: number; progress_bp: number;
  unclassified: { amount_vnd: number; products: Array<{ id: number; name: string; amount_vnd: number }> };
  costs: { invoiced_vnd: number; uninvoiced_vnd: number; payroll_vnd: number };
  estimate: TaxEstimate | null; projected_estimate: TaxEstimate | null;
  forecast: { daily_vnd: number; cross_date: string | null; projected: Groups; deadlines: TaxDeadline[] } | null;
  method_used: PitMethod | null; paid: { vat_vnd: number; pit_vnd: number }; due: { vat_vnd: number; pit_vnd: number } | null;
  crossed_on: string | null; deadlines: TaxDeadline[];
  entries: TaxRevenueEntry[]; cost_entries: TaxCostEntry[]; payments: TaxPayment[];
}

export const FIRST_YEAR = 2026;
export const FIRST_TAX_YEAR = 2027;
export const MAX_TAX_AMOUNT = 100_000_000_000;
export const NOT_FILED_NOTICE = 'App không nộp tờ khai thay bạn.';
export const TAX_GROUP_LABEL: Record<TaxGroup, string> = { SERVICE: 'Dịch vụ', FOOD_SERVICE: 'Ăn uống tại quán', GOODS: 'Bán hàng hoá' };
export const TAX_GROUPS = Object.keys(TAX_GROUP_LABEL) as TaxGroup[];
export const COST_LABEL: Record<CostCategory, string> = {
  RENT: 'Thuê mặt bằng', UTILITIES: 'Điện, nước, mạng', PURCHASE: 'Nhập hàng', REPAIR: 'Sửa chữa', OTHER: 'Khác',
};
export const TAX_KIND_LABEL: Record<TaxKind, string> = { VAT: 'GTGT', PIT: 'TNCN' };
export const PIT_METHOD_LABEL: Record<PitMethod, string> = { REVENUE: 'Theo doanh thu', INCOME: 'Theo thu nhập' };

export const dateLabel = (iso: string) => iso.split('-').reverse().join('/');
export const percent = (bp: number) => `${(bp / 100).toLocaleString('vi-VN')}%`;

/** Tháng đầu có doanh thu trong app, nếu quán bắt đầu dùng app sau tháng 1 và chưa nhập doanh thu các tháng trước. */
export function missingMonthsBefore(data: TaxYear): number | null {
  const first = data.months.find(m => m.app_vnd > 0)?.month;
  if (!first || first.endsWith('-01') || data.entries.some(e => e.month < first)) return null;
  return Number(first.slice(5));
}
