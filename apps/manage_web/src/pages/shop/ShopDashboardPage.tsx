import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api } from '../../api';
import type { CustomerRow, ItemLine, MyAttendanceStatus, Page, PaymentMethod, ProductRow, Revenue, SessionView, TableRow, TablesResponse } from '../../api';
import { useAuth } from '../../auth';
import { aiTableStates } from '../../cameraAi';
import type { AiTableState } from '../../cameraAi';
import { useCameraAiContext } from '../../cameraAiContext';
import { duration, money } from '../../format';
import { hasPermission } from '../../staffMeta';
import { useLoad } from '../../useLoad';
import { useNow } from '../../useNow';
import { CameraAiPanel } from '../../ui/CameraAiPanel';
import { Badge, Button, Card, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, useToast } from '../../ui/components';
import { Combobox } from '../../ui/Combobox';
import { InvoiceDialog } from '../../ui/InvoiceDialog';
import { MascotHints } from '../../ui/MascotHints';
import { localHm, TableTile, TileLegend } from '../../ui/TableMap';
import { TYPE_LABEL } from './TablesManagePage';

const POLL_MS = 5000;
const EMPTY_AI_STATES = new Map<number, AiTableState>();


const PREPAY_PRESETS = [0, 10000, 20000, 30000, 50000];

/** Chọn tiền khách trả trước khi mở bàn: mức có sẵn hoặc tự nhập. */
function PrepayPicker({ value, onChange }: { value: string; onChange: (next: string) => void }) {
  const preset = PREPAY_PRESETS.map(String).includes(value || '0');
  return (
    <fieldset className="method prepay">
      <legend>Trả trước</legend>
      <div className="segmented prepay-options">
        {PREPAY_PRESETS.map(amount => (
          <label key={amount} data-selected={(value || '0') === String(amount) || undefined}>
            <input type="radio" name="prepay" className="sr-only" checked={(value || '0') === String(amount)} onChange={() => onChange(String(amount))} />
            <span className="num">{amount === 0 ? 'Không' : money(amount)}</span>
          </label>
        ))}
      </div>
      <Field label="Số tiền khác (₫)" inputMode="numeric" placeholder="Ví dụ 100000" value={preset ? '' : value}
        onChange={e => onChange(e.target.value.replace(/\D/g, ''))} />
    </fieldset>
  );
}

const PAY_ICON = (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <rect x="2.5" y="6" width="19" height="12" rx="2" /><circle cx="12" cy="12" r="2.6" /><path d="M6 9.5v5M18 9.5v5" />
  </svg>
);
const MOVE_ICON = (
  <svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M4 8h14l-3.5-3.5M20 16H6l3.5 3.5" />
  </svg>
);

