import { useEffect, useRef } from 'react';

/**
 * Nền hero: bi-a lăn trên mặt nỉ. Lúc vào trang có một cú phá bi, sau đó bi trôi chậm và nảy thành băng.
 * Rê chuột hoặc chạm thì đẩy bi gần đó; bấm vào nỉ thì bi cái lăn về phía đó.
 * Chỉ để trang trí (aria-hidden). Giảm chuyển động: vẽ đứng yên. Ra khỏi màn hình hoặc ẩn tab: dừng vẽ.
 */
type Ball = { x: number; y: number; vx: number; vy: number; color: string; n: number; stripe: boolean };

const COLORS = ['#f2c230', '#3b82c4', '#d6453d', '#6b3fa0', '#e8742a', '#2f9e6e', '#8a2b2b', '#10282a'];
const FRICTION = 0.988;
const NUDGE_MS = 7000;

/** rack: vị trí cụm bi lúc đầu, tính theo tỉ lệ khung (0..1). Bỏ trống thì giữ chỗ cũ (gần đáy). */
export function PoolBalls({ rack: at }: { rack?: [number, number] } = {}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    const ctx = canvas?.getContext?.('2d');
    if (!canvas || !ctx) return;
    const still = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

    let w = 0, h = 0, r = 16, raf = 0, visible = true, lastNudge = performance.now(), lastFrame = 0;
    let balls: Ball[] = [];

    const rack = () => {
      const cx = at ? w * at[0] - r * 2.6 : w * (w < 960 ? 0.55 : 0.4), cy = at ? h * at[1] : h * 0.86;
      const out: Ball[] = [];
      let k = 0;
      for (let row = 0; row < 4; row++) {
        for (let i = 0; i <= row; i++) {
          out.push({ x: cx + row * r * 1.75, y: cy + (i - row / 2) * r * 2.02, vx: 0, vy: 0, color: COLORS[k % COLORS.length], n: k + 1, stripe: k >= 7 });
          k++;
        }
      }
      const cue: Ball = { x: w * 0.08, y: cy, vx: still ? 0 : Math.max(16, w / 70), vy: still ? 0 : -0.4, color: '#fffaf0', n: 0, stripe: false };
      return [cue, ...out];
    };

    const resize = () => {
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      w = rect.width; h = rect.height;
      canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      r = Math.max(11, Math.min(20, w / 70));
      if (!balls.length) balls = rack();
      else balls.forEach(b => { b.x = Math.min(Math.max(b.x, r), w - r); b.y = Math.min(Math.max(b.y, r), h - r); });
      draw();
    };

    // dt tính theo khung 60 Hz, để màn 120 Hz hay máy chậm vẫn lăn cùng tốc độ.
    const step = (dt: number) => {
      const drag = FRICTION ** dt;
      for (const b of balls) {
        b.x += b.vx * dt; b.y += b.vy * dt;
        b.vx *= drag; b.vy *= drag;
        if (Math.abs(b.vx) < 0.01) b.vx = 0;
        if (Math.abs(b.vy) < 0.01) b.vy = 0;
        if (b.x < r) { b.x = r; b.vx = Math.abs(b.vx) * 0.85; }
        if (b.x > w - r) { b.x = w - r; b.vx = -Math.abs(b.vx) * 0.85; }
        if (b.y < r) { b.y = r; b.vy = Math.abs(b.vy) * 0.85; }
        if (b.y > h - r) { b.y = h - r; b.vy = -Math.abs(b.vy) * 0.85; }
      }
      // Va chạm đàn hồi giữa hai bi cùng khối lượng.
      for (let i = 0; i < balls.length; i++) {
        for (let j = i + 1; j < balls.length; j++) {
          const a = balls[i], b = balls[j];
          const dx = b.x - a.x, dy = b.y - a.y;
          const dist = Math.hypot(dx, dy);
          if (dist === 0 || dist >= r * 2) continue;
          const nx = dx / dist, ny = dy / dist;
          const overlap = (r * 2 - dist) / 2;
          a.x -= nx * overlap; a.y -= ny * overlap; b.x += nx * overlap; b.y += ny * overlap;
          const rel = (a.vx - b.vx) * nx + (a.vy - b.vy) * ny;
          if (rel <= 0) continue;
          a.vx -= rel * nx; a.vy -= rel * ny; b.vx += rel * nx; b.vy += rel * ny;
        }
      }
      // Bàn đứng yên lâu thì có một bi tự lăn nhẹ, để mặt nỉ không chết hẳn.
      const now = performance.now();
      const moving = balls.some(b => Math.abs(b.vx) + Math.abs(b.vy) > 0.05);
      if (moving) lastNudge = now;
      else if (now - lastNudge > NUDGE_MS) {
        const b = balls[Math.floor(Math.random() * balls.length)];
        const angle = Math.random() * Math.PI * 2;
        b.vx = Math.cos(angle) * 3; b.vy = Math.sin(angle) * 3;
        lastNudge = now;
      }
    };

    const drawBall = (b: Ball) => {
      ctx.save();
      ctx.beginPath(); ctx.arc(b.x + r * 0.15, b.y + r * 0.25, r, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(0, 0, 0, .22)'; ctx.fill();
      ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, Math.PI * 2); ctx.clip();
      ctx.fillStyle = b.stripe ? '#fffaf0' : b.color; ctx.fillRect(b.x - r, b.y - r, r * 2, r * 2);
      if (b.stripe) { ctx.fillStyle = b.color; ctx.fillRect(b.x - r, b.y - r * 0.55, r * 2, r * 1.1); }
      if (b.n) {
        ctx.beginPath(); ctx.arc(b.x, b.y, r * 0.48, 0, Math.PI * 2); ctx.fillStyle = '#fffaf0'; ctx.fill();
        ctx.fillStyle = '#10282a'; ctx.font = `700 ${Math.round(r * 0.62)}px system-ui, sans-serif`;
        ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(String(b.n), b.x, b.y + 0.5);
      }
      ctx.beginPath(); ctx.arc(b.x - r * 0.35, b.y - r * 0.4, r * 0.28, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, .45)'; ctx.fill();
      ctx.restore();
      ctx.beginPath(); ctx.arc(b.x, b.y, r, 0, Math.PI * 2);
      ctx.lineWidth = 2; ctx.strokeStyle = '#10282a'; ctx.stroke();
    };

    function draw() {
      ctx!.clearRect(0, 0, w, h);
      balls.forEach(drawBall);
    }

    const loop = (t: number) => {
      raf = 0;
      if (!visible || document.hidden) { lastFrame = 0; return; }
      const dt = lastFrame ? Math.min(3, (t - lastFrame) / (1000 / 60)) : 1;
      lastFrame = t;
      step(dt); draw();
      raf = requestAnimationFrame(loop);
    };
    const start = () => { if (!still && !raf) raf = requestAnimationFrame(loop); };

    const push = (e: PointerEvent) => {
      if (still) return;
      const rect = canvas.getBoundingClientRect();
      const px = e.clientX - rect.left, py = e.clientY - rect.top;
      for (const b of balls) {
        const dx = b.x - px, dy = b.y - py, d = Math.hypot(dx, dy);
        if (d > 0 && d < r * 4) { b.vx += (dx / d) * 2.2; b.vy += (dy / d) * 2.2; }
      }
      start();
    };
    const shoot = (e: PointerEvent) => {
      if (still || (e.target as HTMLElement | null)?.closest('a, button, figure, input, form, .play-card')) return;
      const rect = canvas.getBoundingClientRect();
      const cue = balls[0];
      const dx = e.clientX - rect.left - cue.x, dy = e.clientY - rect.top - cue.y, d = Math.hypot(dx, dy) || 1;
      cue.vx = (dx / d) * 16; cue.vy = (dy / d) * 16;
      start();
    };

    const host = canvas.parentElement!;
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(resize) : null;
    ro?.observe(canvas);
    const io = typeof IntersectionObserver !== 'undefined'
      ? new IntersectionObserver(([entry]) => { visible = entry.isIntersecting; if (visible) start(); })
      : null;
    io?.observe(canvas);
    const onVisibility = () => { if (!document.hidden) start(); };
    document.addEventListener('visibilitychange', onVisibility);
    host.addEventListener('pointermove', push);
    host.addEventListener('pointerdown', shoot);
    resize();
    start();

    return () => {
      cancelAnimationFrame(raf);
      ro?.disconnect(); io?.disconnect();
      document.removeEventListener('visibilitychange', onVisibility);
      host.removeEventListener('pointermove', push);
      host.removeEventListener('pointerdown', shoot);
    };
  }, [at?.[0], at?.[1]]);

  return <canvas ref={canvasRef} className="pool-balls" aria-hidden="true" />;
}
