import { useCallback, useEffect, useState } from 'react';
import { useOptionalAuth } from './auth';

const PREFS_EVENT = 'tronvo-prefs';
const DAY_FMT = new Intl.DateTimeFormat('en-CA', {
  timeZone: 'Asia/Ho_Chi_Minh',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
});

const mutedKey = (userId: number) => `tronvo:muted:${userId}`;
const snoozeKey = (userId: number) => `tronvo:snooze:${userId}`;
const posKey = (userId: number) => `tronvo:pos:${userId}`;
const seenKey = (userId: number) => `tronvo:seen:${userId}`;
const MAX_SEEN_IDS = 200;
const noop = () => {};

export interface DockPosition {
  x: number;
  y: number;
}

function dispatchPrefsChange(): void {
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new Event(PREFS_EVENT));
  }
}

export function venueDay(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  return DAY_FMT.format(date);
}

export function isMuted(userId: number): boolean {
  try {
    return window.localStorage.getItem(mutedKey(userId)) === '1';
  } catch {
    return false;
  }
}

export function setMuted(userId: number, muted: boolean): void {
  try {
    if (muted) {
      window.localStorage.setItem(mutedKey(userId), '1');
    } else {
      window.localStorage.removeItem(mutedKey(userId));
    }
  } catch {
    // Bỏ qua khi không truy cập được localStorage (chế độ riêng tư).
  }
  dispatchPrefsChange();
}

export function snoozedIds(userId: number, day: string): Set<string> {
  if (!day) return new Set();
  try {
    const raw = window.localStorage.getItem(snoozeKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as { day?: unknown; ids?: unknown };
    if (parsed.day !== day || !Array.isArray(parsed.ids)) return new Set();
    return new Set(parsed.ids.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

export function snooze(userId: number, day: string, id: string): void {
  if (!day) return;
  const ids = snoozedIds(userId, day);
  ids.add(id);
  try {
    window.localStorage.setItem(snoozeKey(userId), JSON.stringify({ day, ids: [...ids] }));
  } catch {
    // Bỏ qua khi không truy cập được localStorage (chế độ riêng tư).
  }
  dispatchPrefsChange();
}

export function loadDockPosition(userId: number): DockPosition | null {
  try {
    const raw = window.localStorage.getItem(posKey(userId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { x?: unknown; y?: unknown };
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.x === 'number' &&
      Number.isFinite(parsed.x) &&
      typeof parsed.y === 'number' &&
      Number.isFinite(parsed.y)
    ) {
      return { x: parsed.x, y: parsed.y };
    }
    return null;
  } catch {
    return null;
  }
}

export function saveDockPosition(userId: number, pos: DockPosition): void {
  try {
    window.localStorage.setItem(posKey(userId), JSON.stringify({ x: pos.x, y: pos.y }));
  } catch {
    // Bỏ qua khi không truy cập được localStorage (chế độ riêng tư).
  }
}

export function clampToViewport(
  pos: DockPosition,
  size: { w: number; h: number },
  viewport: { w: number; h: number },
  margin = 8,
): DockPosition {
  const maxX = Math.max(margin, viewport.w - size.w - margin);
  const maxY = Math.max(margin, viewport.h - size.h - margin);
  return {
    x: Math.min(Math.max(pos.x, margin), maxX),
    y: Math.min(Math.max(pos.y, margin), maxY),
  };
}

export type BubbleSide = 'left' | 'right' | 'above' | 'below';

export interface BubblePlacement {
  left: number;
  top: number;
  side: BubbleSide;
}

export function placeBubble(
  cat: { x: number; y: number; w: number; h: number },
  bubble: { w: number; h: number },
  viewport: { w: number; h: number },
  margin = 8,
  gap = 8,
): BubblePlacement {
  const maxLeft = Math.max(margin, viewport.w - bubble.w - margin);
  const maxTop = Math.max(margin, viewport.h - bubble.h - margin);
  const clampLeft = (value: number) => Math.min(Math.max(value, margin), maxLeft);
  const clampTop = (value: number) => Math.min(Math.max(value, margin), maxTop);

  const catCenterX = cat.x + cat.w / 2;
  const catCenterY = cat.y + cat.h / 2;
  const preferLeft = catCenterX >= viewport.w / 2;
  const sideTop = catCenterY >= viewport.h / 2 ? cat.y + cat.h - bubble.h : cat.y;

  if (preferLeft) {
    const left = cat.x - gap - bubble.w;
    if (left >= margin && left + bubble.w <= viewport.w - margin) {
      return { left: clampLeft(left), top: clampTop(sideTop), side: 'left' };
    }
  } else {
    const left = cat.x + cat.w + gap;
    if (left >= margin && left + bubble.w <= viewport.w - margin) {
      return { left: clampLeft(left), top: clampTop(sideTop), side: 'right' };
    }
  }

  const centeredLeft = clampLeft(catCenterX - bubble.w / 2);
  const aboveTop = cat.y - gap - bubble.h;
  if (aboveTop >= margin) {
    return { left: centeredLeft, top: clampTop(aboveTop), side: 'above' };
  }

  const belowTop = cat.y + cat.h + gap;
  return { left: centeredLeft, top: clampTop(belowTop), side: 'below' };
}

export function seenIds(userId: number): Set<string> {
  try {
    const raw = window.localStorage.getItem(seenKey(userId));
    if (!raw) return new Set();
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return new Set();
    return new Set(parsed.filter((item): item is string => typeof item === 'string'));
  } catch {
    return new Set();
  }
}

export function markSeen(userId: number, ids: string[]): void {
  if (ids.length === 0) return;
  const existing = seenIds(userId);
  for (const id of ids) {
    existing.delete(id);
    existing.add(id);
  }
  const list = [...existing];
  const trimmed = list.length > MAX_SEEN_IDS ? list.slice(-MAX_SEEN_IDS) : list;
  try {
    window.localStorage.setItem(seenKey(userId), JSON.stringify(trimmed));
  } catch {
    // Bỏ qua khi không truy cập được localStorage (chế độ riêng tư).
  }
}

export function useMascotMuted(): [boolean, (muted: boolean) => void] {
  const auth = useOptionalAuth();
  const [, setTick] = useState(0);

  useEffect(() => {
    const onChange = () => setTick(t => t + 1);
    window.addEventListener(PREFS_EVENT, onChange);
    window.addEventListener('storage', onChange);
    return () => {
      window.removeEventListener(PREFS_EVENT, onChange);
      window.removeEventListener('storage', onChange);
    };
  }, []);

  const userId = auth && auth.state.status === 'ready' ? auth.state.user.id : null;
  const set = useCallback((muted: boolean) => {
    if (userId !== null) setMuted(userId, muted);
  }, [userId]);

  if (userId === null) return [false, noop];
  return [isMuted(userId), set];
}
