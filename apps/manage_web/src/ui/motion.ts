import { animate, stagger } from 'animejs';

/** Có chạy hiệu ứng không: cần matchMedia (trình duyệt thật) và người dùng không chọn giảm chuyển động. */
export function lively(): boolean {
  return typeof window !== 'undefined'
    && typeof window.matchMedia === 'function'
    && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

/** Chữ bay lên rồi tan (kiểu "+5 XP" trong game). */
export function floatText(host: HTMLElement | null, text: string): void {
  if (!host || !lively()) return;
  const tag = document.createElement('span');
  tag.className = 'play-float';
  tag.textContent = text;
  host.appendChild(tag);
  animate(tag, { y: [0, -46], opacity: [1, 0], scale: [0.8, 1.15], duration: 900, ease: 'outCubic', onComplete: () => tag.remove() });
}

/** Sao bung ra quanh một điểm. */
export function starBurst(host: HTMLElement | null, count = 10): void {
  if (!host || !lively()) return;
  const stars = Array.from({ length: count }, () => {
    const s = document.createElement('span');
    s.className = 'play-star';
    s.textContent = '★';
    host.appendChild(s);
    return s;
  });
  animate(stars, {
    x: () => (Math.random() - 0.5) * 160,
    y: () => -20 - Math.random() * 70,
    rotate: () => (Math.random() - 0.5) * 360,
    scale: [0.3, 1.2],
    opacity: [1, 0],
    duration: 900,
    delay: stagger(25),
    ease: 'outExpo',
    onComplete: () => stars.forEach(s => s.remove()),
  });
}

/** Rung ngang 450 ms (dùng khi có lỗi). */
export function shake(el: HTMLElement | null): void {
  if (!el || !lively()) return;
  animate(el, { x: [0, -12, 12, -8, 8, -3, 0], duration: 450, ease: 'inOutSine' });
}

/** Nhảy lên nhẹ (dùng cho Billy). */
export function hop(el: HTMLElement | null): void {
  if (!el || !lively()) return;
  animate(el, { y: [0, -28, 0, -10, 0], rotate: [0, -8, 6, 0], scale: [1, 1.08, 0.96, 1], duration: 750, ease: 'outQuad' });
}
