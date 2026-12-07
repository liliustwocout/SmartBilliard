import { useEffect, useState } from 'react';

/**
 * Bản thử chạy hoàn toàn trên trình duyệt: mở bàn, gọi món, thu tiền và xem báo cáo.
 * Không gọi máy chủ, không lưu gì. Giá và món là dữ liệu mẫu; thời gian là thời gian giả lập (bấm tua).
 */

export const DEMO_RATE = 60000; // đ/giờ, giá mẫu
export const DEMO_TABLES = 8;
export const DEMO_MENU = [
  { id: 'water', name: 'Nước suối', price: 10000 },
  { id: 'tea', name: 'Trà chanh', price: 15000 },
  { id: 'energy', name: 'Bò húc', price: 20000 },
  { id: 'noodle', name: 'Mì tôm trứng', price: 25000 },
] as const;
type MenuId = typeof DEMO_MENU[number]['id'];
const PRICE = Object.fromEntries(DEMO_MENU.map(m => [m.id, m.price])) as Record<MenuId, number>;
const NAME = Object.fromEntries(DEMO_MENU.map(m => [m.id, m.name])) as Record<MenuId, string>;

type Table = { name: string; seconds: number | null; items: Partial<Record<MenuId, number>> };
type Sale = { table: string; seconds: number; time: number; drink: number };
type Tab = 'tables' | 'bill' | 'report';
type Mode = 'confirm' | 'auto';


/** Tiền giờ tính theo từng giây, làm tròn tới đồng. */
export const timeMoney = (seconds: number) => Math.round((DEMO_RATE * seconds) / 3600);
export const drinkMoney = (items: Table['items']) =>
  (Object.entries(items) as [MenuId, number][]).reduce((sum, [id, qty]) => sum + PRICE[id] * qty, 0);
