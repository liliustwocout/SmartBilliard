import { useEffect, useRef, useState } from 'react';
import { animate, createTimeline, stagger } from 'animejs';
import { Fireworks } from './Fireworks';
import { Letters } from './Letters';
import { Mascot } from './Mascot';

const lively = () => typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const RAYS = 28;
const DROPS = 26;

/**
 * Màn trúng thưởng kiểu anime: chớp sáng, tia tốc độ xoay quanh, chữ lớn đập vào màn, thẻ quà lật ra,
 * sao và xu rơi, pháo hoa. Hụt thì có màn "Hụt rồi!" nhẹ hơn. Bấm nút hoặc phím Esc để đóng.
 */
export function WinOverlay({ prize, lucky, onClose }: { prize: string; lucky: boolean; onClose: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);
  // Đóng có chuyển cảnh: vòng tròn thu lại về giữa rồi mới gỡ màn. Không chạy hiệu ứng thì đóng ngay.
  const close = () => {
    if (leaving) return;
    if (!lively()) { onClose(); return; }
    setLeaving(true);
    window.setTimeout(onClose, 480);
  };

  useEffect(() => {
    closeBtn.current?.focus();
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [onClose, leaving]);

  useEffect(() => {
    const el = root.current;
    if (!el || !lively()) return;
    const q = (s: string) => el.querySelector(s) as HTMLElement;
    const tl = createTimeline({ defaults: { ease: 'outExpo' } });
    tl.add(q('.win-flash'), { opacity: [0.95, 0], duration: 500, ease: 'outQuad' })
      .add(q('.win-rays'), { scale: [0.2, 1], opacity: [0, 1], duration: 600 }, 0)
      .add(q('.win-shout'), { scale: [3.2, 1], rotate: [-18, -6], opacity: [0, 1], duration: 650, ease: 'outBack(2)' }, 120)
      .add(q('.win-shout'), { x: [0, -10, 10, -6, 6, 0], duration: 380, ease: 'inOutSine' }, 760)
      .add(q('.win-card'), { rotateY: [90, 0], scale: [0.6, 1], opacity: [0, 1], duration: 800, ease: 'outElastic(1, .6)' }, 520)
      .add(el.querySelectorAll('.win-letter'), { y: [-40, 0], opacity: [0, 1], rotate: [-20, 0], delay: stagger(40), duration: 600, ease: 'outBack(3)' }, 760)
      .add(q('.win-billy'), { y: [120, 0], rotate: [-25, 0], opacity: [0, 1], duration: 700, ease: 'outBack(2)' }, 700)
      .add(q('.win-actions'), { y: [30, 0], opacity: [0, 1], duration: 500 }, 1100);
    // Tia sáng quay mãi, Billy nhún, các vật rơi lặp lại.
    const spin = animate(q('.win-rays'), { rotate: 360, duration: 14000, ease: 'linear', loop: true });
    const hop = animate(q('.win-billy'), { y: [0, -16, 0], duration: 700, ease: 'inOutSine', loop: true, delay: 1500 });
    const drops = animate(el.querySelectorAll('.win-drop'), {
      y: () => [-80, window.innerHeight + 80],
      x: () => (Math.random() - 0.5) * 120,
      rotate: () => (Math.random() - 0.5) * 720,
      duration: () => 1800 + Math.random() * 1800,
      delay: () => 300 + Math.random() * 1400,
      ease: 'inQuad', loop: true,
    });
    return () => { tl.revert(); spin.revert(); hop.revert(); drops.revert(); };
  }, []);

  return (
    <div className={`win${lucky ? ' win-good' : ' win-miss'}${leaving ? ' win-leave' : ''}`} ref={root} role="dialog" aria-modal="true" aria-label={lucky ? `Trúng ${prize}` : 'Chưa trúng'}>
      <div className="win-flash" aria-hidden="true" />
      <svg className="win-rays" viewBox="-100 -100 200 200" aria-hidden="true">
        {Array.from({ length: RAYS }, (_, i) => {
          const a = (i / RAYS) * Math.PI * 2, w = 0.07;
          const p = (r: number, t: number) => `${(Math.cos(t) * r).toFixed(2)},${(Math.sin(t) * r).toFixed(2)}`;
          return <polygon key={i} points={`${p(14, a - w / 3)} ${p(140, a - w)} ${p(140, a + w)} ${p(14, a + w / 3)}`} />;
        })}
      </svg>
      <div className="win-drops" aria-hidden="true">
        {Array.from({ length: DROPS }, (_, i) => (
          <span key={i} className="win-drop" style={{ left: `${(i / DROPS) * 100}%` }}>{lucky ? (i % 3 === 0 ? '★' : i % 3 === 1 ? '●' : '✦') : '·'}</span>
        ))}
      </div>
      {lucky && <Fireworks trigger={1} />}

      <div className="win-center">
        <p className="win-shout" aria-hidden="true">{lucky ? 'TRÚNG RỒI!' : 'HỤT RỒI!'}</p>
        <div className="win-billy"><Mascot mood={lucky ? 'happy' : 'plead'} /></div>
        <div className="win-card">
          <span>{lucky ? 'Phần quà của bạn' : 'Lần này rơi vào ô'}</span>
          <strong><Letters text={prize} className="win-letter" /></strong>
        </div>
        <div className="win-actions">
          <button type="button" ref={closeBtn} className="btn btn-primary btn-lg" onClick={close}>{lucky ? 'Tuyệt vời!' : 'Đóng'}</button>
        </div>
      </div>
    </div>
  );
}
