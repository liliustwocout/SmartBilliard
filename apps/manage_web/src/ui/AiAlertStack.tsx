import { useCameraAiContext } from '../cameraAiContext';
import { Button } from './components';
import { Mascot } from './Mascot';
import { navigate } from '../router';

const MAX_ALERT_CARDS = 3;

function formatLocalHm(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '--:--';
  return `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

export function AiAlertStack() {
  const ctx = useCameraAiContext();
  if (!ctx) return null;

  const {
    isOwner,
    canOperate,
    phase,
    mode,
    unbilledAlerts,
    autoOpenedNotices,
    openingTableId,
    openAlertTable,
    snoozeAlertTable,
    dismissAutoOpened,
  } = ctx;

  const showAutoPill = mode === 'auto' && phase !== 'off';
  const visibleUnbilled = unbilledAlerts.slice(0, MAX_ALERT_CARDS);
  const hiddenCount = unbilledAlerts.length - visibleUnbilled.length;
  const visibleAutoOpened = autoOpenedNotices.slice(0, MAX_ALERT_CARDS);

  if (!showAutoPill && visibleUnbilled.length === 0 && visibleAutoOpened.length === 0) {
    return null;
  }

  return (
    <aside className="ai-alert-stack" aria-label="Cảnh báo Camera AI">
      {showAutoPill && (
        <div className="ai-alert-mode-pill" role="status">
          <span className="ai-alert-mode-dot" aria-hidden="true" />
          <span>AI đang tự mở bàn</span>
        </div>
      )}

      {visibleUnbilled.map(item => (
        <article key={`unbilled-${item.tableId}`} className="ai-alert-card ai-alert-danger" role="alert">
          <div className="ai-alert-head">
            <Mascot mood="warn" className="ai-alert-mascot" />
            <div className="ai-alert-copy">
              {mode === 'auto' && <span className="ai-alert-kicker">AI đang tự mở bàn</span>}
              <strong className="ai-alert-title">{item.tableName} đang chơi mà chưa mở</strong>
              <p className="ai-alert-sub">Camera AI thấy đang chơi từ {formatLocalHm(item.playingSince)}.</p>
            </div>
          </div>
          <div className="ai-alert-actions">
            {canOperate && (
              <Button
                variant="primary"
                size="sm"
                loading={openingTableId === item.tableId}
                disabled={openingTableId !== null && openingTableId !== item.tableId}
                onClick={() => void openAlertTable(item.tableId, item.tableName)}
              >
                Mở bàn
              </Button>
            )}
            <Button
              variant="secondary"
              size="sm"
              onClick={() => { navigate(isOwner ? '#/camera-ai' : '#/'); }}
            >
              Xem camera
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => snoozeAlertTable(item.tableId)}
            >
              Để sau
            </Button>
          </div>
        </article>
      ))}

      {hiddenCount > 0 && (
        <div className="ai-alert-more" role="status">
          +{hiddenCount} bàn khác
        </div>
      )}

      {visibleAutoOpened.map(item => (
        <article key={`auto-${item.tableId}`} className="ai-alert-card ai-alert-auto" role="status">
          <div className="ai-alert-head">
            <div className="ai-alert-copy">
              <span className="ai-alert-kicker">AI đang tự mở bàn</span>
              <strong className="ai-alert-title">AI đã tự mở {item.tableName}</strong>
              <p className="ai-alert-sub">AI không tự đóng phiên và không thu tiền.</p>
            </div>
          </div>
          <div className="ai-alert-actions">
            <Button
              variant="secondary"
              size="sm"
              onClick={() => { navigate('#/'); }}
            >
              Xem bàn
            </Button>
            <Button
              variant="ghost"
              size="sm"
              onClick={() => dismissAutoOpened(item.tableId)}
            >
              Đóng
            </Button>
          </div>
        </article>
      ))}
    </aside>
  );
}
