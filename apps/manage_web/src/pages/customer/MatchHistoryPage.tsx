import { api } from '../../api';
import type { MyMatchesResponse } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { eloTierTone, GAME_LABEL, MATCH_MODE_LABEL, MATCH_STATUS_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Card, EmptyState, ErrorState, Skeleton } from '../../ui/components';

export function MatchHistoryPage() {
  const { state } = useAuth();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const { data, error, reload } = useLoad(() => api<MyMatchesResponse>(`/venues/${venueId}/my/matches`), [venueId]);

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Lịch sử thi đấu</h1>
        <a className="btn btn-secondary btn-sm" href="#/my/rank">Bảng xếp hạng</a>
      </div>
      {error ? <Card><ErrorState message={error} onRetry={reload} /></Card>
        : !data ? <Skeleton height={200} />
        : (
          <>
            {data.rating && (
              <Card>
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Thành tích Elo của bạn</strong>
                    {data.rating.tier && <Badge tone={eloTierTone(data.rating.tier.code)}>{data.rating.tier.name}</Badge>}
                  </div>
                  <div className="profile-stats">
                    <div><strong className="num">{data.rating.rank ? `#${data.rating.rank}` : '—'}</strong><span>hạng quán</span></div>
                    <div><strong className="num">{data.rating.elo}</strong><span>Elo</span></div>
                    <div><strong className="num">{data.rating.wins}/{data.rating.matches_played}</strong><span>thắng ({data.rating.win_rate ?? 0}%)</span></div>
                  </div>
                </div>
              </Card>
            )}
            {data.items.length === 0 ? (
              <EmptyState title="Chưa có trận nào" description="Quét mã QR tại bàn để lập trận hoặc tham gia kèo với bạn chơi." />
            ) : (
              <div className="stack">
                {data.items.map(m => {
                  const meta = MATCH_STATUS_LABEL[m.status];
                  const mine = user && m.player1?.id === user.id ? m.player1 : user && m.player2?.id === user.id ? m.player2 : null;
                  const delta = mine?.elo_delta ?? null;
                  const won = Boolean(user && m.status === 'COMPLETED' && m.winner_id === user.id);
                  return (
                    <Card key={m.id}>
                      <div className="stack" style={{ gap: 'var(--space-2)' }}>
                        <div className="row" style={{ justifyContent: 'space-between' }}>
                          <strong>{m.table_name ?? 'Bàn'} · {GAME_LABEL[m.game_type]}</strong>
                          <div className="row" style={{ gap: 6 }}>
                            {m.status === 'COMPLETED' && user && m.winner_id && (
                              <Badge tone={won ? 'ok' : 'neutral'}>{won ? 'Thắng' : 'Thua'}</Badge>
                            )}
                            <Badge tone={meta.tone}>{meta.text}</Badge>
                          </div>
                        </div>
                        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                          <span>{m.player1?.name} <strong className="num">{m.score1} – {m.score2}</strong> {m.player2?.name ?? '(chờ)'}</span>
                          {delta !== null ? (
                            <Badge tone={delta >= 0 ? 'ok' : 'danger'}>
                              {delta >= 0 ? `+${delta}` : delta} Elo
                            </Badge>
                          ) : m.status === 'COMPLETED' && m.rating_status === 'daily_pair_cap' ? (
                            <span className="muted">Giới hạn 3 trận/ngày</span>
                          ) : (
                            <span className="muted">{MATCH_MODE_LABEL[m.mode]}</span>
                          )}
                        </div>
                        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                          <span className="muted">{dateTime(m.created_at)}</span>
                          <a className="btn btn-secondary btn-sm" href={`#/my/match/${m.id}`}>Chi tiết</a>
                        </div>
                      </div>
                    </Card>
                  );
                })}
              </div>
            )}
          </>
        )}
    </div>
  );
}
