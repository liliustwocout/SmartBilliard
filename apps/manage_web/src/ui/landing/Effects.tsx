import { useEffect, useRef } from 'react';
import type { PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import {
  animate, motion, useAnimationFrame, useInView, useMotionValue, useReducedMotion, useScroll, useSpring, useTransform, useVelocity,
} from 'motion/react';
import type { MotionValue } from 'motion/react';
import { lively } from '../motion';

/** Có chạy hiệu ứng theo cuộn không: trình duyệt thật và người dùng không chọn giảm chuyển động. */
export function useLively() {
  const reduce = useReducedMotion();
  return lively() && !reduce && typeof IntersectionObserver !== 'undefined';
}

/** Tiêu đề: từng chữ trồi lên khỏi một khe khi cuộn tới. Theo dõi cả dòng (chữ bị khe che nên không tự biết mình đã vào màn). */
const RISE = {
  hide: { y: '145%', rotate: 4 },
  show: (i: number) => ({ y: '0%', rotate: 0, transition: { duration: 0.8, delay: i * 0.05, ease: [0.2, 0.8, 0.2, 1] as const } }),
};

export function RiseWords({ text }: { text: string }) {
  const live = useLively();
  if (!live) return <>{text}</>;
  return (
    <motion.span className="lp-rise" initial="hide" whileInView="show" viewport={{ once: true, amount: 0.5 }}>
      {text.split(' ').map((word, i) => (
        <span key={i}>
          <span className="lp-mask"><motion.span className="lp-mask-in" variants={RISE} custom={i}>{word}</motion.span></span>{' '}
        </span>
      ))}
    </motion.span>
  );
}

/**
 * Đoạn chữ sáng dần từng từ. Vừa lướt tới là tự sáng hết trong 3 giây;
 * cuộn nhanh hơn thì chữ sáng theo vị trí cuộn (lấy bên nào đi trước).
 */
const AUTO_SECONDS = 3;

export function ScrollWords({ text, className }: { text: string; className?: string }) {
  const live = useLively();
  if (!live) return <p className={className}>{text}</p>;
  return <LiveWords text={text} className={className} />;
}

function LiveWords({ text, className }: { text: string; className?: string }) {
  const ref = useRef<HTMLParagraphElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.85', 'end 0.5'] });
  const timed = useMotionValue(0);
  const seen = useInView(ref, { once: true, amount: 0.3 });
  useEffect(() => {
    if (!seen) return;
    const run = animate(timed, 1, { duration: AUTO_SECONDS, ease: 'linear' });
    return () => run.stop();
  }, [seen, timed]);
  const progress = useTransform(() => Math.max(timed.get(), scrollYProgress.get()));
  const words = text.split(' ');
  const n = words.length;
  return (
    <p ref={ref} className={className}>
      {words.map((w, i) => <Word key={i} p={progress} from={i / n} to={Math.min(1, (i + 1) / n + 0.06)}>{w}</Word>)}
    </p>
  );
}

function Word({ p, from, to, children }: { p: MotionValue<number>; from: number; to: number; children: string }) {
  const opacity = useTransform(p, [from, to], [0.16, 1]);
  return <><motion.span style={{ opacity }}>{children}</motion.span>{' '}</>;
}

/** Băng chữ chạy ngang; cuộn trang nhanh thì chạy nhanh theo, cuộn ngược thì đổi chiều. */
export function Marquee({ items }: { items: string[] }) {
  const live = useLively();
  const row = (hidden: boolean) => (
    <ul className="lp-marquee-row" aria-hidden={hidden || undefined}>
      {items.map((item, i) => (
        <li key={item}><span className={`lp-mini-ball b${(i % 8) + 1}`} aria-hidden="true">{(i % 15) + 1}</span>{item}</li>
      ))}
    </ul>
  );
  return (
    <div className="lp-marquee">
      {live ? <LiveTrack>{row(false)}{row(true)}</LiveTrack> : <div className="lp-marquee-track">{row(false)}</div>}
    </div>
  );
}

function LiveTrack({ children }: { children: ReactNode }) {
  const x = useMotionValue(0);
  const { scrollY } = useScroll();
  const velocity = useSpring(useVelocity(scrollY), { damping: 50, stiffness: 400 });
  const boost = useTransform(velocity, [-1000, 0, 1000], [-4, 0, 4], { clamp: false });
  const dir = useRef(-1);
  useAnimationFrame((_, delta) => {
    const b = boost.get();
    if (b < -0.05) dir.current = 1; else if (b > 0.05) dir.current = -1;
    let next = x.get() + dir.current * (2.2 + Math.abs(b) * 2.2) * (delta / 1000);
    if (next <= -50) next += 50; else if (next > 0) next -= 50;
    x.set(next);
  });
  const translate = useTransform(x, v => `${v}%`);
  return <motion.div className="lp-marquee-track" style={{ x: translate }}>{children}</motion.div>;
}

/** Nút bị hút nhẹ theo con trỏ chuột (không áp dụng cho cảm ứng). */
export function Magnetic({ children }: { children: ReactNode }) {
  const live = useLively();
  const ref = useRef<HTMLSpanElement>(null);
  const x = useSpring(0, { stiffness: 260, damping: 18 });
  const y = useSpring(0, { stiffness: 260, damping: 18 });
  if (!live) return <span className="lp-magnet">{children}</span>;
  const move = (e: ReactPointerEvent) => {
    if (e.pointerType !== 'mouse' || !ref.current) return;
    const r = ref.current.getBoundingClientRect();
    x.set((e.clientX - (r.left + r.width / 2)) * 0.3);
    y.set((e.clientY - (r.top + r.height / 2)) * 0.4);
  };
  const leave = () => { x.set(0); y.set(0); };
  return <motion.span ref={ref} className="lp-magnet" style={{ x, y }} onPointerMove={move} onPointerLeave={leave}>{children}</motion.span>;
}

/** Vệt sáng đi theo con trỏ trên thẻ (CSS đọc --mx, --my). */
export function spot(e: ReactPointerEvent<HTMLElement>) {
  const el = e.currentTarget;
  const r = el.getBoundingClientRect();
  el.style.setProperty('--mx', `${e.clientX - r.left}px`);
  el.style.setProperty('--my', `${e.clientY - r.top}px`);
}

/** Chữ thương hiệu khổng lồ ở chân trang: từng ký tự bật lên khi cuộn tới. */
const POP = {
  hide: { y: '105%' },
  show: (i: number) => ({ y: '0%', transition: { type: 'spring' as const, stiffness: 220, damping: 20, delay: i * 0.035 } }),
};

export function BigWord() {
  const live = useLively();
  const parts: [string, string][] = [['Smart', 'lp-big-smart'], ['Billiard', 'lp-big-billiard']];
  let k = 0;
  const body = parts.map(([word, cls]) => (
    <span key={word} className={cls}>
      {word.split('').map(ch => {
        const i = k++;
        return live
          ? <motion.span key={i} className="lp-big-ch" variants={POP} custom={i}>{ch}</motion.span>
          : <span key={i} className="lp-big-ch">{ch}</span>;
      })}
    </span>
  ));
  return live
    ? <motion.p className="lp-big" aria-hidden="true" initial="hide" whileInView="show" viewport={{ once: true, amount: 0.3 }}>{body}</motion.p>
    : <p className="lp-big" aria-hidden="true">{body}</p>;
}
