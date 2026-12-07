import { useCallback, useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { MatchView, VenueHighlightClipItem } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { GAME_LABEL, MATCH_MODE_LABEL, MATCH_STATUS_LABEL, RATING_STATUS_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ErrorState, Field, Skeleton, useToast } from '../../ui/components';

const POLL_MS = 4000;

function formatMmSs(totalSec: number): string {
  const s = Math.max(0, totalSec);
  const mm = String(Math.floor(s / 60)).padStart(2, '0');
  const ss = String(s % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function MatchLivePage({ matchId }: { matchId: string }) {
  const { state } = useAuth();
  const toast = useToast();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isTrial = Boolean(user?.is_guest && user?.is_trial !== false);

  const { data: match, error, reload } = useLoad(
    () => api<MatchView>(`/venues/${venueId}/matches/${matchId}`),
    [venueId, matchId],
  );

  const [score1, setScore1] = useState('0');
  const [score2, setScore2] = useState('0');
  const [reason, setReason] = useState('');
  const [disputing, setDisputing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState('');
  const [countdown, setCountdown] = useState(0);
  const [hlEnabled, setHlEnabled] = useState(false);
  const [clips, setClips] = useState<VenueHighlightClipItem[]>([]);
  const [hlBusy, setHlBusy] = useState(false);

  const loadHighlights = useCallback(() => {
    if (!venueId || !matchId) return;
    api<{ items: VenueHighlightClipItem[] }>(`/venues/${venueId}/matches/${matchId}/highlights`)
      .then(res => setClips(res.items ?? []))
      .catch(() => {});
  }, [venueId, matchId]);

  useEffect(() => {
    if (!venueId) return;
    let cancelled = false;
    api<{ enabled: boolean }>(`/venues/${venueId}/highlights/availability`)
      .then(res => { if (!cancelled) setHlEnabled(Boolean(res.enabled)); })
      .catch(() => { if (!cancelled) setHlEnabled(false); });
    loadHighlights();
    return () => { cancelled = true; };
  }, [venueId, loadHighlights]);

  useEffect(() => {
    if (!clips.some(c => c.status === 'QUEUED' || c.status === 'PROCESSING')) return;
    const t = setInterval(loadHighlights, 2000);
    return () => clearInterval(t);
  }, [clips, loadHighlights]);

  useEffect(() => {
    if (!match) return;
    setScore1(String(match.score1));
    setScore2(String(match.score2));
    setCountdown(match.confirm_remaining_seconds);
  }, [match?.id, match?.score1, match?.score2, match?.status, match?.confirm_remaining_seconds]);

  useEffect(() => {
    if (!match || !['WAITING', 'IN_PROGRESS', 'PENDING_CONFIRM'].includes(match.status)) return;
    const poll = setInterval(() => { reload(); }, POLL_MS);
    return () => clearInterval(poll);
  }, [match?.status, reload]);

  useEffect(() => {
    if (match?.status !== 'PENDING_CONFIRM') return;
    const tick = setInterval(() => {
      setCountdown(v => {
        if (v <= 1) { reload(); return 0; }
        return v - 1;
      });
    }, 1000);
    return () => clearInterval(tick);
  }, [match?.status, reload]);

  async function copyJoinCode(code: string) {
    try { await navigator.clipboard.writeText(code); toast('success', `Đã sao chép mã phòng ${code}.`); }
    catch { toast('error', 'Không sao chép được mã phòng.'); }
  }

  async function nudgeScore(delta1: number, delta2: number) {
    if (!match) return;
    const next1 = Math.max(0, Math.min(99, Number(score1 || 0) + delta1));
    const next2 = Math.max(0, Math.min(99, Number(score2 || 0) + delta2));
    setScore1(String(next1));
    setScore2(String(next2));
    try {
      await api<MatchView>(`/venues/${venueId}/matches/${match.id}/score`, {
        method: 'PATCH',
        body: { score1: next1, score2: next2 },
      });
      reload();
    } catch (failure) { setFormError((failure as Error).message); }
  }

  async function submitFinalScore(e: FormEvent) {
    e.preventDefault();
    if (!match) return;
    const s1 = Number(score1);
    const s2 = Number(score2);
    if (!Number.isInteger(s1) || !Number.isInteger(s2) || s1 < 0 || s2 < 0 || s1 > 99 || s2 > 99) {
      setFormError('Tỷ số cần là số nguyên từ 0 đến 99.');
      return;
    }
    if (s1 === s2) {
      setFormError('Tỷ số không được hoà.');
      return;
    }
    setBusy(true); setFormError('');
    try {
      await api<MatchView>(`/venues/${venueId}/matches/${match.id}/submit`, { body: { score1: s1, score2: s2 } });
      toast('success', 'Đã gửi tỷ số cuối cùng. Chờ đối thủ xác nhận (tự chốt sau 5 phút).');
      reload();
    } catch (failure) { setFormError((failure as Error).message); } finally { setBusy(false); }
  }

  async function confirmMatch() {
    if (!match) return;
    setBusy(true); setFormError('');
    try {
      await api<MatchView>(`/venues/${venueId}/matches/${match.id}/confirm`, { body: {} });
      toast('success', 'Đã xác nhận kết quả trận đấu.');
      reload();
    } catch (failure) { setFormError((failure as Error).message); } finally { setBusy(false); }
  }

  async function sendDispute(e: FormEvent) {
    e.preventDefault();
    if (!match) return;
    if (reason.trim().length < 2) { setFormError('Nhập lý do sai tỷ số.'); return; }
    setBusy(true); setFormError('');
    try {
      await api<MatchView>(`/venues/${venueId}/matches/${match.id}/dispute`, { body: { reason: reason.trim() } });
      setDisputing(false);
      toast('info', 'Đã báo sai tỷ số. Nhờ nhân viên quầy phân xử.');
      reload();
    } catch (failure) { setFormError((failure as Error).message); } finally { setBusy(false); }
  }

  async function cancelMatch() {
    if (!match) return;
    setBusy(true); setFormError('');
    try {
      await api<MatchView>(`/venues/${venueId}/matches/${match.id}/cancel`, { body: {} });
      toast('info', 'Đã huỷ trận đấu.');
      reload();
    } catch (failure) { setFormError((failure as Error).message); } finally { setBusy(false); }
  }

  async function runTrial(action: 'opponent-join' | 'opponent-submit' | 'opponent-confirm' | 'staff-resolve') {
    if (!match) return;
    setBusy(true); setFormError('');
    try {
      await api<MatchView>(`/venues/${venueId}/my/trial/matches/${match.id}/${action}`, { body: {} });
      reload();
    } catch (failure) { setFormError((failure as Error).message); } finally { setBusy(false); }
  }

  async function requestHighlight() {
    if (!match) return;
    setHlBusy(true); setFormError('');
    try {
      await api<VenueHighlightClipItem>(`/venues/${venueId}/highlights/request`, {
        body: { table_id: match.table_id, match_id: match.id, pre_seconds: 20, post_seconds: 3 },
      });
      toast('success', 'Đã gửi yêu cầu lưu Highlight (20s vừa qua).');
      loadHighlights();
    } catch (failure) { setFormError((failure as Error).message); } finally { setHlBusy(false); }
  }

  async function toggleShare(clip: VenueHighlightClipItem) {
    try {
      const updated = await api<VenueHighlightClipItem>(`/venues/${venueId}/highlights/${clip.id}/share`, {
        body: { enabled: !clip.share_token },
      });
      if (updated.share_token) {
        const link = `${window.location.origin}${window.location.pathname}#/h/${updated.share_token}`;
        try { await navigator.clipboard.writeText(link); toast('success', 'Đã tạo & sao chép link chia sẻ Highlight.'); }
        catch { toast('success', 'Đã bật link chia sẻ Highlight.'); }
      } else {
        toast('info', 'Đã tắt chia sẻ công khai.');
      }
      loadHighlights();
    } catch (failure) { toast('error', (failure as Error).message); }
  }

  if (error && !match) return <Card><ErrorState message={error} onRetry={reload} /></Card>;
  if (!match) return <Skeleton height={240} />;

  const statusMeta = MATCH_STATUS_LABEL[match.status];
  const isParticipant = Boolean(user && (match.player1?.id === user.id || match.player2?.id === user.id));
  const isSubmitter = Boolean(user && match.submitted_by === user.id);

  return (
    <div className="stack">
      <div className="page-head">
        <h1>{match.table_name ?? 'Trận đấu'}</h1>
        <Badge tone={statusMeta.tone}>{statusMeta.text}</Badge>
      </div>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <span className="muted">{GAME_LABEL[match.game_type]} · Chạm {match.race_to}</span>
            <Badge tone={match.mode === 'ranked' ? 'info' : 'neutral'}>{MATCH_MODE_LABEL[match.mode]}</Badge>
          </div>
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <strong>{match.player1?.name ?? 'Cơ thủ 1'}</strong>
              {match.player1?.elo !== null && match.player1?.elo !== undefined && (
                <div className="muted num">
                  Elo {match.player1.elo}
                  {match.player1.tier ? ` · ${match.player1.tier.name}` : ''}
                  {match.player1.elo_delta !== null ? ` (${match.player1.elo_delta >= 0 ? '+' : ''}${match.player1.elo_delta})` : ''}
                </div>
              )}
            </div>
            <div className="num" style={{ fontSize: 28, fontWeight: 700 }}>{match.score1} – {match.score2}</div>
            <div style={{ textAlign: 'right' }}>
              <strong>{match.player2?.name ?? 'Đang chờ...'}</strong>
              {match.player2?.elo !== null && match.player2?.elo !== undefined && (
                <div className="muted num">
                  Elo {match.player2.elo}
                  {match.player2.tier ? ` · ${match.player2.tier.name}` : ''}
                  {match.player2.elo_delta !== null ? ` (${match.player2.elo_delta >= 0 ? '+' : ''}${match.player2.elo_delta})` : ''}
                </div>
              )}
            </div>
          </div>
        </div>
      </Card>

      {formError && <p className="field-error" role="alert">{formError}</p>}

      {match.status === 'WAITING' && (
        <Card>
          <div className="stack">
            <h2>Đang chờ đối thủ vào trận</h2>
            <p className="muted">Đối thủ có thể quét mã QR tại bàn hoặc nhập mã phòng bên dưới:</p>
            <p className="num checkin-code" data-testid="match-join-code">{match.join_code}</p>
            {isTrial && (
              <Button variant="primary" size="lg" block loading={busy} onClick={() => void runTrial('opponent-join')}>
                Giả lập đối thủ vào trận
              </Button>
            )}
            <div className="row">
              <Button variant="secondary" onClick={() => void copyJoinCode(match.join_code)}>Sao chép mã</Button>
              {isParticipant && <Button variant="ghost" loading={busy} onClick={() => void cancelMatch()}>Huỷ phòng chờ</Button>}
            </div>
          </div>
        </Card>
      )}

      {match.status === 'IN_PROGRESS' && isParticipant && (
        <>
          <Card>
            <form className="stack" onSubmit={submitFinalScore} noValidate>
              <h2>Kết thúc &amp; nhập tỷ số cuối cùng</h2>
              <p className="muted">Không bắt buộc bấm điểm sau từng ván. Khi đánh xong, nhập thẳng tỷ số cuối cùng bên dưới.</p>
              <div className="row">
                <div style={{ flex: '1 1 120px' }}>
                  <Field label={`Điểm ${match.player1?.name ?? 'P1'}`} inputMode="numeric" value={score1} onChange={e => setScore1(e.target.value)} />
                </div>
                <div style={{ flex: '1 1 120px' }}>
                  <Field label={`Điểm ${match.player2?.name ?? 'P2'}`} inputMode="numeric" value={score2} onChange={e => setScore2(e.target.value)} />
                </div>
              </div>
              <Button type="submit" variant="primary" size="lg" block loading={busy}>Gửi kết quả cuối cùng</Button>
              {isTrial && (
                <Button variant="secondary" block loading={busy} onClick={() => void runTrial('opponent-submit')}>
                  Giả lập đối thủ gửi kết quả
                </Button>
              )}
            </form>
          </Card>

          <Card flat>
            <div className="stack">
              <span className="muted">Tuỳ chọn: chấm điểm nhanh trong lúc đánh</span>
              <div className="row" style={{ justifyContent: 'space-between' }}>
                <div className="row">
                  <Button size="sm" onClick={() => void nudgeScore(-1, 0)}>-1 {match.player1?.name}</Button>
                  <Button size="sm" onClick={() => void nudgeScore(1, 0)}>+1 {match.player1?.name}</Button>
                </div>
                <div className="row">
                  <Button size="sm" onClick={() => void nudgeScore(0, -1)}>-1 {match.player2?.name}</Button>
                  <Button size="sm" onClick={() => void nudgeScore(0, 1)}>+1 {match.player2?.name}</Button>
                </div>
              </div>
              <Button variant="ghost" size="sm" loading={busy} onClick={() => void cancelMatch()}>Huỷ trận đấu</Button>
            </div>
          </Card>
        </>
      )}

      {match.status === 'PENDING_CONFIRM' && (
        <Card>
          <div className="stack">
            <h2>Chờ xác nhận kết quả: {match.score1} – {match.score2}</h2>
            <p className="notice" role="status">
              {isSubmitter
                ? 'Bạn đã gửi kết quả. Chờ đối thủ xác nhận.'
                : 'Đối thủ vừa gửi kết quả trận đấu. Hãy kiểm tra và xác nhận.'}
              {' '}Nếu không có phản đối, hệ thống tự chốt sau <strong className="num">{formatMmSs(countdown)}</strong>.
            </p>
            {isParticipant && !isSubmitter && (
              <Button variant="primary" size="lg" block loading={busy} onClick={() => void confirmMatch()}>
                Xác nhận kết quả đúng
              </Button>
            )}
            {isTrial && isSubmitter && (
              <Button variant="primary" size="lg" block loading={busy} onClick={() => void runTrial('opponent-confirm')}>
                Giả lập đối thủ xác nhận
              </Button>
            )}
            {isParticipant && !disputing && (
              <Button variant="ghost" onClick={() => setDisputing(true)}>Báo sai tỷ số</Button>
            )}
            {disputing && (
              <form className="stack" onSubmit={sendDispute} noValidate>
                <Field label="Lý do / tỷ số đúng" value={reason} onChange={e => setReason(e.target.value)} placeholder="VD: Tỷ số đúng là 4-5" />
                <div className="row">
                  <Button variant="ghost" onClick={() => setDisputing(false)}>Quay lại</Button>
                  <Button type="submit" variant="danger" loading={busy}>Gửi báo sai tỷ số</Button>
                </div>
              </form>
            )}
          </div>
        </Card>
      )}

      {match.status === 'DISPUTED' && (
        <Card>
          <div className="stack">
            <h2>Trận đang chờ quầy phân xử</h2>
            <p className="muted">Lý do: {match.dispute_reason || 'Cơ thủ báo sai tỷ số'}. Hệ thống đã tạm dừng tự chốt — hãy nhờ nhân viên quầy xử lý.</p>
            {isTrial && (
              <Button variant="primary" size="lg" block loading={busy} onClick={() => void runTrial('staff-resolve')}>
                Giả lập quầy phân xử
              </Button>
            )}
          </div>
        </Card>
      )}

      {match.status === 'COMPLETED' && (
        <Card>
          <div className="stack">
            <h2>Người thắng: {match.winner_id === match.player1?.id ? match.player1?.name : match.player2?.name}</h2>
            <p className="muted">
              Cách chốt: {match.confirm_method === 'auto_timeout' ? 'Tự chốt sau 5 phút' : match.confirm_method === 'staff' ? 'Quầy phân xử' : 'Đối thủ xác nhận'}
              {match.mode === 'friendly' ? ' · Trận Giao hữu (không tính Elo)' : ''}
            </p>
            {match.rating_status === 'daily_pair_cap' && (
              <p className="notice" role="status">{RATING_STATUS_LABEL.daily_pair_cap}</p>
            )}
            {match.rating_status === 'guest' && (
              <p className="muted">{RATING_STATUS_LABEL.guest}</p>
            )}
            <div className="row">
              <a className="btn btn-primary" href="#/my/rank">Bảng xếp hạng</a>
              <a className="btn btn-secondary" href="#/">Về trang chủ</a>
            </div>
          </div>
        </Card>
      )}

      {isParticipant && hlEnabled && ['IN_PROGRESS', 'PENDING_CONFIRM'].includes(match.status) && (
        <Card>
          <div className="stack">
            <h2>Khoảnh khắc bàn đấu</h2>
            <p className="muted">
              {isTrial
                ? 'Bản chơi thử: nhận về một video minh hoạ dựng sẵn, không phải hình từ camera.'
                : 'Lưu thủ công 20 giây vừa qua từ camera của bàn này (cần máy tại quán đang bật).'}
            </p>
            <Button variant="secondary" size="lg" block loading={hlBusy} onClick={() => void requestHighlight()}>
              Lưu Highlight (20s vừa qua)
            </Button>
          </div>
        </Card>
      )}

      {clips.length > 0 && (
        <Card>
          <div className="stack">
            <h2>Highlight của trận</h2>
            {clips.map(clip => (
              <div key={clip.id} className="stack" style={{ gap: 6, borderTop: '1px solid var(--line)', paddingTop: 8 }}>
                <div className="row" style={{ justifyContent: 'space-between' }}>
                  <strong>{clip.status === 'READY' ? `Clip ${clip.duration_seconds ?? clip.pre_seconds}s` : clip.status === 'FAILED' ? 'Lỗi xử lý' : isTrial ? 'Đang giả lập cắt video...' : 'Đang cắt trên máy quán...'}</strong>
                  <span className="muted">{dateTime(clip.requested_at)}</span>
                </div>
                {clip.error_message && <p className="field-error">{clip.error_message}</p>}
                {clip.status === 'READY' && clip.video_url && (
                  <>
                    <video controls playsInline preload="metadata" style={{ width: '100%', maxHeight: 240, borderRadius: 8, background: '#000' }}>
                      <source src={`/api${clip.video_url.replace(/^\/api/, '')}`} type="video/mp4" />
                    </video>
                    <div className="row">
                      <a className="btn btn-secondary btn-sm" href={`/api${clip.video_url.replace(/^\/api/, '')}`} download={`highlight-${clip.id.slice(0, 8)}.mp4`}>Tải MP4</a>
                      <Button size="sm" variant="ghost" onClick={() => void toggleShare(clip)}>
                        {clip.share_token ? 'Tắt chia sẻ' : 'Tạo link chia sẻ'}
                      </Button>
                      {clip.share_token && <a className="btn btn-ghost btn-sm" href={`#/h/${clip.share_token}`}>Mở link</a>}
                    </div>
                  </>
                )}
              </div>
            ))}
          </div>
        </Card>
      )}
    </div>
  );
}
