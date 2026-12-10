import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChangeEvent, KeyboardEvent } from 'react';
import { AI_BASE, aiAlertStatus, aiTestAlert, streamUrl } from '../cameraAi';
import type { AiAlertStatus } from '../cameraAi';
import { useCameraAiContext } from '../cameraAiContext';
import { CameraAiSettings } from './CameraAiSettings';
import { Badge, Button, Card, ConfirmDialog, SelectField } from './components';

const AUTO_OPEN_WARNING = 'AI chưa được kiểm chứng ngoài thực tế và có thể mở nhầm bàn, khiến tính tiền sai. AI chỉ tự mở bàn, không tự đóng và không thu tiền.';
const TELEGRAM_UNCONFIGURED_MSG = 'Telegram: chưa cấu hình (thêm ALERT_TELEGRAM_BOT_TOKEN và ALERT_TELEGRAM_CHAT_ID vào .env rồi khởi động lại máy)';
const SEEK_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);

function formatPlaybackTime(totalSeconds: number, forceHours = false): string {
  const safe = Number.isFinite(totalSeconds) ? Math.max(0, Math.floor(totalSeconds)) : 0;
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  if (forceHours || hours > 0) {
    return `${hours}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

function sourceLabel(raw: string | undefined): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^\d+$/.test(trimmed)) return 'Webcam';
  if (/^rtsp:\/\//i.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || trimmed;
}

export function CameraAiPanel() {
  const ctx = useCameraAiContext();
  const fileRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [confirmAutoOpen, setConfirmAutoOpen] = useState(false);
  const [alertStatus, setAlertStatus] = useState<AiAlertStatus | null>(null);
  const [alertStatusError, setAlertStatusError] = useState(false);
  const [testingTelegram, setTestingTelegram] = useState(false);
  const [telegramFeedback, setTelegramFeedback] = useState<{ tone: 'ok' | 'error'; text: string } | null>(null);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const draggingRef = useRef(false);
  const dragDirtyRef = useRef(false);
  const dragValueRef = useRef<number | null>(null);
  const seekReqRef = useRef(0);

  const isOwner = ctx?.isOwner ?? false;
  const phase = ctx?.phase ?? 'off';
  const cameraSource = ctx?.snapshot?.camera_source;
  const ctxSeek = ctx?.seek;

  const commitSeek = useCallback(async (seconds: number) => {
    if (!ctxSeek) return;
    const reqId = ++seekReqRef.current;
    dragValueRef.current = seconds;
    setDragValue(seconds);
    try {
      await ctxSeek(seconds);
    } finally {
      if (seekReqRef.current === reqId && !draggingRef.current) {
        dragValueRef.current = null;
        setDragValue(null);
      }
    }
  }, [ctxSeek]);

  const startDrag = useCallback(() => {
    if (!draggingRef.current) {
      draggingRef.current = true;
      dragDirtyRef.current = false;
      setIsDragging(true);
    }
  }, []);

  const finishDrag = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    setIsDragging(false);
    const dirty = dragDirtyRef.current;
    dragDirtyRef.current = false;
    const target = dragValueRef.current;
    if (dirty && target !== null) {
      void commitSeek(target);
    } else {
      dragValueRef.current = null;
      setDragValue(null);
    }
  }, [commitSeek]);

  const cancelDrag = useCallback(() => {
    if (!draggingRef.current) return;
    draggingRef.current = false;
    dragDirtyRef.current = false;
    dragValueRef.current = null;
    setIsDragging(false);
    setDragValue(null);
  }, []);

  const handleSeekKeyDown = useCallback((e: KeyboardEvent<HTMLInputElement>) => {
    if (SEEK_KEYS.has(e.key)) {
      startDrag();
    }
  }, [startDrag]);

  const handleSeekChange = useCallback((e: ChangeEvent<HTMLInputElement>) => {
    const next = Number(e.target.value);
    if (!Number.isFinite(next)) return;
    if (draggingRef.current) {
      dragDirtyRef.current = true;
      dragValueRef.current = next;
      setDragValue(next);
    } else {
      void commitSeek(next);
    }
  }, [commitSeek]);

  useEffect(() => {
    draggingRef.current = false;
    dragDirtyRef.current = false;
    dragValueRef.current = null;
    seekReqRef.current += 1;
    setIsDragging(false);
    setDragValue(null);
  }, [phase, cameraSource]);

  useEffect(() => {
    if (!isDragging) return;
    const onRelease = () => finishDrag();
    window.addEventListener('pointerup', onRelease);
    window.addEventListener('mouseup', onRelease);
    return () => {
      window.removeEventListener('pointerup', onRelease);
      window.removeEventListener('mouseup', onRelease);
    };
  }, [isDragging, finishDrag]);

  useEffect(() => {
    if (!isOwner || phase !== 'on') {
      setAlertStatus(null);
      setAlertStatusError(false);
      setTelegramFeedback(null);
      return;
    }
    let cancelled = false;
    setAlertStatusError(false);
    void aiAlertStatus()
      .then(status => {
        if (!cancelled) setAlertStatus(status);
      })
      .catch(() => {
        if (!cancelled) {
          setAlertStatus(null);
          setAlertStatusError(true);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [isOwner, phase]);

  if (!ctx) return null;

  const { snapshot, error, streamKey, videos, start, open, upload, stop, mode, setMode } = ctx;

  async function runAction(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  async function handleTestTelegram() {
    setTestingTelegram(true);
    setTelegramFeedback(null);
    try {
      const response = await aiTestAlert();
      if (response.ok) {
        setTelegramFeedback({ tone: 'ok', text: 'Đã gửi tin thử Telegram thành công.' });
      } else {
        const tgResult = response.results.find(item => item.channel === 'telegram') ?? response.results[0];
        const detail = tgResult?.error_message?.trim();
        setTelegramFeedback({
          tone: 'error',
          text: detail ? `Gửi thử Telegram thất bại: ${detail}` : 'Gửi thử Telegram thất bại.',
        });
      }
    } catch (failure) {
      setTelegramFeedback({
        tone: 'error',
        text: (failure as Error).message || 'Gửi thử Telegram thất bại.',
      });
    } finally {
      setTestingTelegram(false);
    }
  }

  if (phase === 'off') {
    return (
      <Card flat className="camera-ai-panel">
        <div className="camera-ai-head">
          <Button variant="secondary" size="sm" onClick={() => void start()}>Camera AI</Button>
          {error && <p className="field-error" role="alert">{error}</p>}
        </div>
      </Card>
    );
  }

  if (phase === 'connecting') {
    return (
      <Card flat className="camera-ai-panel">
        <div className="camera-ai-head">
          <p className="camera-ai-status" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>Đang nối Camera AI… Nếu Chrome hỏi quyền, bấm Cho phép.</span>
          </p>
        </div>
      </Card>
    );
  }

  if (phase === 'lost') {
    return (
      <Card flat className="camera-ai-panel">
        <div className="camera-ai-head">
          <div className="camera-ai-status" role="status">
            <span className="spinner" aria-hidden="true" />
            <span>Mất kết nối Camera AI, đang thử lại…</span>
            {mode === 'auto' && <Badge tone="warn">AI đang tự mở bàn</Badge>}
          </div>
          <Button variant="ghost" size="sm" onClick={() => void stop()}>Dừng</Button>
        </div>
      </Card>
    );
  }

  const label = sourceLabel(snapshot?.camera_source);
  const selectedVideo = videos.includes(label) ? label : '';
  const playback = snapshot?.playback && snapshot.playback.duration > 0 ? snapshot.playback : null;
  const displayPos = playback ? Math.min(Math.max(dragValue ?? playback.position, 0), playback.duration) : 0;
  const hasHours = playback ? playback.duration >= 3600 : false;

  return (
    <Card flat className="camera-ai-panel">
      <div className="camera-ai-head">
        <div className="camera-ai-status">
          <span>{snapshot?.camera_ready && label ? `Camera AI · đang chạy: ${label}` : 'Camera AI'}</span>
          {mode === 'auto' && <Badge tone="warn">AI đang tự mở bàn</Badge>}
        </div>
        <div className="camera-ai-controls">
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => void runAction(() => open({ kind: 'webcam' }))}>
            Webcam
          </Button>
          <input
            ref={fileRef}
            type="file"
            accept="video/*"
            className="sr-only"
            tabIndex={-1}
            aria-hidden="true"
            onChange={e => {
              const file = e.target.files?.[0];
              e.target.value = '';
              if (file) void runAction(() => upload(file));
            }}
          />
          <Button variant="secondary" size="sm" disabled={busy} onClick={() => fileRef.current?.click()}>
            Tải video
          </Button>
          <SelectField
            label="Video có sẵn"
            value={selectedVideo}
            disabled={busy || videos.length === 0}
            onChange={e => {
              const filename = e.target.value;
              if (filename) void runAction(() => open({ kind: 'video', filename }));
            }}
          >
            <option value="">{videos.length === 0 ? 'Chưa có video' : 'Chọn video…'}</option>
            {videos.map(filename => <option key={filename} value={filename}>{filename}</option>)}
          </SelectField>
          <Button variant="ghost" size="sm" disabled={busy} onClick={() => void stop()}>
            Dừng
          </Button>
        </div>
      </div>

      {error && <p className="field-error" role="alert">{error}</p>}

      {streamKey > 0 && (
        <div className="camera-ai-view">
          <img className="camera-ai-stream" src={streamUrl(streamKey)} alt="Hình trực tiếp từ Camera AI" />
        </div>
      )}

      {playback && (
        <div className="camera-ai-seek">
          <Button
            variant="secondary"
            className="camera-ai-seek-btn"
            disabled={busy}
            onClick={() => void commitSeek(Math.max(0, displayPos - 10))}
          >
            −10s
          </Button>
          <input
            type="range"
            className="camera-ai-seek-range"
            aria-label="Tua video"
            min={0}
            max={playback.duration}
            step={0.5}
            value={displayPos}
            disabled={busy}
            onPointerDown={startDrag}
            onMouseDown={startDrag}
            onTouchStart={startDrag}
            onKeyDown={handleSeekKeyDown}
            onChange={handleSeekChange}
            onPointerUp={finishDrag}
            onMouseUp={finishDrag}
            onTouchEnd={finishDrag}
            onKeyUp={finishDrag}
            onPointerCancel={cancelDrag}
          />
          <Button
            variant="secondary"
            className="camera-ai-seek-btn"
            disabled={busy}
            onClick={() => void commitSeek(Math.min(playback.duration, displayPos + 10))}
          >
            +10s
          </Button>
          <span className="num camera-ai-seek-time">
            {formatPlaybackTime(displayPos, hasHours)} / {formatPlaybackTime(playback.duration, hasHours)}
          </span>
        </div>
      )}

      {isOwner && (
        <div className="camera-ai-owner">
          <fieldset className="method camera-ai-mode">
            <legend>Chế độ mở bàn</legend>
            <div className="segmented">
              <label data-selected={mode === 'confirm' || undefined}>
                <input
                  type="radio"
                  name="camera-ai-mode"
                  className="sr-only"
                  checked={mode === 'confirm'}
                  onChange={() => setMode('confirm')}
                />
                <span>Cần xác nhận</span>
              </label>
              <label data-selected={mode === 'auto' || undefined}>
                <input
                  type="radio"
                  name="camera-ai-mode"
                  className="sr-only"
                  checked={mode === 'auto'}
                  onChange={() => {
                    if (mode !== 'auto') setConfirmAutoOpen(true);
                  }}
                />
                <span>Tự động mở bàn</span>
              </label>
            </div>
          </fieldset>

          {(alertStatus !== null || alertStatusError) && (
            <div className="camera-ai-telegram">
              <div className="camera-ai-telegram-row">
                <span className="camera-ai-telegram-status">
                  {alertStatus
                    ? alertStatus.telegram_configured
                      ? alertStatus.enabled
                        ? 'Telegram: đã cấu hình'
                        : 'Telegram: đã cấu hình (đang tắt)'
                      : TELEGRAM_UNCONFIGURED_MSG
                    : 'Telegram: không kiểm tra được trạng thái.'}
                </span>
                {alertStatus?.telegram_configured && (
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={testingTelegram}
                    onClick={() => void handleTestTelegram()}
                  >
                    Gửi thử Telegram
                  </Button>
                )}
              </div>
              {telegramFeedback && (
                <p
                  className={telegramFeedback.tone === 'error' ? 'field-error' : 'camera-ai-settings-ok'}
                  role={telegramFeedback.tone === 'error' ? 'alert' : 'status'}
                >
                  {telegramFeedback.text}
                </p>
              )}
            </div>
          )}

          <CameraAiSettings />
        </div>
      )}

      <div className="camera-ai-foot">
        <span>
          {mode === 'auto'
            ? 'AI đang tự mở bàn khi thấy đang chơi. AI không tự đóng phiên và không thu tiền.'
            : 'AI chỉ báo. Bạn là người mở bàn và tính tiền.'}
        </span>
        <a href={AI_BASE} target="_blank" rel="noopener noreferrer">Chỉnh vùng bàn</a>
      </div>

      {confirmAutoOpen && (
        <ConfirmDialog
          open
          title="Bật tự động mở bàn?"
          description={AUTO_OPEN_WARNING}
          confirmLabel="Bật tự động mở bàn"
          cancelLabel="Huỷ"
          danger
          onConfirm={() => {
            setConfirmAutoOpen(false);
            setMode('auto');
          }}
          onCancel={() => setConfirmAutoOpen(false)}
        />
      )}
    </Card>
  );
}
