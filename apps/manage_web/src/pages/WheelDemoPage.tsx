import { useCallback, useEffect, useRef, useState } from 'react';
import { animate, stagger } from 'animejs';
import { api } from '../api';
import type { WheelPrizePublic } from '../api';
import { BrandBall } from '../ui/FeltTable';
import { Mascot } from '../ui/Mascot';
import { PoolBalls } from '../ui/PoolBalls';
import { ThemeToggle } from '../ui/ThemeToggle';
import { Wheel } from '../ui/Wheel';
import { Letters } from '../ui/Letters';
import { WinOverlay } from '../ui/WinOverlay';

/** Quà mẫu khi quán chưa mở vòng quay công khai (hoặc không tải được). */
const SAMPLE: WheelPrizePublic[] = [
  { id: -1, name: '+20 điểm', kind: 'points', value: 20 },
  { id: -2, name: '+50 điểm', kind: 'points', value: 50 },
  { id: -3, name: 'Giảm 10.000 ₫', kind: 'discount_vnd', value: 10000 },
  { id: -4, name: 'Miễn phí 30 phút', kind: 'free_minutes', value: 30 },
  { id: -5, name: 'Chúc may mắn', kind: 'nothing', value: 0 },
];
/** Mỗi trình duyệt chỉ được quay thử một lần; kết quả nhớ lại trong trình duyệt (không gửi lên máy chủ). */
export const DEMO_KEY = 'smartbilliard.wheel-demo';
function loadUsed(): WheelPrizePublic | null {
  try {
    const raw = window.localStorage.getItem(DEMO_KEY);
    return raw ? (JSON.parse(raw) as WheelPrizePublic) : null;
  } catch {
    return null;
  }
}
function saveUsed(prize: WheelPrizePublic) {
  try { window.localStorage.setItem(DEMO_KEY, JSON.stringify(prize)); } catch { /* chế độ riêng tư: chỉ nhớ trong phiên */ }
}

const lively = () => typeof window.matchMedia === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * Trang quay thử: chỉ để xem vòng quay chạy thế nào. Không cần tài khoản, không gọi máy chủ để quay,
 * kết quả chọn ngẫu nhiên trên trình duyệt và không thành quà thật.
 */
export function WheelDemoPage() {
  const [prizes, setPrizes] = useState<WheelPrizePublic[]>(SAMPLE);
  const [target, setTarget] = useState<number | null>(null);
  const [spinning, setSpinning] = useState(false);
  const [result, setResult] = useState<WheelPrizePublic | null>(loadUsed);
  const used = result !== null;
  const [showWin, setShowWin] = useState(false);
  const resultRef = useRef<HTMLDivElement>(null);
  const spinCount = useRef(0);

  // Dùng đúng danh sách quà quán đang cài nếu có; không có thì dùng quà mẫu.
  useEffect(() => {
    let cancelled = false;
    api<{ prizes: WheelPrizePublic[] }>('/public/guest/wheel')
      .then(data => { if (!cancelled && data.prizes?.length) setPrizes(data.prizes); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  const spin = () => {
    if (spinning || used) return;
    spinCount.current += 1;
    setSpinning(true);
    setTarget(Math.floor(Math.random() * prizes.length));
  };

  const done = useCallback(() => {
    if (target === null) return;
    const prize = prizes[target];
    setSpinning(false);
    setResult(prize);
    saveUsed(prize);
    setShowWin(true);
  }, [target, prizes]);

  // Thẻ kết quả bật lên; trúng quà thì chữ nảy từng ký tự.
  useEffect(() => {
    if (!result || !resultRef.current || !lively()) return;
    animate(resultRef.current, { scale: [0.6, 1], opacity: [0, 1], duration: 600, ease: 'outElastic(1, .6)' });
    const letters = resultRef.current.querySelectorAll('.wd-letter');
    if (letters.length) animate(letters, { y: [-18, 0], opacity: [0, 1], delay: stagger(35), duration: 500, ease: 'outBack' });
  }, [result]);

  const lucky = result && result.kind !== 'nothing';

  return (
    <main className="play wd">
      <PoolBalls />
      <header className="play-top">
        <a className="brand" href="#/"><BrandBall /><span>SmartBilliard</span></a>
        <ThemeToggle />
      </header>

      <div className="wd-in">
        <div className="wd-head">
          <a className="play-back" href="#/">‹ Về trang giới thiệu</a>
          <h1 className="play-title">Quay thử vòng may mắn</h1>
          <p className="wd-spins" aria-live="polite">
            <span className={used ? undefined : 'on'} aria-hidden="true" />
            <b>{used ? 'Bạn đã dùng lượt quay thử' : 'Mỗi người được quay thử 1 lần'}</b>
          </p>
        </div>

        <div className="wd-stage">
          <div className="wd-wheel">
            <Wheel prizes={prizes} targetIndex={target} spinId={spinCount.current} spinning={spinning} onDone={done} />
          </div>
          <button type="button" className="btn btn-primary btn-lg wd-go" onClick={spin} disabled={spinning || used}>
            {spinning ? 'Đang quay…' : used ? 'Đã quay' : 'Quay'}
          </button>
        </div>

        <aside className="wd-side">
          {result ? (
            <div className={`wd-result${lucky ? ' wd-lucky' : ''}`} ref={resultRef} role="status">
              <Mascot mood={lucky ? 'happy' : 'plead'} size="head" />
              <div>
                <span>{lucky ? 'Bạn quay trúng' : 'Lần này chưa trúng'}</span>
                <strong aria-label={result.name}><span aria-hidden="true"><Letters text={result.name} className="wd-letter" /></span></strong>
              </div>
            </div>
          ) : (
            <div className="wd-result wd-wait">
              <Mascot mood="wave" size="head" />
              <div><span>Billy đang chờ</span><strong>Bấm Quay để thử vận may</strong></div>
            </div>
          )}
          <a className="btn btn-secondary btn-block" href="#/">Về trang giới thiệu</a>
        </aside>
      </div>
      {showWin && result && <WinOverlay prize={result.name} lucky={result.kind !== 'nothing'} onClose={() => setShowWin(false)} />}
    </main>
  );
}
