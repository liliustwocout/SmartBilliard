import { useCallback, useEffect, useRef, useState } from 'react';
import { aiGetSettings, aiSaveSettings } from '../cameraAi';
import type { AiDecisionPatch, AiDecisionSettings, AiSettings } from '../cameraAi';
import { Button, Field, Skeleton } from './components';

type FieldKey =
  | 'presence_seconds'
  | 'confidence_enter'
  | 'unbilled_alert_seconds'
  | 'playing_hold_grace_seconds';

type FormValues = Record<FieldKey, string>;
type FormErrors = Partial<Record<FieldKey, string>>;

const EMPTY_FORM: FormValues = {
  presence_seconds: '',
  confidence_enter: '',
  unbilled_alert_seconds: '',
  playing_hold_grace_seconds: '',
};

function toFormValues(decision: AiDecisionSettings): FormValues {
  return {
    presence_seconds: String(decision.presence_seconds),
    confidence_enter: String(Math.round(decision.confidence_enter * 100)),
    unbilled_alert_seconds: String(decision.unbilled_alert_seconds),
    playing_hold_grace_seconds: String(decision.playing_hold_grace_seconds),
  };
}

function parseNumberField(raw: string, min: number, max: number, integer = false): { value?: number; error?: string } {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { error: `Nhập số từ ${min} đến ${max}.` };
  }
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { error: 'Vui lòng nhập một số hợp lệ.' };
  }
  if (integer && !Number.isInteger(num)) {
    return { error: `Nhập số nguyên từ ${min} đến ${max}.` };
  }
  if (num < min || num > max) {
    return { error: `Giá trị phải từ ${min} đến ${max}.` };
  }
  return { value: num };
}

