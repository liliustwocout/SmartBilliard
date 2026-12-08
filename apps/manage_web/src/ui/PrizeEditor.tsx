import type { OwnerPrize, PrizeKind } from '../api';
import { Button, Field, SelectField } from './components';

const KIND_LABEL: Record<PrizeKind, string> = { points: 'Điểm', discount_vnd: 'Giảm giá (₫)', free_minutes: 'Miễn phí (phút)', gift: 'Quà tặng', nothing: 'Chúc may mắn' };
/** Quà tặng là món hiện vật (tên ô là món quà); không có giá trị số. */
const noValue = (kind: PrizeKind) => kind === 'nothing' || kind === 'gift';

export interface PrizeDraft { id?: number; name: string; kind: PrizeKind; value: string; percent: string; stock: string; days: string }

export const SAMPLE: PrizeDraft[] = [
  { name: '+20 điểm', kind: 'points', value: '20', percent: '40', stock: '', days: '30' },
  { name: '+50 điểm', kind: 'points', value: '50', percent: '15', stock: '', days: '30' },
  { name: 'Giảm 10.000 ₫', kind: 'discount_vnd', value: '10000', percent: '12', stock: '20', days: '30' },
  { name: 'Miễn phí 30 phút', kind: 'free_minutes', value: '30', percent: '3', stock: '3', days: '30' },
  { name: 'Chúc may mắn', kind: 'nothing', value: '0', percent: '30', stock: '', days: '30' },
];

export const toDraft = (p: OwnerPrize): PrizeDraft => ({ id: p.id, name: p.name, kind: p.kind, value: String(p.value), percent: String(p.percent), stock: p.stock === null ? '' : String(p.stock), days: String(p.voucher_valid_days) });

/** Tổng tỷ lệ tính bằng điểm cơ bản (1% = 100) để tránh sai số số thực. */
export const toBp = (percent: string): number => Math.round(Number(percent) * 100);
export const totalBp = (rows: PrizeDraft[]): number => rows.reduce((sum, r) => sum + (Number.isFinite(toBp(r.percent)) ? toBp(r.percent) : 0), 0);

export const newPrize = (): PrizeDraft => ({ name: '', kind: 'points', value: '10', percent: '0', stock: '', days: '30' });

/** Đổi bản nháp sang dữ liệu gửi máy chủ; `problem` khác rỗng thì không được gửi. */
export function toPayload(rows: PrizeDraft[]) {
  const prizes = rows.map(r => ({ id: r.id ?? null, name: r.name, kind: r.kind, value: noValue(r.kind) ? 0 : Number(r.value), weight_bp: toBp(r.percent),
    stock: r.kind === 'nothing' || r.stock.trim() === '' ? null : Number(r.stock), voucher_valid_days: Number(r.days) || 30 }));
  let problem = '';
  if (prizes.some(p => !p.name.trim() || !Number.isFinite(p.value) || !Number.isFinite(p.weight_bp) || p.weight_bp < 0)) problem = 'Kiểm tra lại tên, giá trị và tỷ lệ của các ô.';
  else if (totalBp(rows) !== 10000) problem = `Tổng tỷ lệ phải đúng 100% (hiện ${totalBp(rows) / 100}%).`;
  return { prizes, problem };
}

export function PrizeRows({ rows, onChange }: { rows: PrizeDraft[]; onChange: (rows: PrizeDraft[]) => void }) {
  const update = (i: number, patch: Partial<PrizeDraft>) => onChange(rows.map((r, j) => j === i ? { ...r, ...patch } : r));
  return (
    <>
      {rows.map((r, i) => (
        <div key={r.id ?? `new-${i}`} className="prize-row">
          <Field label="Tên ô" value={r.name} onChange={e => update(i, { name: e.target.value })} />
          <SelectField label="Loại" value={r.kind} onChange={e => update(i, { kind: e.target.value as PrizeKind })}>
            {(Object.keys(KIND_LABEL) as PrizeKind[]).map(k => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </SelectField>
          <Field label="Giá trị" inputMode="numeric" disabled={noValue(r.kind)} value={noValue(r.kind) ? '' : r.value} onChange={e => update(i, { value: e.target.value })} />
          <Field label="Tỷ lệ (%)" inputMode="decimal" value={r.percent} onChange={e => update(i, { percent: e.target.value })} />
          <Field label="Còn lại" inputMode="numeric" disabled={r.kind === 'nothing'} value={r.stock} onChange={e => update(i, { stock: e.target.value })} placeholder="Không giới hạn" />
          <Button variant="ghost" aria-label={`Xoá ô ${r.name}`} onClick={() => onChange(rows.filter((_, j) => j !== i))}>✕</Button>
        </div>
      ))}
    </>
  );
}
