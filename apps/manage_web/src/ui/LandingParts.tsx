import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { Art } from './Illustrations';
import type { ArtName } from './Illustrations';

export type Item = [art: ArtName, title: string, text: string];

type StoryProps = {
  items: Item[];
  children?: ReactNode;
  /** Tiền tố id để hai câu chuyện trên cùng trang không trùng id. */
  id: string;
  listLabel: string;
  /** 'ledger': trang giấy kẻ dòng (vấn đề). 'stage': ảnh lớn gần kín màn, đánh số bước (quy trình). */
  variant?: 'ledger' | 'stage';
  onDone?: () => void;
  doneLabel?: string;
};

/** Chọn từng mục trong danh sách hoặc bấm Trước/Tiếp để đổi hình. */
export function ScrollStory({ items, children, id, listLabel, variant = 'ledger', onDone, doneLabel }: StoryProps) {
  const [open, setOpen] = useState(0);
  const prev = useRef(0);
  const dir = open >= prev.current ? 'next' : 'prev';
  useEffect(() => { prev.current = open; }, [open]);
  const list = useRef<HTMLDivElement>(null);
  const [hl, setHl] = useState<{ top: number; height: number } | null>(null);
  // Thanh tô sáng trượt tới dòng đang chọn thay vì nhảy cứng.
  useLayoutEffect(() => {
    const measure = () => {
      const btn = list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[open];
      if (btn) setHl({ top: btn.offsetTop, height: btn.offsetHeight });
    };
    measure();
    window.addEventListener('resize', measure);
    return () => window.removeEventListener('resize', measure);
  }, [open]);
  const n = items.length;
  const steps = variant === 'stage';
  const go = (i: number) => setOpen((i + n) % n);

  const [art, title, text] = items[open];
  return (
    <div className={`ledger-track story-${variant}`}>
      <div className="ledger">
        <div className="landing-head">
          {children}
          <div className="ledger-list" ref={list} role="tablist" aria-label={listLabel} aria-orientation="vertical">
            {hl && <span className="ledger-hl" aria-hidden="true" style={{ transform: `translateY(${hl.top}px)`, height: hl.height }} />}
            {items.map(([, name], i) => (
              <button key={name} type="button" role="tab" id={`${id}-tab-${i}`} aria-selected={open === i} aria-controls={`${id}-panel`}
                tabIndex={open === i ? 0 : -1} onClick={() => go(i)}
                onKeyDown={e => {
                  if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
                  e.preventDefault();
                  const next = (i + (e.key === 'ArrowDown' ? 1 : n - 1)) % n;
                  go(next);
                  document.getElementById(`${id}-tab-${next}`)?.focus();
                }}>
                <span className="ledger-mark" aria-hidden="true">{steps ? i + 1 : null}</span>{name}
              </button>
            ))}
          </div>
        </div>
        <div className="ledger-side">
          <div className="ledger-page" role="tabpanel" id={`${id}-panel`} aria-labelledby={`${id}-tab-${open}`} key={open} data-dir={dir}>
            <Art name={art} />
            <h3>{title}</h3>
            <p>{text}</p>
          </div>
          <div className="ledger-nav">
            <button type="button" className="btn btn-secondary" disabled={open === 0} onClick={() => go(open - 1)} aria-label="Mục trước">←</button>
            <span className="ledger-count" aria-live="polite">{open + 1} / {n}</span>
            <div className="ledger-dots" aria-hidden="true">{items.map(([, name], i) => <span key={name} className={i === open ? 'on' : undefined} />)}</div>
            {open < n - 1 || !onDone
              ? <button type="button" className="btn btn-primary" onClick={() => go(open + 1)}>Tiếp →</button>
              : <button type="button" className="btn btn-primary" onClick={onDone}>{doneLabel ?? 'Tiếp →'}</button>}
          </div>
        </div>
      </div>
    </div>
  );
}

