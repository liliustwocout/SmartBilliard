import { api } from '../../api';
import type { LeaderboardResponse } from '../../api';
import { useAuth } from '../../auth';
import { useLoad } from '../../useLoad';
import { Card, DataTable, EmptyState, ErrorState, Skeleton } from '../../ui/components';

export function LeaderboardPage() {
  const { state } = useAuth();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const isGuest = Boolean(state.status === 'ready' && state.user.is_guest);
  const { data, error, reload } = useLoad(() => api<LeaderboardResponse>(`/venues/${venueId}/leaderboard`), [venueId]);

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Bảng xếp hạng Elo</h1>
        {isGuest ? (
          <div className="row">
            <a className="btn btn-primary btn-sm" href="#/t/choi-thu">Ghép trận để lên hạng</a>
            <a className="btn btn-secondary btn-sm" href="#/my/matches">Lịch sử trận</a>
          </div>
        ) : (
          <a className="btn btn-secondary btn-sm" href="#/my/matches">Lịch sử trận</a>
        )}
      </div>

      {error ? <Card><ErrorState message={error} onRetry={reload} /></Card>
        : !data ? <Skeleton height={200} />
        : (
          <>
            {data.sample && <p className="notice" role="note">Bảng xếp hạng chơi thử: các cơ thủ "mẫu" là dữ liệu giả để minh hoạ.</p>}
            {data.me && (
              <Card>
                <div className="profile-stats">
                  <div><strong className="num">{data.me.rank ? `#${data.me.rank}` : '—'}</strong><span>hạng quán</span></div>
                  <div><strong className="num">{data.me.elo}</strong><span>Elo</span></div>
                  <div><strong className="num">{data.me.wins}/{data.me.matches_played}</strong><span>thắng/trận</span></div>
                </div>
              </Card>
            )}
            <DataTable
              rows={data.items}
              rowKey={r => String(r.customer_id)}
              empty={<EmptyState title="Chưa có bảng xếp hạng" description="Hoàn thành trận Tính hạng Elo đầu tiên tại bàn QR để lên bảng." />}
              columns={[
                { key: 'rank', header: '#', render: r => <strong className="num">#{r.rank}</strong> },
                { key: 'name', header: 'Cơ thủ', render: r => <strong>{r.name}</strong> },
                { key: 'elo', header: 'Elo', align: 'right', render: r => <strong className="num">{r.elo}</strong> },
                { key: 'wl', header: 'T/B', align: 'right', render: r => <span className="num">{r.wins}-{r.losses}</span> },
                { key: 'streak', header: 'Chuỗi', align: 'right', render: r => <span className="num">{r.win_streak}</span> },
              ]}
            />
          </>
        )}
    </div>
  );
}
