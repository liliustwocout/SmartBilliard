export const AI_BASE = 'http://127.0.0.1:8000';

export type AiPolicy = 'PERSON_ONLY' | 'PERSON_AND_CUE' | 'POSE_AND_CUE' | 'SMART_STANCE';

export interface AiTable {
  id: number;
  ai_activity: string;
  playing_since: string | null;
  roi_enabled: boolean;
  roi_calibrated?: boolean;
  ai_paused?: boolean;
  unbilled_alert: boolean;
}

export type AiTableState = 'playing' | 'unbilled';
export type CameraTableMap = Record<number, number>;

export interface AiDecisionSettings {
  presence_seconds: number;
  confidence_enter: number;
  confidence_exit: number;
  unbilled_alert_seconds: number;
  playing_hold_grace_seconds: number;
  policy?: AiPolicy;
  max_observation_gap_seconds?: number;
  absence_grace_seconds?: number;
  cooldown_seconds?: number;
  cue_confidence?: number;
  posture_pause_grace_seconds?: number;
}

export interface AiSettings {
  decision: AiDecisionSettings;
  decision_defaults: AiDecisionSettings;
  auto_open?: boolean;
  camera_source?: string;
  camera_source_default?: string;
  overridden?: string[];
  persisted?: boolean;
}

export type AiDecisionPatch = Partial<AiDecisionSettings>;

export interface AiPlayback {
  position: number;
  duration: number;
}

export interface AiModelStatus {
  person: { name: string; loaded: boolean; backend: string };
  cue: { name: string; loaded: boolean; backend: string; validated: boolean };
}

export interface AiSnapshot {
  mode?: string;
  camera_ready: boolean;
  camera_status: string;
  camera_source: string;
  playback?: AiPlayback | null;
  decision_config?: { presence_seconds: number };
  model_status?: AiModelStatus;
  tables: AiTable[];
}

export interface AiCameraStatus {
  enabled: boolean;
  running: boolean;
  status: string;
  source_type: string;
  camera_id: string;
  camera_source: string;
  fps: number;
  inference_fps: number;
  source_fps: number;
  target_fps: number;
  models: AiModelStatus;
  paused_tables: number[];
  inference_paused: boolean;
}

export interface AiAlertStatus {
  enabled: boolean;
  telegram_configured: boolean;
  telegram_chat_id_hint?: string;
  include_snapshot?: boolean;
  blur_faces?: boolean;
  unbilled_repeat_seconds?: number;
  camera_offline_grace_seconds?: number;
  notify_unbilled?: boolean;
  notify_camera_offline?: boolean;
  cloud_relay_configured?: boolean;
  cloud_url_hint?: string;
}

export interface AiAlertLogItem {
  id: string;
  table_id: number | null;
  event_type: string;
  channel: string;
  source: string;
  title: string;
  body: string;
  has_photo: boolean;
  status: 'SENT' | 'FAILED' | 'SUPPRESSED';
  attempts: number;
  error_message: string | null;
  created_at: string;
}

export interface AiHighlightStatus {
  enabled: boolean;
  encoder_ready: boolean;
  encoder_source: string;
  encoder_status: string;
  buffer_seconds: number;
  default_pre_seconds: number;
  default_post_seconds: number;
  cooldown_seconds: number;
  buffer: {
    frame_count: number;
    bytes_used: number;
    span_seconds: number;
    oldest_mono: number | null;
    newest_mono: number | null;
  };
}

export interface AiHighlightClip {
  id: string;
  table_id: number;
  session_id: string | null;
  status: 'PROCESSING' | 'READY' | 'FAILED';
  pre_seconds: number;
  post_seconds: number;
  duration_seconds: number | null;
  size_bytes: number | null;
  error_message: string | null;
  created_at: string;
  video_url: string | null;
  thumb_url: string | null;
}

export type AiPoint2D = [number, number];

export interface AiTableZoneConfig {
  table_id: number;
  enabled: boolean;
  play_polygon: AiPoint2D[];
  standing_polygon: AiPoint2D[];
}

export interface AiZoneOverlapWarning {
  table_a: number;
  table_b: number;
  message: string;
}

export interface AiCalibrationConfig {
  camera_id: string;
  calibration_status: string;
  coordinate_system: string;
  tables: AiTableZoneConfig[];
}

export interface AiCalibrationResponse {
  config: AiCalibrationConfig;
  overlaps: AiZoneOverlapWarning[];
  message?: string;
  detected_count?: number;
}

