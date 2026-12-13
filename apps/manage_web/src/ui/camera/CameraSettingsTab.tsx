import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  aiAlertLogs,
  aiAlertStatus,
  aiCaptureHighlight,
  aiDeleteHighlight,
  aiGetSettings,
  aiHighlightStatus,
  aiHighlights,
  aiResetSettings,
  aiSaveRuntimeSettings,
  aiTestAlert,
  aiToggleAlert,
  aiToggleHighlight,
  highlightVideoUrl,
  resolveCameraTableMapping,
} from '../../cameraAi';
import type {
  AiAlertLogItem,
  AiAlertStatus,
  AiDecisionPatch,
  AiDecisionSettings,
  AiHighlightClip,
  AiHighlightStatus,
  AiPolicy,
  AiSettings,
} from '../../cameraAi';
import { useCameraAiContext } from '../../cameraAiContext';
import { dateTime } from '../../format';
import {
  Badge,
  Button,
  Card,
  ConfirmDialog,
  DataTable,
  EmptyState,
  Field,
  SelectField,
  Skeleton,
  Switch,
  useToast,
} from '../components';

const POLICIES: Array<{ value: AiPolicy; label: string }> = [
  { value: 'SMART_STANCE', label: 'Tư thế thông minh + mặt nỉ (SMART_STANCE)' },
  { value: 'PERSON_ONLY', label: 'Chỉ phát hiện người (PERSON_ONLY)' },
  { value: 'PERSON_AND_CUE', label: 'Người + gậy (cần model gậy)' },
  { value: 'POSE_AND_CUE', label: 'Tư thế + gậy (cần model gậy)' },
];

const EVENT_LABELS: Record<string, string> = {
  UNBILLED_PLAY_ALERT: 'Chơi chưa mở giờ',
  CAMERA_OFFLINE: 'Mất tín hiệu camera',
  CAMERA_RECOVERED: 'Camera kết nối lại',
  TEST_ALERT: 'Tin kiểm tra',
};

type BasicFieldKey =
  | 'presence_seconds'
  | 'confidence_enter'
  | 'unbilled_alert_seconds'
  | 'playing_hold_grace_seconds';

type FormFields = {
  presence_seconds: string;
  confidence_enter: string;
  unbilled_alert_seconds: string;
  playing_hold_grace_seconds: string;
  policy: AiPolicy;
  confidence_exit: string;
  max_observation_gap_seconds: string;
  absence_grace_seconds: string;
  cooldown_seconds: string;
  posture_pause_grace_seconds: string;
  cue_confidence: string;
};

function toForm(d: AiDecisionSettings): FormFields {
  return {
    presence_seconds: String(d.presence_seconds),
    confidence_enter: String(Math.round(d.confidence_enter * 100)),
    unbilled_alert_seconds: String(d.unbilled_alert_seconds),
    playing_hold_grace_seconds: String(d.playing_hold_grace_seconds),
    policy: d.policy ?? 'SMART_STANCE',
    confidence_exit: String(Math.round(d.confidence_exit * 100)),
    max_observation_gap_seconds: String(d.max_observation_gap_seconds ?? 2),
    absence_grace_seconds: String(d.absence_grace_seconds ?? 2),
    cooldown_seconds: String(d.cooldown_seconds ?? 15),
    posture_pause_grace_seconds: String(d.posture_pause_grace_seconds ?? 6),
    cue_confidence: String(Math.round((d.cue_confidence ?? 0.45) * 100)),
  };
}

function parseNumber(raw: string, min: number, max: number, integer = false): { value?: number; error?: string } {
  const cleaned = raw.trim();
  if (!cleaned) return { error: `Nhập số từ ${min} đến ${max}.` };
  const num = Number(cleaned);
  if (!Number.isFinite(num)) return { error: 'Vui lòng nhập số hợp lệ.' };
  if (integer && !Number.isInteger(num)) return { error: `Nhập số nguyên từ ${min} đến ${max}.` };
  if (num < min || num > max) return { error: `Giá trị phải từ ${min} đến ${max}.` };
  return { value: num };
}

