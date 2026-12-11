import Lenis from 'lenis';
import 'lenis/dist/lenis.css';
import { useEffect, useState } from 'react';

const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/** Theo dõi cuộn: tiến độ đọc, mục đang xem và có nên hiện nút lên đầu trang. */
export function useScrollState(ids: string[]) {
  const [state, setState] = useState({ progress: 0, active: '', far: false });
  useEffect(() => {
    const update = () => {
      const doc = document.documentElement;
      const max = doc.scrollHeight - window.innerHeight;
      let active = '';
      for (const id of ids) {
        const top = document.getElementById(id)?.getBoundingClientRect().top;
        if (top !== undefined && top < window.innerHeight * 0.4) active = id;
      }
      const next = { progress: max > 0 ? Math.min(1, doc.scrollTop / max) : 0, active, far: doc.scrollTop > 700 };
      setState(prev => prev.progress === next.progress && prev.active === next.active && prev.far === next.far ? prev : next);
    };
    update();
    window.addEventListener('scroll', update, { passive: true });
    return () => window.removeEventListener('scroll', update);
  }, [ids]);
  return state;
}

let lenis: Lenis | null = null;
const easeInOut = (t: number) => t < 0.5 ? 4 * t * t * t : 1 - (-2 * t + 2) ** 3 / 2;

/** Cuộn có quán tính cho con lăn chuột. Cảm ứng giữ cuộn gốc của máy; giảm chuyển động thì tắt hẳn. */
export function useSmoothScroll() {
  useEffect(() => {
    if (typeof window.matchMedia !== 'function' || typeof ResizeObserver === 'undefined' || still()) return;
    lenis = new Lenis({ autoRaf: true, lerp: 0.08, wheelMultiplier: 1.1 });
    return () => { lenis?.destroy(); lenis = null; };
  }, []);
}

/** Nhảy tới một vị trí: tăng tốc rồi hãm dần. */
function glide(target: HTMLElement | number) {
  if (lenis) lenis.scrollTo(target, { duration: 1.1, easing: easeInOut });
  else if (typeof target === 'number') window.scrollTo?.({ top: target, behavior: still() ? 'auto' : 'smooth' });
  else target.scrollIntoView?.({ behavior: still() ? 'auto' : 'smooth' });
}

// Trang dùng định tuyến bằng "#", nên cuộn bằng code thay vì liên kết neo.
export const jumpTo = (id: string) => { const el = document.getElementById(id); if (el) glide(el); };
export const toTop = () => glide(0);
export const glideTo = (y: number) => glide(y);

const REVEAL_LISTS = ['.menu', '.plan', '.landing-steps', '.timeline', '.plans', '.landing-faq', '.landing-pipe', '.ledger-list', '.facts', '.landing-prize-list'];

/**
 * Hiện dần từng phần khi cuộn tới: tiêu đề lộ ra, các mục trong danh sách lần lượt trồi lên.
 * Chỉ bật khi có IntersectionObserver và người dùng không chọn giảm chuyển động; nếu không, mọi thứ hiện sẵn.
 */
export function useSectionReveal(root: { current: HTMLElement | null }) {
  useEffect(() => {
    const el = root.current;
    if (!el || still() || typeof IntersectionObserver === 'undefined') return;
    const sections = Array.from(el.querySelectorAll<HTMLElement>('.landing-section, .landing-foot'));
    for (const section of sections) {
      for (const list of section.querySelectorAll<HTMLElement>(REVEAL_LISTS.join(','))) {
        Array.from(list.children).forEach((child, i) => (child as HTMLElement).style.setProperty('--i', String(i)));
      }
    }
    el.dataset.anim = 'on';
    const io = new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        (entry.target as HTMLElement).dataset.in = '';
        io.unobserve(entry.target);
      }
    }, { rootMargin: '0px 0px -12% 0px', threshold: 0.05 });
    sections.forEach(s => io.observe(s));
    return () => { io.disconnect(); delete el.dataset.anim; };
  }, [root]);
}
