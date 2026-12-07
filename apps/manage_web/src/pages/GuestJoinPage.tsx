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
import { hop, lively, shake } from '../ui/motion';
import { NAME_IDEAS } from '../ui/nicknames';
import { PoolBalls } from '../ui/PoolBalls';
import { ThemeToggle } from '../ui/ThemeToggle';

const STEPS: [ArtName, string, string][] = [
  ['name', 'Nhập tên của bạn', 'Chỉ cần tên để vào, không hỏi số điện thoại hay mật khẩu.'],
  ['versus', 'Thử mọi tính năng của khách', 'Check-in, vòng quay, ghép trận, đặt bàn và highlight với đối thủ, quầy và camera mô phỏng.'],
];


const READY_LEN = 2;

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
  const dice = useRef<HTMLButtonElement>(null);
  const billy = useRef<HTMLButtonElement>(null);

  // Billy nhảy lên mỗi lần có thao tác (bấm vào Billy, gieo tên, vào chơi).
  useEffect(() => {
    if (!boost) return;
    hop(billy.current);
  }, [boost]);
  const len = nickname.trim().length;
  const ready = len >= READY_LEN;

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
  };

  return (
    <main className="play play-guest">
      <PoolBalls />
      <header className="play-top">
        <a className="brand" href="#/"><BrandBall /><span>SmartBilliard</span></a>
        <ThemeToggle />
      </header>

      <div className="play-in">
        <a className="play-back" href="#/">‹ Về trang giới thiệu</a>
        <h1 className="play-title">Chơi thử{venueName ? <> tại <span className="play-venue">{venueName}</span></> : null}</h1>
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
                  <Mascot mood={error ? 'plead' : ready ? 'happy' : 'wave'} />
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
              </div>
              <div className="play-actions">
                <button type="button" ref={dice} className="btn btn-secondary btn-lg btn-block" onClick={pickName}>
                  <svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                    <path d="M3 12a9 9 0 0 1 9-9 9.75 9.75 0 0 1 6.74 2.74L21 8" /><path d="M21 3v5h-5" /><path d="M21 12a9 9 0 0 1-9 9 9.75 9.75 0 0 1-6.74-2.74L3 16" /><path d="M8 16H3v5" />
                  </svg>
                  Random
                </button>
                <Button type="submit" variant="primary" size="lg" block loading={busy}>Vào chơi</Button>
              </div>
            </form>
          )}
        </div>

        <ol className="play-steps" aria-label="Các bước chơi thử">
            {STEPS.map(([art, title, text], i) => (
              <li key={title}><span className="play-step-art"><Art name={art} /><b>{i + 1}</b></span><div><strong>{title}</strong><span>{text}</span></div></li>
            ))}
        </ol>
      </div>
    </main>
  );
}
