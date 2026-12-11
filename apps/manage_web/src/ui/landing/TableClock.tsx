import { AnimatePresence, motion } from 'motion/react';
import { DEMO_RATE, timeMoney } from '../ShopDemo';
import { Mascot } from '../Mascot';

/**
 * "Đồng hồ bàn" của trang giới thiệu: coi người xem như đang ngồi một bàn bi-a.
 * Đồng hồ chạy từ lúc mở trang, tiền tính theo giá ví dụ DEMO_RATE. Chỉ để minh hoạ trên trình duyệt,
 * không gọi máy chủ, không phải tiền thật.
 */

const two = (n: number) => String(n).padStart(2, '0');
export const fmtClock = (s: number) => `${two(Math.floor(s / 3600))}:${two(Math.floor(s / 60) % 60)}:${two(s % 60)}`;
export const vndNum = (n: number) => n.toLocaleString('vi-VN');
const hms = (t: number) => new Date(t).toLocaleTimeString('vi-VN', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
/** "3 phút 12 giây", "1 giờ 5 phút", "8 giây". */
export function spoken(s: number) {
  const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, sec = s % 60;
  const parts = [h && `${h} giờ`, m && `${m} phút`, (!h && (sec || !m)) && `${sec} giây`].filter(Boolean);
  return parts.join(' ');
}

const DIGITS = '0123456789'.split('');

/** Số kiểu đồng hồ cơ: mỗi chữ số là một cột lăn. Dấu ":" và "." đứng yên. */
export function Odometer({ text, className }: { text: string; className?: string }) {
  const chars = text.split('');
  return (
    <span className={`odo ${className ?? ''}`.trim()}>
      <span className="sr-only">{text}</span>
      <span aria-hidden="true" className="odo-row">
        {chars.map((c, i) => {
          const key = chars.length - i; // khoá tính từ phải sang để cột hàng đơn vị không đổi chỗ khi số dài ra
          const d = DIGITS.indexOf(c);
          if (d < 0) return <span key={key} className="odo-sep">{c}</span>;
          return (
            <span key={key} className="odo-col">
              <span className="odo-strip" style={{ transform: `translateY(${-d * 10}%)` }}>
                {DIGITS.map(n => <span key={n}>{n}</span>)}
              </span>
            </span>
          );
        })}
      </span>
    </span>
  );
}

type Props = { start: number; end: number | null; seconds: number; onStop: () => void; onReset: () => void };

export function TableClock({ start, end, seconds, onStop, onReset }: Props) {
  const running = end === null;
  const money = timeMoney(seconds);
  return (
    <section className="lp-clock" aria-label="Đồng hồ bàn của bạn">
      <Mascot mood="wave" size="head" className="lp-clock-billy" />
      <div className="lp-clock-head">
        <span className={`lp-dot${running ? ' on' : ''}`} aria-hidden="true" />
        <p>{running ? 'Bàn của bạn đang tính giờ' : 'Bàn của bạn đã tính tiền'}</p>
      </div>
      <div className="lp-clock-face">
        <Odometer text={fmtClock(seconds)} className="lp-clock-time" />
        <p className="lp-clock-money"><Odometer text={vndNum(money)} /><span> ₫</span></p>
      </div>
      <p className="lp-clock-note">Đồng hồ chạy từ lúc bạn mở trang này, theo giá ví dụ {vndNum(DEMO_RATE)} ₫/giờ.</p>
      <AnimatePresence mode="wait" initial={false}>
        {running ? (
          <motion.div key="run" exit={{ opacity: 0, y: -6 }} transition={{ duration: 0.15 }}>
            <button type="button" className="btn btn-primary btn-block btn-lg" onClick={onStop}>Tính tiền</button>
          </motion.div>
        ) : (
          <motion.div key="bill" className="lp-receipt-wrap" initial={{ clipPath: 'inset(0 0 100% 0)' }} animate={{ clipPath: 'inset(0 0 0% 0)' }}
            transition={{ duration: 0.7, ease: [0.3, 0.7, 0.2, 1] }}>
            <div className="lp-receipt" role="status">
              <p className="lp-receipt-title">Hoá đơn ví dụ</p>
              <dl>
                <div><dt>Giờ vào</dt><dd>{hms(start)}</dd></div>
                <div><dt>Giờ ra</dt><dd>{hms(end)}</dd></div>
                <div><dt>Thời gian chơi</dt><dd>{spoken(seconds)}</dd></div>
                <div className="lp-receipt-total"><dt>Tiền giờ</dt><dd>{vndNum(money)} ₫</dd></div>
              </dl>
              <p className="lp-receipt-foot">Ở quán thật, máy chủ chốt giá giờ ngay lúc mở bàn và tự cộng đồ uống.</p>
            </div>
            <button type="button" className="btn btn-secondary btn-block" onClick={onReset}>Mở bàn mới</button>
          </motion.div>
        )}
      </AnimatePresence>
    </section>
  );
}

/** Thanh nổi ở đáy màn khi đã cuộn xa: đồng hồ bàn thu nhỏ và nút Chơi thử trong tầm ngón cái. */
export function ClockDock({ seconds, running, href, label, onClock }: { seconds: number; running: boolean; href: string; label: string; onClock: () => void }) {
  return (
    <motion.div className="lp-dock" initial={{ y: 90, opacity: 0 }} animate={{ y: 0, opacity: 1 }} exit={{ y: 90, opacity: 0 }}
      transition={{ type: 'spring', stiffness: 320, damping: 30 }}>
      <button type="button" className="lp-dock-clock" onClick={onClock} aria-label="Lên đầu trang, xem đồng hồ bàn">
        <span className={`lp-dot${running ? ' on' : ''}`} aria-hidden="true" />
        <span className="num">{fmtClock(seconds)}</span>
        <span className="num lp-dock-money">{vndNum(timeMoney(seconds))} ₫</span>
      </button>
      <a className="btn btn-primary" href={href}>{label}</a>
    </motion.div>
  );
}
