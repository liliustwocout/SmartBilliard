import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { GameState, MyMatchesResponse } from '../../api';
import { useAuth } from '../../auth';
import { hasFeature } from '../../plans';
import { eloTierTone } from '../../labels';
import { useMascotMuted } from '../../mascotPrefs';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ConfirmDialog, Field, Switch, useToast } from '../../ui/components';
import { InstallGuide } from '../../ui/InstallGuide';
import { ThemeToggle } from '../../ui/ThemeToggle';
import { initials } from './CustomerShell';

export function ProfilePage() {
  const { state, logout, changePassword } = useAuth();
  const [muted, setMuted] = useMascotMuted();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isGuest = Boolean(user?.is_guest);
  const isTrial = Boolean(user?.is_guest && user?.is_trial !== false);
  const isQrGuest = Boolean(user?.is_guest && user?.is_trial === false);
  const loyalty = hasFeature(user, 'loyalty');
  const canMatch = hasFeature(user, 'matches');
  const game = useLoad(() => (loyalty ? api<GameState>(`/venues/${venueId}/my/game`) : Promise.resolve(null)), [venueId, loyalty]);
  const [rating, setRating] = useState<MyMatchesResponse['rating']>(null);
  const [changing, setChanging] = useState(false);

  useEffect(() => {
    if (!venueId || isGuest || !canMatch) { setRating(null); return; }
    let cancelled = false;
    api<MyMatchesResponse>(`/venues/${venueId}/my/matches?limit=1`)
      .then(res => { if (!cancelled) setRating(res.rating); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [venueId, isGuest, canMatch]);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  async function leave() {
    await logout();
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (next !== confirm) { setError('Hai lần nhập mật khẩu mới chưa khớp.'); return; }
    if (isTrial) {
      if (!next) { setError('Nhập mật khẩu mới.'); return; }
      toast('success', 'Đã giả lập đổi mật khẩu.');
      setError(''); setChanging(false); setNext(''); setConfirm('');
      return;
    }
    setBusy(true); setError('');
    try {
      await changePassword(current, next);
      toast('success', 'Đã đổi mật khẩu.');
      setChanging(false); setCurrent(''); setNext(''); setConfirm('');
    } catch (reason) { setError((reason as Error).message); } finally { setBusy(false); }
  }

  return (
    <>
      <section className="profile-head">
        <span className="profile-avatar" aria-hidden="true">{initials(user?.display_name)}</span>
        <div>
          <h1>{user?.display_name}</h1>
          {!isGuest && <p className="muted num">{user?.login}</p>}
          <p className="muted">{user?.venue?.name}</p>
        </div>
      </section>

      {game.data && (
        <div className="profile-stats">
          <div><strong className="num">{game.data.points}</strong><span>điểm</span></div>
          <div><strong className="num">{game.data.streak}</strong><span>ngày liên tiếp</span></div>
          <div><strong>{game.data.level.name}</strong><span>hạng</span></div>
        </div>
      )}

      {!isGuest && rating && (
        <Card>
          <div className="stack" style={{ gap: 'var(--space-2)' }}>
            <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
              <h2>Thi đấu &amp; Elo</h2>
              {rating.tier && <Badge tone={eloTierTone(rating.tier.code)}>{rating.tier.name}</Badge>}
            </div>
            <div className="profile-stats">
              <div><strong className="num">{rating.rank ? `#${rating.rank}` : '—'}</strong><span>hạng quán</span></div>
              <div><strong className="num">{rating.elo}</strong><span>Elo</span></div>
              <div><strong className="num">{rating.wins}/{rating.matches_played}</strong><span>thắng ({rating.win_rate ?? 0}%)</span></div>
            </div>
          </div>
        </Card>
      )}

      <nav className="menu-list" aria-label="Tài khoản">
        {canMatch && <a href="#/my/rank"><span>Bảng xếp hạng Elo</span><span aria-hidden="true">›</span></a>}
        {canMatch && <a href="#/my/matches"><span>Lịch sử thi đấu QR</span><span aria-hidden="true">›</span></a>}
        {hasFeature(user, 'camera_ai') && <a href="#/my/highlights"><span>Video Highlight của tôi</span><span aria-hidden="true">›</span></a>}
        {!isQrGuest && hasFeature(user, 'booking') && <a href="#/my/bookings"><span>Lịch đặt bàn</span><span aria-hidden="true">›</span></a>}
        {!isQrGuest && <a href="#/my/history"><span>Lịch sử chơi</span><span aria-hidden="true">›</span></a>}
        <a href="#/my/wallet"><span>Ví và voucher</span><span aria-hidden="true">›</span></a>
      </nav>

      {!isQrGuest && (
        <Card>
          <div className="stack">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2>Mật khẩu</h2>
              {!changing && <Button size="sm" onClick={() => setChanging(true)}>Đổi mật khẩu</Button>}
            </div>
            {isTrial && <p className="muted">Bản chơi thử: mật khẩu không được gửi đi hay lưu lại. Đừng nhập mật khẩu thật.</p>}
            {changing && (
              <form className="stack" onSubmit={submit} noValidate>
                {!isTrial && (
                  <Field label="Mật khẩu hiện tại" type="password" autoComplete="current-password" value={current} onChange={e => setCurrent(e.target.value)} />
                )}
                <Field label="Mật khẩu mới" type="password" autoComplete="new-password" value={next} onChange={e => setNext(e.target.value)} hint={isTrial ? undefined : 'Ít nhất 10 ký tự, không toàn số.'} />
                <Field label="Nhập lại mật khẩu mới" type="password" autoComplete="new-password" value={confirm} onChange={e => setConfirm(e.target.value)} error={error || undefined} />
                <div className="row"><Button variant="ghost" onClick={() => { setChanging(false); setError(''); }}>Huỷ</Button><Button type="submit" variant="primary" loading={busy}>Lưu mật khẩu mới</Button></div>
              </form>
            )}
          </div>
        </Card>
      )}

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span>Giao diện sáng/tối</span>
            <ThemeToggle />
          </div>
          <Switch label="Hiện Billy" checked={!muted} onChange={checked => setMuted(!checked)} />
          <InstallGuide />
        </div>
      </Card>
      <Button variant="danger" size="lg" block onClick={() => { if (isGuest) setConfirmLogout(true); else void leave(); }}>Đăng xuất</Button>
      {isGuest && (
        <ConfirmDialog
          open={confirmLogout}
          danger
          title="Đăng xuất khỏi bản chơi thử?"
          description={confirmLogout ? 'Đăng xuất sẽ mất tài khoản chơi thử, gồm điểm và voucher.' : ''}
          confirmLabel={confirmLogout ? 'Đăng xuất' : ''}
          onCancel={() => setConfirmLogout(false)}
          onConfirm={() => { setConfirmLogout(false); void leave(); }}
        />
      )}
    </>
  );
}