export interface AiAutoCalibrationResponse extends AiCalibrationResponse {
  method: string;
  requires_review: boolean;
  detected_count: number;
  updated_table_ids: number[];
  warnings: string[];
  preview_data_url: string;
  captured_at: string;
}

export interface AiAlertTestResult {
  channel: string;
  status: string;
  attempts: number;
  error_message: string | null;
}

export interface AiAlertTestResponse {
  ok: boolean;
  results: AiAlertTestResult[];
}

export type AiSource = { kind: 'webcam' } | { kind: 'video'; filename: string };

export async function aiSnapshot(timeoutMs = 8000): Promise<AiSnapshot> {
  const response = await fetch(`${AI_BASE}/api/dashboard`, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Camera AI trả lỗi (${response.status})`);
  return response.json() as Promise<AiSnapshot>;
}

export async function aiVideos(timeoutMs = 8000): Promise<string[]> {
  const response = await fetch(`${AI_BASE}/api/videos`, {
    method: 'GET',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Không tải được danh sách video (${response.status})`);
  const data = (await response.json()) as { videos?: Array<{ filename: string }> };
  return (data.videos ?? []).map(item => item.filename);
}

export async function aiOpen(source: AiSource, timeoutMs = 30000): Promise<boolean> {
  const response = source.kind === 'webcam'
    ? await fetch(`${AI_BASE}/api/camera/webcam`, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
    })
    : await fetch(`${AI_BASE}/api/videos/activate`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: source.filename }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  if (!response.ok) throw new Error(`Không mở được nguồn (${response.status})`);
  const data = (await response.json()) as { success?: boolean };
  return Boolean(data.success);
}

export async function aiUpload(file: File, timeoutMs = 300_000): Promise<{ filename: string; live_started: boolean }> {
  const url = `${AI_BASE}/api/videos/upload?filename=${encodeURIComponent(file.name)}&auto_start=true&auto_evaluate=false`;
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/octet-stream' },
    body: file,
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Tải video thất bại (${response.status})`);
  const data = (await response.json()) as { filename: string; live_started?: boolean };
  return { filename: String(data.filename), live_started: Boolean(data.live_started) };
}

export async function aiStop(timeoutMs = 8000): Promise<void> {
  const response = await fetch(`${AI_BASE}/api/camera/stop`, {
    method: 'POST',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) throw new Error(`Không dừng được Camera AI (${response.status})`);
}

export async function aiSeek(seconds: number, timeoutMs = 8000): Promise<AiPlayback | null> {
  const response = await fetch(`${AI_BASE}/api/videos/seek`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ seconds: Math.max(0, seconds) }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tua được video.'));
  }
  const data = (await response.json()) as { success?: boolean; playback?: AiPlayback | null };
  return data.playback ?? null;
}

async function readErrorDetail(response: Response, fallback: string): Promise<string> {
  try {
    const data = (await response.json()) as { detail?: unknown };
    if (typeof data?.detail === 'string' && data.detail.trim()) {
      return data.detail.trim();
    }
  } catch {
    // Phản hồi không phải JSON hợp lệ -> dùng thông báo mặc định.
  }
  return fallback;
}

export async function aiGetSettings(timeoutMs = 8000): Promise<AiSettings> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/settings`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được ngưỡng AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được ngưỡng AI.'));
  }
  return response.json() as Promise<AiSettings>;
}

export async function aiSaveSettings(decision: AiDecisionPatch, timeoutMs = 8000): Promise<AiSettings> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ decision }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không lưu được ngưỡng AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không lưu được ngưỡng AI.'));
  }
  return response.json() as Promise<AiSettings>;
}

export async function aiSetBilledTables(tableIds: number[], timeoutMs = 4000): Promise<void> {
  const response = await fetch(`${AI_BASE}/api/alerts/billed-tables`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ table_ids: tableIds }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, `Không đồng bộ được bàn đang tính tiền (${response.status})`));
  }
}

export async function aiAlertStatus(timeoutMs = 5000): Promise<AiAlertStatus> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/alerts/status`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không kiểm tra được trạng thái Telegram.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không kiểm tra được trạng thái Telegram.'));
  }
  return response.json() as Promise<AiAlertStatus>;
}

export async function aiTestAlert(timeoutMs = 15000): Promise<AiAlertTestResponse> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/alerts/test`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không gửi được tin thử Telegram.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, `Gửi thử Telegram thất bại (${response.status}).`));
  }
  return response.json() as Promise<AiAlertTestResponse>;
}

