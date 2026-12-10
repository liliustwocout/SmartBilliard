export const AI_BASE = 'http://127.0.0.1:8000';

export interface AiTable {
  id: number;
  ai_activity: string;
  playing_since: string | null;
  roi_enabled: boolean;
  unbilled_alert: boolean;
}

export type AiTableState = 'playing' | 'unbilled';

export interface AiDecisionSettings {
  presence_seconds: number;
  confidence_enter: number;
  confidence_exit: number;
  unbilled_alert_seconds: number;
  playing_hold_grace_seconds: number;
  [key: string]: number;
}

export interface AiSettings {
  decision: AiDecisionSettings;
  decision_defaults: AiDecisionSettings;
}

export type AiDecisionPatch = Partial<Pick<
  AiDecisionSettings,
  'presence_seconds' | 'confidence_enter' | 'confidence_exit' | 'unbilled_alert_seconds' | 'playing_hold_grace_seconds'
>>;

export interface AiPlayback {
  position: number;
  duration: number;
}

export interface AiSnapshot {
  camera_ready: boolean;
  camera_status: string;
  camera_source: string;
  playback?: AiPlayback | null;
  decision_config?: { presence_seconds: number };
  tables: AiTable[];
}

export interface AiAlertStatus {
  enabled: boolean;
  telegram_configured: boolean;
  telegram_chat_id_hint?: string;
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

export function aiTableStates(snapshot: AiSnapshot | null, tableIds: number[]): Map<number, AiTableState> {
  const states = new Map<number, AiTableState>();
  if (!snapshot || !snapshot.camera_ready) return states;
  const byAiId = new Map<number, AiTable>();
  for (const table of snapshot.tables) {
    byAiId.set(table.id, table);
  }
  for (let i = 0; i < tableIds.length; i += 1) {
    const aiTable = byAiId.get(i + 1);
    if (aiTable && aiTable.roi_enabled && aiTable.playing_since !== null) {
      states.set(tableIds[i], aiTable.unbilled_alert ? 'unbilled' : 'playing');
    }
  }
  return states;
}

export function aiPlayingSinceByTable(snapshot: AiSnapshot | null, tableIds: number[]): Map<number, string> {
  const map = new Map<number, string>();
  if (!snapshot || !snapshot.camera_ready) return map;
  const byAiId = new Map<number, AiTable>();
  for (const table of snapshot.tables) {
    byAiId.set(table.id, table);
  }
  for (let i = 0; i < tableIds.length; i += 1) {
    const aiTable = byAiId.get(i + 1);
    if (aiTable && aiTable.roi_enabled && aiTable.playing_since !== null) {
      map.set(tableIds[i], aiTable.playing_since);
    }
  }
  return map;
}
