import { api } from '../api';
import type { PublicHighlightMeta } from '../api';
import { dateTime } from '../format';
import { useLoad } from '../useLoad';
import { Card, ErrorState, Skeleton } from '../ui/components';
import { BrandBall } from '../ui/FeltTable';
import { ThemeToggle } from '../ui/ThemeToggle';

export function PublicHighlightPage({ token }: { token: string }) {
  const { data, error, reload } = useLoad(
    () => api<PublicHighlightMeta>(`/public/highlights/${encodeURIComponent(token)}`),
    [token],
  );

  return (
    <main className="customer-auth">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <div className="brand" style={{ color: 'var(--brand)' }}><BrandBall />SmartBilliard</div>
        <ThemeToggle />
      </div>
      {error ? <ErrorState message={error} onRetry={reload} />
        : !data ? <Skeleton height={240} />
        : (
          <Card>
            <div className="stack">
              <h1>Highlight tại {data.venue_name}</h1>
              <p className="muted">
                {data.table_name ?? 'Bàn chơi'}
                {data.duration_seconds ? ` · ${data.duration_seconds}s` : ''}
                {' · '}Hết hạn {dateTime(data.expires_at)}
              </p>
              <video controls playsInline preload="metadata" style={{ width: '100%', maxHeight: 360, borderRadius: 8, background: '#000' }}>
                <source src={`/api${data.video_url.replace(/^\/api/, '')}`} type="video/mp4" />
              </video>
              <div className="row">
                <a className="btn btn-primary" href={`/api${data.video_url.replace(/^\/api/, '')}`} download={`highlight-${data.id.slice(0, 8)}.mp4`}>Tải video MP4</a>
                <a className="btn btn-secondary" href="#/">Về trang chủ</a>
              </div>
            </div>
          </Card>
        )}
    </main>
  );
}
