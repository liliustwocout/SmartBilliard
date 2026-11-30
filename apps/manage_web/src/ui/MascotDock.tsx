import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { CSSProperties, KeyboardEvent, PointerEvent } from 'react';
import { useAuth } from '../auth';
import {
  clampToViewport,
  loadDockPosition,
  markSeen,
  placeBubble,
  saveDockPosition,
  seenIds,
  snooze,
  snoozedIds,
  useMascotMuted,
  venueDay,
} from '../mascotPrefs';
import type { BubblePlacement, DockPosition } from '../mascotPrefs';
import { useHints } from '../useHints';
import { useMediaQuery } from '../useMediaQuery';
import { Mascot } from './Mascot';

const MOBILE_BREAKPOINT = 768;
const PHONE_MEDIA_QUERY = '(max-width: 767px)';
const CAT_DESKTOP = 96;
const CAT_MOBILE = 72;
const DRAG_THRESHOLD = 4;
const SWIPE_DISMISS_PX = 60;
const KEY_STEP = 16;
const BUBBLE_MARGIN = 8;
const BUBBLE_GAP = 8;
const BUBBLE_MAX_WIDTH = 320;

function getViewport(): { w: number; h: number } {
  return { w: window.innerWidth, h: window.innerHeight };
}

function getCatSize(viewportWidth: number): { w: number; h: number } {
  const px = viewportWidth < MOBILE_BREAKPOINT ? CAT_MOBILE : CAT_DESKTOP;
  return { w: px, h: px };
}

function defaultPosition(
  viewport: { w: number; h: number },
  size: { w: number; h: number },
  bottomOffset?: number,
): DockPosition {
  const offset = bottomOffset ?? (viewport.w < MOBILE_BREAKPOINT ? 150 : 16);
  return {
    x: viewport.w - size.w - 16,
    y: viewport.h - size.h - offset,
  };
}

interface DragState {
  pointerId: number;
  startX: number;
  startY: number;
  origX: number;
  origY: number;
  curX: number;
  curY: number;
  dragged: boolean;
}

interface SwipeState {
  pointerId: number;
  startY: number;
  dy: number;
}

