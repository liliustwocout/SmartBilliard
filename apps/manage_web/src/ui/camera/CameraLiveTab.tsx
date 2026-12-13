import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FormEvent, KeyboardEvent } from 'react';
import { aiCameraStatus, aiSaveRuntimeSettings, resolveCameraTableMapping, streamUrl } from '../../cameraAi';
import type { AiCameraStatus } from '../../cameraAi';
import { useCameraAiContext } from '../../cameraAiContext';
import { Badge, Button, Card, ConfirmDialog, Field, SelectField, useToast } from '../components';

const AUTO_OPEN_WARNING = 'AI chưa được kiểm chứng ngoài thực tế và có thể mở nhầm bàn, khiến tính tiền sai. AI chỉ tự mở bàn, không tự đóng và không thu tiền.';
const SEEK_KEYS = new Set(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown']);
const STATUS_POLL_MS = 2500;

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
  if (/^\d+$/.test(trimmed)) return `Webcam (${trimmed})`;
  if (/^rtsp:\/\//i.test(trimmed)) return trimmed;
  const parts = trimmed.split(/[/\\]/);
  return parts[parts.length - 1] || trimmed;
}

function modelPersonSummary(status: AiCameraStatus | null, snapshot: ReturnType<typeof useCameraAiContext> extends infer T ? T extends { snapshot: infer S } ? S : never : never): string {
  const person = status?.models?.person ?? snapshot?.model_status?.person;
  if (!person) return 'Đang kiểm tra…';
  return person.loaded ? `${person.name} · ${person.backend}` : 'Chưa nạp weights nhận diện người';
}

function modelCueSummary(status: AiCameraStatus | null, snapshot: ReturnType<typeof useCameraAiContext> extends infer T ? T extends { snapshot: infer S } ? S : never : never): string {
  const cue = status?.models?.cue ?? snapshot?.model_status?.cue;
  if (!cue) return 'Đang kiểm tra…';
  if (cue.backend === 'DISABLED') return 'Đang tắt để ưu tiên FPS (chế độ nhanh)';
  if (!cue.loaded) return 'Chưa nạp weights gậy';
  return cue.validated ? `${cue.name} · ${cue.backend}` : `${cue.name} · ${cue.backend} (chưa kiểm chứng)`;
}

export function CameraLiveTab({ onOpenRoi }: { onOpenRoi: () => void }) {
  const ctx = useCameraAiContext();
  const toast = useToast();
  const fileRef = useRef<HTMLInputElement>(null);

  const [busy, setBusy] = useState(false);
  const [confirmAutoOpen, setConfirmAutoOpen] = useState(false);
  const [camStatus, setCamStatus] = useState<AiCameraStatus | null>(null);
  const [rtspInput, setRtspInput] = useState('');
  const [rtspDirty, setRtspDirty] = useState(false);
  const [savingSource, setSavingSource] = useState(false);
  const [dragValue, setDragValue] = useState<number | null>(null);
  const [isDragging, setIsDragging] = useState(false);

  const draggingRef = useRef(false);
  const dragDirtyRef = useRef(false);
  const dragValueRef = useRef<number | null>(null);
  const seekReqRef = useRef(0);

  const phase = ctx?.phase ?? 'off';
  const cameraSource = camStatus?.camera_source ?? ctx?.snapshot?.camera_source;
  const ctxSeek = ctx?.seek;

  useEffect(() => {
    if (!rtspDirty && cameraSource !== undefined) {
      setRtspInput(cameraSource);
    }
  }, [cameraSource, rtspDirty]);

  useEffect(() => {
    if (phase !== 'on') {
      setCamStatus(null);
      return;
    }
    let cancelled = false;
    const poll = () => {
      void aiCameraStatus().then(data => {
        if (!cancelled) setCamStatus(data);
      }).catch(() => undefined);
    };
    poll();
    const timer = window.setInterval(poll, STATUS_POLL_MS);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [phase]);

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

  if (!ctx) return null;

  const { snapshot, error, streamKey, videos, open, upload, refreshStream, mode, setMode, activeTables, tableMap } = ctx;

  async function runAction(work: () => Promise<void>) {
    setBusy(true);
    try {
      await work();
    } finally {
      setBusy(false);
    }
  }

  async function saveCameraSource(e: FormEvent) {
    e.preventDefault();
    const cleaned = rtspInput.trim();
    if (!cleaned) {
      toast('error', 'Nhập link RTSP hoặc chỉ số camera (ví dụ 0).');
      return;
    }
    const runnerWasRunning = camStatus ? camStatus.running : (snapshot?.camera_status !== 'STOPPED');
    const isLiveSource = /^\d+$/.test(cleaned) || /^rtsp:\/\//i.test(cleaned);
    setSavingSource(true);
    try {
      await aiSaveRuntimeSettings({ camera_source: cleaned });
      setRtspDirty(false);
      if (isLiveSource) {
        if (!runnerWasRunning) {
          await open({ kind: 'webcam' });
        } else {
          // Dịch vụ AI tự chuyển luồng khi đang chạy qua POST /api/settings, chỉ làm mới ảnh stream.
          await refreshStream({ kind: 'webcam' });
        }
      }
      void aiCameraStatus().then(setCamStatus).catch(() => undefined);
      toast('success', 'Đã cập nhật nguồn camera.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setSavingSource(false);
    }
  }

  const venueById = useMemo(() => new Map(activeTables.map(t => [t.id, t])), [activeTables]);
  const mapping = useMemo(
    () => resolveCameraTableMapping(activeTables.map(t => t.id), tableMap),
    [activeTables, tableMap],
  );
  const uncalibratedTables = (snapshot?.tables ?? []).filter(
    t => t.roi_calibrated === false || t.roi_enabled === false,
  );
  function formatUncalibratedItem(t: { id: number; roi_calibrated?: boolean }): string {
    const venueTableId = mapping.get(t.id);
    const venueTable = venueTableId ? venueById.get(venueTableId) : undefined;
    const name = venueTable ? `Bàn cam ${t.id} (${venueTable.name})` : `Bàn cam ${t.id}`;
    return `${name} — ${t.roi_calibrated === false ? 'chưa vẽ ROI' : 'đang tắt theo dõi'}`;
  }
  const label = sourceLabel(cameraSource);
  const fileLabel = cameraSource ? cameraSource.trim().split(/[/\\]/).pop() ?? '' : '';
  const selectedVideo = videos.includes(fileLabel) ? fileLabel : '';
  const playback = snapshot?.playback && snapshot.playback.duration > 0 ? snapshot.playback : null;
  const displayPos = playback ? Math.min(Math.max(dragValue ?? playback.position, 0), playback.duration) : 0;
  const hasHours = playback ? playback.duration >= 3600 : false;

  return (
    <div className="stack">
      {uncalibratedTables.length > 0 && (
        <Card className="camera-hub-banner">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <strong>Chưa hoàn tất vùng bàn AI cho {uncalibratedTables.length} bàn</strong>
              <p className="muted">
                {uncalibratedTables.map(formatUncalibratedItem).join(' · ')}
              </p>
            </div>
            <Button variant="primary" size="sm" onClick={onOpenRoi}>Vẽ vùng bàn (ROI)</Button>
          </div>
        </Card>
      )}

      <div className="camera-hub-grid">
        <Card className="camera-hub-main">
          <div className="camera-ai-head">
            <div className="camera-ai-status">
              <span>{snapshot?.camera_ready && label ? `Đang chạy: ${label}` : 'Luồng hình trực tiếp'}</span>
              {camStatus?.inference_paused && <Badge tone="info">AI tạm nghỉ (các bàn đã mở giờ)</Badge>}
              {mode === 'auto' && <Badge tone="warn">AI đang tự mở bàn</Badge>}
            </div>
            <div className="camera-ai-controls">
              <Button variant="secondary" size="sm" disabled={busy || savingSource} onClick={() => void runAction(() => open({ kind: 'webcam' }))}>
                Webcam / RTSP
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
              <Button variant="secondary" size="sm" disabled={busy || savingSource} onClick={() => fileRef.current?.click()}>
                Tải video
              </Button>
              <SelectField
                label="Video có sẵn"
                value={selectedVideo}
                disabled={busy || savingSource || videos.length === 0}
                onChange={e => {
                  const filename = e.target.value;
                  if (filename) void runAction(() => open({ kind: 'video', filename }));
                }}
              >
                <option value="">{videos.length === 0 ? 'Chưa có video' : 'Chọn video…'}</option>
                {videos.map(filename => <option key={filename} value={filename}>{filename}</option>)}
              </SelectField>
            </div>
          </div>

          {error && <p className="field-error" role="alert">{error}</p>}

          {streamKey > 0 && (
            <div className="camera-ai-view">
              <img className="camera-ai-stream camera-hub-stream" src={streamUrl(streamKey)} alt="Hình trực tiếp từ Camera AI" />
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

          <div className="camera-hub-legend">
            <strong>Chú giải khung hình AI:</strong>
            <ul>
              <li><span className="legend-dot is-ok" /> <strong>Khung xanh lá:</strong> Người chơi đang trong tư thế đánh bi.</li>
              <li><span className="legend-dot is-warn" /> <strong>Khung cam / xám:</strong> Người đứng xem hoặc dọn bàn (không báo mở bàn).</li>
              <li><span className="legend-dot is-info" /> <strong>Viền cyan trên mặt bàn:</strong> Phát hiện chuyển động bóng lăn trên mặt nỉ.</li>
              <li><span className="legend-dot is-red" /> <strong>Chấm đỏ dưới chân:</strong> Vị trí đứng dùng để xác định thuộc bàn nào.</li>
            </ul>
          </div>
        </Card>

        <div className="stack">
          <Card>
            <div className="stack" style={{ gap: 'var(--space-3)' }}>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                <h2>Trạng thái máy AI</h2>
                <Badge tone={snapshot?.camera_ready ? 'ok' : 'neutral'}>
                  {snapshot?.camera_ready ? 'Có hình' : (camStatus?.status ?? snapshot?.camera_status ?? 'Chờ nguồn')}
                </Badge>
              </div>
              <dl className="camera-hub-dl">
                <div>
                  <dt>Nguồn hiện tại</dt>
                  <dd>{label || 'Chưa chọn'}</dd>
                </div>
                <div>
                  <dt>Tốc độ xử lý</dt>
                  <dd className="num">
                    {camStatus
                      ? `Video ${camStatus.fps.toFixed(1)} FPS · AI ${camStatus.inference_fps.toFixed(1)} FPS (mục tiêu ${camStatus.target_fps})`
                      : 'Đang đo…'}
                  </dd>
                </div>
                <div>
                  <dt>Model nhận diện người</dt>
                  <dd>{modelPersonSummary(camStatus, snapshot)}</dd>
                </div>
                <div>
                  <dt>Model nhận diện gậy</dt>
                  <dd>{modelCueSummary(camStatus, snapshot)}</dd>
                </div>
              </dl>
            </div>
          </Card>

          <Card>
            <form className="stack" style={{ gap: 'var(--space-3)' }} onSubmit={saveCameraSource}>
              <h2>Nguồn camera quán (RTSP / Webcam)</h2>
              <Field
                label="Địa chỉ RTSP hoặc số thứ tự Webcam"
                value={rtspInput}
                onChange={e => { setRtspInput(e.target.value); setRtspDirty(true); }}
                placeholder="VD: rtsp://user:pass@192.168.1.10:554/stream hoặc 0"
                hint="Lưu trên máy quán; không gửi mật khẩu camera lên máy chủ cloud."
              />
              <div className="row">
                <Button type="submit" variant="secondary" size="sm" loading={savingSource} disabled={busy}>
                  Áp dụng nguồn camera
                </Button>
              </div>
            </form>
          </Card>

          <Card>
            <div className="stack" style={{ gap: 'var(--space-3)' }}>
              <h2>Chế độ mở bàn từ AI</h2>
              <fieldset className="method">
                <legend className="sr-only">Chế độ mở bàn từ AI</legend>
                <div className="segmented">
                  <label data-selected={mode === 'confirm' || undefined}>
                    <input
                      type="radio"
                      name="camera-hub-mode"
                      className="sr-only"
                      checked={mode === 'confirm'}
                      onChange={() => setMode('confirm')}
                    />
                    <span>Cần xác nhận (Khuyên dùng)</span>
                  </label>
                  <label data-selected={mode === 'auto' || undefined}>
                    <input
                      type="radio"
                      name="camera-hub-mode"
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
              <p className="muted">
                {mode === 'auto'
                  ? 'AI đang tự mở bàn khi phát hiện chơi. Luôn theo dõi thực tế, AI không tự đóng hay thu tiền.'
                  : 'AI chỉ nhắc bàn nghi quên mở để nhân viên tại quầy xác nhận.'}
              </p>
            </div>
          </Card>
        </div>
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
    </div>
  );
}
