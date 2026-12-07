import { useEffect, useRef, useState } from 'react';
import { animate } from 'animejs';
import type { FormEvent } from 'react';
import { api } from '../api';
import type { PublicGuest } from '../api';
import { useAuth } from '../auth';
import { Button, Field, Skeleton } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { Art } from '../ui/Illustrations';
import type { ArtName } from '../ui/Illustrations';
import { Mascot } from '../ui/Mascot';
import { floatText, hop, lively, shake, starBurst } from '../ui/motion';
import { NAME_IDEAS } from '../ui/nicknames';
import { PoolBalls } from '../ui/PoolBalls';
import { ThemeToggle } from '../ui/ThemeToggle';

const STEPS: [ArtName, string, string][] = [
  ['name', 'Nhập biệt danh', 'Không hỏi số điện thoại hay mật khẩu.'],
  ['wheel', 'Quay thưởng', 'Quà trúng được nằm sẵn trong ví của bạn.'],
];


const READY_LEN = 2;
const FULL_LEN = 8;

/** Trang vào chơi thử: chỉ cần biệt danh. Nền nỉ có bi lăn như trang giới thiệu. */
export function GuestJoinPage() {
  const { joinGuest } = useAuth();
  const [status, setStatus] = useState<'loading' | 'enabled' | 'disabled'>('loading');
  const [venueName, setVenueName] = useState<string | null>(null);
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [boost, setBoost] = useState(0);
  const card = useRef<HTMLDivElement>(null);
  const meter = useRef<HTMLDivElement>(null);
  const dice = useRef<HTMLButtonElement>(null);
  const billy = useRef<HTMLButtonElement>(null);

  // Billy nhảy lên mỗi lần có thao tác (bấm vào Billy, gieo tên, vào chơi).
  useEffect(() => {
    if (!boost) return;
    hop(billy.current);
  }, [boost]);
  const len = nickname.trim().length;
  const ready = len >= READY_LEN;
  const fill = Math.min(100, Math.round((len / FULL_LEN) * 100));
  const wasReady = useRef(false);

  // Thanh khởi động chạy theo độ dài biệt danh; vừa đủ điều kiện thì nổ sao và quả bi đổi màu.
  useEffect(() => {
    const bar = meter.current?.querySelector<HTMLElement>('.play-meter-fill');
    if (bar) {
      if (lively()) animate(bar, { width: `${fill}%`, duration: 450, ease: 'outElastic(1, .7)' });
      else bar.style.width = `${fill}%`;
    }
    if (ready && !wasReady.current) {
      starBurst(meter.current);
      const badge = meter.current?.querySelector<HTMLElement>('.play-badge');
      if (badge && lively()) animate(badge, { scale: [0.2, 1], rotate: [-25, 0], duration: 700, ease: 'outElastic(1, .5)' });
    }
    wasReady.current = ready;
  }, [fill, ready]);

  useEffect(() => {
    let cancelled = false;
    api<PublicGuest>('/public/guest')
      .then(data => {
        if (cancelled) return;
        if (data.enabled) {
          setVenueName(data.venue_name);
          setStatus('enabled');
        } else {
          setStatus('disabled');
        }
      })
      .catch(() => {
        if (!cancelled) setStatus('disabled');
      });
    return () => { cancelled = true; };
  }, []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busyRef.current) return;
    if (!nickname.trim()) {
      setError('Nhập biệt danh từ 2 đến 24 ký tự.');
      shake(card.current);
      return;
    }
    setBoost(b => b + 1);
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await joinGuest(nickname);
    } catch (failure) {
      setError((failure as Error).message);
      shake(card.current);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  const pickName = () => {
    const pool = NAME_IDEAS.filter(name => name !== nickname);
    setNickname(pool[Math.floor(Math.random() * pool.length)]);
    setError('');
    setBoost(b => b + 1);
    // Chỉ xoay icon bên trong (một vòng từ 0 tới 360) rồi trả về 0, để nút không bị lệch nếu bấm liên tục.
    const icon = dice.current?.querySelector('svg');
    if (icon && lively()) animate(icon, { rotate: [0, 360], scale: [1, 1.2, 1], duration: 500, ease: 'outBack', onComplete: () => { icon.style.transform = ''; } });
    floatText(dice.current?.parentElement ?? null, '+5 XP');
  };

  return (
    <main className="play">
      <PoolBalls />
      <header className="play-top">
        <a className="brand" href="#/"><BrandBall /><span>SmartBilliard</span></a>
        <ThemeToggle />
      </header>

      <div className="play-in">
        <a className="play-back" href="#/">‹ Về trang giới thiệu</a>
        <h1 className="play-title">Chơi thử{venueName ? <> tại <span className="play-venue">{venueName}</span></> : null}</h1>
        <ol className="play-steps" aria-label="Các bước chơi thử">
            {STEPS.map(([art, title, text], i) => (
              <li key={title}><span className="play-step-art"><Art name={art} /><b>{i + 1}</b></span><div><strong>{title}</strong><span>{text}</span></div></li>
            ))}
        </ol>

        <div className="play-card" ref={card}>
          {status === 'loading' ? (
            <Skeleton height={220} />
          ) : status === 'disabled' ? (
            <div className="stack">
              <Mascot mood="guide" size="head" />
              <h2>Chơi thử đang tắt.</h2>
              <p className="muted">Hiện chưa mở quán chơi thử. Bạn có thể quay lại trang giới thiệu.</p>
              <a className="btn btn-secondary btn-block" href="#/">Về trang giới thiệu</a>
            </div>
          ) : (
            <form className="stack" onSubmit={submit} noValidate>
              <div className="play-hello">
                <button type="button" ref={billy} className="play-billy" onClick={() => setBoost(b => b + 1)} aria-label="Chào Billy">
                  <Mascot mood={error ? 'plead' : ready ? 'happy' : 'wave'} size="head" />
                </button>
                <h2>Billy nên gọi bạn là gì?</h2>
              </div>
              <div className="play-name">
                <Field
                  label="Biệt danh"
                  value={nickname}
                  maxLength={24}
                  autoComplete="off"
                  placeholder="Ví dụ: Minh"
                  hint="Từ 2 đến 24 ký tự, không cần mật khẩu."
                  error={error || undefined}
                  onChange={e => { setNickname(e.target.value); if (error) setError(''); }}
                />
                <button type="button" ref={dice} className="play-dice" onClick={pickName} aria-label="Gợi ý một tên ngẫu nhiên" title="Gợi ý một tên">
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" />
                  </svg>
                </button>
              </div>
              <div className="play-meter" ref={meter} aria-live="polite">
                <div className="play-meter-head">
                  <span>Khởi động</span>
                  {ready ? <span className="play-badge">Sẵn sàng vào bàn!</span> : <span className="play-meter-hint">Gõ ít nhất {READY_LEN} ký tự</span>}
                </div>
                <div className="play-meter-track"><div className="play-meter-fill" /></div>
              </div>
              <Button type="submit" variant="primary" size="lg" block loading={busy}>Vào chơi</Button>
            </form>
          )}
        </div>
      </div>
    </main>
  );
}
