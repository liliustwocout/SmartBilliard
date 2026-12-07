import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { GameType, MatchMode, MatchView, PublicTableInfo, TableByCodeResponse } from '../../api';
import { savePendingRoute, useAuth } from '../../auth';
import { GAME_LABEL, MATCH_MODE_LABEL } from '../../labels';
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
  const pub = useLoad(() => api<PublicTableInfo>(`/public/tables/${encodeURIComponent(code)}`), [code]);
  const targetHash = `#/t/${encodeURIComponent(code)}`;

  function goTo(href: string) {
    savePendingRoute(targetHash);
    window.location.hash = href;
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
                {pub.data.guest_enabled && (
                  <Button variant="secondary" size="lg" block onClick={() => goTo('#/play')}>
                    Chơi thử nhanh (Giao hữu, không tính Elo)
                  </Button>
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

  const info = useLoad(() => api<TableByCodeResponse>(`/venues/${venueId}/tables/by-code/${encodeURIComponent(code)}`), [venueId, code]);
  const openList = useLoad(() => api<{ items: MatchView[] }>(`/venues/${venueId}/matches/open`), [venueId]);

  const [gameType, setGameType] = useState<GameType>('pool_8');
  const [mode, setMode] = useState<MatchMode>(isGuest ? 'friendly' : 'ranked');
  const [raceTo, setRaceTo] = useState('5');
  const [openChallenge, setOpenChallenge] = useState(true);
  const [joinCode, setJoinCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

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
          game_type: gameType,
          mode: isGuest ? 'friendly' : mode,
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
              <Button variant="primary" size="lg" block loading={busy} onClick={() => void joinMatch(active.id)}>
                Vào trận với {active.player1?.name}
              </Button>
            ) : (
              <p className="muted">Bàn đang có trận đấu diễn ra. Bạn có thể tạo trận ở bàn trống hoặc dùng mã phòng khác.</p>
            )}
          </div>
        </Card>
      ) : (
        <Card>
          <form className="stack" onSubmit={createMatch} noValidate>
            <h2>Lập trận mới tại {info.data.table.name}</h2>
            <SelectField label="Thể thức" value={gameType} onChange={e => setGameType(e.target.value as GameType)}>
              {(Object.keys(GAME_LABEL) as GameType[]).map(k => <option key={k} value={k}>{GAME_LABEL[k]}</option>)}
            </SelectField>
            <SelectField label="Chế độ" value={isGuest ? 'friendly' : mode} disabled={isGuest} onChange={e => setMode(e.target.value as MatchMode)}>
              <option value="ranked">Tính hạng Elo</option>
              <option value="friendly">Giao hữu (không tính Elo)</option>
            </SelectField>
            {isGuest && <p className="muted">Tài khoản chơi thử chỉ đánh được trận Giao hữu. Đăng ký SĐT để đánh Tính hạng Elo.</p>}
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
