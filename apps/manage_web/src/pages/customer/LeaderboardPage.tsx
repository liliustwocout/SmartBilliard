import { useCallback, useEffect, useState } from 'react';
import { api } from '../../api';
import type { LeaderboardDiscipline, LeaderboardItem, LeaderboardResponse } from '../../api';
import { useAuth } from '../../auth';
import { DISCIPLINE_LABEL, eloTierTone } from '../../labels';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Skeleton, Tabs } from '../../ui/components';

const PAGE_SIZE = 30;
const DISCIPLINES: LeaderboardDiscipline[] = ['all', 'pool', 'carom', 'snooker'];

export function LeaderboardPage() {
  const { state } = useAuth();
  const user = state.status === 'ready' ? state.user : null;
  const venueId = user?.venue?.id ?? 0;
  const isTrial = Boolean(user?.is_guest && user?.is_trial !== false);

  const [discipline, setDiscipline] = useState<LeaderboardDiscipline>('all');
  const [query, setQuery] = useState('');
  const [debounced, setDebounced] = useState('');
  const [items, setItems] = useState<LeaderboardItem[]>([]);
  const [me, setMe] = useState<LeaderboardResponse['me']>(null);
  const [sample, setSample] = useState(false);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebounced(query.trim()), 250);
    return () => clearTimeout(t);
  }, [query]);

  const fetchPage = useCallback(async (offset: number, append: boolean) => {
    if (!venueId) return;
    if (append) setLoadingMore(true);
    else setLoading(true);
    setError('');
    try {
      const qs = new URLSearchParams({
        discipline,
        limit: String(PAGE_SIZE),
        offset: String(offset),
      });
      if (debounced) qs.set('q', debounced);
      const res = await api<LeaderboardResponse>(`/venues/${venueId}/leaderboard?${qs.toString()}`);
      setItems(prev => (append ? [...prev, ...res.items] : res.items));
      setMe(res.me);
      setSample(Boolean(res.sample));
      setTotal(res.total ?? res.items.length);
      setHasMore(Boolean(res.has_more));
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setLoading(false);
      setLoadingMore(false);
    }
  }, [venueId, discipline, debounced]);

  useEffect(() => {
    void fetchPage(0, false);
  }, [fetchPage]);

  const nextNeeded = me?.tier?.next_elo != null ? Math.max(0, me.tier.next_elo - me.elo) : null;

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Bảng xếp hạng Elo</h1>
        {isTrial ? (
          <div className="row">
            <a className="btn btn-primary btn-sm" href="#/t/choi-thu">Ghép trận để lên hạng</a>
            <a className="btn btn-secondary btn-sm" href="#/my/matches">Lịch sử trận</a>
          </div>
        ) : (
          <a className="btn btn-secondary btn-sm" href="#/my/matches">Lịch sử trận</a>
        )}
      </div>

      <Tabs
        label="Bộ môn xếp hạng"
        value={discipline}
        onChange={setDiscipline}
        tabs={DISCIPLINES.map(d => ({ id: d, label: DISCIPLINE_LABEL[d] }))}
      />

      <Field
        label="Tìm cơ thủ"
        placeholder="Nhập tên cơ thủ..."
        value={query}
        onChange={e => setQuery(e.target.value)}
      />

      {error && items.length === 0 ? <Card><ErrorState message={error} onRetry={() => void fetchPage(0, false)} /></Card>
        : loading ? <Skeleton height={200} />
        : (
          <>
            {sample && <p className="notice" role="note">Bảng xếp hạng chơi thử: các cơ thủ "mẫu" là dữ liệu giả để minh hoạ.</p>}
            {me && (
              <Card>
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Thứ hạng của bạn ({DISCIPLINE_LABEL[discipline]})</strong>
                    {me.tier && <Badge tone={eloTierTone(me.tier.code)}>{me.tier.name}</Badge>}
                  </div>
                  <div className="profile-stats">
                    <div><strong className="num">{me.rank ? `#${me.rank}` : '—'}</strong><span>hạng quán</span></div>
                    <div><strong className="num">{me.elo}</strong><span>Elo</span></div>
                    <div><strong className="num">{me.wins}/{me.matches_played}</strong><span>thắng ({me.win_rate ?? 0}%)</span></div>
                  </div>
                  <p className="muted">
                    {me.rank === null
                      ? 'Chưa đánh trận Tính hạng nào ở bộ môn này.'
                      : nextNeeded !== null && me.tier?.next_name
                        ? `Chuỗi thắng hiện tại ${me.win_streak} (kỷ lục ${me.best_streak}) · Còn ${nextNeeded} Elo để lên bậc ${me.tier.next_name}.`
                        : `Chuỗi thắng hiện tại ${me.win_streak} (kỷ lục ${me.best_streak}) · Đang ở bậc cao nhất.`}
                  </p>
                </div>
              </Card>
            )}
            <DataTable
              rows={items}
              rowKey={r => String(r.customer_id)}
              empty={
                <EmptyState
                  title={debounced ? 'Không tìm thấy cơ thủ phù hợp' : 'Chưa có bảng xếp hạng'}
                  description={debounced ? 'Thử từ khoá khác.' : 'Hoàn thành trận Tính hạng Elo đầu tiên tại bàn QR để lên bảng.'}
                />
              }
              columns={[
                { key: 'rank', header: '#', render: r => <strong className="num">#{r.rank}</strong> },
                {
                  key: 'name',
                  header: 'Cơ thủ',
                  render: r => (
                    <div className="row" style={{ gap: 6, flexWrap: 'wrap' }}>
                      <strong>{r.name}{user?.id === r.customer_id ? ' (Bạn)' : ''}</strong>
                      {r.tier && <Badge tone={eloTierTone(r.tier.code)}>{r.tier.name}</Badge>}
                    </div>
                  ),
                },
                { key: 'elo', header: 'Elo', align: 'right', render: r => <strong className="num">{r.elo}</strong> },
                {
                  key: 'wl',
                  header: 'T/B',
                  align: 'right',
                  render: r => <span className="num">{r.wins}-{r.losses}{r.win_rate !== undefined ? ` (${r.win_rate}%)` : ''}</span>,
                },
                { key: 'streak', header: 'Chuỗi', align: 'right', render: r => <span className="num">{r.win_streak}</span> },
              ]}
            />
            {items.length > 0 && (
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <span className="muted">Đang hiển thị {items.length} / {total} cơ thủ</span>
                {hasMore && (
                  <Button variant="secondary" loading={loadingMore} onClick={() => void fetchPage(items.length, true)}>
                    Xem thêm
                  </Button>
                )}
              </div>
            )}
            <Card flat>
              <p className="muted">
                Quy tắc Elo: khởi đầu 1000 điểm (sàn 100), hệ số K giảm dần theo số trận đã đấu (32 / 24 / 16) và tối đa 3 trận tính hạng/ngày giữa cùng một cặp đối thủ.
              </p>
            </Card>
          </>
        )}
    </div>
  );
}
