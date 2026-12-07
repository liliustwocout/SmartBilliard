import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { GameType, MatchMode, MatchView, PublicTableInfo, TableByCodeResponse } from '../../api';
import { savePendingRoute, useAuth } from '../../auth';
import { allowedGamesForTable, GAME_LABEL, MATCH_MODE_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ErrorState, Field, SelectField, Skeleton, Switch, useToast } from '../../ui/components';
import { BrandBall, FeltTable } from '../../ui/FeltTable';
import { ThemeToggle } from '../../ui/ThemeToggle';

/** Trang vào khi khách quét mã QR gắn trên bàn (`#/t/<code>`). */
export function TableMatchEntryPage({ code }: { code: string }) {
  const { state } = useAuth();
  if (state.status === 'loading') return <Skeleton height={200} />;
  if (state.status === 'anonymous') return <AnonymousTableEntry code={code} />;
  if (state.user.role !== 'customer') {
    return (
      <Card>
        <div className="stack">
          <h1>Mã QR bàn</h1>
          <p className="muted">Bạn đang đăng nhập tài khoản vận hành ({state.user.display_name}). Khách cần dùng tài khoản khách để lập trận từ mã QR.</p>
          <a className="btn btn-secondary" href="#/matches">Xem danh sách trận tại quán</a>
        </div>
      </Card>
    );
  }
  return <CustomerTableMatch code={code} />;
}

function AnonymousTableEntry({ code }: { code: string }) {
  const { joinGuest } = useAuth();
  const pub = useLoad(() => api<PublicTableInfo>(`/public/tables/${encodeURIComponent(code)}`), [code]);
  const [guestMode, setGuestMode] = useState(false);
  const [nickname, setNickname] = useState('');
  const [guestBusy, setGuestBusy] = useState(false);
  const [guestError, setGuestError] = useState('');
  const targetHash = `#/t/${encodeURIComponent(code)}`;

  function goTo(href: string) {
    savePendingRoute(targetHash);
    window.location.hash = href;
  }

  async function submitGuest(e: FormEvent) {
    e.preventDefault();
    if (!pub.data) return;
    const cleaned = nickname.trim().replace(/\s+/g, ' ');
    if (cleaned.length < 2 || cleaned.length > 24) {
      setGuestError('Biệt danh cần dài từ 2 đến 24 ký tự.');
      return;
    }
    setGuestBusy(true);
    setGuestError('');
    try {
      savePendingRoute(targetHash);
      await joinGuest(cleaned, pub.data.venue_slug);
    } catch (failure) {
      setGuestError((failure as Error).message);
    } finally {
      setGuestBusy(false);
    }
  }

  return (
    <main className="customer-auth">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="brand" style={{ color: 'var(--brand)' }}><BrandBall />SmartBilliard</div>
        <ThemeToggle />
      </div>
      {pub.error ? <ErrorState message={pub.error} onRetry={pub.reload} />
        : !pub.data ? <Skeleton height={140} />
        : (
          <>
            <div className="customer-hero">
              <FeltTable title={pub.data.table_name} />
              <div className="stack" style={{ gap: 4 }}>
                <p className="muted">{pub.data.venue_name}</p>
                <h1>Thi đấu tại {pub.data.table_name}</h1>
              </div>
            </div>
            <Card>
              <div className="stack">
                <p>Đăng nhập tài khoản của bạn tại quán để lập trận hoặc ghép đôi với cơ thủ đang chờ ở bàn này.</p>
                <Button variant="primary" size="lg" block onClick={() => goTo(`#/c/${pub.data!.venue_slug}`)}>
                  Đăng nhập / Đăng ký tài khoản quán
                </Button>
                {pub.data.guest_enabled && !guestMode && (
                  <Button variant="secondary" size="lg" block onClick={() => { setGuestMode(true); setGuestError(''); }}>
                    Chơi nhanh không cần SĐT (Giao hữu)
                  </Button>
                )}
                {pub.data.guest_enabled && guestMode && (
                  <form className="stack" onSubmit={submitGuest} noValidate>
                    <Field
                      label="Biệt danh (2–24 ký tự)"
                      value={nickname}
                      maxLength={24}
                      autoComplete="off"
                      placeholder="VD: Minh Anh"
                      error={guestError || undefined}
                      onChange={e => { setNickname(e.target.value); if (guestError) setGuestError(''); }}
                    />
                    <div className="row">
                      <Button variant="ghost" onClick={() => { setGuestMode(false); setGuestError(''); }}>Quay lại</Button>
                      <Button type="submit" variant="primary" loading={guestBusy}>Vào bàn chơi Giao hữu</Button>
                    </div>
                  </form>
                )}
              </div>
            </Card>
          </>
        )}
    </main>
  );
}

