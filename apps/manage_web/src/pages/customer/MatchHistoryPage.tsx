import { api } from '../../api';
import type { MyMatchesResponse } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { GAME_LABEL, MATCH_MODE_LABEL, MATCH_STATUS_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Card, EmptyState, ErrorState, Skeleton } from '../../ui/components';

export function MatchHistoryPage() {
  const { state } = useAuth();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const { data, error, reload } = useLoad(() => api<MyMatchesResponse>(`/venues/${venueId}/my/matches`), [venueId]);

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Lịch sử thi đấu</h1>
        <a className="btn btn-secondary btn-sm" href="#/my/rank">Bảng xếp hạng</a>
      </div>
      {error ? <Card><ErrorState message={error} onRetry={reload} /></Card>
        : !data ? <Skeleton height={200} />
        : data.items.length === 0 ? (
          <EmptyState title="Chưa có trận nào" description="Quét mã QR tại bàn để lập trận hoặc tham gia kèo với bạn chơi." />
        ) : (
          <div className="stack">
            {data.items.map(m => {
              const meta = MATCH_STATUS_LABEL[m.status];
              return (
                <Card key={m.id}>
                  <div className="stack" style={{ gap: 'var(--space-2)' }}>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <strong>{m.table_name ?? 'Bàn'} · {GAME_LABEL[m.game_type]}</strong>
                      <Badge tone={meta.tone}>{meta.text}</Badge>
                    </div>
                    <div className="row" style={{ justifyContent: 'space-between' }}>
                      <span>{m.player1?.name} <strong className="num">{m.score1} – {m.score2}</strong> {m.player2?.name ?? '(chờ)'}</span>
                      <span className="muted">{MATCH_MODE_LABEL[m.mode]}</span>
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
    </div>
  );
}
