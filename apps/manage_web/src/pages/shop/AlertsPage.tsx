import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import QRCode from 'qrcode';
import { api } from '../../api';
import type {
  AlertChannelItem,
  AlertDeliveryItem,
  AlertSettingsResponse,
  AlertTestResponse,
  TelegramLinkResponse,
} from '../../api';
import { useAuth } from '../../auth';
import { useCameraAiContext } from '../../cameraAiContext';
import { dateTime } from '../../format';
import { useLoad } from '../../useLoad';
import {
  Badge,
  Button,
  Card,
  DataTable,
  EmptyState,
  ErrorState,
  Field,
  Modal,
  SelectField,
  Skeleton,
  Switch,
  useToast,
} from '../../ui/components';

const EVENT_LABELS: Record<string, string> = {
  UNBILLED_PLAY_ALERT: 'Chơi chưa mở giờ (Edge)',
  CAMERA_OFFLINE: 'Mất tín hiệu camera (Edge)',
  CAMERA_RECOVERED: 'Camera kết nối lại (Edge)',
  SESSION_VOIDED: 'Huỷ phiên chơi',
  SESSION_START_BACKDATED: 'Lùi giờ mở bàn',
  MATCH_DISPUTED: 'Tranh chấp tỷ số QR',
  SHIFT_CASH_VARIANCE: 'Chênh lệch két giao ca',
  TEST_ALERT: 'Tin kiểm tra',
};

const COOLDOWN_OPTIONS = [
  { value: 60, label: '1 phút (60 giây)' },
  { value: 300, label: '5 phút (300 giây)' },
  { value: 600, label: '10 phút (600 giây)' },
  { value: 900, label: '15 phút (900 giây)' },
  { value: 1800, label: '30 phút (1800 giây)' },
];

