import { useEffect, useState } from 'react';
import { api } from './api';
import type { Hint, HintSeverity, MascotMood } from './api';

export const HINTS_POLL_MS = 60_000;

const VALID_SEVERITIES: ReadonlySet<string> = new Set<HintSeverity>(['warn', 'remind', 'info']);
const VALID_MOODS: ReadonlySet<string> = new Set<MascotMood>(['wave', 'happy', 'remind', 'guide', 'warn', 'plead']);

function isValidHint(item: unknown): item is Hint {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false;
  const h = item as Record<string, unknown>;
  return (
    typeof h.id === 'string' &&
    typeof h.message === 'string' &&
    typeof h.severity === 'string' &&
    VALID_SEVERITIES.has(h.severity) &&
    typeof h.mood === 'string' &&
    VALID_MOODS.has(h.mood)
  );
}

export function useHints(): { hints: Hint[]; serverTime: string | null } {
  const [data, setData] = useState<{ hints: Hint[]; serverTime: string | null }>({
    hints: [],
    serverTime: null,
  });

  useEffect(() => {
    let alive = true;
    const load = () => {
      api<unknown>('/hints')
        .then(res => {
          if (!alive || !res || typeof res !== 'object') return;
          const payload = res as { hints?: unknown; server_time?: unknown };
          if (!Array.isArray(payload.hints) || typeof payload.server_time !== 'string') return;
          setData({ hints: payload.hints.filter(isValidHint), serverTime: payload.server_time });
        })
        .catch(() => {
          // Giữ nguyên dữ liệu cũ khi yêu cầu thất bại.
        });
    };

    load();
    const timer = window.setInterval(() => {
      if (!document.hidden) load();
    }, HINTS_POLL_MS);

    return () => {
      alive = false;
      window.clearInterval(timer);
    };
  }, []);

  return data;
}
