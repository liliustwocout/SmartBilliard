import { useCallback, useEffect, useRef, useState } from 'react';
import { aiOpen, aiSeek, aiSnapshot, aiStop, aiUpload, aiVideos } from './cameraAi';
import type { AiSnapshot, AiSource } from './cameraAi';

export type CameraAiPhase = 'off' | 'connecting' | 'on' | 'lost';

export interface CameraAiState {
  phase: CameraAiPhase;
  snapshot: AiSnapshot | null;
  error: string;
  streamKey: number;
  videos: string[];
  start: () => Promise<void>;
  open: (source: AiSource) => Promise<void>;
  upload: (file: File) => Promise<void>;
  stop: () => Promise<void>;
  seek: (seconds: number) => Promise<void>;
  refreshStream: (savedSource?: AiSource) => Promise<void>;
}

const ON_KEY = 'sb.cameraAi.on';
const SOURCE_KEY = 'sb.cameraAi.source';
const POLL_MS = 2000;

const CONNECT_ERROR = 'Không nối được Camera AI trên máy này. Bấm "Cho phép" khi Chrome hỏi quyền; nếu đã chặn, bật lại ở biểu tượng cạnh địa chỉ trang.';
const WEBCAM_ERROR = 'Không mở được webcam. Hãy cắm camera hoặc chọn một video.';
const VIDEO_ERROR = 'Không mở được video này.';
const SEEK_ERROR = 'Không tua được video.';

function readOn(): boolean {
  try {
    return window.localStorage.getItem(ON_KEY) === '1';
  } catch {
    return false;
  }
}

function writeOn(on: boolean): void {
  try {
    if (on) window.localStorage.setItem(ON_KEY, '1');
    else window.localStorage.removeItem(ON_KEY);
  } catch {
    // Bỏ qua khi trình duyệt chặn bộ nhớ cục bộ.
  }
}

function readSavedSource(): AiSource {
  try {
    const raw = window.localStorage.getItem(SOURCE_KEY);
    if (!raw) return { kind: 'webcam' };
    const parsed = JSON.parse(raw) as unknown;
    if (
      parsed &&
      typeof parsed === 'object' &&
      (parsed as { kind?: unknown }).kind === 'video' &&
      typeof (parsed as { filename?: unknown }).filename === 'string' &&
      (parsed as { filename: string }).filename.length > 0
    ) {
      return { kind: 'video', filename: (parsed as { filename: string }).filename };
    }
  } catch {
    // Bỏ qua cấu hình nguồn hỏng và quay về webcam.
  }
  return { kind: 'webcam' };
}

function writeSavedSource(source: AiSource): void {
  try {
    window.localStorage.setItem(SOURCE_KEY, JSON.stringify(source));
  } catch {
    // Bỏ qua khi trình duyệt chặn bộ nhớ cục bộ.
  }
}

async function tryOpen(source: AiSource): Promise<boolean> {
  try {
    return await aiOpen(source);
  } catch {
    return false;
  }
}

