import { Fragment, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { animate, createTimeline, stagger } from 'animejs';
import { Fireworks } from './Fireworks';
import { Mascot } from './Mascot';
import { lively } from './motion';

const RAYS = 28;
const DROPS = 26;

type WinOverlayProps = {
  prize: string;
  lucky: boolean;
  onClose: () => void;
  title?: string;
  children?: ReactNode;
  secondary?: { href: string; label: string };
  showMascot?: boolean;
  prizeTestId?: string;
};

/**
 * Màn trúng thưởng kiểu anime: chớp sáng, tia tốc độ xoay quanh, chữ lớn đập vào màn, thẻ quà lật ra,
 * sao và xu rơi, pháo hoa. Hụt thì có màn "Hụt rồi!" nhẹ hơn. Bấm nút hoặc phím Esc để đóng.
 */
export function WinOverlay({
  prize,
  lucky,
  onClose,
  title,
  children,
  secondary,
  showMascot = true,
  prizeTestId,
}: WinOverlayProps) {
  const root = useRef<HTMLDivElement>(null);
  const closeBtn = useRef<HTMLButtonElement>(null);
  const [leaving, setLeaving] = useState(false);
  const label = title ?? (lucky ? `Trúng ${prize}` : 'Chưa trúng');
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
    const q = (s: string) => el.querySelector(s) as HTMLElement | null;
    const tl = createTimeline({ defaults: { ease: 'outExpo' } });
    const flash = q('.win-flash');
    const rays = q('.win-rays');
    const shout = q('.win-shout');
    const card = q('.win-card');
    const billy = q('.win-billy');
    const details = q('.win-details');
    const actions = q('.win-actions');
    if (flash) tl.add(flash, { opacity: [0.95, 0], duration: 500, ease: 'outQuad' });
    if (rays) tl.add(rays, { scale: [0.2, 1], opacity: [0, 1], duration: 600 }, 0);
    if (shout) {
      tl.add(shout, { scale: [3.2, 1], rotate: [-18, -6], opacity: [0, 1], duration: 650, ease: 'outBack(2)' }, 120)
        .add(shout, { x: [0, -10, 10, -6, 6, 0], duration: 380, ease: 'inOutSine' }, 760);
    }
    if (card) tl.add(card, { rotateY: [90, 0], scale: [0.6, 1], opacity: [0, 1], duration: 800, ease: 'outElastic(1, .6)' }, 520);
    const letters = el.querySelectorAll('.win-letter');
    if (letters.length) tl.add(letters, { y: [-40, 0], opacity: [0, 1], rotate: [-20, 0], delay: stagger(40), duration: 600, ease: 'outBack(3)' }, 760);
    if (billy) tl.add(billy, { y: [120, 0], rotate: [-25, 0], opacity: [0, 1], duration: 700, ease: 'outBack(2)' }, 700);
    if (details) tl.add(details, { y: [20, 0], opacity: [0, 1], duration: 450 }, 960);
    if (actions) tl.add(actions, { y: [30, 0], opacity: [0, 1], duration: 500 }, 1100);
    // Tia sáng quay mãi, Billy nhún, các vật rơi lặp lại.
    const spin = rays ? animate(rays, { rotate: 360, duration: 14000, ease: 'linear', loop: true }) : null;
    const billyHop = billy ? animate(billy, { y: [0, -16, 0], duration: 700, ease: 'inOutSine', loop: true, delay: 1500 }) : null;
    const drops = animate(el.querySelectorAll('.win-drop'), {
      y: () => [-80, window.innerHeight + 80],
      x: () => (Math.random() - 0.5) * 120,
      rotate: () => (Math.random() - 0.5) * 720,
      duration: () => 1800 + Math.random() * 1800,
      delay: () => 300 + Math.random() * 1400,
      ease: 'inQuad', loop: true,
    });
    return () => { tl.revert(); spin?.revert(); billyHop?.revert(); drops.revert(); };
  }, []);

  return (
    <div className={`win${lucky ? ' win-good' : ' win-miss'}${leaving ? ' win-leave' : ''}`} ref={root} role="dialog" aria-modal="true" aria-label={label}>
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
        {title && <h2 className="sr-only">{title}</h2>}
        <p className="win-shout" aria-hidden="true">{lucky ? 'TRÚNG RỒI!' : 'HỤT RỒI!'}</p>
        {showMascot && <div className="win-billy"><Mascot mood={lucky ? 'happy' : 'plead'} /></div>}
        <div className="win-card">
          <span>{lucky ? 'Phần quà của bạn' : 'Lần này rơi vào ô'}</span>
          <strong data-testid={prizeTestId}>
            {prize.split(/ (?!₫(?:\s|$)|đ(?:\s|$))/).map((word, w) => (
              <Fragment key={w}>
                {w > 0 && ' '}
                {word && (
                  <span className="word-keep">
                    {Array.from(word).map((ch, i) => (ch === ' ' ? ' ' : <span key={i} className="win-letter">{ch}</span>))}
                  </span>
                )}
              </Fragment>
            ))}
          </strong>
        </div>
        {children && <div className="win-details">{children}</div>}
        <div className="win-actions">
          {secondary && <a className="btn btn-secondary btn-lg" href={secondary.href} onClick={onClose}>{secondary.label}</a>}
          <button type="button" ref={closeBtn} className="btn btn-primary btn-lg" onClick={close}>{lucky ? 'Tuyệt vời!' : 'Đóng'}</button>
        </div>
      </div>
    </div>
  );
}