/** Dòng chảy dọc: mỗi bước một hàng, có đường nối. */
export function Timeline({ items, label }: { items: Item[]; label: string }) {
  return (
    <ol className="timeline" aria-label={label}>
      {items.map(([art, title, text]) => (
        <li key={title}><span className="timeline-dot" aria-hidden="true" /><Art name={art} /><div><strong>{title}</strong><span>{text}</span></div></li>
      ))}
    </ol>
  );
}

const motionOk = () => typeof IntersectionObserver !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Số chạy: lần đầu cuộn tới thì đếm từ 0 lên; sau đó mỗi lần giá trị đổi (chọn kỳ thanh toán) thì chạy từ số cũ sang số mới.
 * Thiếu IntersectionObserver hoặc giảm chuyển động: hiện số cuối luôn.
 */
export function CountUp({ value, from = 0 }: { value: number; from?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const latest = useRef(value);
  const seen = useRef(false);
  const raf = useRef(0);
  latest.current = value;

  const run = (from: number, to: number, ms: number) => {
    cancelAnimationFrame(raf.current);
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      const v = Math.round((from + (to - from) * (1 - (1 - k) ** 3)) / 1000) * 1000;
      shownRef.current = v;
      setShown(v);
      if (k < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el || !motionOk()) { seen.current = true; return; }
    shownRef.current = from;
    setShown(from);
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      seen.current = true;
      run(from, latest.current, from ? 1400 : 1100);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf.current); };
  }, []);

  useEffect(() => {
    if (!seen.current) return;
    if (!motionOk()) { shownRef.current = value; setShown(value); return; }
    run(shownRef.current, value, 700);
  }, [value]);

  return <span ref={ref}>{shown.toLocaleString('vi-VN')}</span>;
}

type Period = '1' | '6' | '12';
const PERIODS: [Period, string][] = [['1', 'Theo tháng'], ['6', '6 tháng'], ['12', '12 tháng']];
type Plan = { name: string; price: number; list: number; tone: string; base?: string; tag?: string; items: string[]; fees: string[]; discount: Record<Period, number> };
// list: giá niêm yết gạch ngang; price: giá bán theo tháng (giá gốc của đội); discount: % giảm thêm khi trả trước.
// Sửa ở đây là đủ, giao diện tự tính lại.
const PLANS: Plan[] = [
  { name: 'Cơ bản', price: 100000, list: 140000, tone: 'yellow', discount: { '1': 0, '6': 3, '12': 5 }, items: ['Quản lý bàn, tính giờ và tính tiền', 'Quản lý đơn hàng, kho, sản phẩm', 'Báo cáo doanh thu cơ bản'], fees: ['Tự cài đặt, miễn phí'] },
  { name: 'Tiêu chuẩn', price: 200000, list: 300000, tone: 'blue', base: 'Cơ bản', discount: { '1': 0, '6': 5, '12': 8 }, items: ['Quản lý nhân viên, ca làm, chấm công', 'Tích điểm, check-in và vòng quay may mắn'], fees: ['Phí triển khai 500.000 ₫'] },
  { name: 'Cao cấp', price: 500000, list: 800000, tone: 'red', base: 'Tiêu chuẩn', tag: 'Gói AI', discount: { '1': 0, '6': 5, '12': 10 }, items: ['Camera AI nhận diện bàn đang chơi, đối soát giờ', 'Bot cảnh báo sai lệch qua Telegram/Zalo'], fees: ['Phí triển khai 500.000 ₫', 'Mini PC đặt tại quán, mua một lần 5.000.000 ₫'] },
];
/** Giá mỗi tháng sau giảm, làm tròn tới nghìn đồng. */
export const monthlyAfter = (price: number, percent: number) => Math.round((price * (100 - percent)) / 100 / 1000) * 1000;
/** % giảm so với giá niêm yết, làm tròn tới phần trăm. */
export const saleOff = (list: number, price: number) => Math.round((1 - price / list) * 100);
const MAX_OFF = Math.max(...PLANS.map(p => saleOff(p.list, monthlyAfter(p.price, p.discount['12']))));