export function useCameraAi(): CameraAiState {
  const [phase, setPhase] = useState<CameraAiPhase>('off');
  const [snapshot, setSnapshot] = useState<AiSnapshot | null>(null);
  const [error, setError] = useState('');
  const [streamKey, setStreamKey] = useState(0);
  const [videos, setVideos] = useState<string[]>([]);

  const mountedRef = useRef(true);
  const runIdRef = useRef(0);
  const busyRef = useRef(false);
  const pollEpochRef = useRef(0);
  const phaseRef = useRef<CameraAiPhase>(phase);
  phaseRef.current = phase;

  const isStale = (runId: number) => !mountedRef.current || runIdRef.current !== runId;

  const start = useCallback(async () => {
    const runId = ++runIdRef.current;
    busyRef.current = true;
    setPhase('connecting');
    setError('');
    try {
      let first: AiSnapshot;
      try {
        first = await aiSnapshot(60000);
      } catch {
        if (isStale(runId)) return;
        setPhase('off');
        setSnapshot(null);
        setError(CONNECT_ERROR);
        return;
      }
      if (isStale(runId)) return;

      writeOn(true);
      const list = await aiVideos().catch(() => [] as string[]);
      if (isStale(runId)) return;
      setVideos(list);

      let latest = first;
      let openError = '';

      if (first.camera_status === 'STOPPED') {
        const saved = readSavedSource();
        let opened = false;
        let usedSource: AiSource = saved;

        if (saved.kind === 'video') {
          opened = await tryOpen(saved);
          if (isStale(runId)) return;
          if (!opened) {
            usedSource = { kind: 'webcam' };
            opened = await tryOpen(usedSource);
            if (isStale(runId)) return;
          }
        } else {
          opened = await tryOpen(usedSource);
          if (isStale(runId)) return;
        }

        if (opened) {
          writeSavedSource(usedSource);
          setStreamKey(key => key + 1);
          latest = await aiSnapshot(4000).catch(() => first);
          if (isStale(runId)) return;
        } else {
          openError = WEBCAM_ERROR;
        }
      } else {
        setStreamKey(key => key + 1);
      }

      setSnapshot(latest);
      setError(openError);
      setPhase('on');
    } finally {
      if (runIdRef.current === runId) busyRef.current = false;
    }
  }, []);

  const open = useCallback(async (source: AiSource) => {
    const runId = runIdRef.current;
    busyRef.current = true;
    setError('');
    try {
      const ok = await tryOpen(source);
      if (isStale(runId)) return;
      if (!ok) {
        setError(source.kind === 'webcam' ? WEBCAM_ERROR : VIDEO_ERROR);
        return;
      }
      writeSavedSource(source);
      setStreamKey(key => key + 1);
      const [latest, list] = await Promise.all([
        aiSnapshot(4000).catch(() => null),
        aiVideos().catch(() => null),
      ]);
      if (isStale(runId)) return;
      if (latest) setSnapshot(latest);
      if (list) setVideos(list);
      setPhase('on');
    } finally {
      if (runIdRef.current === runId) busyRef.current = false;
    }
  }, []);

  const upload = useCallback(async (file: File) => {
    const runId = runIdRef.current;
    busyRef.current = true;
    setError('');
    try {
      let uploaded: { filename: string; live_started: boolean };
      try {
        uploaded = await aiUpload(file);
      } catch {
        if (isStale(runId)) return;
        setError(VIDEO_ERROR);
        return;
      }
      if (isStale(runId)) return;
      const list = await aiVideos().catch(() => null);
      if (isStale(runId)) return;
      if (list) setVideos(list);

      if (!uploaded.live_started) {
        setError(VIDEO_ERROR);
        return;
      }
      writeSavedSource({ kind: 'video', filename: uploaded.filename });
      setStreamKey(key => key + 1);
      const latest = await aiSnapshot(4000).catch(() => null);
      if (isStale(runId)) return;
      if (latest) setSnapshot(latest);
      setPhase('on');
    } finally {
      if (runIdRef.current === runId) busyRef.current = false;
    }
  }, []);

  const stop = useCallback(async () => {
    runIdRef.current += 1;
    pollEpochRef.current += 1;
    busyRef.current = false;
    writeOn(false);
    setPhase('off');
    setSnapshot(null);
    setError('');
    await aiStop().catch(() => undefined);
  }, []);

  const seek = useCallback(async (seconds: number) => {
    const runId = runIdRef.current;
    pollEpochRef.current += 1;
    setError('');
    try {
      const playback = await aiSeek(seconds);
      if (isStale(runId)) return;
      pollEpochRef.current += 1;
      if (playback) {
        setSnapshot(prev => (prev ? { ...prev, playback } : prev));
      }
    } catch {
      if (isStale(runId)) return;
      setError(SEEK_ERROR);
    }
  }, []);

  const refreshStream = useCallback(async (savedSource?: AiSource) => {
    const runId = runIdRef.current;
    if (savedSource) writeSavedSource(savedSource);
    setError('');
    setStreamKey(key => key + 1);
    const [latest, list] = await Promise.all([
      aiSnapshot(4000).catch(() => null),
      aiVideos().catch(() => null),
    ]);
    if (isStale(runId)) return;
    if (latest) setSnapshot(latest);
    if (list) setVideos(list);
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    if (readOn()) {
      void start();
    }
    return () => {
      mountedRef.current = false;
      runIdRef.current += 1;
    };
  }, [start]);

  const polling = phase === 'on' || phase === 'lost';
  useEffect(() => {
    if (!polling) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    const schedule = () => {
      if (cancelled) return;
      timer = setTimeout(() => { void tick(); }, POLL_MS);
    };

    const tick = async () => {
      if (cancelled) return;
      if (busyRef.current) {
        schedule();
        return;
      }
      const runId = runIdRef.current;
      const pollEpoch = pollEpochRef.current;
      try {
        const next = await aiSnapshot(4000);
        if (cancelled || isStale(runId) || pollEpochRef.current !== pollEpoch) return;
        setSnapshot(next);
        if (phaseRef.current === 'lost') {
          setPhase('on');
          setError('');
          setStreamKey(key => key + 1);
          void aiVideos().then(list => {
            if (!cancelled && !isStale(runId)) setVideos(list);
          }).catch(() => undefined);
        }
      } catch {
        if (cancelled || isStale(runId)) return;
        setPhase('lost');
        setSnapshot(null);
      } finally {
        schedule();
      }
    };

    schedule();
    return () => {
      cancelled = true;
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [polling]);

  return { phase, snapshot, error, streamKey, videos, start, open, upload, stop, seek, refreshStream };
}
