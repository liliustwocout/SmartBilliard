import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { LeaderboardDiscipline, LeaderboardItem, LeaderboardResponse, MatchView, VenueMatchSettings } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { DISCIPLINE_LABEL, eloTierTone, GAME_LABEL, MATCH_MODE_LABEL, MATCH_STATUS_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, Skeleton, Switch, Tabs, useToast } from '../../ui/components';

type ShopMatchTab = 'matches' | 'leaderboard' | 'settings';
const DISCIPLINES: LeaderboardDiscipline[] = ['all', 'pool', 'carom', 'snooker'];

function deltaBadge(delta: number | null | undefined) {
  if (delta === null || delta === undefined) return null;
  return <span className="muted num"> ({delta >= 0 ? `+${delta}` : delta})</span>;
}

function ShopLeaderboardTab({ venueId }: { venueId: number }) {
  const [discipline, setDiscipline] = useState<LeaderboardDiscipline>('all');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<LeaderboardItem[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const load = useCallback(async (offset: number, append: boolean) => {
    if (!venueId) return;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({ discipline, limit: '30', offset: String(offset) });
      if (debounced) qs.set('q', debounced);
      const res = await api<LeaderboardResponse>(`/venues/${venueId}/leaderboard?${qs.toString()}`);
      setItems(prev => (append ? [...prev, ...res.items] : res.items));
      setTotal(res.total ?? res.items.length);
      setHasMore(Boolean(res.has_more));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [venueId, discipline, debounced]);

  useEffect(() => { void load(0, false); }, [load]);

  return (
    <div className="stack">
      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-end', flexWrap: 'wrap' }}>
        <Tabs
          label="Bộ môn xếp hạng"
          value={discipline}
          onChange={setDiscipline}
          tabs={DISCIPLINES.map(d => ({ id: d, label: DISCIPLINE_LABEL[d] }))}
        />
        <div style={{ minWidth: 220, flex: '0 1 280px' }}>
          <Field label="Tìm cơ thủ" placeholder="Tên cơ thủ..." value={query} onChange={e => setQuery(e.target.value)} />
        </div>
      </div>

      {error && items.length === 0 ? <Card><ErrorState message={error} onRetry={() => void load(0, false)} /></Card>
        : loading ? <Skeleton height={220} />
        : (
          <>
            <DataTable
              rows={items}
              rowKey={r => String(r.customer_id)}
              empty={
                <EmptyState
                  title={debounced ? 'Không có cơ thủ khớp' : 'Chưa có bảng xếp hạng'}
                  description={debounced ? 'Thử từ khoá khác.' : 'Khách hoàn thành trận Tính hạng Elo qua QR sẽ lên bảng tại đây.'}
                />
              }
              columns={[
                { key: 'rank', header: '#', render: r => <strong className="num">#{r.rank}</strong> },
                {
                  key: 'name',
                  header: 'Cơ thủ',
                  render: r => (
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <strong>{r.name}</strong>
                      {r.tier && <Badge tone={eloTierTone(r.tier.code)}>{r.tier.name}</Badge>}
                    </div>
                  ),
                },
                { key: 'elo', header: 'Elo', align: 'right', render: r => <strong className="num">{r.elo}</strong> },
                { key: 'wl', header: 'T/B', align: 'right', render: r => <span className="num">{r.wins}-{r.losses}</span> },
                { key: 'wr', header: 'Tỷ lệ thắng', align: 'right', render: r => <span className="num">{r.win_rate ?? 0}%</span> },
                { key: 'streak', header: 'Chuỗi / Kỷ lục', align: 'right', render: r => <span className="num">{r.win_streak} / {r.best_streak}</span> },
              ]}
            />
            {items.length > 0 && (
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="muted">Đang hiển thị {items.length} / {total} cơ thủ</span>
                {hasMore && (
                  <Button variant="secondary" loading={loadingMore} onClick={() => void load(items.length, true)}>Xem thêm</Button>
                )}
              </div>
            )}
          </>
        )}
    </div>
  );
}

function ShopMatchSettingsTab({ venueId }: { venueId: number }) {
  const toast = useToast();
  const settings = useLoad(() => api<VenueMatchSettings>(`/venues/${venueId}/match-settings`), [venueId]);
  const [allowFriendly, setAllowFriendly] = useState(true);
  const [allowGuestQr, setAllowGuestQr] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!settings.data) return;
    setAllowFriendly(settings.data.allow_friendly);
    setAllowGuestQr(settings.data.allow_guest_qr);
  }, [settings.data]);

  async function save(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErr('');
    try {
      const next = await api<VenueMatchSettings>(`/venues/${venueId}/match-settings`, {
        method: 'PUT',
        body: { allow_friendly: allowFriendly, allow_guest_qr: allowFriendly ? allowGuestQr : false },
      });
      setAllowFriendly(next.allow_friendly);
      setAllowGuestQr(next.allow_guest_qr);
      toast('success', 'Đã lưu cài đặt thi đấu QR.');
      settings.reload();
    } catch (failure) {
      setErr((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (settings.error && !settings.data) return <Card><ErrorState message={settings.error} onRetry={settings.reload} /></Card>;
  if (!settings.data) return <Skeleton height={180} />;

  return (
    <Card>
      <form className="stack" onSubmit={save} noValidate>
        <h2>Cài đặt thi đấu QR tại quán</h2>
        <Switch
          label="Cho phép chế độ Giao hữu (không tính Elo)"
          checked={allowFriendly}
          onChange={checked => {
            setAllowFriendly(checked);
            if (!checked) setAllowGuestQr(false);
          }}
        />
        <p className="muted">
          Khi tắt chế độ Giao hữu, mọi trận lập qua QR trên bàn đều bắt buộc Tính hạng Elo (khách phải đăng nhập bằng SĐT).
        </p>
        <Switch
          label="Cho phép khách chơi nhanh qua QR (không cần SĐT, chỉ đánh Giao hữu)"
          checked={allowFriendly && allowGuestQr}
          disabled={!allowFriendly}
          onChange={setAllowGuestQr}
        />
        <p className="muted">
          Khách quét QR trên bàn có thể nhập biệt danh để chơi ngay trận Giao hữu mà không cần đăng ký SĐT. Tài khoản chơi nhanh không check-in, không đặt bàn và không quay thưởng.
        </p>
        {settings.data.platform_guest_venue && (
          <p className="notice" role="status">
            Quán này đang được bật chơi thử ở cấp hệ thống (<code>MANAGE_GUEST_VENUE_SLUG</code>), nên nút chơi thử vẫn hiện miễn là chế độ Giao hữu đang bật.
          </p>
        )}
        {err && <p className="field-error" role="alert">{err}</p>}
        <div>
          <Button type="submit" variant="primary" loading={busy}>Lưu cài đặt</Button>
        </div>
      </form>
    </Card>
  );
}

export function ShopMatchesPage() {
  const { state } = useAuth();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isOwner = user?.role === 'owner';

  const [tab, setTab] = useState<ShopMatchTab>('matches');
  const [filter, setFilter] = useState<'all' | 'DISPUTED' | 'ACTIVE'>('all');
  const matches = useLoad(() => api<{ items: MatchView[] }>(`/venues/${venueId}/matches`), [venueId]);

  const [resolving, setResolving] = useState<MatchView | null>(null);
  const [correcting, setCorrecting] = useState<MatchView | null>(null);
  const [score1, setScore1] = useState('0');
  const [score2, setScore2] = useState('0');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    const activeModal = resolving ?? correcting;
    if (!activeModal) return;
    setScore1(String(activeModal.score1));
    setScore2(String(activeModal.score2));
    setReason(resolving ? (activeModal.dispute_reason ?? '') : '');
    setErr('');
  }, [resolving, correcting]);

  async function resolveComplete(e: FormEvent) {
    e.preventDefault();
    if (!resolving) return;
    setBusy(true); setErr('');
    try {
      await api(`/venues/${venueId}/matches/${resolving.id}/resolve`, {
        body: { action: 'complete', score1: Number(score1), score2: Number(score2), reason },
      });
      toast('success', 'Đã chốt kết quả trận đấu.');
      setResolving(null);
      matches.reload();
    } catch (failure) { setErr((failure as Error).message); } finally { setBusy(false); }
  }

  async function resolveCancel() {
    if (!resolving) return;
    setBusy(true); setErr('');
    try {
      await api(`/venues/${venueId}/matches/${resolving.id}/resolve`, {
        body: { action: 'cancel', reason },
      });
      toast('info', 'Đã huỷ trận đấu.');
      setResolving(null);
      matches.reload();
    } catch (failure) { setErr((failure as Error).message); } finally { setBusy(false); }
  }

  async function correctMatch(action: 'update_score' | 'cancel') {
    if (!correcting) return;
    if (reason.trim().length < 3) {
      setErr('Nhập lý do điều chỉnh (ít nhất 3 ký tự).');
      return;
    }
    setBusy(true); setErr('');
    try {
      await api(`/venues/${venueId}/matches/${correcting.id}/correct`, {
        body: action === 'cancel'
          ? { action: 'cancel', reason: reason.trim() }
          : { action: 'update_score', score1: Number(score1), score2: Number(score2), reason: reason.trim() },
      });
      toast('success', action === 'cancel' ? 'Đã huỷ trận và hoàn tác Elo.' : 'Đã cập nhật tỷ số và tính lại Elo toàn quán.');
      setCorrecting(null);
      matches.reload();
    } catch (failure) { setErr((failure as Error).message); } finally { setBusy(false); }
  }

  const rows = (matches.data?.items ?? []).filter(m => {
    if (filter === 'DISPUTED') return m.status === 'DISPUTED';
    if (filter === 'ACTIVE') return m.status === 'WAITING' || m.status === 'IN_PROGRESS' || m.status === 'PENDING_CONFIRM';
    return true;
  });

  const pageTabs: Array<{ id: ShopMatchTab; label: string }> = isOwner
    ? [
      { id: 'matches', label: 'Trận đấu' },
      { id: 'leaderboard', label: 'Bảng xếp hạng' },
      { id: 'settings', label: 'Cài đặt QR' },
    ]
    : [
      { id: 'matches', label: 'Trận đấu' },
      { id: 'leaderboard', label: 'Bảng xếp hạng' },
    ];

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Thi đấu QR</h1>
        {tab === 'matches' && <Button variant="secondary" onClick={matches.reload}>Làm mới</Button>}
      </div>

      <Tabs label="Mục thi đấu QR" value={tab} onChange={setTab} tabs={pageTabs} />

      {tab === 'leaderboard' && <ShopLeaderboardTab venueId={venueId} />}
      {tab === 'settings' && isOwner && <ShopMatchSettingsTab venueId={venueId} />}

      {tab === 'matches' && (
        <>
          <Tabs
            label="Lọc trận đấu"
            value={filter}
            onChange={setFilter}
            tabs={[
              { id: 'all', label: 'Tất cả' },
              { id: 'DISPUTED', label: 'Cần phân xử' },
              { id: 'ACTIVE', label: 'Đang diễn ra' },
            ]}
          />
          {matches.error ? <Card><ErrorState message={matches.error} onRetry={matches.reload} /></Card>
            : !matches.data ? <Skeleton height={220} />
            : (
              <DataTable
                rows={rows}
                rowKey={m => m.id}
                empty={<EmptyState title="Chưa có trận đấu QR nào" description="In mã QR từng bàn trong mục Bàn và giá để khách quét lập trận." />}
                columns={[
                  { key: 'table', header: 'Bàn', render: m => <strong>{m.table_name ?? `Bàn #${m.table_id}`}</strong> },
                  {
                    key: 'players',
                    header: 'Cặp đấu',
                    render: m => (
                      <span>
                        {m.player1?.name}{deltaBadge(m.player1?.elo_delta)}{' '}
                        <strong className="num">{m.score1} – {m.score2}</strong>{' '}
                        {m.player2?.name ?? '(chờ)'}{deltaBadge(m.player2?.elo_delta)}
                      </span>
                    ),
                  },
                  {
                    key: 'meta',
                    header: 'Thể thức',
                    render: m => (
                      <div>
                        <div>{GAME_LABEL[m.game_type]} · {MATCH_MODE_LABEL[m.mode]}</div>
                        {m.rating_status === 'daily_pair_cap' && <div className="muted">Quá 3 trận/ngày (không đổi Elo)</div>}
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Trạng thái',
                    render: m => {
                      const meta = MATCH_STATUS_LABEL[m.status];
                      return <Badge tone={meta.tone}>{meta.text}</Badge>;
                    },
                  },
                  { key: 'time', header: 'Thời gian', render: m => dateTime(m.created_at) },
                  {
                    key: 'act',
                    header: '',
                    align: 'right',
                    render: m => ['WAITING', 'IN_PROGRESS', 'PENDING_CONFIRM', 'DISPUTED'].includes(m.status) ? (
                      <Button size="sm" onClick={() => setResolving(m)}>Xử lý</Button>
                    ) : isOwner && m.status === 'COMPLETED' ? (
                      <Button size="sm" variant="secondary" onClick={() => setCorrecting(m)}>Điều chỉnh</Button>
                    ) : null,
                  },
                ]}
              />
            )}
        </>
      )}

      <Modal open={resolving !== null} title="Phân xử / xử lý trận" onClose={() => setResolving(null)}>
        {resolving && (
          <form className="stack" onSubmit={resolveComplete} noValidate>
            <p><strong>{resolving.player1?.name}</strong> vs <strong>{resolving.player2?.name ?? 'Chưa có đối thủ'}</strong></p>
            {resolving.dispute_reason && <p className="notice">Ghi chú khiếu nại: {resolving.dispute_reason}</p>}
            {resolving.player2 && (
              <div className="row">
                <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${resolving.player1?.name}`} inputMode="numeric" value={score1} onChange={e => setScore1(e.target.value)} /></div>
                <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${resolving.player2?.name}`} inputMode="numeric" value={score2} onChange={e => setScore2(e.target.value)} /></div>
              </div>
            )}
            <Field label="Ghi chú quầy" value={reason} onChange={e => setReason(e.target.value)} placeholder="VD: Đã đối chiếu camera / xác nhận tại quầy" />
            {err && <p className="field-error" role="alert">{err}</p>}
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <Button variant="danger" loading={busy} onClick={() => void resolveCancel()}>Huỷ trận</Button>
              <div className="row">
                <Button variant="ghost" onClick={() => setResolving(null)}>Đóng</Button>
                {resolving.player2 && <Button type="submit" variant="primary" loading={busy}>Chốt kết quả</Button>}
              </div>
            </div>
          </form>
        )}
      </Modal>

      <Modal open={correcting !== null} title="Điều chỉnh kết quả & Elo" onClose={() => setCorrecting(null)}>
        {correcting && (
          <form className="stack" onSubmit={e => { e.preventDefault(); void correctMatch('update_score'); }} noValidate>
            <p><strong>{correcting.player1?.name}</strong> vs <strong>{correcting.player2?.name ?? '—'}</strong></p>
            <p className="muted">Thao tác này sẽ tính lại toàn bộ Elo và bảng xếp hạng của quán theo đúng thứ tự thời gian.</p>
            <div className="row">
              <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${correcting.player1?.name}`} inputMode="numeric" value={score1} onChange={e => setScore1(e.target.value)} /></div>
              <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${correcting.player2?.name}`} inputMode="numeric" value={score2} onChange={e => setScore2(e.target.value)} /></div>
            </div>
            <Field label="Lý do điều chỉnh" value={reason} onChange={e => setReason(e.target.value)} placeholder="VD: Khách nhập nhầm tỷ số và đồng ý sửa lại" />
            {err && <p className="field-error" role="alert">{err}</p>}
            <div className="row" style={{ justifyContent: 'space-between', flexWrap: 'wrap' }}>
              <Button variant="danger" loading={busy} onClick={() => void correctMatch('cancel')}>Huỷ trận &amp; hoàn tác Elo</Button>
              <div className="row">
                <Button variant="ghost" onClick={() => setCorrecting(null)}>Đóng</Button>
                <Button type="submit" variant="primary" loading={busy}>Lưu tỷ số &amp; tính lại Elo</Button>
              </div>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
