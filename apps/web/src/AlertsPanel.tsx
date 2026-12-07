import { useEffect, useState } from 'react';
import { request } from './api';
import { dateTime } from './format';
import type { AlertLogItem, AlertStatus } from './types';

export type AlertsPanelProps = {
  timezone?: string;
  locked?: boolean;
  onNotice?: (message: string) => void;
  onError?: (message: string) => void;
};

const EVENT_LABELS: Record<string, string> = {
  UNBILLED_PLAY_ALERT: 'Chơi chưa mở giờ',
  CAMERA_OFFLINE: 'Mất tín hiệu camera',
  CAMERA_RECOVERED: 'Camera kết nối lại',
  TEST_ALERT: 'Tin thử nghiệm',
};

export function AlertsPanel({
  timezone = 'Asia/Ho_Chi_Minh',
  locked = false,
  onNotice = () => {},
  onError = () => {},
}: AlertsPanelProps) {
  const [status, setStatus] = useState<AlertStatus | null>(null);
  const [logs, setLogs] = useState<AlertLogItem[]>([]);
  const [busy, setBusy] = useState(false);

  async function refresh() {
    try {
      const [st, list] = await Promise.all([
        request<AlertStatus>('/alerts/status'),
        request<{ items: AlertLogItem[] }>('/alerts/logs?limit=15'),
      ]);
      setStatus(st);
      setLogs(list.items);
    } catch {
      // Bỏ qua lỗi mạng thoáng qua khi tải trạng thái
    }
  }

  useEffect(() => {
    void refresh();
  }, []);

  async function toggle(patch: { enabled?: boolean; include_snapshot?: boolean }) {
    setBusy(true);
    onError('');
    try {
      const next = await request<AlertStatus>('/alerts/toggle', patch);
      setStatus(next);
      if (patch.enabled !== undefined) {
        onNotice(next.enabled ? 'Đã bật gửi cảnh báo Telegram.' : 'Đã tắt gửi cảnh báo Telegram.');
      } else if (patch.include_snapshot !== undefined) {
        onNotice(next.include_snapshot ? 'Đã bật đính kèm ảnh cắt bàn (có làm mờ mặt).' : 'Đã tắt đính kèm ảnh cảnh báo.');
      }
    } catch (reason) {
      onError((reason as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function sendTest() {
    setBusy(true);
    onError('');
    try {
      const res = await request<{ ok: boolean; results: Array<{ channel: string; status: string; error_message: string | null }> }>(
        '/alerts/test',
        { include_snapshot: Boolean(status?.include_snapshot) },
      );
      if (res.ok) {
        onNotice('Đã gửi tin nhắn cảnh báo Telegram thử thành công.');
      } else {
        const firstErr = res.results.find(r => r.error_message)?.error_message ?? 'Không gửi được tới kênh cảnh báo.';
        onError(firstErr);
      }
      await refresh();
    } catch (reason) {
      onError((reason as Error).message);
      await refresh();
    } finally {
      setBusy(false);
    }
  }

  const configured = Boolean(status?.telegram_configured || status?.cloud_relay_configured);

  return (
    <section className="system-panel alerts-panel" data-testid="alerts-panel">
      <div className="section-heading">
        <div>
          <h2>Cảnh báo qua Telegram</h2>
          <p>Báo tự động khi bàn chơi quá ngưỡng chưa mở giờ hoặc camera mất tín hiệu.</p>
        </div>
        <span className="outline-badge">
          {status?.enabled ? 'ĐANG BẬT' : 'ĐANG TẮT'}
        </span>
      </div>

      <dl className="system-grid">
        <div>
          <dt>Telegram trực tiếp</dt>
          <dd>
            {status?.telegram_configured
              ? `Sẵn sàng (${status.telegram_chat_id_hint})`
              : 'Chưa cấu hình (.env)'}
          </dd>
        </div>
        <div>
          <dt>Chuyển tiếp Cloud (Edge)</dt>
          <dd>
            {status?.cloud_relay_configured
              ? `Sẵn sàng (${status.cloud_url_hint})`
              : 'Chưa gắn Cloud URL / Edge Key'}
          </dd>
        </div>
        <div>
          <dt>Chu kỳ nhắc lại bàn quên mở</dt>
          <dd>{status ? `${status.unbilled_repeat_seconds} giây` : '600 giây'}</dd>
        </div>
        <div>
          <dt>Bảo vệ riêng tư ảnh</dt>
          <dd>Làm mờ khuôn mặt tự động · Không lưu ảnh xuống đĩa</dd>
        </div>
      </dl>

      {status && !configured && (
        <div className="message warning">
          Để chạy thật ngay, điền <code>ALERT_TELEGRAM_BOT_TOKEN</code> và <code>ALERT_TELEGRAM_CHAT_ID</code> vào file <code>.env</code> (hoặc <code>ALERT_CLOUD_URL</code> + <code>ALERT_EDGE_KEY</code> để gửi qua Cloud) rồi khởi động lại API.
        </div>
      )}

      <div className="settings-actions">
        <button
          type="button"
          className="button primary"
          disabled={locked || busy || !status}
          onClick={() => void toggle({ enabled: !status?.enabled })}
        >
          {status?.enabled ? 'Tắt cảnh báo tự động' : 'Bật cảnh báo tự động'}
        </button>
        <button
          type="button"
          className="button subtle"
          disabled={locked || busy || !status}
          onClick={() => void toggle({ include_snapshot: !status?.include_snapshot })}
        >
          {status?.include_snapshot ? 'Đang gửi kèm ảnh (làm mờ)' : 'Chỉ gửi chữ (không gửi ảnh)'}
        </button>
        <button
          type="button"
          className="button subtle"
          disabled={locked || busy || !configured}
          onClick={() => void sendTest()}
        >
          Gửi cảnh báo Telegram thử
        </button>
        <button
          type="button"
          className="button subtle"
          disabled={busy}
          onClick={() => void refresh()}
        >
          Làm mới nhật ký
        </button>
      </div>

      {logs.length > 0 && (
        <div className="history-scroll">
          <table>
            <thead>
              <tr>
                <th>Thời gian</th>
                <th>Loại / Kênh</th>
                <th>Nội dung</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {logs.map(item => (
                <tr key={item.id}>
                  <td>{dateTime(item.created_at, timezone)}</td>
                  <td>
                    <strong>{EVENT_LABELS[item.event_type] ?? item.event_type}</strong>
                    <small>{item.channel} · {item.source}{item.has_photo ? ' · Có ảnh' : ''}</small>
                  </td>
                  <td>
                    <strong>{item.title}</strong>
                    {item.error_message && <small>{item.error_message}</small>}
                  </td>
                  <td>
                    <span className={`outline-badge`}>{item.status === 'SENT' ? 'ĐÃ GỬI' : item.status}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </section>
  );
}