const vnd = (n: number) => `${n.toLocaleString('vi-VN')} ₫`;

/** Bảng giá theo mô hình kinh doanh của đội. Mỗi gói là một quả bi; chọn kỳ trả trước để thấy giá giảm theo từng gói. */
export function PricingPlans() {
  const [period, setPeriod] = useState<Period>('1');
  const months = Number(period);
  return (
    <div className="pricing">
      <div className="pricing-periods" role="radiogroup" aria-label="Kỳ thanh toán">
        {PERIODS.map(([id, label]) => (
          <button key={id} type="button" role="radio" aria-checked={period === id} onClick={() => setPeriod(id)}>
            {label}{id === '12' && <span className="pricing-max">−{MAX_OFF}%</span>}
          </button>
        ))}
      </div>
      <ol className="plans">
        {PLANS.map((plan, i) => {
          const monthly = monthlyAfter(plan.price, plan.discount[period]);
          const off = saleOff(plan.list, monthly);
          return (
            <li key={plan.name} className={`plan-card tone-${plan.tone}${plan.tag ? ' plan-featured' : ''}`}>
              <div className="plan-top">
                <span className="plan-ball" aria-hidden="true">{i + 1}</span>
                <h3>{plan.name}</h3>
                {plan.tag && <span className="plan-tag">{plan.tag}</span>}
              </div>
              <div className="plan-price-box">
                <span className="plan-off" key={`${period}-${off}`}>−{off}%</span>
                <p className="plan-old"><span className="sr-only">Giá niêm yết </span>{vnd(plan.list)}</p>
                <p className="plan-price"><strong><CountUp value={monthly} from={plan.list} /> ₫</strong> / tháng</p>
                <p className="plan-total">{months > 1
                  ? <>Trả trước {months} tháng: <CountUp value={monthly * months} /> ₫, tiết kiệm <CountUp value={(plan.list - monthly) * months} /> ₫</>
                  : null}</p>
              </div>
              <ul className="plan-items">
                {plan.base && <li className="plan-base">Mọi thứ trong gói {plan.base}</li>}
                {plan.items.map(item => <li key={item}>{item}</li>)}
              </ul>
              <ul className="plan-fees">{plan.fees.map(fee => <li key={fee}>{fee}</li>)}</ul>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

const env = import.meta.env as Record<string, string | undefined>;
const TEAM_NAME = env.VITE_TEAM_NAME?.trim() || 'INNOVARD';
const TEAM_MEMBERS = (env.VITE_TEAM_MEMBERS ?? 'Lê Phạm Thành Đạt,Nguyễn Văn An,Vũ Trí Đức,Đào Minh Tú').split(',').map(s => s.trim()).filter(Boolean);
const TEAM_SCHOOL = env.VITE_TEAM_SCHOOL?.trim() || 'Đại học Phenikaa';
const TEAM_CONTACT = env.VITE_TEAM_CONTACT?.trim() || 'lephamthanhdat.t@gmail.com';

/** Thông tin đội thi. Tên thành viên, đơn vị, liên hệ lấy từ biến môi trường VITE_TEAM_*, không ghi cứng vào mã. */
export function TeamBlock() {
  return (
    <div className="team">
      <p className="team-label">Sản phẩm dự thi</p>
      <p className="team-event">PSI 2026</p>
      <p className="team-name">Đội {TEAM_NAME}</p>
      {TEAM_SCHOOL && <p>{TEAM_SCHOOL}</p>}
      {TEAM_MEMBERS.length > 0 && (
        <ul className="team-members" aria-label="Thành viên đội">{TEAM_MEMBERS.map(m => <li key={m}>{m}</li>)}</ul>
      )}
      {TEAM_CONTACT && <p><a href={TEAM_CONTACT.includes('@') ? `mailto:${TEAM_CONTACT}` : undefined}>{TEAM_CONTACT}</a></p>}
    </div>
  );
}