function MascotDockBody({
  userId,
  onMute,
  bottomOffset,
}: {
  userId: number;
  onMute: () => void;
  bottomOffset?: number;
}) {
  const { hints, serverTime } = useHints();
  const isPhone = useMediaQuery(PHONE_MEDIA_QUERY);
  const [viewport, setViewport] = useState(getViewport);
  const [pos, setPos] = useState<DockPosition>(() => {
    const vp = getViewport();
    const size = getCatSize(vp.w);
    return clampToViewport(loadDockPosition(userId) ?? defaultPosition(vp, size, bottomOffset), size, vp);
  });
  const posRef = useRef<DockPosition>(pos);
  const [open, setOpen] = useState(false);
  const [index, setIndex] = useState(0);
  const [bubblePos, setBubblePos] = useState<BubblePlacement | null>(null);
  const [swipeOffset, setSwipeOffset] = useState(0);
  const catBtnRef = useRef<HTMLButtonElement | null>(null);
  const bubbleRef = useRef<HTMLDivElement | null>(null);
  const dragRef = useRef<DragState | null>(null);
  const swipeRef = useRef<SwipeState | null>(null);
  const suppressClickRef = useRef(false);
  const suppressTimerRef = useRef<number | null>(null);

  const day = serverTime ? venueDay(serverTime) : null;
  const snoozed = day ? snoozedIds(userId, day) : new Set<string>();
  const allVisible = hints.filter(hint => !snoozed.has(hint.id));
  const nonGreeting = allVisible.filter(hint => hint.kind !== 'greeting');
  const visible = nonGreeting.length > 0 ? nonGreeting : allVisible;
  const visibleKey = visible.map(hint => `${hint.id}:${hint.kind}:${hint.severity}`).join('\0');

  useEffect(() => {
    const onResize = () => {
      const vp = getViewport();
      setViewport(vp);
      const clamped = clampToViewport(posRef.current, getCatSize(vp.w), vp);
      posRef.current = clamped;
      setPos(clamped);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
      }
    };
  }, []);

  useEffect(() => {
    if (visible.length === 0) return;
    const seen = seenIds(userId);
    const firstUnseen = visible.findIndex(
      hint => hint.kind !== 'greeting' && !seen.has(hint.id) && (!isPhone || hint.severity === 'warn'),
    );
    if (firstUnseen !== -1) {
      setIndex(firstUnseen);
      setOpen(true);
      markSeen(userId, visible.map(hint => hint.id));
    }
  }, [userId, visibleKey, isPhone]); // eslint-disable-line react-hooks/exhaustive-deps

  const seen = seenIds(userId);
  const unseenCount = visible.filter(hint => hint.kind !== 'greeting' && !seen.has(hint.id)).length;
  const safeIndex = visible.length === 0 ? 0 : Math.min(index, visible.length - 1);
  const current = visible[safeIndex] ?? null;

  const bubbleWidth = Math.max(0, Math.min(BUBBLE_MAX_WIDTH, viewport.w - 2 * BUBBLE_MARGIN));

  useLayoutEffect(() => {
    if (!open) {
      setBubblePos(null);
      setSwipeOffset(0);
      swipeRef.current = null;
      return;
    }
    const el = bubbleRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const w = el.offsetWidth || rect.width || bubbleWidth;
    const h = el.offsetHeight || rect.height;
    const catSize = getCatSize(viewport.w);
    const next = placeBubble(
      { x: pos.x, y: pos.y, w: catSize.w, h: catSize.h },
      { w, h },
      { w: viewport.w, h: viewport.h },
      BUBBLE_MARGIN,
      BUBBLE_GAP,
    );
    setBubblePos(prev =>
      prev && prev.left === next.left && prev.top === next.top && prev.side === next.side
        ? prev
        : next,
    );
  }, [
    open,
    pos.x,
    pos.y,
    viewport.w,
    viewport.h,
    bubbleWidth,
    current?.id,
    current?.message,
    current?.action?.label,
    visible.length,
  ]);

  const bubbleStyle: CSSProperties = bubblePos
    ? {
        position: 'fixed',
        left: bubblePos.left,
        top: bubblePos.top + swipeOffset,
        width: bubbleWidth,
      }
    : {
        position: 'fixed',
        left: 0,
        top: 0,
        width: bubbleWidth,
        visibility: 'hidden',
      };

  const toggleOpen = () => {
    const next = !open;
    setOpen(next);
    if (next && visible.length > 0) {
      markSeen(userId, visible.map(hint => hint.id));
    }
  };

  const scheduleClearSuppress = () => {
    suppressClickRef.current = true;
    if (suppressTimerRef.current !== null) {
      window.clearTimeout(suppressTimerRef.current);
    }
    suppressTimerRef.current = window.setTimeout(() => {
      suppressClickRef.current = false;
      suppressTimerRef.current = null;
    }, 0);
  };

  const onPointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const cur = posRef.current;
    dragRef.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      origX: cur.x,
      origY: cur.y,
      curX: cur.x,
      curY: cur.y,
      dragged: false,
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Không hỗ trợ hoặc sự kiện giả lập trong kiểm thử.
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    const dx = e.clientX - drag.startX;
    const dy = e.clientY - drag.startY;
    if (!drag.dragged && Math.hypot(dx, dy) > DRAG_THRESHOLD) {
      drag.dragged = true;
    }
    if (!drag.dragged) return;
    const vp = getViewport();
    const clamped = clampToViewport({ x: drag.origX + dx, y: drag.origY + dy }, getCatSize(vp.w), vp);
    drag.curX = clamped.x;
    drag.curY = clamped.y;
    posRef.current = clamped;
    setPos(clamped);
  };

  const onPointerUp = (e: PointerEvent<HTMLButtonElement>) => {
    const drag = dragRef.current;
    if (!drag || drag.pointerId !== e.pointerId) return;
    dragRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // Bỏ qua nếu pointer chưa được capture.
    }
    scheduleClearSuppress();
    if (drag.dragged) {
      const vp = getViewport();
      const clamped = clampToViewport({ x: drag.curX, y: drag.curY }, getCatSize(vp.w), vp);
      posRef.current = clamped;
      setPos(clamped);
      saveDockPosition(userId, clamped);
    } else {
      toggleOpen();
    }
  };

  const onPointerCancel = (e: PointerEvent<HTMLButtonElement>) => {
    if (dragRef.current && dragRef.current.pointerId === e.pointerId) {
      dragRef.current = null;
    }
  };

  const onCatClick = () => {
    if (suppressClickRef.current) {
      suppressClickRef.current = false;
      if (suppressTimerRef.current !== null) {
        window.clearTimeout(suppressTimerRef.current);
        suppressTimerRef.current = null;
      }
      return;
    }
    toggleOpen();
  };

  const onCatKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    let dx = 0;
    let dy = 0;
    if (e.key === 'ArrowLeft') dx = -KEY_STEP;
    else if (e.key === 'ArrowRight') dx = KEY_STEP;
    else if (e.key === 'ArrowUp') dy = -KEY_STEP;
    else if (e.key === 'ArrowDown') dy = KEY_STEP;
    else return;
    e.preventDefault();
    const vp = getViewport();
    const clamped = clampToViewport(
      { x: posRef.current.x + dx, y: posRef.current.y + dy },
      getCatSize(vp.w),
      vp,
    );
    posRef.current = clamped;
    setPos(clamped);
    saveDockPosition(userId, clamped);
  };

  const onDockKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape' && open) {
      e.stopPropagation();
      setOpen(false);
      catBtnRef.current?.focus();
    }
  };

  const handleSnooze = (id: string) => {
    if (day) snooze(userId, day, id);
  };

  const onSwipePointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const targetEl = e.target instanceof Element ? e.target : (e.target as Node | null)?.parentElement;
    if (targetEl?.closest('button, a')) return;
    swipeRef.current = {
      pointerId: e.pointerId,
      startY: e.clientY,
      dy: 0,
    };
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // Không hỗ trợ hoặc sự kiện giả lập trong kiểm thử.
    }
  };

  const onSwipePointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== e.pointerId) return;
    const dy = Math.max(0, e.clientY - swipe.startY);
    swipe.dy = dy;
    setSwipeOffset(dy);
  };

  const onSwipePointerUp = (e: PointerEvent<HTMLDivElement>) => {
    const swipe = swipeRef.current;
    if (!swipe || swipe.pointerId !== e.pointerId) return;
    swipeRef.current = null;
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // Bỏ qua nếu pointer chưa được capture.
    }
    setSwipeOffset(0);
    if (swipe.dy > SWIPE_DISMISS_PX) {
      setOpen(false);
    }
  };

  const onSwipePointerCancel = (e: PointerEvent<HTMLDivElement>) => {
    if (swipeRef.current && swipeRef.current.pointerId === e.pointerId) {
      swipeRef.current = null;
      setSwipeOffset(0);
    }
  };

  return (
    <div
      className="tronvo-dock"
      style={{ left: pos.x, top: pos.y }}
      onKeyDown={onDockKeyDown}
    >
      {open && (
        <div
          ref={bubbleRef}
          className="tronvo-chat"
          data-side={bubblePos?.side}
          style={bubbleStyle}
          role="dialog"
          aria-label="Tròn Vo nói"
        >
          <div
            className="tronvo-swipe-head"
            onPointerDown={onSwipePointerDown}
            onPointerMove={onSwipePointerMove}
            onPointerUp={onSwipePointerUp}
            onPointerCancel={onSwipePointerCancel}
          >
            <div className="tronvo-handle" aria-hidden="true" />
            <div className="tronvo-head">
              <strong>Tròn Vo</strong>
              <div className="tronvo-head-controls">
                {visible.length > 1 && (
                  <button
                    type="button"
                    className="tronvo-next tronvo-tap"
                    aria-label="Lời nhắc tiếp theo"
                    onClick={() => setIndex((safeIndex + 1) % visible.length)}
                  >
                    {safeIndex + 1}/{visible.length} ›
                  </button>
                )}
                <button
                  type="button"
                  className="tronvo-close tronvo-tap"
                  aria-label="Đóng bong bóng"
                  onClick={() => setOpen(false)}
                >
                  ×
                </button>
              </div>
            </div>
          </div>
          <p className="tronvo-msg" aria-live="polite">
            {current ? current.message : 'Mọi thứ ổn, Tròn Vo đang canh chừng giúp bạn!'}
          </p>
          <div className="tronvo-actions">
            {current?.action && (
              <a className="btn btn-primary btn-sm tronvo-tap" href={current.action.href}>
                {current.action.label}
              </a>
            )}
            {current && (
              <button
                type="button"
                className="btn btn-ghost btn-sm tronvo-tap"
                onClick={() => handleSnooze(current.id)}
              >
                Để sau
              </button>
            )}
            <button type="button" className="tronvo-hide tronvo-tap" onClick={onMute}>
              Ẩn Tròn Vo
            </button>
          </div>
        </div>
      )}
      <button
        ref={catBtnRef}
        type="button"
        className="tronvo-cat"
        aria-label="Tròn Vo"
        aria-expanded={open}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={onPointerCancel}
        onClick={onCatClick}
        onKeyDown={onCatKeyDown}
      >
        <Mascot mood={current?.mood ?? 'wave'} />
        {!open && unseenCount > 0 && (
          <span className="tronvo-badge">{unseenCount}</span>
        )}
      </button>
    </div>
  );
}

export function MascotDock({ bottomOffset }: { bottomOffset?: number } = {}) {
  const { state } = useAuth();
  const [muted, setMuted] = useMascotMuted();

  if (state.status !== 'ready' || muted) return null;

  return (
    <MascotDockBody
      key={state.user.id}
      userId={state.user.id}
      onMute={() => setMuted(true)}
      bottomOffset={bottomOffset}
    />
  );
}
