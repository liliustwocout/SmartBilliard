import { useEffect, useRef, useState } from 'react';

const motionOk = () => typeof IntersectionObserver !== 'undefined' && !window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;

/**
 * Số chạy: lần đầu cuộn tới thì đếm từ 0 lên; sau đó mỗi lần giá trị đổi (chọn kỳ thanh toán) thì chạy từ số cũ sang số mới.
 * Thiếu IntersectionObserver hoặc giảm chuyển động: hiện số cuối luôn.
 */
export function CountUp({ value, from = 0 }: { value: number; from?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const [shown, setShown] = useState(value);
  const shownRef = useRef(value);
  const latest = useRef(value);
  const seen = useRef(false);
  const raf = useRef(0);
  latest.current = value;

  const run = (from: number, to: number, ms: number) => {
    cancelAnimationFrame(raf.current);
    const t0 = performance.now();
    const tick = (t: number) => {
      const k = Math.min(1, Math.max(0, (t - t0) / ms));
      // Chỉ làm tròn nghìn khi đang chạy số tiền lớn; điểm nhỏ phải giữ đúng giá trị.
      const step = k < 1 && Math.abs(to) >= 10_000 ? 1000 : 1;
      const v = Math.round((from + (to - from) * (1 - (1 - k) ** 3)) / step) * step;
      shownRef.current = v;
      setShown(v);
      if (k < 1) raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  useEffect(() => {
    const el = ref.current;
    if (!el || !motionOk()) { seen.current = true; return; }
    shownRef.current = from;
    setShown(from);
    const io = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      io.disconnect();
      seen.current = true;
      run(from, latest.current, from ? 1400 : 1100);
    }, { threshold: 0.6 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf.current); };
  }, []);

  useEffect(() => {
    if (!seen.current) return;
    if (!motionOk()) { shownRef.current = value; setShown(value); return; }
    run(shownRef.current, value, 700);
  }, [value]);

  return <span ref={ref}>{shown.toLocaleString('vi-VN')}</span>;
}
