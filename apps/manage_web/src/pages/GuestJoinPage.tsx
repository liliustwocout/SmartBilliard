import { useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../api';
import type { PublicGuest } from '../api';
import { useAuth } from '../auth';
import { Button, Card, Field, Skeleton } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { ThemeToggle } from '../ui/ThemeToggle';

export function GuestJoinPage() {
  const { joinGuest } = useAuth();
  const [status, setStatus] = useState<'loading' | 'enabled' | 'disabled'>('loading');
  const [venueName, setVenueName] = useState<string | null>(null);
  const [nickname, setNickname] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);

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
      return;
    }
    busyRef.current = true;
    setBusy(true);
    setError('');
    try {
      await joinGuest(nickname);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }

  return (
    <main className="customer-auth">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="brand" style={{ color: 'var(--brand)' }}><BrandBall /><span>SmartBilliard</span></div>
        <ThemeToggle />
      </div>
      <a className="back-link" href="#/">‹ Về trang giới thiệu</a>

      {status === 'loading' ? (
        <Skeleton height={160} />
      ) : status === 'disabled' ? (
        <Card>
          <div className="stack">
            <h1>Chơi thử đang tắt.</h1>
            <p className="muted">Hiện chưa mở quán chơi thử. Bạn có thể quay lại trang giới thiệu.</p>
            <a className="btn btn-secondary btn-block" href="#/">Về trang giới thiệu</a>
          </div>
        </Card>
      ) : (
        <Card>
          <form className="stack" onSubmit={submit} noValidate>
            <div className="stack" style={{ gap: 'var(--space-1)' }}>
              <h1>Chơi thử</h1>
              {venueName && <p className="muted">Quán chơi thử: {venueName}</p>}
            </div>
            <Field
              label="Biệt danh"
              value={nickname}
              maxLength={24}
              autoComplete="off"
              placeholder="Ví dụ: Minh"
              hint="Từ 2 đến 24 ký tự, không cần mật khẩu."
              error={error || undefined}
              onChange={e => setNickname(e.target.value)}
            />
            <Button type="submit" variant="primary" size="lg" block loading={busy}>Vào chơi</Button>
            <p className="notice notice-warn" role="note">
              Bản chơi thử: điểm và voucher không có giá trị quy đổi.
            </p>
          </form>
        </Card>
      )}
    </main>
  );
}
