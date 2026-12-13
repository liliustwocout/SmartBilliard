import { useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { CreatedEdgeAgent, EdgeAgentItem, VenueHighlightClipItem } from '../../api';
import { useAuth } from '../../auth';
import { useCameraAiContext } from '../../cameraAiContext';
import { dateTime } from '../../format';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ConfirmDialog, DataTable, EmptyState, ErrorState, Field, Modal, Skeleton, Switch, useToast } from '../../ui/components';

export function HighlightSettingsPage() {
  const { state } = useAuth();
  const cameraAi = useCameraAiContext();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;

  const agents = useLoad(() => api<{ items: EdgeAgentItem[] }>(`/venues/${venueId}/edge-agents`), [venueId]);
  const clips = useLoad(() => api<{ items: VenueHighlightClipItem[] }>(`/venues/${venueId}/highlights`), [venueId]);

  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [createdKey, setCreatedKey] = useState<string | null>(null);
  const [confirmEnable, setConfirmEnable] = useState<EdgeAgentItem | null>(null);

  async function createAgent(e: FormEvent) {
    e.preventDefault();
    if (name.trim().length < 2) { toast('error', 'Nhập tên máy Edge (tối thiểu 2 ký tự).'); return; }
    setBusy(true);
    try {
      const res = await api<CreatedEdgeAgent>(`/venues/${venueId}/edge-agents`, { body: { name: name.trim() } });
      setCreatedKey(res.edge_key);
      setName('');
      agents.reload();
    } catch (failure) { toast('error', (failure as Error).message); } finally { setBusy(false); }
  }

  async function toggleAgentHighlight(agent: EdgeAgentItem, next: boolean) {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/edge-agents/${agent.id}`, { method: 'PATCH', body: { highlight_enabled: next } });
      toast('success', next ? `Đã bật Highlight cho ${agent.name}.` : `Đã tắt Highlight cho ${agent.name}.`);
      agents.reload();
    } catch (failure) { toast('error', (failure as Error).message); } finally { setBusy(false); }
  }

  async function revokeAgent(agent: EdgeAgentItem) {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/edge-agents/${agent.id}`, { method: 'PATCH', body: { status: 'REVOKED', highlight_enabled: false } });
      toast('info', `Đã thu hồi khoá của ${agent.name}.`);
      agents.reload();
    } catch (failure) { toast('error', (failure as Error).message); } finally { setBusy(false); }
  }

  async function copyKey() {
    if (!createdKey) return;
    try { await navigator.clipboard.writeText(createdKey); toast('success', 'Đã sao chép Edge Key.'); }
    catch { toast('error', 'Không sao chép được khoá.'); }
  }

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Highlight &amp; Máy tại quán (Edge)</h1>
        {cameraAi && (
          <a className="btn btn-ghost btn-sm" href="#/camera-ai/settings">Kiểm tra Highlight tại máy AI →</a>
        )}
      </div>

      <Card>
        <form className="stack" onSubmit={createAgent} noValidate>
          <h2>Kết nối máy Edge tại quán</h2>
          <p className="muted">Máy Edge chạy tại quán để giữ bộ đệm camera 45 giây và cắt clip MP4 khi cơ thủ bấm lưu Highlight. Tắt mặc định để đảm bảo riêng tư.</p>
          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 240px' }}>
              <Field label="Tên máy tại quán" value={name} onChange={e => setName(e.target.value)} placeholder="VD: MiniPC Quầy 01" />
            </div>
            <Button type="submit" variant="primary" loading={busy}>Tạo khoá Edge</Button>
          </div>
        </form>
      </Card>

      {agents.error ? <Card><ErrorState message={agents.error} onRetry={agents.reload} /></Card>
        : !agents.data ? <Skeleton height={140} />
        : agents.data.items.length > 0 && (
          <div className="stack">
            {agents.data.items.map(agent => (
              <Card key={agent.id}>
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <div className="row" style={{ justifyContent: 'space-between' }}>
                    <strong>{agent.name}</strong>
                    <Badge tone={agent.status === 'ACTIVE' ? 'ok' : 'neutral'}>{agent.status === 'ACTIVE' ? 'Đang hoạt động' : 'Đã thu hồi'}</Badge>
                  </div>
                  <p className="muted">Hoạt động gần nhất: {agent.last_seen_at ? dateTime(agent.last_seen_at) : 'Chưa kết nối'}</p>
                  {agent.status === 'ACTIVE' && (
                    <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                      <Switch
                        label="Cho phép lưu đệm & cắt video Highlight"
                        checked={agent.highlight_enabled}
                        onChange={checked => {
                          if (checked) setConfirmEnable(agent);
                          else void toggleAgentHighlight(agent, false);
                        }}
                      />
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => void revokeAgent(agent)}>Thu hồi khoá</Button>
                    </div>
                  )}
                </div>
              </Card>
            ))}
          </div>
        )}

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>Kho Highlight của quán (tự xoá sau 7 ngày)</h2>
            <Button size="sm" variant="secondary" onClick={clips.reload}>Làm mới</Button>
          </div>
          {clips.error ? <ErrorState message={clips.error} onRetry={clips.reload} />
            : !clips.data ? <Skeleton height={160} />
            : (
              <DataTable
                rows={clips.data.items}
                rowKey={c => c.id}
                empty={<EmptyState title="Chưa có clip nào" description="Clip được khách hoặc quầy cắt từ trận đấu QR sẽ xuất hiện tại đây." />}
                columns={[
                  { key: 'table', header: 'Bàn', render: c => <strong>{c.table_name ?? `Bàn #${c.table_id}`}</strong> },
                  { key: 'status', header: 'Trạng thái', render: c => <Badge tone={c.status === 'READY' ? 'ok' : c.status === 'FAILED' ? 'danger' : 'warn'}>{c.status}</Badge> },
                  { key: 'time', header: 'Lúc tạo', render: c => dateTime(c.requested_at) },
                  {
                    key: 'act',
                    header: '',
                    align: 'right',
                    render: c => c.status === 'READY' && c.video_url ? (
                      <a className="btn btn-secondary btn-sm" href={`/api${c.video_url.replace(/^\/api/, '')}`} target="_blank" rel="noreferrer">Xem MP4</a>
                    ) : null,
                  },
                ]}
              />
            )}
        </div>
      </Card>

      <Modal
        open={createdKey !== null}
        title="Khoá Edge (chỉ hiện một lần)"
        onClose={() => setCreatedKey(null)}
        actions={<><Button onClick={() => void copyKey()}>Sao chép</Button><Button variant="primary" onClick={() => setCreatedKey(null)}>Đã lưu, đóng lại</Button></>}
      >
        <p className="muted">Dán khoá này vào cấu hình `EDGE_KEY` trên máy tại quán. Đóng hộp thoại là không xem lại được.</p>
        <pre className="num" data-testid="edge-key" style={{ wordBreak: 'break-all', whiteSpace: 'pre-wrap' }}>{createdKey}</pre>
      </Modal>

      <ConfirmDialog
        open={confirmEnable !== null}
        title="Bật bộ đệm ghi hình Highlight?"
        description="Máy tại quán sẽ giữ bộ đệm video 45 giây gần nhất và lưu clip tối đa 7 ngày khi có yêu cầu. Quán cần thông báo cho người chơi tại bàn."
        confirmLabel="Xác nhận bật"
        onCancel={() => setConfirmEnable(null)}
        onConfirm={() => {
          const target = confirmEnable;
          setConfirmEnable(null);
          if (target) void toggleAgentHighlight(target, true);
        }}
      />
    </div>
  );
}
