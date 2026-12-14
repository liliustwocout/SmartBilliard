import type { PlanCode, VenuePlanInfo } from '../api';
import { featuresOf, FEATURE_PHRASE, PLAN_CODES, PLAN_LABEL, PLAN_PRICE, PLAN_TONE } from '../plans';
import { Badge } from './components';

const vnd = (n: number) => `${n.toLocaleString('vi-VN')} ₫`;
export const isoToVn = (iso: string) => iso.split('-').reverse().join('/');

/** Nhãn gói của quán; gói hết hạn hiện thêm "hết hạn". */
export function PlanBadge({ venue }: { venue: Partial<VenuePlanInfo> }) {
  if (!venue.plan) return null;
  const expired = venue.effective_plan !== undefined && venue.effective_plan !== venue.plan;
  return (
    <span className="row" style={{ gap: 4, whiteSpace: 'nowrap', flexWrap: 'nowrap' }}>
      <Badge tone={PLAN_TONE[venue.plan]}>{PLAN_LABEL[venue.plan]}</Badge>
      {expired && <Badge tone="danger">Hết hạn</Badge>}
    </span>
  );
}

/** Chọn gói dạng ba thẻ: tên, giá tháng, tính năng thêm so với gói dưới. */
export function PlanPicker({ value, onChange }: { value: PlanCode; onChange: (plan: PlanCode) => void }) {
  return (
    <fieldset className="plan-picker">
      <legend>Gói</legend>
      {PLAN_CODES.map((code, i) => {
        const prev = i > 0 ? new Set(featuresOf(PLAN_CODES[i - 1])) : new Set<string>();
        const added = featuresOf(code).filter(f => !prev.has(f));
        return (
          <label key={code} className="plan-option" data-checked={value === code}>
            <input type="radio" name="plan" value={code} checked={value === code} onChange={() => onChange(code)} />
            <span className="plan-option-head"><strong>{PLAN_LABEL[code]}</strong><span className="num muted">{vnd(PLAN_PRICE[code])}/tháng</span></span>
            <span className="muted plan-option-body">
              {i === 0 ? 'Bàn, tính giờ, tính tiền, menu, lịch sử, báo cáo doanh thu' : `Thêm: ${added.map(f => FEATURE_PHRASE[f]).join('; ')}`}
            </span>
          </label>
        );
      })}
    </fieldset>
  );
}