export function streamUrl(key: number): string {
  return `${AI_BASE}/api/camera/stream?v=${key}`;
}

export function rawStreamUrl(key: number): string {
  return `${AI_BASE}/api/camera/stream?annotated=false&t=${key}`;
}

export function calibrationPreviewUrl(key: number): string {
  return `${AI_BASE}/api/calibration/preview?t=${key}`;
}

export function highlightVideoUrl(clipId: string): string {
  return `${AI_BASE}/api/highlights/${encodeURIComponent(clipId)}/video`;
}

export function highlightThumbUrl(clipId: string): string {
  return `${AI_BASE}/api/highlights/${encodeURIComponent(clipId)}/thumb`;
}

export async function aiCameraStatus(timeoutMs = 5000): Promise<AiCameraStatus> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/camera/status`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được trạng thái Camera AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được trạng thái Camera AI.'));
  }
  return response.json() as Promise<AiCameraStatus>;
}

export async function aiSaveRuntimeSettings(
  body: { decision?: AiDecisionPatch; camera_source?: string },
  timeoutMs = 15000,
): Promise<AiSettings> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/settings`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không lưu được cấu hình Camera AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không lưu được cấu hình Camera AI.'));
  }
  return response.json() as Promise<AiSettings>;
}

export async function aiResetSettings(timeoutMs = 15000): Promise<AiSettings> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/settings/reset`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({}),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không khôi phục được cấu hình mặc định.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không khôi phục được cấu hình mặc định.'));
  }
  return response.json() as Promise<AiSettings>;
}

export async function aiGetZones(timeoutMs = 8000): Promise<AiCalibrationResponse> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/calibration/zones`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được cấu hình vùng bàn (ROI).');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được cấu hình vùng bàn (ROI).'));
  }
  return response.json() as Promise<AiCalibrationResponse>;
}

export async function aiSaveZones(config: AiCalibrationConfig, timeoutMs = 10000): Promise<AiCalibrationResponse> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/calibration/zones`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không lưu được cấu hình vùng bàn (ROI).');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không lưu được cấu hình vùng bàn (ROI).'));
  }
  return response.json() as Promise<AiCalibrationResponse>;
}

export async function aiAutoDetectZones(config: AiCalibrationConfig, timeoutMs = 45000): Promise<AiAutoCalibrationResponse> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/calibration/auto-detect`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(config),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không thể tự nhận diện bàn.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không thể tự nhận diện bàn.'));
  }
  return response.json() as Promise<AiAutoCalibrationResponse>;
}

export async function aiHighlightStatus(timeoutMs = 5000): Promise<AiHighlightStatus> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/highlights/status`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được trạng thái Highlight cục bộ.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được trạng thái Highlight cục bộ.'));
  }
  return response.json() as Promise<AiHighlightStatus>;
}

export async function aiHighlights(limit = 12, timeoutMs = 5000): Promise<AiHighlightClip[]> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/highlights?limit=${limit}`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được danh sách Highlight cục bộ.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được danh sách Highlight cục bộ.'));
  }
  const data = (await response.json()) as { items?: AiHighlightClip[] };
  return data.items ?? [];
}

export async function aiToggleHighlight(enabled: boolean, timeoutMs = 8000): Promise<AiHighlightStatus> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/highlights/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không đổi được trạng thái bộ đệm Highlight.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không đổi được trạng thái bộ đệm Highlight.'));
  }
  return response.json() as Promise<AiHighlightStatus>;
}

export async function aiCaptureHighlight(tableId: number, timeoutMs = 10000): Promise<AiHighlightClip> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/highlights/capture`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ table_id: tableId }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không cắt được clip Highlight.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không cắt được clip Highlight.'));
  }
  return response.json() as Promise<AiHighlightClip>;
}

export async function aiDeleteHighlight(clipId: string, timeoutMs = 8000): Promise<void> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/highlights/${encodeURIComponent(clipId)}`, {
      method: 'DELETE',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không xoá được clip Highlight.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không xoá được clip Highlight.'));
  }
}

