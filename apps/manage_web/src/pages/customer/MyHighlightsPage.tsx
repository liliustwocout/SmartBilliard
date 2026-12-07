import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { VenueHighlightClipItem } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, EmptyState, ErrorState, Skeleton, useToast } from '../../ui/components';

export function MyHighlightsPage() {
  const { state } = useAuth();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const isGuest = Boolean(state.status === 'ready' && state.user.is_guest);
  const { data, error, reload } = useLoad(
    () => api<{ items: VenueHighlightClipItem[] }>(`/venues/${venueId}/my/highlights`),
    [venueId],
  );
  const [busy, setBusy] = useState(false);

  const hasPending = isGuest && Boolean(data?.items.some(c => c.status !== 'READY' && c.status !== 'FAILED' && c.status !== 'EXPIRED'));
  useEffect(() => {
    if (!hasPending) return;
    const t = setInterval(reload, 2000);
    return () => clearInterval(t);
  }, [hasPending, reload]);

  async function toggleShare(clip: VenueHighlightClipItem) {
    setBusy(true);
    try {
      const updated = await api<VenueHighlightClipItem>(`/venues/${venueId}/highlights/${clip.id}/share`, {
        body: { enabled: !clip.share_token },
      });
      if (updated.share_token) {
        const link = `${window.location.origin}${window.location.pathname}#/h/${updated.share_token}`;
        try { await navigator.clipboard.writeText(link); toast('success', 'Đã sao chép link chia sẻ.'); }
        catch { toast('success', 'Đã bật link chia sẻ.'); }
      } else {
        toast('info', 'Đã tắt chia sẻ công khai.');
      }
      reload();
    } catch (failure) { toast('error', (failure as Error).message); } finally { setBusy(false); }
  }

  async function removeClip(id: string) {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/highlights/${id}`, { method: 'DELETE' });
      toast('info', 'Đã xoá video Highlight.');
      reload();
    } catch (failure) { toast('error', (failure as Error).message); } finally { setBusy(false); }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Video Highlight của tôi</h1>
        <Button variant="secondary" size="sm" onClick={reload}>Làm mới</Button>
      </div>
      {isGuest && <p className="muted">Video trong bản chơi thử là hình minh hoạ, không phải từ camera.</p>}
      {error ? <Card><ErrorState message={error} onRetry={reload} /></Card>
        : !data ? <Skeleton height={200} />
        : data.items.length === 0 ? (
          <EmptyState
            title="Chưa có video Highlight nào"
            description="Khi đang thi đấu tại bàn có hỗ trợ Highlight, bấm 'Lưu Highlight (20s vừa qua)' để lưu lại."
            action={isGuest ? <a className="btn btn-primary" href="#/t/choi-thu">Ghép trận để thử</a> : undefined}
          />
        ) : (
          <div className="stack">
            {data.items.map(clip => (
              <Card key={clip.id}>
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{clip.table_name ?? 'Bàn'} · {clip.duration_seconds ? `${clip.duration_seconds}s` : `${clip.pre_seconds}s`}</strong>
                    <Badge tone={clip.status === 'READY' ? 'ok' : clip.status === 'FAILED' ? 'danger' : 'warn'}>
                      {clip.status === 'READY' ? 'Sẵn sàng' : clip.status === 'FAILED' ? 'Lỗi' : 'Đang xử lý'}
                    </Badge>
                  </div>
                  <p className="muted">Lưu lúc {dateTime(clip.requested_at)} · Tự xoá sau {dateTime(clip.expires_at)}</p>
                  {clip.error_message && <p className="field-error">{clip.error_message}</p>}
                  {clip.status === 'READY' && clip.video_url && (
                    <>
                      <video controls playsInline preload="metadata" style={{ width: '100%', maxHeight: 260, borderRadius: 8, background: '#000' }}>
                        <source src={`/api${clip.video_url.replace(/^\/api/, '')}`} type="video/mp4" />
                      </video>
                      <div className="row">
                        <a className="btn btn-secondary btn-sm" href={`/api${clip.video_url.replace(/^\/api/, '')}`} download={`highlight-${clip.id.slice(0, 8)}.mp4`}>Tải MP4</a>
                        <Button size="sm" variant="ghost" disabled={busy} onClick={() => void toggleShare(clip)}>
                          {clip.share_token ? 'Tắt chia sẻ' : 'Chia sẻ link'}
                        </Button>
                        {clip.share_token && <a className="btn btn-ghost btn-sm" href={`#/h/${clip.share_token}`}>Mở link</a>}
                        <Button size="sm" variant="danger" disabled={busy} onClick={() => void removeClip(clip.id)}>Xoá</Button>
                      </div>
                    </>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}
    </div>
  );
}