const money = (n: number) => `${n.toLocaleString('vi-VN')} ₫`;
const two = (n: number) => String(n).padStart(2, '0');
const clock = (s: number) => `${Math.floor(s / 3600)}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
const fresh = (): Table[] => Array.from({ length: DEMO_TABLES }, (_, i) => `Bàn ${i + 1}`).map(name => ({ name, seconds: null, items: {} }));

const STEPS: [Tab | 'open', string][] = [['open', 'Mở bàn'], ['bill', 'Gọi dịch vụ'], ['bill', 'Thu tiền'], ['report', 'Xem báo cáo']];

export function ShopDemo() {
  const [tables, setTables] = useState<Table[]>(fresh);
  const [sales, setSales] = useState<Sale[]>([]);
  const [sold, setSold] = useState<Partial<Record<MenuId, number>>>({});
  const [tab, setTab] = useState<Tab>('tables');
  const [current, setCurrent] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [mode, setMode] = useState<Mode>('confirm');
  const [pending, setPending] = useState<number | null>(null);

  const anyOpen = tables.some(t => t.seconds !== null);

  // Đồng hồ chạy thật: mỗi giây cộng một giây cho mọi bàn đang chơi.
  useEffect(() => {
    if (!anyOpen) return;
    const timer = setInterval(() => setTables(ts => ts.map(t => (t.seconds === null ? t : { ...t, seconds: t.seconds + 1 }))), 1000);
    return () => clearInterval(timer);
  }, [anyOpen]);
  const table = current === null ? null : tables[current];
  const step = sales.length > 0 && tab === 'report' ? 3 : table && drinkMoney(table.items) > 0 ? 2 : anyOpen ? 1 : 0;

  const update = (i: number, fn: (t: Table) => Table) => setTables(ts => ts.map((t, j) => (j === i ? fn(t) : t)));
  const openTable = (i: number, byAi = false) => {
    update(i, t => ({ ...t, seconds: 0, items: {} }));
    setCurrent(i);
    setPending(null);
    setNotice(`${byAi ? 'AI đã tự mở' : 'Đã mở'} ${tables[i].name}. Giá giờ chốt ${money(DEMO_RATE)} một giờ, tính theo giây.`);
  };
  const pick = (i: number) => {
    // Chủ quán tự bấm vào bàn trống tức là đã quyết định mở, không hỏi lại. Chỉ gợi ý từ camera mới cần xác nhận.
    if (tables[i].seconds === null) openTable(i);
    else { setCurrent(i); setTab('bill'); setNotice(''); }
  };
  // Giả lập camera thấy người chơi ở bàn trống đầu tiên. Chế độ xác nhận: hỏi chủ quán; chế độ AI: mở luôn.
  const cameraSees = () => {
    const i = tables.findIndex(t => t.seconds === null);
    if (i < 0) { setNotice('Bàn nào cũng đang chơi.'); return; }
    if (mode === 'auto') openTable(i, true);
    else { setPending(i); setNotice(''); }
  };
  const fastForward = () => {
    setTables(ts => ts.map(t => (t.seconds === null ? t : { ...t, seconds: t.seconds + 1800 })));
    setNotice('Đã tua thêm 30 phút cho mọi bàn đang chơi.');
  };
  const addItem = (id: MenuId, delta: number) => {
    if (current === null) return;
    update(current, t => {
      const qty = Math.max(0, (t.items[id] ?? 0) + delta);
      const items = { ...t.items, [id]: qty };
      if (qty === 0) delete items[id];
      return { ...t, items };
    });
  };
  const checkout = () => {
    if (current === null || !table || table.seconds === null) return;
    const sale = { table: table.name, seconds: table.seconds, time: timeMoney(table.seconds), drink: drinkMoney(table.items) };
    setSales(s => [sale, ...s]);
    setSold(prev => {
      const next = { ...prev };
      for (const [id, qty] of Object.entries(table.items) as [MenuId, number][]) next[id] = (next[id] ?? 0) + qty;
      return next;
    });
    update(current, t => ({ ...t, seconds: null, items: {} }));
    setCurrent(null);
    setTab('report');
    setNotice(`Đã thu ${money(sale.time + sale.drink)} cho ${sale.table}.`);
  };
  const reset = () => { setPending(null); setTables(fresh()); setSales([]); setSold({}); setCurrent(null); setTab('tables'); setNotice(''); };

  const total = sales.reduce((s, x) => s + x.time + x.drink, 0);
  const totalTime = sales.reduce((s, x) => s + x.time, 0);
  const best = (Object.entries(sold) as [MenuId, number][]).sort((a, b) => b[1] - a[1]);

  return (
    <div className="demo" aria-label="Thử quản lý quán với dữ liệu mẫu" role="region">
      <div className="demo-bar">
        <strong>Thử quản lý quán</strong>
        <button type="button" className="demo-link" onClick={reset}>Làm lại</button>
      </div>
      <ol className="demo-steps" aria-label="Các bước">
        {STEPS.map(([, label], i) => <li key={label} className={i < step ? 'done' : i === step ? 'now' : undefined} aria-current={i === step ? 'step' : undefined}>{label}</li>)}
      </ol>
      <div className="demo-body">
        {tab === 'tables' && (
          <>
            <div className="demo-mode" role="radiogroup" aria-label="Cách mở bàn">
              {([['confirm', 'Chủ quán xác nhận'], ['auto', 'AI tự mở bàn']] as [Mode, string][]).map(([id, label]) => (
                <button key={id} type="button" role="radio" aria-checked={mode === id} onClick={() => { setMode(id); setPending(null); }}>{label}</button>
              ))}
            </div>
            {pending !== null && (
              <div className="demo-confirm" role="alertdialog" aria-label={`Xác nhận mở ${tables[pending].name}`}>
                <p>Camera thấy có người chơi ở {tables[pending].name}. Mở bàn?</p>
                <div className="demo-actions">
                  <button type="button" className="btn btn-secondary" onClick={() => setPending(null)}>Huỷ</button>
                  <button type="button" className="btn btn-primary" onClick={() => openTable(pending)}>Xác nhận mở bàn</button>
                </div>
              </div>
            )}
            <ul className="demo-tables">
              {tables.map((t, i) => (
                <li key={t.name}>
                  <button type="button" className={t.seconds === null ? 'free' : 'busy'} onClick={() => pick(i)}
                    aria-label={t.seconds === null ? `Mở ${t.name}` : `Xem hoá đơn ${t.name}`}>
                    <strong>{t.name}</strong>
                    {t.seconds === null
                      ? <span>Trống, bấm để mở</span>
                      : <><span>Đang chơi {clock(t.seconds)}</span><span className="demo-sum">{money(timeMoney(t.seconds) + drinkMoney(t.items))}</span></>}
                  </button>
                </li>
              ))}
            </ul>
            <div className="demo-actions">
              <button type="button" className="btn btn-secondary" onClick={cameraSees}>Giả lập camera thấy khách</button>
              <button type="button" className="btn btn-secondary" disabled={!anyOpen} onClick={fastForward}>Tua +30 phút</button>
              {sales.length > 0 && <button type="button" className="btn btn-secondary" onClick={() => setTab('report')}>Xem báo cáo</button>}
            </div>
          </>
        )}

        {tab === 'bill' && (!table || table.seconds === null ? (
          <p className="demo-empty">Chưa chọn bàn nào. Vào <button type="button" className="demo-link" onClick={() => setTab('tables')}>Sơ đồ bàn</button> để mở một bàn trước.</p>
        ) : (
          <>
            <p className="demo-head">{table.name} · đã chơi {clock(table.seconds)}</p>
            <ul className="demo-menu">
              {DEMO_MENU.map(m => (
                <li key={m.id}>
                  <span>{m.name}<small>{money(m.price)}</small></span>
                  <span className="demo-qty">
                    <button type="button" aria-label={`Bớt ${m.name}`} disabled={!table.items[m.id]} onClick={() => addItem(m.id, -1)}>−</button>
                    <output aria-label={`Số ${m.name}`}>{table.items[m.id] ?? 0}</output>
                    <button type="button" aria-label={`Thêm ${m.name}`} onClick={() => addItem(m.id, 1)}>+</button>
                  </span>
                </li>
              ))}
            </ul>
            <dl className="bill-sheet">
              <div><dt>Tiền giờ ({clock(table.seconds)})</dt><dd>{money(timeMoney(table.seconds))}</dd></div>
              <div><dt>Tiền dịch vụ</dt><dd>{money(drinkMoney(table.items))}</dd></div>
              <div className="bill-total"><dt>Tổng</dt><dd>{money(timeMoney(table.seconds) + drinkMoney(table.items))}</dd></div>
            </dl>
            <div className="demo-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setTab('tables')}>Về sơ đồ bàn</button>
              <button type="button" className="btn btn-secondary" onClick={fastForward}>Tua +30 phút</button>
              <button type="button" className="btn btn-primary" onClick={checkout}>Thu tiền</button>
            </div>
          </>
        ))}

        {tab === 'report' && (sales.length === 0 ? (
          <p className="demo-empty">Chưa có hoá đơn nào. Mở một bàn, gọi món rồi thu tiền để thấy doanh thu ở đây.</p>
        ) : (
          <>
            <div className="demo-kpis">
              <div><span>Doanh thu</span><strong>{money(total)}</strong></div>
              <div><span>Lượt chơi</span><strong>{sales.length}</strong></div>
            </div>
            <div className="demo-split" aria-label={`Tiền giờ ${money(totalTime)}, tiền dịch vụ ${money(total - totalTime)}`}>
              <span style={{ flexGrow: totalTime || 0.0001 }}>Tiền giờ</span>
              <span style={{ flexGrow: total - totalTime || 0.0001 }}>Dịch vụ</span>
            </div>
            <ul className="demo-sales">
              {sales.map((s, i) => <li key={i}><span>{s.table} · {clock(s.seconds)}</span><strong>{money(s.time + s.drink)}</strong></li>)}
            </ul>
            {best.length > 0 && <p className="demo-best">Dịch vụ bán chạy: {best.slice(0, 2).map(([id, qty]) => `${NAME[id]} (${qty})`).join(', ')}</p>}
            <div className="demo-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setTab('tables')}>Về sơ đồ bàn</button>
            </div>
          </>
        ))}
      </div>

      <p className="demo-notice" aria-live="polite">{notice}</p>
      <p className="bill-note">Bản thử chạy trên trình duyệt với dữ liệu mẫu, không lưu lại. Đồng hồ chạy theo giây, nút tua để thấy nhanh. Giá {money(DEMO_RATE)} một giờ, tính theo từng giây. Camera ở đây cũng là giả lập.</p>
    </div>
  );
}
