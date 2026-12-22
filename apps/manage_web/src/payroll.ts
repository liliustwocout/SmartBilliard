import type { StaffPosition, WageType } from './api';
import { money } from './format';
import { formatMinutes } from './staffMeta';

export type PayrollStatus = 'DRAFT' | 'FINALIZED' | 'PAID';
export type AdjustmentKind = 'BONUS' | 'ALLOWANCE' | 'CORRECTION' | 'ADVANCE' | 'DAMAGE';
export type ContractType = 'none' | 'lt1m' | 'm1_3' | 'ge3m';
export type OvertimeKind = 'weekday' | 'rest_day' | 'holiday';
export type InsuranceFund = 'pension' | 'sickness' | 'accident' | 'health' | 'unemployment';

export interface PayrollIssue { id?: string; code: string; level: 'block' | 'warn'; message: string; user_id?: number; display_name?: string }
export interface OvertimeLine {
  key: string; work_date: string; kind: OvertimeKind; minutes: number; night_minutes: number; amount_vnd: number; approved: boolean; replaces_day: boolean;
}
export interface PayrollAdjustment { id: number; kind: AdjustmentKind; amount: number; note: string }
export interface PayslipShift {
  work_date: string; start: string; end: string; minutes: number; night_minutes: number; wage_type: WageType; wage_rate: number; base_pay_vnd: number;
}

/** Phiếu lương nhân viên được xem; chủ quán xem thêm các trường ở PayrollItem. */
export interface Payslip {
  user_id: number; display_name: string; login: string; position: StaffPosition; wage_type: WageType; wage_rate: number;
  contract: ContractType; insurance_salary: number; paid_leave_days: number; rest_dates: string[]; shifts: PayslipShift[];
  shifts_count: number; worked_minutes: number; monthly_days: number; standard_days: number; base_vnd: number; night_minutes: number; night_vnd: number;
  overtime: OvertimeLine[]; overtime_vnd: number; bonus_vnd: number; allowance_vnd: number; correction_vnd: number;
  gross_vnd: number; exempt_vnd: number; insurance_employee: Partial<Record<InsuranceFund, number>>; insurance_employee_vnd: number;
  pit_method: 'progressive' | 'flat' | 'none'; taxable_vnd: number; pit_vnd: number; advance_vnd: number; damage_vnd: number; net_vnd: number;
  adjustments: PayrollAdjustment[];
}
export interface PayrollItem extends Payslip {
  insurance_employer: Partial<Record<InsuranceFund, number>>; insurance_employer_vnd: number; issues: PayrollIssue[];
}
export interface MyPayslip extends Payslip { month: string; status: PayrollStatus; rules_verified: boolean }
export interface PayrollMonth {
  month: string; status: PayrollStatus; rules_verified: boolean;
  totals: { net_vnd: number; gross_vnd: number; insurance_employee_vnd: number; insurance_employer_vnd: number; pit_vnd: number };
  issues: PayrollIssue[]; items: PayrollItem[];
}
export interface PayTerms {
  contract: ContractType; full_time: boolean; standard_days: number; insured: boolean; insurance_salary: number; dependants: number;
  no_withholding: boolean; night_included: boolean;
}
export interface PayrollSettings { region: '1' | '2' | '3' | '4'; holidays: string[] }

