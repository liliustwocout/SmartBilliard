import { useEffect, useRef, useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { BrandBall } from '../FeltTable';
import { jumpTo, toTop } from '../ScrollAids';
import { useLively } from './Effects';

type Props = { sections: [string, string][]; active: string; progress: number };

/**
 * Thanh điều hướng nổi dạng viên thuốc. Cuộn xuống thì lùi lên cho rộng chỗ đọc, cuộn lên thì hiện lại.
 * Máy tính: các mục nằm ngay trên thanh, có vệt nền trượt theo mục đang xem.
 * Điện thoại: nút Mục lục mở danh sách toàn màn hình, chữ lớn, dễ chạm.
 */
export function LandingNav({ sections, active, progress }: Props) {
  const live = useLively();
  const [hidden, setHidden] = useState(false);
  const [open, setOpen] = useState(false);
  const menuBtn = useRef<HTMLButtonElement>(null);
  const sheet = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let last = window.scrollY;
    const onScroll = () => {
      const y = window.scrollY;
      if (Math.abs(y - last) < 6) return;
      setHidden(y > last && y > 160);
      last = y;
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  useEffect(() => {
    if (!open) return;
    const root = document.documentElement;
    const before = root.style.overflow;
    root.style.overflow = 'hidden';
    sheet.current?.querySelector<HTMLElement>('button, a')?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => { root.style.overflow = before; window.removeEventListener('keydown', onKey); menuBtn.current?.focus(); };
  }, [open]);

  const go = (id: string) => { setOpen(false); requestAnimationFrame(() => jumpTo(id)); };

  return (
    <header className={`lp-nav${hidden && !open ? ' is-hidden' : ''}`}>
      <div className="lp-nav-pill">
        <button type="button" className="lp-nav-brand" onClick={toTop} aria-label="SmartBilliard, lên đầu trang">
          <BrandBall /><span><span className="lp-brand-smart">Smart</span><span className="lp-brand-billiard">Billiard</span></span>
        </button>
        <nav className="lp-nav-links" aria-label="Các phần của trang">
          {sections.map(([id, label]) => (
            <button key={id} type="button" aria-current={active === id ? 'true' : undefined} onClick={() => jumpTo(id)}>
              {active === id && (live
                ? <motion.span layoutId="lp-nav-pill" className="lp-nav-on" transition={{ type: 'spring', stiffness: 420, damping: 34 }} />
                : <span className="lp-nav-on" />)}
              <span className="lp-nav-label">{label}</span>
            </button>
          ))}
        </nav>
        <a className="lp-nav-login" href="#/login">Quán đăng nhập</a>
        <button type="button" ref={menuBtn} className="lp-nav-menu" aria-expanded={open} aria-controls="lp-sheet" onClick={() => setOpen(o => !o)}>
          <span className="lp-burger" aria-hidden="true"><span /><span /></span>
          <span className="sr-only">{open ? 'Đóng mục lục' : 'Mở mục lục'}</span>
        </button>
        <span className="lp-nav-progress" aria-hidden="true" style={{ transform: `scaleX(${progress})` }} />
      </div>

      <AnimatePresence>
        {open && (
          <motion.div id="lp-sheet" ref={sheet} className="lp-sheet" role="dialog" aria-modal="true" aria-label="Mục lục"
            initial={{ clipPath: 'circle(0% at calc(100% - 40px) 36px)' }} animate={{ clipPath: 'circle(150% at calc(100% - 40px) 36px)' }}
            exit={{ clipPath: 'circle(0% at calc(100% - 40px) 36px)' }} transition={{ duration: live ? 0.55 : 0, ease: [0.6, 0, 0.2, 1] }}>
            <ol className="lp-sheet-list">
              {sections.map(([id, label], i) => (
                <motion.li key={id} initial={{ opacity: 0, y: 24 }} animate={{ opacity: 1, y: 0 }}
                  transition={{ delay: live ? 0.12 + i * 0.04 : 0, duration: 0.35 }}>
                  <button type="button" aria-current={active === id ? 'true' : undefined} onClick={() => go(id)}>
                    <span className={`lp-mini-ball b${i + 1}`} aria-hidden="true">{i + 1}</span>{label}
                  </button>
                </motion.li>
              ))}
            </ol>
            <a className="btn btn-secondary btn-lg btn-block" href="#/login" onClick={() => setOpen(false)}>Quán đăng nhập</a>
          </motion.div>
        )}
      </AnimatePresence>
    </header>
  );
}