function CheckoutDialog({ venueId, table, tables, canCheckout, canOperate, canVoid, canBackdate, onClose, onDone, onChanged }:
  { venueId: number; table: TableRow | null; tables: TableRow[]; canCheckout: boolean; canOperate: boolean; canVoid: boolean; canBackdate: boolean; onClose: () => void; onDone: (paidSessionId: string | null) => void; onChanged: () => void }) {
  const toast = useToast();
  const [quote, setQuote] = useState<SessionView | null>(null);
  const [products, setProducts] = useState<ProductRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [error, setError] = useState('');
  const [method, setMethod] = useState<PaymentMethod>('cash');
  const [mode, setMode] = useState<'pay' | 'void' | 'move'>('pay');
  const [moveTo, setMoveTo] = useState<number | null>(null);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [menuQuery, setMenuQuery] = useState('');
  const [voucherId, setVoucherId] = useState('');
  const [startTime, setStartTime] = useState('');
  const [prepaidInput, setPrepaidInput] = useState('');
  const sessionId = table?.session?.id;
  const freeTables = tables.filter(t => t.status === 'ACTIVE' && !t.session && t.id !== table?.id);
  const moveTarget = freeTables.find(t => t.id === moveTo) ?? null;
  const base = `/venues/${venueId}/sessions/${sessionId}`;
  const needle = menuQuery.trim().toLowerCase();
  const shownProducts = needle ? products.filter(p => p.name.toLowerCase().includes(needle)) : products;

  const refresh = useCallback(async (voucher = voucherId) => {
    if (!sessionId) return;
    setQuote(await api<SessionView>(`/venues/${venueId}/sessions/${sessionId}/quote${voucher ? `?voucher_id=${voucher}` : ''}`));
  }, [venueId, sessionId, voucherId]);

  useEffect(() => {
    setQuote(null); setError(''); setMode('pay'); setReason(''); setMethod('cash'); setMenuQuery(''); setVoucherId('');
    if (!sessionId) return;
    let cancelled = false;
    Promise.all([
      api<SessionView>(`/venues/${venueId}/sessions/${sessionId}/quote`),
      api<ProductRow[]>(`/venues/${venueId}/products`),
      api<Page<CustomerRow>>(`/venues/${venueId}/customers?limit=200`),
    ]).then(([q, p, c]) => { if (!cancelled) { setQuote(q); setStartTime(localHm(q.started_at)); setPrepaidInput(String(q.prepaid ?? 0)); setProducts(p.filter(x => x.status === 'ACTIVE')); setCustomers(c.items.filter(x => x.status === 'ACTIVE')); } })
      .catch(reason => { if (!cancelled) setError((reason as Error).message); });
    return () => { cancelled = true; };
  }, [venueId, sessionId]);

  async function guarded(work: () => Promise<void>) {
    setBusy(true); setError('');
    try { await work(); } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  const addItem = (id: number) => guarded(async () => {
    await api<{ items: ItemLine[] }>(`${base}/items`, { body: { product_id: id, quantity: 1 } });
    await refresh();
  });
  const removeItem = (item: ItemLine) => guarded(async () => { await api(`${base}/items/${item.id}`, { method: 'DELETE' }); await refresh(); });
  /** −1 / +1 trên món đã gọi; về 0 thì máy chủ bỏ dòng món. */
  const setQty = (item: ItemLine, quantity: number) => guarded(async () => {
    await api(`${base}/items/${item.id}`, { method: 'PATCH', body: { quantity: Math.max(0, quantity) } });
    await refresh();
  });
  const setCustomer = (value: string) => guarded(async () => {
    await api(`${base}/customer`, { method: 'PATCH', body: { customer_id: value ? Number(value) : null } });
    setVoucherId('');
    await refresh('');
  });

  const saveStart = () => guarded(async () => {
    const match = /^(\d{2}):(\d{2})$/.exec(startTime);
    if (!match) throw new Error('Nhập giờ bắt đầu dạng giờ:phút.');
    const when = new Date();
    when.setHours(Number(match[1]), Number(match[2]), 0, 0);
    if (when.getTime() > Date.now()) when.setDate(when.getDate() - 1); // giờ lớn hơn hiện tại → hiểu là hôm qua
    await api(`${base}/start`, { method: 'PATCH', body: { started_at: when.toISOString() } });
    toast('success', `Đã chỉnh giờ bắt đầu ${table?.name ?? ''}.`);
    await refresh();
    onChanged();
  });

  const savePrepaid = (amount: number) => guarded(async () => {
    if (!Number.isInteger(amount) || amount < 0) throw new Error('Tiền trả trước phải là số nguyên không âm.');
    await api(`${base}/prepaid`, { method: 'PATCH', body: { amount } });
    setPrepaidInput(String(amount));
    toast('success', `Đã ghi trả trước ${money(amount)} · ${table?.name ?? ''}.`);
    await refresh();
    onChanged();
  });

  const moveSession = () => guarded(async () => {
    if (!sessionId || !moveTarget) return;
    await api<SessionView>(`${base}/move`, { body: { table_id: moveTarget.id } });
    toast('success', `Đã chuyển ${table?.name ?? ''} sang ${moveTarget.name}.`);
    onDone(null);
  });

  const confirm = () => guarded(async () => {
    if (!sessionId) return;
    if (mode === 'pay') {
      const result = await api<SessionView>(`${base}/checkout`, { body: { payment_method: method, voucher_id: voucherId ? Number(voucherId) : null } });
      toast('success', (result.change_due ?? 0) > 0
        ? `Đã trả lại khách ${money(result.change_due ?? 0)} · ${table?.name}.`
        : `Đã thu ${money(result.collect_now ?? result.amount_due)} · ${table?.name}.`);
      onDone(sessionId);
    } else {
      await api(`${base}/void`, { body: { reason } });
      toast('success', `Đã huỷ phiên ${table?.name}.`);
      onDone(null);
    }
  });

  return (
    <Modal open={table !== null}
      title={mode === 'pay' ? `Chi tiết ${table?.name ?? ''}` : mode === 'move' ? `Chuyển ${table?.name ?? ''} sang bàn khác` : `Huỷ phiên ${table?.name ?? ''}`}
      onClose={onClose}
      actions={mode === 'pay' ? (
        (canCheckout || canOperate) ? (
          <div className="checkout-actions">
            {canCheckout && (
              <Button variant="primary" className="checkout-pay" loading={busy} disabled={!quote} onClick={() => void confirm()}>
                {PAY_ICON}
                <span>{!quote ? 'Thanh toán' : (quote.change_due ?? 0) > 0 ? `Thanh toán · trả lại ${money(quote.change_due ?? 0)}` : `Thanh toán ${money(quote.collect_now ?? quote.amount_due)}`}</span>
              </Button>
            )}
            {canOperate && (
              <Button variant="secondary" className="checkout-move" disabled={busy || !quote} onClick={() => { setMoveTo(null); setMode('move'); }}>
                {MOVE_ICON}<span>Chuyển bàn</span>
              </Button>
            )}
          </div>
        ) : <Button variant="ghost" onClick={onClose}>Đóng</Button>
      ) : mode === 'move' ? (
        <>
          <Button variant="ghost" onClick={() => setMode('pay')}>Quay lại</Button>
          <Button variant="primary" loading={busy} disabled={!moveTarget} onClick={() => void moveSession()}>
            {moveTarget ? `Chuyển sang ${moveTarget.name}` : 'Chọn bàn'}
          </Button>
        </>
      ) : (
        <>
          <Button variant="ghost" onClick={() => setMode('pay')}>Quay lại</Button>
          <Button variant="danger" loading={busy} disabled={!quote || reason.trim().length < 3} onClick={() => void confirm()}>
            Huỷ phiên
          </Button>
        </>
      )}>
      {!quote && !error && <Skeleton height={72} />}
      {quote && mode === 'pay' && (
        <>
          <section className="checkout-hero" aria-label="Cần thu">
            <span className="checkout-label">{(quote.change_due ?? 0) > 0 ? 'Trả lại khách' : 'Cần thu'}</span>
            <strong className="num checkout-due" data-testid="quote-amount">
              {money((quote.change_due ?? 0) > 0 ? quote.change_due ?? 0 : quote.collect_now ?? quote.amount_due)}
            </strong>
            <p className="checkout-meta">
              <span>{table?.name ?? quote.table_name}</span>
              <span aria-hidden="true">·</span>
              <span className="num">{duration(quote.elapsed_seconds)}</span>
            </p>
            {(quote.deposit_applied > 0 || quote.voucher_discount > 0 || (quote.prepaid ?? 0) > 0) && (
              <div className="checkout-deductions">
                {quote.deposit_applied > 0 && (
                  <span data-testid="deposit-applied">Đã cọc (mô phỏng) − {money(quote.deposit_applied)}</span>
                )}
                {quote.voucher_discount > 0 && (
                  <span data-testid="voucher-discount">Voucher − {money(quote.voucher_discount)}</span>
                )}
                {(quote.prepaid ?? 0) > 0 && (
                  <span data-testid="prepaid-applied">Đã trả trước − {money(quote.prepaid ?? 0)}</span>
                )}
              </div>
            )}
          </section>

          <dl className="credentials checkout-breakdown">
            <dt>Tiền giờ</dt><dd className="num">{quote.billable_minutes} phút × {money(quote.rate_snapshot)}/giờ = {money(quote.table_amount)}</dd>
            <dt>Dịch vụ</dt><dd className="num" data-testid="items-amount">{money(quote.items_amount)}</dd>
            {quote.voucher_discount > 0 && <><dt>Voucher</dt><dd className="num">− {money(quote.voucher_discount)}</dd></>}
            <dt>Tổng hoá đơn</dt><dd className="num" data-testid="quote-total">{money(quote.amount_vnd)}</dd>
            {quote.deposit_applied > 0 && <><dt>Đã cọc (mô phỏng)</dt><dd className="num">− {money(quote.deposit_applied)}</dd></>}
            {(quote.prepaid ?? 0) > 0 && <><dt>Khách trả trước</dt><dd className="num">− {money(quote.prepaid ?? 0)}</dd></>}
          </dl>

          {canCheckout && (
            <div className="prepaid-edit">
              <Field label="Tiền trả trước (₫)" inputMode="numeric" value={prepaidInput} onChange={e => setPrepaidInput(e.target.value.replace(/\D/g, ''))}
                hint="Khách nộp thêm thì bấm nhanh hoặc sửa số rồi bấm Lưu." />
              <div className="prepaid-quick">
                {[10000, 20000, 50000].map(add => (
                  <Button key={add} size="sm" variant="secondary" disabled={busy} onClick={() => void savePrepaid((quote.prepaid ?? 0) + add)}>+{money(add)}</Button>
                ))}
                <Button size="sm" disabled={busy || prepaidInput === String(quote.prepaid ?? 0)} onClick={() => void savePrepaid(Number(prepaidInput || '0'))}>Lưu</Button>
              </div>
            </div>
          )}

          <div className="stack" style={{ gap: 'var(--space-2)' }}>
            <strong>Dịch vụ đã gọi</strong>
            {(quote.items ?? []).length === 0 ? <p className="muted">Chưa gọi món nào.</p> : (
              <ul className="item-list">
                {(quote.items ?? []).map(item => (
                  <li key={item.id} className="item-row">
                    <span className="item-row-name">{item.name}<small className="num">{money(item.unit_price)}</small></span>
                    <span className="stepper" role="group" aria-label={`Số lượng ${item.name}`}>
                      <button type="button" aria-label={`Bớt 1 ${item.name}`} disabled={busy} onClick={() => void setQty(item, item.quantity - 1)}>−</button>
                      <span className="num" aria-live="polite">{item.quantity}</span>
                      <button type="button" aria-label={`Thêm 1 ${item.name} đã gọi`} disabled={busy || item.quantity >= 99} onClick={() => void setQty(item, item.quantity + 1)}>+</button>
                    </span>
                    <span className="num item-row-amount">{money(item.amount)}</span>
                    <Button size="sm" variant="ghost" aria-label={`Bỏ ${item.name}`} disabled={busy} onClick={() => void removeItem(item)}>✕</Button>
                  </li>
                ))}
              </ul>
            )}
            <div className="menu-pick">
              <div className="menu-pick-head">
                <strong>Gọi món</strong>
                <span className="muted">{products.length} món</span>
              </div>
              {products.length > 8 && (
                <Field label="Tìm món" type="search" placeholder="Gõ tên món…" value={menuQuery} onChange={e => setMenuQuery(e.target.value)} />
              )}
              {products.length === 0 ? <p className="muted">Menu trống. Chủ quán thêm món ở mục Menu.</p> : (
                <ul className="menu-pick-list" aria-label="Danh sách món">
                  {shownProducts.map(p => {
                    const ordered = (quote.items ?? []).find(i => i.product_id === p.id)?.quantity ?? 0;
                    return (
                      <li key={p.id}>
                        <button type="button" className="menu-pick-row" disabled={busy} aria-label={`Thêm 1 ${p.name}`} onClick={() => void addItem(p.id)}>
                          <span className="menu-pick-name">{p.name}<small className="num">{money(p.price)}</small></span>
                          {ordered > 0 && <span className="menu-pick-qty num" aria-hidden="true">×{ordered}</span>}
                          <span className="menu-pick-plus" aria-hidden="true">+</span>
                        </button>
                      </li>
                    );
                  })}
                  {shownProducts.length === 0 && <li className="muted menu-pick-none">Không có món nào khớp “{menuQuery}”.</li>}
                </ul>
              )}
            </div>
          </div>

          <Combobox label="Khách (không bắt buộc)" value={quote.customer_id ? String(quote.customer_id) : ''} onChange={value => void setCustomer(value)}
            emptyLabel="Khách vãng lai" placeholder="Gõ tên hoặc số điện thoại…" disabled={busy}
            options={customers.map(c => ({ value: String(c.id), label: c.display_name, hint: c.login }))} />

          {canCheckout ? (
            <>
              {(quote.available_vouchers ?? []).length > 0 && (
                <SelectField label="Voucher của khách" value={voucherId} onChange={e => { setVoucherId(e.target.value); void guarded(() => refresh(e.target.value)); }}>
                  <option value="">Không dùng voucher</option>
                  {(quote.available_vouchers ?? []).map(v => <option key={v.id} value={v.id}>{v.label} · {v.code}</option>)}
                </SelectField>
              )}

              <fieldset className="method">
                <legend>Hình thức thanh toán</legend>
                <div className="segmented">
                  {([['cash', 'Tiền mặt'], ['transfer', 'Chuyển khoản']] as const).map(([value, label]) => (
                    <label key={value} data-selected={method === value || undefined}>
                      <input type="radio" name="method" className="sr-only" checked={method === value} onChange={() => setMethod(value)} />
                      <span>{label}</span>
                    </label>
                  ))}
                </div>
              </fieldset>
              <p className="muted">Số tiền chốt tại thời điểm bạn xác nhận (tiền giờ có thể tăng thêm vài giây).</p>
            </>
          ) : (
            <p className="muted">Tài khoản của bạn chỉ hỗ trợ mở bàn và gọi dịch vụ. Liên hệ thu ngân hoặc chủ quán để thanh toán.</p>
          )}

          {canBackdate ? (
            <details className="disclosure">
              <summary>Sửa giờ bắt đầu</summary>
              <div className="disclosure-body">
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <div style={{ width: 140 }}><Field label="Giờ bắt đầu" type="time" value={startTime} onChange={e => setStartTime(e.target.value)} /></div>
                  <Button disabled={busy || !startTime || startTime === localHm(quote.started_at)} onClick={() => void saveStart()}>Lưu giờ</Button>
                </div>
                <p className="muted">Dùng khi quên mở bàn đúng lúc (tối đa lùi 24 giờ).</p>
              </div>
            </details>
          ) : (
            <p className="muted">Bắt đầu lúc <strong className="num">{localHm(quote.started_at)}</strong> · chỉ chủ quán chỉnh được giờ.</p>
          )}

          {canVoid && (
            <div className="checkout-danger-zone">
              <button type="button" className="danger-link" onClick={() => setMode('void')}>
                Huỷ phiên mở nhầm…
              </button>
            </div>
          )}
        </>
      )}
      {quote && mode === 'move' && (
        <>
          <p className="muted">Giữ nguyên giờ bắt đầu, món đã gọi và tiền trả trước. Giá giờ vẫn là <strong className="num">{money(quote.rate_snapshot)}/giờ</strong> như lúc mở bàn.</p>
          {freeTables.length === 0 ? <p className="muted">Không còn bàn trống.</p> : (
            <div className="move-grid" role="radiogroup" aria-label="Chọn bàn trống">
              {freeTables.map(t => (
                <button key={t.id} type="button" role="radio" aria-checked={moveTo === t.id} className="move-tile" onClick={() => setMoveTo(t.id)}>
                  <strong>{t.name}</strong>
                  <small className="num">{money(t.hourly_rate)}/giờ</small>
                </button>
              ))}
            </div>
          )}
        </>
      )}
      {mode === 'void' && (
        <>
          <p className="muted">Phiên bị huỷ sẽ không tính tiền (kể cả dịch vụ đã gọi) và không hoàn tác được. Chỉ dùng khi mở nhầm bàn.</p>
          <Field label="Lý do huỷ" value={reason} onChange={e => setReason(e.target.value)} placeholder="Ví dụ: mở nhầm bàn" />
        </>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
    </Modal>
  );
}

export function ShopDashboardPage() {
  const { state } = useAuth();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isOwner = user?.role === 'owner';
  const isStaff = user?.role === 'staff';
  const canOperate = hasPermission(user, 'operate_tables');
  const canCheckout = hasPermission(user, 'checkout');
  const canVoid = hasPermission(user, 'void_session');
  const canBackdate = hasPermission(user, 'backdate_session');
  const canTodayRev = hasPermission(user, 'view_today_revenue');

  const tables = useLoad(() => api<TablesResponse>(`/venues/${venueId}/tables`), [venueId]);
  const revenue = useLoad(
    async () => (canTodayRev && venueId ? api<Revenue>(`/venues/${venueId}/revenue/today`) : null),
    [venueId, canTodayRev],
  );
  const myShift = useLoad(
    async () => (isStaff && venueId ? api<MyAttendanceStatus>(`/venues/${venueId}/my/attendance/status`).catch(() => null) : null),
    [venueId, isStaff],
  );
  const [checkout, setCheckout] = useState<TableRow | null>(null);
  const [invoiceFor, setInvoiceFor] = useState<string | null>(null);
  const [opening, setOpening] = useState<number | null>(null);
  const [toOpen, setToOpen] = useState<TableRow | null>(null);
  const [prepay, setPrepay] = useState('0');
  const [shiftBusy, setShiftBusy] = useState(false);
  const now = useNow(1000);
  const fetchedAt = useMemo(() => Date.now(), [myShift.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const cameraAi = useCameraAiContext();
  const visible = useMemo(() => (tables.data?.tables ?? []).filter(t => t.status === 'ACTIVE'), [tables.data]);
  const visibleIds = useMemo(() => visible.map(t => t.id), [visible]);
  const aiStates = useMemo(() => {
    if (!cameraAi) return EMPTY_AI_STATES;
    if (cameraAi.tablesLoaded) return cameraAi.aiStates;
    return aiTableStates(cameraAi.snapshot, visibleIds, cameraAi.tableMap);
  }, [cameraAi, visibleIds]);

  const lastCameraVersion = useRef(cameraAi?.tablesVersion ?? 0);
  useEffect(() => {
    const nextVersion = cameraAi?.tablesVersion ?? 0;
    if (nextVersion !== lastCameraVersion.current) {
      lastCameraVersion.current = nextVersion;
      tables.reload();
      revenue.reload();
    }
  }, [cameraAi?.tablesVersion, tables.reload, revenue.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const timer = setInterval(() => { if (!document.hidden) { tables.reload(); revenue.reload(); } }, POLL_MS);
    return () => clearInterval(timer);
  }, [tables.reload, revenue.reload]); // eslint-disable-line react-hooks/exhaustive-deps

  async function quickClock(action: 'in' | 'out') {
    setShiftBusy(true);
    try {
      await api(`/venues/${venueId}/my/attendance/clock-${action}`, { body: {} });
      toast('success', action === 'in' ? 'Đã chấm công vào ca.' : 'Đã chấm công tan ca.');
      myShift.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setShiftBusy(false);
    }
  }

  async function openTable(table: TableRow) {
    const prepaid = Number(prepay || '0');
    if (!Number.isInteger(prepaid) || prepaid < 0) { toast('error', 'Tiền trả trước phải là số nguyên không âm.'); return; }
    setOpening(table.id);
    try {
      await api(`/venues/${venueId}/tables/${table.id}/open`, { body: prepaid > 0 ? { prepaid } : {} });
      toast('success', prepaid > 0 ? `Đã mở ${table.name}, khách trả trước ${money(prepaid)}.` : `Đã mở ${table.name}.`);
    } catch (failure) {
      toast('error', (failure as Error).message); // 409 = bàn vừa được mở ở nơi khác: tải lại để thấy phiên đó
    } finally { setOpening(null); setToOpen(null); tables.reload(); cameraAi?.reloadTables(); }
  }

  if (tables.error && !tables.data) return <Card><ErrorState message={tables.error} onRetry={tables.reload} /></Card>;

  const renderTables = (aiStates: Map<number, AiTableState>) => (
    !tables.data ? <div className="tile-grid"><Skeleton height={104} /><Skeleton height={104} /><Skeleton height={104} /></div>
      : visible.length === 0 ? (
        <Card><EmptyState title="Quán chưa có bàn nào"
          description={isOwner ? 'Thêm bàn và đặt giá giờ để bắt đầu mở bàn, tính giờ.' : 'Nhờ chủ quán thêm bàn trước khi mở phiên.'}
          action={isOwner ? <a className="btn btn-primary" href="#/tables">Thêm bàn</a> : undefined} /></Card>
      ) : (
        <section className="tile-map" aria-label="Sơ đồ bàn">
          <TileLegend tables={visible} />
          <div className="tile-grid">
            {visible.map(table => (
              <TableTile key={table.id} table={table} ai={aiStates.get(table.id)} busy={opening === table.id}
                onPick={() => { if (!canOperate) return; if (table.session) setCheckout(table); else { setPrepay('0'); setToOpen(table); } }} />
            ))}
          </div>
        </section>
      )
  );

  return (
    <>
      <MascotHints />
      <div className="page-head">
        <h1>Tổng quan bàn</h1>
        {canTodayRev && (
          <Card flat className="revenue">
            <span className="muted">Doanh thu hôm nay</span>
            <span className="num revenue-amount" data-testid="revenue-today">{money(revenue.data?.total_vnd ?? 0)}</span>
            <span className="muted revenue-count" data-short={`${revenue.data?.session_count ?? 0} phiên`}>{revenue.data?.session_count ?? 0} phiên đã thanh toán</span>
          </Card>
        )}
      </div>

      {isStaff && myShift.data?.is_staff && (
        <Card flat>
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div className="row">
              {myShift.data.active_log ? (
                <>
                  <Badge tone="ok">Đang trong ca</Badge>
                  <span className="num">
                    {duration(myShift.data.active_log.elapsed_seconds + Math.max(0, (now - fetchedAt) / 1000))}
                  </span>
                  {myShift.data.active_log.shift_name && <span className="muted">· {myShift.data.active_log.shift_name}</span>}
                </>
              ) : (
                <>
                  <Badge tone={myShift.data.require_clock_in_to_operate ? 'warn' : 'neutral'}>Chưa vào ca</Badge>
                  <span className="muted">
                    {myShift.data.require_clock_in_to_operate
                      ? 'Quán yêu cầu chấm công vào ca trước khi thao tác bàn.'
                      : 'Bấm Vào ca khi bắt đầu trực.'}
                  </span>
                </>
              )}
            </div>
            <div className="row">
              <a className="btn btn-ghost btn-sm" href="#/my-shifts">Ca &amp; chấm công</a>
              {myShift.data.active_log ? (
                <Button size="sm" variant="secondary" loading={shiftBusy} onClick={() => void quickClock('out')}>Tan ca</Button>
              ) : (
                <Button size="sm" variant="primary" loading={shiftBusy} onClick={() => void quickClock('in')}>Vào ca</Button>
              )}
            </div>
          </div>
        </Card>
      )}

      {cameraAi && <CameraAiPanel />}
      {renderTables(aiStates)}
      <Modal open={toOpen !== null} title={`Mở ${toOpen?.name ?? ''}`} onClose={() => setToOpen(null)}
        actions={<Button variant="primary" size="lg" block loading={toOpen !== null && opening === toOpen.id}
          onClick={() => { if (toOpen) void openTable(toOpen); }}>Bắt đầu chơi</Button>}>
        {toOpen && (
          <>
            <p className="open-sheet-info">
              <strong>{toOpen.name}</strong>
              <span className="muted">{TYPE_LABEL[toOpen.table_type]} · <span className="num">{money(toOpen.hourly_rate)}/giờ</span></span>
            </p>
            {canCheckout && <PrepayPicker value={prepay} onChange={setPrepay} />}
            <p className="muted">Giờ bắt đầu lấy theo máy chủ lúc bạn bấm.</p>
          </>
        )}
      </Modal>
      <CheckoutDialog venueId={venueId} table={checkout} tables={visible} canCheckout={canCheckout} canOperate={canOperate} canVoid={canVoid} canBackdate={canBackdate} onClose={() => setCheckout(null)}
        onChanged={() => { tables.reload(); cameraAi?.reloadTables(); }}
        onDone={paidId => { setCheckout(null); tables.reload(); revenue.reload(); cameraAi?.reloadTables(); if (paidId && canCheckout) setInvoiceFor(paidId); }} />
      <InvoiceDialog venueId={venueId} sessionId={invoiceFor} onClose={() => setInvoiceFor(null)} />
    </>
  );
}