export function AlertsPage() {
  const { state } = useAuth();
  const cameraAi = useCameraAiContext();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;

  const settings = useLoad(() => api<AlertSettingsResponse>(`/venues/${venueId}/alert-settings`), [venueId]);
  const channels = useLoad(() => api<{ items: AlertChannelItem[] }>(`/venues/${venueId}/alerts/channels`), [venueId]);
  const deliveries = useLoad(() => api<{ items: AlertDeliveryItem[] }>(`/venues/${venueId}/alerts/deliveries`), [venueId]);

  const [draft, setDraft] = useState<AlertSettingsResponse | null>(null);
  const [busy, setBusy] = useState(false);

  const [linkModal, setLinkModal] = useState<TelegramLinkResponse | null>(null);
  const [linkLabel, setLinkLabel] = useState('Telegram Chủ quán');
  const [qrDataUrl, setQrDataUrl] = useState('');

  const [manualLabel, setManualLabel] = useState('Nhóm quản lý quán');
  const [manualChatId, setManualChatId] = useState('');

  useEffect(() => {
    if (settings.data) setDraft(settings.data);
  }, [settings.data]);

  useEffect(() => {
    if (!linkModal?.deep_link) {
      setQrDataUrl('');
      return;
    }
    let cancelled = false;
    QRCode.toDataURL(linkModal.deep_link, { width: 240, margin: 2, errorCorrectionLevel: 'M' })
      .then(url => { if (!cancelled) setQrDataUrl(url); })
      .catch(() => { if (!cancelled) setQrDataUrl(''); });
    return () => { cancelled = true; };
  }, [linkModal]);

  async function saveSettings() {
    if (!draft) return;
    setBusy(true);
    try {
      const updated = await api<AlertSettingsResponse>(`/venues/${venueId}/alert-settings`, {
        method: 'PUT',
        body: {
          enabled: draft.enabled,
          notify_unbilled: draft.notify_unbilled,
          notify_camera_offline: draft.notify_camera_offline,
          notify_session_void: draft.notify_session_void,
          notify_start_backdate: draft.notify_start_backdate,
          notify_match_dispute: draft.notify_match_dispute,
          include_snapshot: draft.include_snapshot,
          cooldown_seconds: draft.cooldown_seconds,
        },
      });
      setDraft(updated);
      toast('success', 'Đã lưu cài đặt cảnh báo Telegram.');
      settings.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function createOneClickLink() {
    setBusy(true);
    try {
      const res = await api<TelegramLinkResponse>(`/venues/${venueId}/alerts/channels/telegram/link`, {
        body: { label: linkLabel.trim() || 'Telegram Chủ quán' },
      });
      setLinkModal(res);
      channels.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function syncConnection() {
    setBusy(true);
    try {
      const res = await api<{ matched: number; channels: AlertChannelItem[] }>(
        `/venues/${venueId}/alerts/channels/telegram/sync`,
        { body: {} },
      );
      if (res.matched > 0) {
        toast('success', `Đã liên kết thành công ${res.matched} kênh Telegram.`);
        setLinkModal(null);
      } else {
        toast('info', 'Chưa thấy tin /start mới. Hãy mở Telegram bấm Start rồi kiểm tra lại.');
      }
      channels.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function addManualChannel(e: FormEvent) {
    e.preventDefault();
    const cid = manualChatId.trim();
    if (!/^-?\d{4,20}$/.test(cid)) {
      toast('error', 'Chat ID phải là dãy số nguyên hợp lệ (VD: 123456789 hoặc -1001234567890).');
      return;
    }
    setBusy(true);
    try {
      await api(`/venues/${venueId}/alerts/channels/telegram/manual`, {
        body: { label: manualLabel.trim() || 'Telegram Chủ quán', chat_id: cid },
      });
      setManualChatId('');
      toast('success', 'Đã thêm kênh Telegram theo Chat ID.');
      channels.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function toggleChannelStatus(ch: AlertChannelItem, active: boolean) {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/alerts/channels/${ch.id}`, {
        method: 'PATCH',
        body: { status: active ? 'ACTIVE' : 'DISABLED' },
      });
      channels.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeChannel(ch: AlertChannelItem) {
    setBusy(true);
    try {
      await api(`/venues/${venueId}/alerts/channels/${ch.id}`, { method: 'DELETE' });
      toast('info', `Đã xoá kênh ${ch.label}.`);
      channels.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    try {
      const res = await api<AlertTestResponse>(`/venues/${venueId}/alerts/test`, { body: {} });
      if (res.ok) toast('success', 'Đã gửi tin kiểm tra tới Telegram!');
      else toast('error', res.results.find(r => r.error_message)?.error_message ?? 'Không gửi được tin thử.');
      deliveries.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
      deliveries.reload();
    } finally {
      setBusy(false);
    }
  }

  async function copyCommand() {
    if (!linkModal) return;
    try {
      await navigator.clipboard.writeText(linkModal.command);
      toast('success', 'Đã sao chép lệnh /start.');
    } catch {
      toast('error', 'Không sao chép được lệnh.');
    }
  }

  const activeChannels = (channels.data?.items ?? []).filter(c => c.status === 'ACTIVE');

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Cảnh báo Telegram</h1>
        {cameraAi && (
          <a className="btn btn-ghost btn-sm" href="#/camera-ai/settings">Kiểm tra máy AI tại quán →</a>
        )}
      </div>

      {draft && !draft.bot_configured && (
        <Card>
          <p className="muted" role="status">
            Máy chủ Cloud chưa cấu hình bot Telegram (<code>MANAGE_TELEGRAM_BOT_TOKEN</code> và <code>MANAGE_TELEGRAM_BOT_USERNAME</code>). Bạn vẫn có thể lưu cài đặt trước; khi có token bot sẽ gửi ngay lập tức.
          </p>
        </Card>
      )}

      <Card>
        {settings.error ? <ErrorState message={settings.error} onRetry={settings.reload} />
          : !draft ? <Skeleton height={220} />
          : (
            <div className="stack">
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <div>
                  <h2>Quy tắc cảnh báo của quán</h2>
                  <p className="muted">Tắt mặc định để tránh làm phiền. Chủ quán chọn sự kiện cần báo qua Telegram.</p>
                </div>
                <Badge tone={draft.enabled ? 'ok' : 'neutral'}>{draft.enabled ? 'Đang bật' : 'Đang tắt'}</Badge>
              </div>

              <Switch
                label="Bật gửi cảnh báo tự động cho quán"
                checked={draft.enabled}
                onChange={checked => setDraft({ ...draft, enabled: checked })}
              />
              <Switch
                label="Báo khi bàn có người chơi lâu chưa mở giờ (từ máy Edge tại quán)"
                checked={draft.notify_unbilled}
                onChange={checked => setDraft({ ...draft, notify_unbilled: checked })}
              />
              <Switch
                label="Báo khi camera AI mất tín hiệu hoặc kết nối lại"
                checked={draft.notify_camera_offline}
                onChange={checked => setDraft({ ...draft, notify_camera_offline: checked })}
              />
              <Switch
                label="Báo khi có thao tác huỷ phiên đang chơi (VOID)"
                checked={draft.notify_session_void}
                onChange={checked => setDraft({ ...draft, notify_session_void: checked })}
              />
              <Switch
                label="Báo khi chỉnh lùi giờ mở bàn"
                checked={draft.notify_start_backdate}
                onChange={checked => setDraft({ ...draft, notify_start_backdate: checked })}
              />
              <Switch
                label="Báo khi trận đấu QR bị tranh chấp tỷ số"
                checked={draft.notify_match_dispute}
                onChange={checked => setDraft({ ...draft, notify_match_dispute: checked })}
              />
              <Switch
                label="Nhận kèm ảnh chụp bàn từ Edge (tự động làm mờ khuôn mặt)"
                checked={draft.include_snapshot}
                onChange={checked => setDraft({ ...draft, include_snapshot: checked })}
              />

              <div className="row" style={{ alignItems: 'flex-end', justifyContent: 'space-between' }}>
                <div style={{ minWidth: 220 }}>
                  <SelectField
                    label="Chu kỳ nhắc lại tối thiểu (chống spam)"
                    value={String(draft.cooldown_seconds)}
                    onChange={e => setDraft({ ...draft, cooldown_seconds: Number(e.target.value) })}
                  >
                    {COOLDOWN_OPTIONS.map(opt => (
                      <option key={opt.value} value={opt.value}>{opt.label}</option>
                    ))}
                  </SelectField>
                </div>
                <Button variant="primary" loading={busy} onClick={() => void saveSettings()}>Lưu cài đặt</Button>
              </div>
            </div>
          )}
      </Card>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2>Kênh nhận Telegram</h2>
              <p className="muted">Liên kết bằng cách bấm nút mở bot Telegram (hoặc quét QR), hoặc dán trực tiếp Chat ID nhóm/cá nhân.</p>
            </div>
            <div className="row">
              <Button variant="secondary" disabled={busy || !draft?.bot_configured || activeChannels.length === 0} onClick={() => void sendTest()}>
                Gửi tin thử Telegram
              </Button>
            </div>
          </div>

          <div className="row" style={{ alignItems: 'flex-end' }}>
            <div style={{ flex: '1 1 220px' }}>
              <Field label="Tên gợi nhớ kênh liên kết" value={linkLabel} onChange={e => setLinkLabel(e.target.value)} placeholder="VD: Telegram Chủ quán" />
            </div>
            <Button variant="primary" loading={busy} onClick={() => void createOneClickLink()}>
              Liên kết Telegram (1 chạm)
            </Button>
          </div>

          <form className="row" style={{ alignItems: 'flex-end' }} onSubmit={addManualChannel} noValidate>
            <div style={{ flex: '1 1 180px' }}>
              <Field label="Tên kênh (Chat ID)" value={manualLabel} onChange={e => setManualLabel(e.target.value)} />
            </div>
            <div style={{ flex: '1 1 180px' }}>
              <Field label="Telegram Chat ID" value={manualChatId} onChange={e => setManualChatId(e.target.value)} placeholder="VD: 123456789 hoặc -100..." />
            </div>
            <Button type="submit" variant="secondary" loading={busy}>Thêm Chat ID</Button>
          </form>

          {channels.error ? <ErrorState message={channels.error} onRetry={channels.reload} />
            : !channels.data ? <Skeleton height={120} />
            : channels.data.items.length === 0 ? (
              <EmptyState title="Chưa có kênh Telegram nào" description="Bấm 'Liên kết Telegram (1 chạm)' hoặc nhập Chat ID để bắt đầu nhận cảnh báo." />
            ) : (
              <div className="stack">
                {channels.data.items.map(ch => (
                  <div key={ch.id} className="row" style={{ justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderTop: '1px solid var(--border)' }}>
                    <div>
                      <strong>{ch.label}</strong>
                      <p className="muted">
                        {ch.recipient_id ? `Chat ID: ${ch.recipient_id}` : 'Đang chờ người dùng bấm Start trong Telegram'}
                      </p>
                    </div>
                    <div className="row" style={{ alignItems: 'center' }}>
                      <Badge tone={ch.status === 'ACTIVE' ? 'ok' : ch.status === 'PENDING' ? 'warn' : 'neutral'}>
                        {ch.status === 'ACTIVE' ? 'Hoạt động' : ch.status === 'PENDING' ? 'Chờ bấm Start' : 'Tạm tắt'}
                      </Badge>
                      {ch.recipient_id && (
                        <Switch
                          label="Bật"
                          checked={ch.status === 'ACTIVE'}
                          onChange={next => void toggleChannelStatus(ch, next)}
                        />
                      )}
                      {ch.status === 'PENDING' && (
                        <Button size="sm" variant="secondary" disabled={busy} onClick={() => void syncConnection()}>
                          Kiểm tra kết nối
                        </Button>
                      )}
                      <Button size="sm" variant="danger" disabled={busy} onClick={() => void removeChannel(ch)}>Xoá</Button>
                    </div>
                  </div>
                ))}
              </div>
            )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <h2>Lịch sử gửi cảnh báo</h2>
            <Button size="sm" variant="secondary" onClick={deliveries.reload}>Làm mới</Button>
          </div>
          {deliveries.error ? <ErrorState message={deliveries.error} onRetry={deliveries.reload} />
            : !deliveries.data ? <Skeleton height={140} />
            : (
              <DataTable
                rows={deliveries.data.items}
                rowKey={d => String(d.id)}
                empty={<EmptyState title="Chưa có cảnh báo nào được gửi" description="Nhật ký tin thử nghiệm và cảnh báo vận hành sẽ hiện ở đây." />}
                columns={[
                  { key: 'time', header: 'Thời gian', render: d => dateTime(d.created_at) },
                  { key: 'event', header: 'Sự kiện', render: d => <strong>{EVENT_LABELS[d.event_type] ?? d.event_type}</strong> },
                  {
                    key: 'msg',
                    header: 'Nội dung',
                    render: d => (
                      <div>
                        <strong>{d.title}</strong>
                        <p className="muted">{d.error_message || d.body}</p>
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    header: 'Trạng thái',
                    align: 'right',
                    render: d => <Badge tone={d.status === 'SENT' ? 'ok' : 'danger'}>{d.status === 'SENT' ? 'Đã gửi' : 'Lỗi'}</Badge>,
                  },
                ]}
              />
            )}
        </div>
      </Card>

      <Modal
        open={linkModal !== null}
        title="Liên kết Telegram trong 1 chạm"
        onClose={() => setLinkModal(null)}
        actions={
          <>
            <Button variant="secondary" onClick={() => void copyCommand()}>Sao chép lệnh</Button>
            {linkModal && draft?.bot_configured && (
              <Button variant="primary" loading={busy} onClick={() => void syncConnection()}>Kiểm tra kết nối</Button>
            )}
            <Button onClick={() => setLinkModal(null)}>Đóng</Button>
          </>
        }
      >
        {linkModal && (
          <div className="stack" style={{ alignItems: 'center', textAlign: 'center' }}>
            {qrDataUrl && <img src={qrDataUrl} alt="QR liên kết Telegram" width={200} height={200} />}
            {linkModal.deep_link ? (
              <a className="btn btn-primary" href={linkModal.deep_link} target="_blank" rel="noreferrer">
                Mở bot trên Telegram
              </a>
            ) : (
              <p className="muted">Chưa cấu hình <code>MANAGE_TELEGRAM_BOT_USERNAME</code> nên chưa tạo được link t.me tự động.</p>
            )}
            <p className="muted">Hoặc gửi lệnh sau cho bot trong Telegram (hết hạn sau 10 phút):</p>
            <pre className="num" data-testid="telegram-link-command">{linkModal.command}</pre>
          </div>
        )}
      </Modal>
    </div>
  );
}