export const FIRST_PAYROLL_MONTH = '2026-07';
export const MAX_PAY_AMOUNT = 100_000_000;
export const UNVERIFIED_NOTICE = 'Ước tính, mức luật chưa đối chiếu văn bản gốc';
export const PAYROLL_STATUS_LABEL: Record<PayrollStatus, string> = { DRAFT: 'Nháp', FINALIZED: 'Đã chốt', PAID: 'Đã trả' };
export const PAYROLL_STATUS_TONE: Record<PayrollStatus, 'warn' | 'info' | 'ok'> = { DRAFT: 'warn', FINALIZED: 'info', PAID: 'ok' };
export const CONTRACT_LABEL: Record<ContractType, string> = {
  none: 'Không có hợp đồng lao động', lt1m: 'Dưới 1 tháng', m1_3: 'Từ 1 đến dưới 3 tháng', ge3m: 'Từ 3 tháng trở lên',
};
export const ADJUSTMENT_LABEL: Record<AdjustmentKind, string> = {
  BONUS: 'Thưởng', ALLOWANCE: 'Phụ cấp', CORRECTION: 'Điều chỉnh', ADVANCE: 'Tạm ứng', DAMAGE: 'Bồi thường',
};
export const OVERTIME_LABEL: Record<OvertimeKind, string> = {
  weekday: 'Tăng ca ngày thường', rest_day: 'Tăng ca ngày nghỉ', holiday: 'Tăng ca ngày lễ',
};
const FUND_LABEL: Record<InsuranceFund, string> = {
  pension: 'hưu trí', sickness: 'ốm đau, thai sản', accident: 'tai nạn lao động', health: 'y tế', unemployment: 'thất nghiệp',
};

export function shiftMonth(month: string, delta: number): string {
  const total = Number(month.slice(0, 4)) * 12 + Number(month.slice(5, 7)) - 1 + delta;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
}
export const monthLabel = (month: string) => `${month.slice(5, 7)}/${month.slice(0, 4)}`;
export const dayLabel = (date: string) => `${date.slice(8, 10)}/${date.slice(5, 7)}`;
export const overtimeLabel = (line: OvertimeLine) => `${OVERTIME_LABEL[line.kind]} ${dayLabel(line.work_date)} (${formatMinutes(line.minutes)})`;
export const adjustmentLabel = (row: PayrollAdjustment) => ADJUSTMENT_LABEL[row.kind] + (row.note ? ` (${row.note})` : '');

export interface PayLine { key: string; label: string; amount: string; strong?: boolean; adjustmentId?: number }

/** Các dòng tiền của phiếu lương theo thứ tự cộng rồi trừ; bỏ dòng bằng 0. Số do máy chủ tính. */
export function payslipLines(slip: Payslip): PayLine[] {
  const plus = slip.adjustments.filter(a => a.kind === 'BONUS' || a.kind === 'ALLOWANCE' || a.kind === 'CORRECTION');
  const minus = slip.adjustments.filter(a => a.kind === 'ADVANCE' || a.kind === 'DAMAGE');
  return [
    { key: 'base', label: slip.monthly_days ? `Lương chính (${slip.monthly_days}/${slip.standard_days} ngày công)` : 'Lương chính', amount: money(slip.base_vnd) },
    ...(slip.night_vnd ? [{ key: 'night', label: `Phụ cấp đêm (${formatMinutes(slip.night_minutes)})`, amount: money(slip.night_vnd) }] : []),
    ...slip.overtime.filter(o => o.approved).map(o => ({ key: o.key, label: overtimeLabel(o), amount: money(o.amount_vnd) })),
    ...plus.map(a => ({ key: `a${a.id}`, label: adjustmentLabel(a), amount: money(a.amount), adjustmentId: a.id })),
    { key: 'gross', label: 'Tổng thu nhập', amount: money(slip.gross_vnd), strong: true },
    ...(Object.entries(slip.insurance_employee) as Array<[InsuranceFund, number]>).filter(([, v]) => v > 0)
      .map(([fund, v]) => ({ key: fund, label: `Bảo hiểm ${FUND_LABEL[fund]}`, amount: money(-v) })),
    ...(slip.pit_vnd ? [{ key: 'pit', label: slip.pit_method === 'flat' ? 'Thuế TNCN (khấu trừ 10%)' : 'Thuế TNCN', amount: money(-slip.pit_vnd) }] : []),
    ...minus.map(a => ({ key: `a${a.id}`, label: adjustmentLabel(a), amount: money(-a.amount), adjustmentId: a.id })),
  ];
}
