import { useEffect, useRef } from 'react';

const COLORS = ['#f2c230', '#3b82c4', '#d6453d', '#2f9e6e', '#e8742a', '#ffffff'];

/**
 * Pháo hoa chúc mừng: mỗi lần `trigger` tăng thì bắn vài chùm hạt từ trên vòng quay, rơi theo trọng lực rồi tắt dần.
 * Chỉ trang trí (aria-hidden). Giảm chuyển động hoặc không có canvas: không bắn.
 */
export function Fireworks({ trigger }: { trigger: number }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    if (!trigger) return;
    const canvas = ref.current;
    const ctx = canvas?.getContext?.('2d');
    if (!canvas || !ctx || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const rect = canvas.getBoundingClientRect();
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(rect.width * dpr); canvas.height = Math.round(rect.height * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const w = rect.width, h = rect.height;

    type P = { x: number; y: number; vx: number; vy: number; life: number; color: string; size: number };
    const parts: P[] = [];
    const burst = (x: number, y: number) => {
      const color = COLORS[Math.floor(Math.random() * COLORS.length)];
      for (let i = 0; i < 46; i++) {
        const a = (Math.PI * 2 * i) / 46 + Math.random() * 0.2;
        const speed = 2.2 + Math.random() * 3.2;
        parts.push({ x, y, vx: Math.cos(a) * speed, vy: Math.sin(a) * speed, life: 1, color: Math.random() < 0.3 ? '#fff3d6' : color, size: 2 + Math.random() * 2.5 });
      }
    };
    // Ba chùm nổ lệch nhau một chút về thời gian và vị trí.
    const shots = [[0.5, 0.28, 0], [0.22, 0.38, 220], [0.78, 0.34, 420], [0.5, 0.18, 650]] as const;
    const timers = shots.map(([fx, fy, delay]) => setTimeout(() => burst(w * fx, h * fy), delay));

    let raf = 0, last = performance.now();
    const t0 = last;
    const loop = (t: number) => {
      const dt = Math.min(3, (t - last) / (1000 / 60)); last = t;
      ctx.clearRect(0, 0, w, h);
      for (const p of parts) {
        p.vy += 0.06 * dt; p.vx *= 0.985 ** dt; p.vy *= 0.985 ** dt;
        p.x += p.vx * dt; p.y += p.vy * dt; p.life -= 0.012 * dt;
        if (p.life <= 0) continue;
        ctx.globalAlpha = Math.max(0, p.life);
        ctx.fillStyle = p.color;
        ctx.beginPath(); ctx.arc(p.x, p.y, p.size * (0.6 + p.life * 0.4), 0, Math.PI * 2); ctx.fill();
      }
      ctx.globalAlpha = 1;
      if (t - t0 < 3200) raf = requestAnimationFrame(loop);
      else ctx.clearRect(0, 0, w, h);
    };
    raf = requestAnimationFrame(loop);
    return () => { timers.forEach(clearTimeout); cancelAnimationFrame(raf); ctx.clearRect(0, 0, w, h); };
  }, [trigger]);

  return <canvas ref={ref} className="fireworks" aria-hidden="true" />;
}