export async function aiToggleAlert(
  patch: { enabled?: boolean; include_snapshot?: boolean },
  timeoutMs = 8000,
): Promise<AiAlertStatus> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/alerts/toggle`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không đổi được cài đặt cảnh báo máy AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không đổi được cài đặt cảnh báo máy AI.'));
  }
  return response.json() as Promise<AiAlertStatus>;
}

export async function aiAlertLogs(limit = 15, timeoutMs = 5000): Promise<AiAlertLogItem[]> {
  let response: Response;
  try {
    response = await fetch(`${AI_BASE}/api/alerts/logs?limit=${limit}`, {
      method: 'GET',
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    throw new Error('Không tải được nhật ký cảnh báo máy AI.');
  }
  if (!response.ok) {
    throw new Error(await readErrorDetail(response, 'Không tải được nhật ký cảnh báo máy AI.'));
  }
  const data = (await response.json()) as { items?: AiAlertLogItem[] };
  return data.items ?? [];
}

const TABLE_MAP_KEY_PREFIX = 'sb.cameraAi.tableMap.';

export function sanitizeCameraTableMap(raw: unknown): CameraTableMap {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const next: CameraTableMap = {};
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const camId = Number(k);
    const venueTableId = typeof v === 'number' ? v : Number(v);
    if (
      Number.isInteger(camId) && camId >= 1 && camId <= 8
      && Number.isInteger(venueTableId) && venueTableId > 0
    ) {
      next[camId] = venueTableId;
    }
  }
  return next;
}

export function readCameraTableMap(venueId: number): CameraTableMap {
  if (!venueId) return {};
  try {
    const raw = window.localStorage.getItem(`${TABLE_MAP_KEY_PREFIX}${venueId}`);
    return raw ? sanitizeCameraTableMap(JSON.parse(raw)) : {};
  } catch {
    return {};
  }
}

export function writeCameraTableMap(venueId: number, map: CameraTableMap): void {
  if (!venueId) return;
  try {
    const clean = sanitizeCameraTableMap(map);
    if (Object.keys(clean).length === 0) {
      window.localStorage.removeItem(`${TABLE_MAP_KEY_PREFIX}${venueId}`);
    } else {
      window.localStorage.setItem(`${TABLE_MAP_KEY_PREFIX}${venueId}`, JSON.stringify(clean));
    }
  } catch {
    // Bỏ qua khi trình duyệt chặn bộ nhớ cục bộ.
  }
}

export function resolveCameraTableMapping(tableIds: number[], savedMap?: CameraTableMap): Map<number, number> {
  const validVenueIds = new Set(tableIds);
  const custom = new Map<number, number>();
  const usedVenueIds = new Set<number>();
  if (savedMap) {
    const sortedEntries = Object.entries(sanitizeCameraTableMap(savedMap)).sort((a, b) => Number(a[0]) - Number(b[0]));
    for (const [camKey, venueTableId] of sortedEntries) {
      const camId = Number(camKey);
      if (validVenueIds.has(venueTableId) && !usedVenueIds.has(venueTableId)) {
        custom.set(camId, venueTableId);
        usedVenueIds.add(venueTableId);
      }
    }
  }
  if (custom.size > 0) return custom;

  const fallback = new Map<number, number>();
  for (let i = 0; i < tableIds.length; i += 1) {
    fallback.set(i + 1, tableIds[i]);
  }
  return fallback;
}

export function aiTableStates(
  snapshot: AiSnapshot | null,
  tableIds: number[],
  tableMap?: CameraTableMap,
): Map<number, AiTableState> {
  const states = new Map<number, AiTableState>();
  if (!snapshot || !snapshot.camera_ready) return states;
  const byAiId = new Map<number, AiTable>();
  for (const table of snapshot.tables) {
    byAiId.set(table.id, table);
  }
  const mapping = resolveCameraTableMapping(tableIds, tableMap);
  for (const [camId, venueTableId] of mapping.entries()) {
    const aiTable = byAiId.get(camId);
    if (aiTable && aiTable.roi_enabled && aiTable.playing_since !== null) {
      states.set(venueTableId, aiTable.unbilled_alert ? 'unbilled' : 'playing');
    }
  }
  return states;
}

export function aiPlayingSinceByTable(
  snapshot: AiSnapshot | null,
  tableIds: number[],
  tableMap?: CameraTableMap,
): Map<number, string> {
  const map = new Map<number, string>();
  if (!snapshot || !snapshot.camera_ready) return map;
  const byAiId = new Map<number, AiTable>();
  for (const table of snapshot.tables) {
    byAiId.set(table.id, table);
  }
  const mapping = resolveCameraTableMapping(tableIds, tableMap);
  for (const [camId, venueTableId] of mapping.entries()) {
    const aiTable = byAiId.get(camId);
    if (aiTable && aiTable.roi_enabled && aiTable.playing_since !== null) {
      map.set(venueTableId, aiTable.playing_since);
    }
  }
  return map;
}
