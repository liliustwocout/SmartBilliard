import { useEffect, useState } from 'react';
import { request } from './api';
import { dateTime } from './format';
import type { HighlightClipItem, HighlightStatus, Table } from './types';

function formatBytes(bytes: number | null): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function HighlightPanel({
  tables,
  timezone,
  onNotice,
  onError,
}: {
  tables: Table[];
  timezone: string;
  onNotice: (msg: string) => void;
  onError: (msg: string) => void;
}) {
  const [status, setStatus] = useState<HighlightStatus | null>(null);
  const [clips, setClips] = useState<HighlightClipItem[]>([]);
  const [selectedTableId, setSelectedTableId] = useState<number>(tables[0]?.id ?? 1);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [st, list] = await Promise.all([
        request<HighlightStatus>('/highlights/status'),
        request<{ items: HighlightClipItem[] }>('/highlights?limit=12'),
      ]);
      setStatus(st);
      setClips(list.items);
    } catch {
      // Ignore transient poll errors
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  useEffect(() => {
    const hasPending = clips.some(c => c.status === 'PROCESSING');
    if (!hasPending && !status?.enabled) return;
    const timer = setInterval(() => { void refresh(); }, hasPending ? 1500 : 4000);
    return () => clearInterval(timer);
  }, [clips, status?.enabled]);

  async function toggleEnabled() {
    if (!status) return;
    setBusy(true);
    onError('');
    try {
      const next = await request<HighlightStatus>('/highlights/toggle', { enabled: !status.enabled });
      setStatus(next);
      onNotice(next.enabled ? 'Đã bật bộ đệm Highlight (tối đa 45 giây gần nhất).' : 'Đã tắt bộ đệm Highlight.');
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function captureHighlight() {
    setBusy(true);
    onError('');
    try {
      const created = await request<HighlightClipItem>('/highlights/capture', { table_id: selectedTableId });
      onNotice(`Đang xuất Highlight cho bàn ${String(selectedTableId).padStart(2, '0')} (${created.pre_seconds}s vừa qua)...`);
      await refresh();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeClip(id: string) {
    setBusy(true);
    try {
      await fetch(`/api/highlights/${encodeURIComponent(id)}`, { method: 'DELETE' });
      await refresh();
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="live-card" data-testid="highlight-panel">
      <div className="section-heading live-status-heading">
        <h2>Cắt Video Highlight</h2>
        <span className={`status ${status?.enabled ? 'active' : 'closed'}`}>
          {status?.enabled ? 'ĐANG ĐỆM' : 'ĐANG TẮT'}
        </span>
      </div>

      {status && !status.encoder_ready && (
        <p className="field-error" role="alert">
          Thiếu ffmpeg (HIGHLIGHT_ENCODER_MISSING) — chưa thể xuất MP4 H.264 phát trên trình duyệt.
        </p>
      )}

      <dl className="system-grid live-status-grid">
        <div>
          <dt>Bộ đệm vòng</dt>
          <dd>{status ? `${status.buffer.span_seconds}s / ${status.buffer_seconds}s (${status.buffer.frame_count} khung)` : '—'}</dd>
        </div>
        <div>
          <dt>Encoder MP4</dt>
          <dd>{status ? (status.encoder_ready ? `H.264 (${status.encoder_source})` : 'Chưa có ffmpeg') : '—'}</dd>
        </div>
      </dl>

      <div className="row" style={{ gap: 8, marginTop: 8, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" className="button subtle" disabled={busy || !status} onClick={() => void toggleEnabled()}>
          {status?.enabled ? 'Tắt đệm Highlight' : 'Bật đệm Highlight'}
        </button>

        <select
          aria-label="Chọn bàn cắt Highlight"
          value={selectedTableId}
          onChange={e => setSelectedTableId(Number(e.target.value))}
          style={{ padding: '6px 10px', borderRadius: 6 }}
        >
          {tables.map(t => (
            <option key={t.id} value={t.id}>{t.name}</option>
          ))}
        </select>

        <button
          type="button"
          className="button primary"
          disabled={busy || !status?.enabled || !status?.encoder_ready || (status?.buffer.frame_count ?? 0) === 0}
          onClick={() => void captureHighlight()}
        >
          Lưu Highlight ({status?.default_pre_seconds ?? 20}s vừa qua)
        </button>
      </div>

      {clips.length > 0 && (
        <div style={{ marginTop: 12, display: 'grid', gap: 10 }}>
          {clips.map(clip => (
            <div key={clip.id} style={{ borderTop: '1px solid rgba(255,255,255,0.08)', paddingTop: 8 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                <strong>
                  Bàn {String(clip.table_id).padStart(2, '0')} · {clip.status === 'READY' ? `${clip.duration_seconds ?? 0}s (${formatBytes(clip.size_bytes)})` : clip.status === 'PROCESSING' ? 'Đang xuất MP4...' : 'Lỗi'}
                </strong>
                <span style={{ fontSize: 12, opacity: 0.75 }}>{dateTime(clip.created_at, timezone)}</span>
              </div>
              {clip.error_message && <p style={{ fontSize: 12, color: '#f87171', margin: '4px 0 0' }}>{clip.error_message}</p>}
              {clip.status === 'READY' && clip.video_url && (
                <div style={{ marginTop: 6, display: 'grid', gap: 6 }}>
                  <video controls playsInline preload="metadata" poster={clip.thumb_url ?? undefined} style={{ width: '100%', maxHeight: 220, borderRadius: 6, background: '#000' }}>
                    <source src={clip.video_url} type="video/mp4" />
                  </video>
                  <div style={{ display: 'flex', gap: 8 }}>
                    <a className="button subtle" href={clip.video_url} download={`highlight-${clip.id.slice(0, 8)}.mp4`}>Tải MP4</a>
                    <button type="button" className="button subtle" disabled={busy} onClick={() => void removeClip(clip.id)}>Xoá</button>
                  </div>
                </div>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
