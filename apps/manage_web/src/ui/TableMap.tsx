import type { TableRow } from '../api';
import { money } from '../format';

/** Trạng thái màu của một ô bàn trên sơ đồ quầy. */
export type TileState = 'free' | 'playing' | 'prepaid' | 'prepaid-over';

export const TILE_LABEL: Record<TileState, string> = {
  free: 'Trống',
  playing: 'Đang chơi',
  prepaid: 'Đã trả trước',
  'prepaid-over': 'Hết tiền trả trước',
};

/** Màu theo số liệu máy chủ: tổng tạm tính so với tiền khách đã trả trước. */
export function tileState(table: Pick<TableRow, 'session'>): TileState {
  const s = table.session;
  if (!s) return 'free';
  const prepaid = (s.prepaid ?? 0) + (s.deposit_paid ?? 0); // trả trước tại quầy + cọc lịch đặt
  if (prepaid <= 0) return 'playing';
  return s.amount_vnd >= prepaid ? 'prepaid-over' : 'prepaid';
}

/** "Bàn 7" → "07"; tên không kết thúc bằng số thì giữ nguyên. */
export function shortName(name: string): string {
  const m = /(\d+)\s*$/.exec(name);
  return m ? m[1].padStart(2, '0') : name;
}

export function localHm(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`;
}

export function TableTile({ table, ai, busy, onPick }:
  { table: TableRow; ai?: 'playing' | 'unbilled'; busy?: boolean; onPick: () => void }) {
  const state = tileState(table);
  const s = table.session;
  const short = shortName(table.name);
  const aiFlag = state === 'free' ? ai : undefined;
  const label = s
    ? `Tính tiền ${table.name}: ${TILE_LABEL[state]} từ ${localHm(s.started_at)}, tạm tính ${money(s.amount_vnd)}`
    : `Mở ${table.name}${aiFlag === 'unbilled' ? ': camera AI thấy đang chơi mà chưa mở' : ''}`;
  return (
    <button type="button" className="tile" data-state={state} data-ai={aiFlag} aria-label={label} aria-busy={busy || undefined}
      disabled={busy} onClick={onPick}>
      <span className={`tile-no${short.length > 3 ? ' is-text' : ''}`} aria-hidden="true">{short}</span>
      {s ? (
        <span className="tile-info" aria-hidden="true">
          <span className="num tile-start">{localHm(s.started_at)}</span>
          <span className="num tile-money">{money(s.amount_vnd)}</span>
        </span>
      ) : aiFlag ? (
        <span className="tile-ai" aria-hidden="true">{aiFlag === 'unbilled' ? 'AI: chưa mở' : 'AI: có người'}</span>
      ) : null}
    </button>
  );
}

export function TileLegend({ tables }: { tables: TableRow[] }) {
  const counts = new Map<TileState, number>();
  for (const t of tables) counts.set(tileState(t), (counts.get(tileState(t)) ?? 0) + 1);
  const order: TileState[] = ['playing', 'prepaid', 'prepaid-over', 'free'];
  return (
    <ul className="tile-legend" aria-label="Chú thích màu bàn">
      {order.filter(k => k === 'playing' || k === 'free' || counts.get(k)).map(k => (
        <li key={k} data-state={k}><span className="tile-dot" aria-hidden="true" />{TILE_LABEL[k]} <strong className="num">{counts.get(k) ?? 0}</strong></li>
      ))}
    </ul>
  );
}
