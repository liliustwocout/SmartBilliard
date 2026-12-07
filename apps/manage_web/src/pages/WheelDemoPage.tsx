import { useCallback, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { animate, stagger } from 'animejs';
import { api } from '../api';
import type { WheelPrizePublic } from '../api';
import { BrandBall } from '../ui/FeltTable';
import { Button, Field } from '../ui/components';
import { Mascot } from '../ui/Mascot';
import { randomName } from '../ui/nicknames';
import { lively, shake } from '../ui/motion';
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
/** Biệt danh người quay thử: chỉ lưu trên trình duyệt này, không tạo tài khoản, không gửi lên máy chủ. */
export const NAME_KEY = 'smartbilliard.wheel-demo-name';
function loadName(): string {
  try { return window.localStorage.getItem(NAME_KEY) ?? ''; } catch { return ''; }
}
function saveName(name: string) {
  try { window.localStorage.setItem(NAME_KEY, name); } catch { /* chỉ nhớ trong phiên */ }
}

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
  const [name, setName] = useState(loadName);
  const [draft, setDraft] = useState('');
  const [nameError, setNameError] = useState('');
  const nameCard = useRef<HTMLFormElement>(null);

  const join = (event: FormEvent) => {
    event.preventDefault();
    const clean = draft.replace(/\s+/g, ' ').trim();
    if (clean.length < 2 || clean.length > 24) {
      setNameError('Nhập biệt danh từ 2 đến 24 ký tự.');
      shake(nameCard.current);
      return;
    }
    saveName(clean);
    setName(clean);
  };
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
          {name && <p className="wd-hello">Chào <strong>{name}</strong>!</p>}
          <p className="wd-spins" aria-live="polite">
            <span className={used ? undefined : 'on'} aria-hidden="true" />
            <b>{used ? 'Bạn đã dùng lượt quay thử' : 'Mỗi người được quay thử 1 lần'}</b>
          </p>
        </div>

        {!name ? (
          <form className="play-card wd-name" ref={nameCard} onSubmit={join} noValidate>
            <div className="play-hello">
              <Mascot mood="wave" size="head" />
              <h2>Billy nên gọi bạn là gì?</h2>
            </div>
            <div className="play-name">
              <Field label="Biệt danh" value={draft} maxLength={24} autoComplete="off" placeholder="Ví dụ: Minh"
                hint="Chỉ dùng để gọi tên khi quay, không cần đăng ký." error={nameError || undefined}
                onChange={e => { setDraft(e.target.value); if (nameError) setNameError(''); }} />
              <button type="button" className="play-dice" onClick={() => { setDraft(randomName(draft)); setNameError(''); }}
                aria-label="Gợi ý một tên ngẫu nhiên" title="Gợi ý một tên">
                <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                  <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" />
                </svg>
              </button>
            </div>
            <Button type="submit" variant="primary" size="lg" block>Vào quay</Button>
          </form>
        ) : (<>
        <div className="wd-stage">
          <div className="wd-wheel">
            <Wheel prizes={prizes} targetIndex={target} spinId={spinCount.current} spinning={spinning} onDone={done}
              onSpin={spin} hubLabel="Quay vòng may mắn" hubDisabled={used} />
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
                <span>{lucky ? `${name} quay trúng` : `${name} chưa trúng lần này`}</span>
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
        </>)}
      </div>
      {showWin && result && <WinOverlay prize={result.name} lucky={result.kind !== 'nothing'} onClose={() => setShowWin(false)}>
        <p>{result.kind !== 'nothing' ? `Chúc mừng ${name}!` : `${name} ơi, lần sau nhé!`}</p>
      </WinOverlay>}
    </main>
  );
}