function formatBytes(bytes: number | null): string {
  if (!bytes) return '—';
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function CameraSettingsTab() {
  const ctx = useCameraAiContext();
  const toast = useToast();
  const mountedRef = useRef(true);

  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [form, setForm] = useState<FormFields | null>(null);
  const [basicFieldErrors, setBasicFieldErrors] = useState<Partial<Record<BasicFieldKey, string>>>({});
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [confirmReset, setConfirmReset] = useState(false);

  const [alertStatus, setAlertStatus] = useState<AiAlertStatus | null>(null);
  const [alertLogs, setAlertLogs] = useState<AiAlertLogItem[]>([]);
  const [alertBusy, setAlertBusy] = useState(false);

  const [hlStatus, setHlStatus] = useState<AiHighlightStatus | null>(null);
  const [hlClips, setHlClips] = useState<AiHighlightClip[]>([]);
  const [hlBusy, setHlBusy] = useState(false);
  const [captureTableId, setCaptureTableId] = useState<number>(1);
  const [confirmDeleteClip, setConfirmDeleteClip] = useState<AiHighlightClip | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const loadSettings = useCallback(async () => {
    setSettingsError('');
    try {
      const data = await aiGetSettings();
      if (!mountedRef.current) return;
      setSettings(data);
      setForm(toForm(data.decision));
      setBasicFieldErrors({});
    } catch (failure) {
      if (!mountedRef.current) return;
      setSettingsError((failure as Error).message);
    }
  }, []);

  const loadAlerts = useCallback(async () => {
    try {
      const [st, logs] = await Promise.all([aiAlertStatus(), aiAlertLogs(10)]);
      if (!mountedRef.current) return;
      setAlertStatus(st);
      setAlertLogs(logs);
    } catch {
      // Bỏ qua lỗi thoáng qua khi tải trạng thái cảnh báo.
    }
  }, []);

  const loadHighlights = useCallback(async () => {
    try {
      const [st, clips] = await Promise.all([aiHighlightStatus(), aiHighlights(10)]);
      if (!mountedRef.current) return;
      setHlStatus(st);
      setHlClips(clips);
    } catch {
      // Bỏ qua lỗi thoáng qua khi tải trạng thái Highlight cục bộ.
    }
  }, []);

  useEffect(() => {
    void loadSettings();
    void loadAlerts();
    void loadHighlights();
  }, [loadSettings, loadAlerts, loadHighlights]);

  useEffect(() => {
    const hasProcessing = hlClips.some(c => c.status === 'PROCESSING');
    if (!hasProcessing && !hlStatus?.enabled) return;
    const timer = window.setInterval(() => {
      void loadHighlights();
    }, hasProcessing ? 1500 : 4000);
    return () => window.clearInterval(timer);
  }, [hlClips, hlStatus?.enabled, loadHighlights]);

  const cameraTables = ctx?.snapshot?.tables ?? [];
  const activeVenueTables = ctx?.activeTables ?? [];
  const venueById = useMemo(() => new Map(activeVenueTables.map(t => [t.id, t])), [activeVenueTables]);
  const mapping = useMemo(
    () => resolveCameraTableMapping(activeVenueTables.map(t => t.id), ctx?.tableMap),
    [activeVenueTables, ctx?.tableMap],
  );

  function cameraTableLabel(camId: number): string {
    const venueTableId = mapping.get(camId);
    const venueTable = venueTableId ? venueById.get(venueTableId) : undefined;
    return venueTable ? `Bàn cam ${camId} (${venueTable.name})` : `Bàn cam ${camId}`;
  }

  function updateBasicField(key: BasicFieldKey, value: string) {
    setForm(prev => (prev ? { ...prev, [key]: value } : prev));
    setBasicFieldErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev));
  }

  async function saveBasicSensitivity() {
    if (!settings || !form || savingSettings) return;
    const p = parseNumber(form.presence_seconds, 1, 600);
    const ce = parseNumber(form.confidence_enter, 30, 95, true);
    const ub = parseNumber(form.unbilled_alert_seconds, 1, 7200);
    const gr = parseNumber(form.playing_hold_grace_seconds, 0, 300);

    const nextErrors: Partial<Record<BasicFieldKey, string>> = {};
    if (p.error) nextErrors.presence_seconds = p.error;
    if (ce.error) nextErrors.confidence_enter = ce.error;
    if (ub.error) nextErrors.unbilled_alert_seconds = ub.error;
    if (gr.error) nextErrors.playing_hold_grace_seconds = gr.error;
    if (Object.keys(nextErrors).length > 0) {
      setBasicFieldErrors(nextErrors);
      return;
    }

    setBasicFieldErrors({});
    const saved = settings.decision;
    const patch: AiDecisionPatch = {};
    if (p.value !== undefined && p.value !== saved.presence_seconds) {
      patch.presence_seconds = p.value;
    }
    if (ce.value !== undefined && ce.value !== Math.round(saved.confidence_enter * 100)) {
      const nextEnter = ce.value / 100;
      patch.confidence_enter = nextEnter;
      if (nextEnter < saved.confidence_exit) {
        patch.confidence_exit = nextEnter;
      }
    }
    if (ub.value !== undefined && ub.value !== saved.unbilled_alert_seconds) {
      patch.unbilled_alert_seconds = ub.value;
    }
    if (gr.value !== undefined && gr.value !== saved.playing_hold_grace_seconds) {
      patch.playing_hold_grace_seconds = gr.value;
    }
    if (Object.keys(patch).length === 0) return;

    setSavingSettings(true);
    try {
      const updated = await aiSaveRuntimeSettings({ decision: patch });
      if (!mountedRef.current) return;
      setSettings(updated);
      setForm(toForm(updated.decision));
      setBasicFieldErrors({});
      toast('success', 'Đã lưu độ nhạy AI, có hiệu lực ngay.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setSavingSettings(false);
    }
  }

  async function resetBasicSensitivity() {
    if (!settings || savingSettings) return;
    setBasicFieldErrors({});
    const d = settings.decision_defaults;
    setSavingSettings(true);
    try {
      const updated = await aiSaveRuntimeSettings({
        decision: {
          presence_seconds: d.presence_seconds,
          confidence_enter: d.confidence_enter,
          confidence_exit: d.confidence_exit,
          unbilled_alert_seconds: d.unbilled_alert_seconds,
          playing_hold_grace_seconds: d.playing_hold_grace_seconds,
        },
      });
      if (!mountedRef.current) return;
      setSettings(updated);
      setForm(toForm(updated.decision));
      setBasicFieldErrors({});
      toast('success', 'Đã đặt lại độ nhạy AI về mặc định.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setSavingSettings(false);
    }
  }

  async function saveAdvancedSettings() {
    if (!settings || !form) return;
    const exitPct = parseNumber(form.confidence_exit, 10, 95, true);
    const gap = parseNumber(form.max_observation_gap_seconds, 0.5, 60);
    const abs = parseNumber(form.absence_grace_seconds, 0, 120);
    const cd = parseNumber(form.cooldown_seconds, 0, 600);
    const pose = parseNumber(form.posture_pause_grace_seconds, 0, 120);
    const cue = parseNumber(form.cue_confidence, 10, 95, true);
    const firstErr = exitPct.error || gap.error || abs.error || cd.error || pose.error || cue.error;
    if (firstErr) {
      toast('error', firstErr);
      return;
    }
    const patch: AiDecisionPatch = {
      policy: form.policy,
      confidence_exit: (exitPct.value ?? 40) / 100,
      max_observation_gap_seconds: gap.value,
      absence_grace_seconds: abs.value,
      cooldown_seconds: cd.value,
      posture_pause_grace_seconds: pose.value,
      cue_confidence: (cue.value ?? 45) / 100,
    };
    setSavingSettings(true);
    try {
      const updated = await aiSaveRuntimeSettings({ decision: patch });
      if (!mountedRef.current) return;
      setSettings(updated);
      setForm(toForm(updated.decision));
      toast('success', 'Đã lưu cài đặt kỹ thuật AI.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setSavingSettings(false);
    }
  }

  async function handleResetSettings() {
    setSavingSettings(true);
    try {
      const updated = await aiResetSettings();
      if (!mountedRef.current) return;
      setSettings(updated);
      setForm(toForm(updated.decision));
      setConfirmReset(false);
      toast('success', 'Đã khôi phục cấu hình AI mặc định.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setSavingSettings(false);
    }
  }

  async function toggleEdgeAlert(patch: { enabled?: boolean; include_snapshot?: boolean }) {
    setAlertBusy(true);
    try {
      const next = await aiToggleAlert(patch);
      if (!mountedRef.current) return;
      setAlertStatus(next);
      toast('success', patch.enabled !== undefined
        ? (next.enabled ? 'Đã bật cảnh báo từ máy AI.' : 'Đã tắt cảnh báo từ máy AI.')
        : (next.include_snapshot ? 'Đã bật đính kèm ảnh bàn (làm mờ mặt).' : 'Đã tắt đính kèm ảnh.'));
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setAlertBusy(false);
    }
  }

  async function sendTestEdgeAlert() {
    setAlertBusy(true);
    try {
      const res = await aiTestAlert();
      if (res.ok) toast('success', 'Đã gửi tin thử từ máy AI thành công.');
      else {
        const detail = res.results.find(r => r.error_message)?.error_message;
        toast('error', detail ? `Gửi thử thất bại: ${detail}` : 'Gửi thử thất bại.');
      }
      await loadAlerts();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setAlertBusy(false);
    }
  }

  async function toggleLocalHighlight(nextEnabled: boolean) {
    setHlBusy(true);
    try {
      const next = await aiToggleHighlight(nextEnabled);
      if (!mountedRef.current) return;
      setHlStatus(next);
      toast('success', next.enabled ? 'Đã bật bộ đệm Highlight 45 giây tại máy.' : 'Đã tắt bộ đệm Highlight tại máy.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setHlBusy(false);
    }
  }

  async function captureTestClip() {
    setHlBusy(true);
    try {
      const created = await aiCaptureHighlight(captureTableId);
      toast('info', `Đang xuất clip kiểm tra cho ${cameraTableLabel(captureTableId)} (${created.pre_seconds}s)…`);
      await loadHighlights();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setHlBusy(false);
    }
  }

  async function confirmDeleteLocalClip(clip: AiHighlightClip) {
    setHlBusy(true);
    try {
      await aiDeleteHighlight(clip.id);
      setConfirmDeleteClip(null);
      await loadHighlights();
      toast('info', 'Đã xoá clip kiểm tra khỏi máy.');
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      if (mountedRef.current) setHlBusy(false);
    }
  }

  return (
    <div className="stack">
      <Card>
        <div className="stack">
          <div>
            <h2>Độ nhạy nhận diện AI</h2>
            <p className="muted">Điều chỉnh thời gian xác nhận người chơi và ngưỡng báo quên mở bàn.</p>
          </div>
          {!form && !settingsError && <Skeleton height={120} />}
          {settingsError && !form && (
            <div className="stack">
              <p className="field-error" role="alert">{settingsError}</p>
              <div><Button variant="secondary" size="sm" onClick={() => void loadSettings()}>Thử lại</Button></div>
            </div>
          )}
          {form && (
            <>
              <div className="camera-ai-settings-grid">
                <Field
                  label="Thấy chơi bao lâu thì báo (giây)"
                  hint="Nhỏ thì báo nhanh nhưng dễ báo nhầm người đi ngang."
                  inputMode="decimal"
                  value={form.presence_seconds}
                  error={basicFieldErrors.presence_seconds}
                  disabled={savingSettings}
                  onChange={e => updateBasicField('presence_seconds', e.target.value)}
                />
                <Field
                  label="Độ chắc chắn tối thiểu (%)"
                  hint="Cao thì ít báo nhầm nhưng dễ bỏ sót."
                  inputMode="numeric"
                  value={form.confidence_enter}
                  error={basicFieldErrors.confidence_enter}
                  disabled={savingSettings}
                  onChange={e => updateBasicField('confidence_enter', e.target.value)}
                />
                <Field
                  label="Báo quên mở bàn sau (giây)"
                  hint="Chơi quá mức này mà chưa mở bàn sẽ phát cảnh báo."
                  inputMode="decimal"
                  value={form.unbilled_alert_seconds}
                  error={basicFieldErrors.unbilled_alert_seconds}
                  disabled={savingSettings}
                  onChange={e => updateBasicField('unbilled_alert_seconds', e.target.value)}
                />
                <Field
                  label="Nghỉ giữa cơ vẫn tính đang chơi (giây)"
                  hint="Khách tạm nghỉ ngắn vẫn giữ trạng thái đang chơi."
                  inputMode="decimal"
                  value={form.playing_hold_grace_seconds}
                  error={basicFieldErrors.playing_hold_grace_seconds}
                  disabled={savingSettings}
                  onChange={e => updateBasicField('playing_hold_grace_seconds', e.target.value)}
                />
              </div>
              <div className="row">
                <Button variant="primary" size="sm" loading={savingSettings} onClick={() => void saveBasicSensitivity()}>
                  Lưu độ nhạy
                </Button>
                <Button variant="secondary" size="sm" disabled={savingSettings} onClick={() => void resetBasicSensitivity()}>
                  Về mặc định
                </Button>
              </div>
            </>
          )}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2>Cảnh báo từ máy AI (Edge)</h2>
              <p className="muted">
                Cấu hình kênh Telegram chung của quán ở <a href="#/alerts">Cảnh báo Telegram</a>. Mục này kiểm tra cảnh báo gửi trực tiếp từ máy tính AI.
              </p>
            </div>
            <Badge tone={alertStatus?.enabled ? 'ok' : 'neutral'}>
              {alertStatus?.enabled ? 'Đang bật' : 'Đang tắt'}
            </Badge>
          </div>

          {!alertStatus ? (
            <Skeleton height={80} />
          ) : (() => {
            const canSendTest = Boolean(alertStatus.telegram_configured || alertStatus.cloud_relay_configured);
            return (
              <>
                <div className="row" style={{ gap: 'var(--space-4)', flexWrap: 'wrap' }}>
                  <span className="muted">
                    Telegram (.env): <strong>{alertStatus.telegram_configured ? `Sẵn sàng (${alertStatus.telegram_chat_id_hint ?? 'OK'})` : 'Chưa cấu hình'}</strong>
                  </span>
                  <span className="muted">
                    Chuyển tiếp Cloud: <strong>{alertStatus.cloud_relay_configured ? `Sẵn sàng (${alertStatus.cloud_url_hint ?? 'OK'})` : 'Chưa gắn'}</strong>
                  </span>
                </div>
                {!canSendTest && (
                  <p className="muted">
                    Chưa cấu hình kênh gửi từ máy AI (thêm <code>ALERT_TELEGRAM_BOT_TOKEN</code> và <code>ALERT_TELEGRAM_CHAT_ID</code> vào <code>.env</code> hoặc gắn Cloud relay rồi khởi động lại máy AI).
                  </p>
                )}
                <div className="stack" style={{ gap: 'var(--space-2)' }}>
                  <Switch
                    label="Bật gửi cảnh báo từ máy AI (quên mở bàn / mất tín hiệu camera)"
                    checked={alertStatus.enabled}
                    onChange={checked => void toggleEdgeAlert({ enabled: checked })}
                  />
                  <Switch
                    label="Đính kèm ảnh cắt bàn (tự động làm mờ khuôn mặt)"
                    checked={Boolean(alertStatus.include_snapshot)}
                    onChange={checked => void toggleEdgeAlert({ include_snapshot: checked })}
                  />
                </div>
                <div className="row">
                  {canSendTest && (
                    <Button variant="secondary" size="sm" loading={alertBusy} onClick={() => void sendTestEdgeAlert()}>
                      Gửi tin thử
                    </Button>
                  )}
                  <Button variant="ghost" size="sm" disabled={alertBusy} onClick={() => void loadAlerts()}>
                    Làm mới nhật ký
                  </Button>
                </div>
                <DataTable
                  rows={alertLogs}
                  rowKey={row => row.id}
                  empty={<EmptyState title="Chưa có cảnh báo nào từ máy AI" description="Các cảnh báo thử hoặc cảnh báo bàn quên mở sẽ hiện tại đây." />}
                  columns={[
                    { key: 'time', header: 'Thời gian', render: r => dateTime(r.created_at) },
                    { key: 'event', header: 'Loại', render: r => EVENT_LABELS[r.event_type] ?? r.event_type },
                    {
                      key: 'status',
                      header: 'Trạng thái',
                      render: r => (
                        <Badge tone={r.status === 'SENT' ? 'ok' : r.status === 'FAILED' ? 'danger' : 'neutral'}>
                          {r.status}
                        </Badge>
                      ),
                    },
                    { key: 'detail', header: 'Nội dung', render: r => r.error_message || r.title },
                  ]}
                />
              </>
            );
          })()}
        </div>
      </Card>

      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
            <div>
              <h2>Kiểm tra Highlight tại máy</h2>
              <p className="muted">
                Kho clip người chơi &amp; Edge Key quản lý tại <a href="#/highlights">Highlight &amp; Edge</a>. Mục này kiểm tra bộ đệm và cắt thử clip trên máy AI.
              </p>
            </div>
            <Badge tone={hlStatus?.encoder_ready ? 'ok' : 'warn'}>
              {hlStatus ? (hlStatus.encoder_ready ? `ffmpeg sẵn sàng (${hlStatus.encoder_source})` : 'Thiếu ffmpeg') : 'Đang kiểm tra'}
            </Badge>
          </div>

          {!hlStatus ? (
            <Skeleton height={80} />
          ) : (
            <>
              <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap' }}>
                <Switch
                  label={`Bật bộ đệm vòng (${hlStatus.buffer_seconds}s · hiện giữ ${hlStatus.buffer.span_seconds}s / ${hlStatus.buffer.frame_count} khung)`}
                  checked={hlStatus.enabled}
                  onChange={checked => void toggleLocalHighlight(checked)}
                />
                <div className="row" style={{ alignItems: 'flex-end' }}>
                  <SelectField
                    label="Bàn cắt thử"
                    value={String(captureTableId)}
                    onChange={e => setCaptureTableId(Number(e.target.value))}
                  >
                    {(cameraTables.length > 0 ? cameraTables.map(t => t.id) : [1, 2, 3, 4]).map(id => (
                      <option key={id} value={id}>{cameraTableLabel(id)}</option>
                    ))}
                  </SelectField>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={hlBusy}
                    disabled={!hlStatus.enabled || !hlStatus.encoder_ready}
                    onClick={() => void captureTestClip()}
                  >
                    Cắt thử clip
                  </Button>
                </div>
              </div>

              {hlClips.length > 0 && (
                <div className="camera-hub-clips">
                  {hlClips.map(clip => (
                    <div key={clip.id} className="camera-hub-clip">
                      <div className="row" style={{ justifyContent: 'space-between', alignItems: 'center' }}>
                        <strong>{cameraTableLabel(clip.table_id)}</strong>
                        <Badge tone={clip.status === 'READY' ? 'ok' : clip.status === 'FAILED' ? 'danger' : 'info'}>
                          {clip.status}
                        </Badge>
                      </div>
                      <p className="muted">
                        {dateTime(clip.created_at)} · {formatBytes(clip.size_bytes)}
                        {clip.error_message ? ` · ${clip.error_message}` : ''}
                      </p>
                      {clip.status === 'READY' && (
                        <video controls preload="metadata" className="camera-hub-video" src={highlightVideoUrl(clip.id)} />
                      )}
                      <div>
                        <Button size="sm" variant="ghost" disabled={hlBusy} onClick={() => setConfirmDeleteClip(clip)}>
                          Xoá clip
                        </Button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      {form && (
        <Card>
          <details className="disclosure">
            <summary>Cài đặt kỹ thuật nâng cao (dành cho kỹ thuật viên)</summary>
            <div className="disclosure-body stack">
              <SelectField
                label="Chính sách suy luận (Policy)"
                value={form.policy}
                disabled={savingSettings}
                onChange={e => setForm({ ...form, policy: e.target.value as AiPolicy })}
              >
                {POLICIES.map(p => <option key={p.value} value={p.value}>{p.label}</option>)}
              </SelectField>
              <div className="camera-ai-settings-grid">
                <Field
                  label="Confidence giữ trạng thái (%)"
                  inputMode="numeric"
                  value={form.confidence_exit}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, confidence_exit: e.target.value })}
                />
                <Field
                  label="Khoảng cách tín hiệu tối đa (giây)"
                  inputMode="decimal"
                  value={form.max_observation_gap_seconds}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, max_observation_gap_seconds: e.target.value })}
                />
                <Field
                  label="Khoảng vắng làm mượt (giây)"
                  inputMode="decimal"
                  value={form.absence_grace_seconds}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, absence_grace_seconds: e.target.value })}
                />
                <Field
                  label="Cooldown sau thanh toán (giây)"
                  inputMode="decimal"
                  value={form.cooldown_seconds}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, cooldown_seconds: e.target.value })}
                />
                <Field
                  label="Ân hạn đứng nghỉ giữa cơ (giây)"
                  inputMode="decimal"
                  value={form.posture_pause_grace_seconds}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, posture_pause_grace_seconds: e.target.value })}
                />
                <Field
                  label="Confidence model gậy (%)"
                  inputMode="numeric"
                  value={form.cue_confidence}
                  disabled={savingSettings}
                  onChange={e => setForm({ ...form, cue_confidence: e.target.value })}
                />
              </div>
              <div className="row">
                <Button variant="primary" size="sm" loading={savingSettings} onClick={() => void saveAdvancedSettings()}>
                  Lưu cài đặt nâng cao
                </Button>
                <Button variant="danger" size="sm" disabled={savingSettings} onClick={() => setConfirmReset(true)}>
                  Khôi phục mặc định
                </Button>
              </div>
            </div>
          </details>
        </Card>
      )}

      {confirmReset && (
        <ConfirmDialog
          open
          title="Khôi phục cài đặt AI mặc định?"
          description="Toàn bộ ngưỡng độ nhạy, policy và nguồn camera tuỳ chỉnh trên máy AI sẽ quay về giá trị mặc định trong file cấu hình."
          confirmLabel="Khôi phục mặc định"
          cancelLabel="Huỷ"
          danger
          onConfirm={() => void handleResetSettings()}
          onCancel={() => setConfirmReset(false)}
        />
      )}

      {confirmDeleteClip && (
        <ConfirmDialog
          open
          title="Xoá clip kiểm tra này?"
          description="File video Highlight cục bộ trên máy AI sẽ bị xoá."
          confirmLabel="Xác nhận xoá"
          cancelLabel="Huỷ"
          danger
          onConfirm={() => void confirmDeleteLocalClip(confirmDeleteClip)}
          onCancel={() => setConfirmDeleteClip(null)}
        />
      )}
    </div>
  );
}