function CustomerTableMatch({ code }: { code: string }) {
  const { state } = useAuth();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isGuest = Boolean(user?.is_guest);
  const isTrial = Boolean(user?.is_guest && user?.is_trial !== false);
  const isQrGuest = Boolean(user?.is_guest && user?.is_trial === false);

  const info = useLoad(() => api<TableByCodeResponse>(`/venues/${venueId}/tables/by-code/${encodeURIComponent(code)}`), [venueId, code]);
  const openList = useLoad(() => api<{ items: MatchView[] }>(`/venues/${venueId}/matches/open`), [venueId]);

  const [gameType, setGameType] = useState<GameType>('pool_8');
  const [mode, setMode] = useState<MatchMode>('ranked');
  const [raceTo, setRaceTo] = useState('5');
  const [openChallenge, setOpenChallenge] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const allowedGames = info.data
    ? allowedGamesForTable(info.data.table.table_type, info.data.table.allowed_game_types)
    : (['pool_8'] as GameType[]);
  const effectiveGameType: GameType = allowedGames.includes(gameType) ? gameType : allowedGames[0];
  const allowFriendly = info.data?.allow_friendly ?? true;
  const effectiveMode: MatchMode = isQrGuest ? 'friendly' : (isTrial ? mode : (allowFriendly ? mode : 'ranked'));

  async function createMatch(e: FormEvent) {
    e.preventDefault();
    if (!info.data) return;
    const race = Number(raceTo);
    if (!Number.isInteger(race) || race < 1 || race > 21) { setError('Chạm mấy cần từ 1 đến 21.'); return; }
    setBusy(true); setError('');
    try {
      const created = await api<MatchView>(`/venues/${venueId}/matches`, {
        body: {
          table_id: info.data.table.id,
          game_type: effectiveGameType,
          mode: effectiveMode,
          race_to: race,
          open_challenge: openChallenge,
        },
      });
      toast('success', `Đã lập phòng chờ trên ${info.data.table.name}.`);
      window.location.hash = `#/my/match/${created.id}`;
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  async function joinMatch(matchId: string) {
    setBusy(true); setError('');
    try {
      const joined = await api<MatchView>(`/venues/${venueId}/matches/${matchId}/join`, { body: {} });
      toast('success', 'Đã vào trận!');
      window.location.hash = `#/my/match/${joined.id}`;
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  async function submitJoinCode(e: FormEvent) {
    e.preventDefault();
    if (!joinCode.trim()) return;
    setBusy(true); setError('');
    try {
      const joined = await api<MatchView>(`/venues/${venueId}/matches/join-by-code`, { body: { join_code: joinCode.trim() } });
      toast('success', 'Đã vào trận!');
      window.location.hash = `#/my/match/${joined.id}`;
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  if (info.error) return <Card><ErrorState message={info.error} onRetry={info.reload} /></Card>;
  if (!info.data) return <Skeleton height={220} />;

  const active = info.data.active_match;
  const isParticipant = Boolean(active && user && (active.player1?.id === user.id || active.player2?.id === user.id));

  return (
    <div className="stack">
      <div className="page-head">
        <h1>{info.data.table.name}</h1>
        <Badge tone="info">{user?.venue?.name}</Badge>
      </div>
      {isTrial && <p className="muted">Bản chơi thử: không cần quét QR, đối thủ là máy.</p>}

      {error && <p className="field-error" role="alert">{error}</p>}

      {active ? (
        <Card>
          <div className="stack">
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <h2>{GAME_LABEL[active.game_type]} · Chạm {active.race_to}</h2>
              <Badge tone={active.mode === 'ranked' ? 'info' : 'neutral'}>{MATCH_MODE_LABEL[active.mode]}</Badge>
            </div>
            <p>
              <strong>{active.player1?.name}</strong>
              {active.player2 ? <> vs <strong>{active.player2.name}</strong></> : ' đang chờ đối thủ tại bàn này'}
            </p>
            {isParticipant ? (
              <a className="btn btn-primary btn-lg btn-block" href={`#/my/match/${active.id}`}>Mở màn hình trận đấu</a>
            ) : active.status === 'WAITING' ? (
              isQrGuest && active.mode === 'ranked' ? (
                <p className="notice" role="status">
                  Trận này đang mở chế độ Tính hạng Elo. Tài khoản chơi nhanh chỉ tham gia được trận Giao hữu — đăng nhập số điện thoại để vào trận.
                </p>
              ) : (
                <Button variant="primary" size="lg" block loading={busy} onClick={() => void joinMatch(active.id)}>
                  Vào trận với {active.player1?.name}
                </Button>
              )
            ) : (
              <p className="muted">Bàn đang có trận đấu diễn ra. Bạn có thể tạo trận ở bàn trống hoặc dùng mã phòng khác.</p>
            )}
          </div>
        </Card>
      ) : isQrGuest && !allowFriendly ? (
        <Card>
          <div className="stack">
            <h2>Chế độ Giao hữu đang tắt</h2>
            <p className="muted">Quán hiện chỉ mở chế độ Tính hạng Elo. Hãy đăng nhập bằng số điện thoại để lập trận.</p>
            {user?.venue?.slug && <a className="btn btn-primary" href={`#/c/${user.venue.slug}`}>Đăng nhập tài khoản quán</a>}
          </div>
        </Card>
      ) : (
        <Card>
          <form className="stack" onSubmit={createMatch} noValidate>
            <h2>Lập trận mới tại {info.data.table.name}</h2>
            <SelectField
              label="Thể thức"
              value={effectiveGameType}
              disabled={allowedGames.length <= 1}
              onChange={e => setGameType(e.target.value as GameType)}
            >
              {allowedGames.map(k => <option key={k} value={k}>{GAME_LABEL[k]}</option>)}
            </SelectField>
            <SelectField
              label="Chế độ"
              value={effectiveMode}
              disabled={isQrGuest || (!isTrial && !allowFriendly)}
              onChange={e => setMode(e.target.value as MatchMode)}
            >
              {allowFriendly || isTrial ? (
                <>
                  <option value="ranked">Tính hạng Elo</option>
                  <option value="friendly">Giao hữu (không tính Elo)</option>
                </>
              ) : (
                <option value="ranked">Tính hạng Elo</option>
              )}
            </SelectField>
            {isQrGuest && <p className="muted">Tài khoản chơi nhanh chỉ đánh được trận Giao hữu. Đăng ký SĐT để đánh Tính hạng Elo.</p>}
            {!isGuest && !allowFriendly && <p className="muted">Quán đang tắt chế độ Giao hữu; mọi trận đấu tại bàn đều tính hạng Elo.</p>}
            <Field label="Chạm mấy (Race to)" inputMode="numeric" value={raceTo} onChange={e => setRaceTo(e.target.value)} />
            <Switch label="Mở kèo cho cơ thủ khác trong quán thấy" checked={openChallenge} onChange={setOpenChallenge} />
            <Button type="submit" variant="primary" size="lg" block loading={busy}>Lập phòng chờ QR</Button>
          </form>
        </Card>
      )}

      <Card>
        <form className="stack" onSubmit={submitJoinCode} noValidate>
          <h2>Hoặc nhập mã phòng</h2>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 160px' }}>
              <Field label="Mã phòng 6 ký tự" value={joinCode} onChange={e => setJoinCode(e.target.value.toUpperCase())} maxLength={10} placeholder="VD: AB23CD" />
            </div>
            <Button type="submit" variant="secondary" loading={busy}>Vào trận</Button>
          </div>
        </form>
      </Card>

      {openList.data && openList.data.items.filter(m => m.id !== active?.id).length > 0 && (
        <Card>
          <div className="stack">
            <h2>Kèo đang mở tại quán</h2>
            {openList.data.items.filter(m => m.id !== active?.id).map(m => (
              <div key={m.id} className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <strong>{m.table_name} · {m.player1?.name}</strong>
                  <div className="muted">{GAME_LABEL[m.game_type]} · Chạm {m.race_to} · {MATCH_MODE_LABEL[m.mode]}</div>
                </div>
                {m.player1?.id === user?.id ? (
                  <a className="btn btn-secondary btn-sm" href={`#/my/match/${m.id}`}>Mở phòng</a>
                ) : isQrGuest && m.mode === 'ranked' ? (
                  <Badge tone="neutral">Tính hạng · Cần SĐT</Badge>
                ) : (
                  <Button size="sm" variant="primary" loading={busy} onClick={() => void joinMatch(m.id)}>Nhận kèo</Button>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