export function CameraAiSettings() {
  const [settings, setSettings] = useState<AiSettings | null>(null);
  const [form, setForm] = useState<FormValues>(EMPTY_FORM);
  const [fieldErrors, setFieldErrors] = useState<FormErrors>({});
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [saveError, setSaveError] = useState('');
  const [savedMsg, setSavedMsg] = useState('');

  const mountedRef = useRef(true);
  const reqIdRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      reqIdRef.current += 1;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    const reqId = ++reqIdRef.current;
    setLoading(true);
    setLoadError('');
    setSaveError('');
    setSavedMsg('');
    try {
      const data = await aiGetSettings();
      if (!mountedRef.current || reqIdRef.current !== reqId) return;
      setSettings(data);
      setForm(toFormValues(data.decision));
      setFieldErrors({});
    } catch (failure) {
      if (!mountedRef.current || reqIdRef.current !== reqId) return;
      setLoadError((failure as Error).message || 'Không tải được ngưỡng AI.');
    } finally {
      if (mountedRef.current && reqIdRef.current === reqId) {
        setLoading(false);
      }
    }
  }, []);

  function updateField(key: FieldKey, value: string) {
    setForm(prev => ({ ...prev, [key]: value }));
    setFieldErrors(prev => (prev[key] ? { ...prev, [key]: undefined } : prev));
    setSaveError('');
    setSavedMsg('');
  }

  async function savePatch(patch: AiDecisionPatch) {
    setSaving(true);
    setSaveError('');
    setSavedMsg('');
    try {
      const updated = await aiSaveSettings(patch);
      if (!mountedRef.current) return;
      setSettings(updated);
      setForm(toFormValues(updated.decision));
      setFieldErrors({});
      setSavedMsg('Đã lưu, có hiệu lực ngay.');
    } catch (failure) {
      if (!mountedRef.current) return;
      setSaveError((failure as Error).message || 'Không lưu được ngưỡng AI.');
    } finally {
      if (mountedRef.current) {
        setSaving(false);
      }
    }
  }

  async function handleSave() {
    if (!settings || loading || saving) return;
    setSaveError('');
    setSavedMsg('');

    const presence = parseNumberField(form.presence_seconds, 1, 600);
    const confidence = parseNumberField(form.confidence_enter, 30, 95, true);
    const unbilled = parseNumberField(form.unbilled_alert_seconds, 1, 7200);
    const grace = parseNumberField(form.playing_hold_grace_seconds, 0, 300);

    const nextErrors: FormErrors = {};
    if (presence.error) nextErrors.presence_seconds = presence.error;
    if (confidence.error) nextErrors.confidence_enter = confidence.error;
    if (unbilled.error) nextErrors.unbilled_alert_seconds = unbilled.error;
    if (grace.error) nextErrors.playing_hold_grace_seconds = grace.error;

    if (Object.keys(nextErrors).length > 0) {
      setFieldErrors(nextErrors);
      return;
    }

    setFieldErrors({});
    const saved = settings.decision;
    const patch: AiDecisionPatch = {};

    if (presence.value !== undefined && presence.value !== saved.presence_seconds) {
      patch.presence_seconds = presence.value;
    }
    if (confidence.value !== undefined && confidence.value !== Math.round(saved.confidence_enter * 100)) {
      const nextEnter = confidence.value / 100;
      patch.confidence_enter = nextEnter;
      if (nextEnter < saved.confidence_exit) {
        patch.confidence_exit = nextEnter;
      }
    }
    if (unbilled.value !== undefined && unbilled.value !== saved.unbilled_alert_seconds) {
      patch.unbilled_alert_seconds = unbilled.value;
    }
    if (grace.value !== undefined && grace.value !== saved.playing_hold_grace_seconds) {
      patch.playing_hold_grace_seconds = grace.value;
    }

    if (Object.keys(patch).length === 0) return;
    await savePatch(patch);
  }

  async function handleReset() {
    if (!settings || loading || saving) return;
    setFieldErrors({});
    const defaults = settings.decision_defaults;
    await savePatch({
      presence_seconds: defaults.presence_seconds,
      confidence_enter: defaults.confidence_enter,
      confidence_exit: defaults.confidence_exit,
      unbilled_alert_seconds: defaults.unbilled_alert_seconds,
      playing_hold_grace_seconds: defaults.playing_hold_grace_seconds,
    });
  }

  return (
    <details
      className="disclosure"
      onToggle={e => {
        if (e.currentTarget.open) void loadSettings();
      }}
    >
      <summary>Chỉnh độ nhạy AI</summary>
      <div className="disclosure-body">
        {loading && !settings && <Skeleton height={72} />}
        {loadError && !settings && (
          <div className="stack">
            <p className="field-error" role="alert">{loadError}</p>
            <div>
              <Button variant="secondary" onClick={() => void loadSettings()}>Thử lại</Button>
            </div>
          </div>
        )}
        {settings && (
          <>
            <div className="camera-ai-settings-grid">
              <Field
                label="Thấy chơi bao lâu thì báo (giây)"
                hint="Nhỏ thì báo nhanh nhưng dễ báo nhầm người đứng gần bàn."
                inputMode="decimal"
                value={form.presence_seconds}
                error={fieldErrors.presence_seconds}
                disabled={saving}
                onChange={e => updateField('presence_seconds', e.target.value)}
              />
              <Field
                label="Độ chắc chắn tối thiểu (%)"
                hint="Cao thì ít báo nhầm nhưng dễ bỏ sót."
                inputMode="numeric"
                value={form.confidence_enter}
                error={fieldErrors.confidence_enter}
                disabled={saving}
                onChange={e => updateField('confidence_enter', e.target.value)}
              />
              <Field
                label="Nhắc quên mở bàn sau (giây)"
                inputMode="decimal"
                value={form.unbilled_alert_seconds}
                error={fieldErrors.unbilled_alert_seconds}
                disabled={saving}
                onChange={e => updateField('unbilled_alert_seconds', e.target.value)}
              />
              <Field
                label="Khách tạm nghỉ bao lâu vẫn tính đang chơi (giây)"
                inputMode="decimal"
                value={form.playing_hold_grace_seconds}
                error={fieldErrors.playing_hold_grace_seconds}
                disabled={saving}
                onChange={e => updateField('playing_hold_grace_seconds', e.target.value)}
              />
            </div>
            <div className="camera-ai-settings-actions">
              <Button variant="primary" loading={saving} disabled={loading} onClick={() => void handleSave()}>
                Lưu
              </Button>
              <Button variant="secondary" disabled={loading || saving} onClick={() => void handleReset()}>
                Về mặc định
              </Button>
            </div>
            {savedMsg && <p className="camera-ai-settings-ok" role="status">{savedMsg}</p>}
            {saveError && <p className="field-error" role="alert">{saveError}</p>}
            {loadError && <p className="field-error" role="alert">{loadError}</p>}
          </>
        )}
      </div>
    </details>
  );
}
