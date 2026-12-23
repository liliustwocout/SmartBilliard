import { useRef, useState } from 'react';
import { motion, useMotionValueEvent, useScroll, useSpring, useTransform } from 'motion/react';
import type { CSSProperties, ReactNode } from 'react';
import type { MotionValue } from 'motion/react';
import { Art } from '../Illustrations';
import type { Item } from '../LandingParts';
import { glideTo } from '../ScrollAids';
import { useLively } from './Effects';

/* ---------- Thẻ vấn đề xếp chồng: cuộn tới đâu, trang sổ sau đè lên trang trước ---------- */

export function StackCards({ items }: { items: Item[] }) {
  const live = useLively();
  return live ? <LiveStack items={items} /> : (
    <ul className="lp-stack">
      {items.map((item, i) => <li key={item[1]} className="lp-stack-item" style={{ '--i': i } as CSSProperties}><Card item={item} /></li>)}
    </ul>
  );
}

function Card({ item: [art, title, text], style }: { item: Item; style?: Record<string, MotionValue<number> | MotionValue<string>> }) {
  return (
    <motion.article className="lp-stack-card" style={style}>
      <Art name={art} />
      <div><h3>{title}</h3><p>{text}</p></div>
    </motion.article>
  );
}

function LiveStack({ items }: { items: Item[] }) {
  const ref = useRef<HTMLUListElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end end'] });
  return (
    <ul className="lp-stack is-live" ref={ref}>
      {items.map((item, i) => <StackItem key={item[1]} item={item} i={i} n={items.length} p={scrollYProgress} />)}
    </ul>
  );
}

function StackItem({ item, i, n, p }: { item: Item; i: number; n: number; p: MotionValue<number> }) {
  const depth = n - 1 - i;
  const scale = useTransform(p, [i / n, 1], [1, 1 - depth * 0.05]);
  const filter = useTransform(p, [i / n, 1], ['brightness(1)', `brightness(${1 - depth * 0.14})`]);
  return <li className="lp-stack-item" style={{ '--i': i } as CSSProperties}><Card item={item} style={{ scale, filter }} /></li>;
}

/* ---------- Camera: khung hình ghim lại, cuộn để đi qua từng bước ---------- */

type Shot = { src: string; alt: string };

/** head (tiêu đề) nằm trong khung ghim, nên vẫn ở trên màn hình khi cuộn qua các bước. */
export function CameraStory({ items, shots, head }: { items: Item[]; shots: Shot[]; head: ReactNode }) {
  const live = useLively();
  if (live) return <LiveCamera items={items} shots={shots} head={head} />;
  return (
    <>
      <div className="lp-head lp-head-wide">{head}</div>
      <ol className="lp-cam-list">
        {items.map(([, title, text], i) => (
          <li key={title}>
            <img src={shots[i].src} alt={shots[i].alt} loading="lazy" />
            <div><span className="lp-step-no">Bước {i + 1}</span><h3>{title}</h3><p>{text}</p></div>
          </li>
        ))}
      </ol>
    </>
  );
}

function LiveCamera({ items, shots, head }: { items: Item[]; shots: Shot[]; head: ReactNode }) {
  const n = items.length;
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start start', 'end end'] });
  const [step, setStep] = useState(0);
  useMotionValueEvent(scrollYProgress, 'change', v => setStep(Math.min(n - 1, Math.max(0, Math.floor(v * n)))));
  const bar = useSpring(scrollYProgress, { stiffness: 160, damping: 30 });
  const go = (i: number) => {
    const el = ref.current;
    if (!el) return;
    const top = el.getBoundingClientRect().top + window.scrollY;
    glideTo(top + ((i + 0.5) / n) * (el.offsetHeight - window.innerHeight));
  };
  const [, title, text] = items[step];
  return (
    <div className="lp-cam" ref={ref} style={{ height: `${n * 90}svh` }}>
      <div className="lp-cam-pin">
        <div className="lp-cam-head">{head}</div>
        <figure className="lp-cam-view">
          {shots.map((s, i) => <img key={s.src} src={s.src} alt={i === step ? s.alt : ''} aria-hidden={i !== step} className={i === step ? 'on' : undefined} />)}
          <span className="lp-cam-corner tl" aria-hidden="true" /><span className="lp-cam-corner tr" aria-hidden="true" />
          <span className="lp-cam-corner bl" aria-hidden="true" /><span className="lp-cam-corner br" aria-hidden="true" />
          <figcaption>Ảnh minh hoạ</figcaption>
        </figure>
        <div className="lp-cam-text">
          <ol className="lp-cam-steps" aria-label="Các bước nhận diện bằng camera">
            {items.map(([, name], i) => (
              <li key={name}>
                <button type="button" aria-current={i === step ? 'step' : undefined} data-done={i < step || undefined} onClick={() => go(i)}>
                  <span>{i + 1}</span>{name}
                </button>
              </li>
            ))}
          </ol>
          <div className="lp-cam-bar" aria-hidden="true"><motion.span style={{ scaleX: bar }} /></div>
          {/* Không chờ chữ cũ biến mất: lướt nhanh qua lại sẽ làm chữ kẹt ở bước trước. */}
          <motion.div key={step} className="lp-cam-copy" initial={{ opacity: 0, y: 18 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.28, ease: [0.2, 0.8, 0.2, 1] }}>
            <h3>{title}</h3>
            <p>{text}</p>
          </motion.div>
        </div>
      </div>
    </div>
  );
}

/* ---------- Một lượt chơi: bi cái lăn dọc đường kẻ, chạm bước nào thì bước đó sáng ---------- */

export function CueTimeline({ items, label }: { items: Item[]; label: string }) {
  const live = useLively();
  return live ? <LiveCue items={items} label={label} /> : <CueList items={items} label={label} reached={items.length} />;
}

function CueList({ items, label, reached, rail }: { items: Item[]; label: string; reached: number; rail?: ReactNode }) {
  return (
    <div className="lp-cue">
      {rail ?? <div className="lp-cue-rail" aria-hidden="true"><span className="lp-cue-fill" /></div>}
      <ol aria-label={label}>
        {items.map(([art, title, text], i) => (
          <li key={title} data-on={i < reached || undefined}>
            <span className={`lp-cue-no b${i + 1}`} aria-hidden="true">{i + 1}</span>
            <Art name={art} />
            <div><h3>{title}</h3><p>{text}</p></div>
          </li>
        ))}
      </ol>
    </div>
  );
}

function LiveCue({ items, label }: { items: Item[]; label: string }) {
  const n = items.length;
  const ref = useRef<HTMLDivElement>(null);
  const { scrollYProgress } = useScroll({ target: ref, offset: ['start 0.7', 'end 0.6'] });
  const p = useSpring(scrollYProgress, { stiffness: 120, damping: 24 });
  const [reached, setReached] = useState(0);
  useMotionValueEvent(scrollYProgress, 'change', v => setReached(Math.min(n, Math.floor(v * (n - 1) + 1.02))));
  const top = useTransform(p, v => `${v * 100}%`);
  const rotate = useTransform(p, v => v * 900);
  const rail = (
    <div className="lp-cue-rail" aria-hidden="true">
      <motion.span className="lp-cue-fill" style={{ scaleY: p }} />
      <motion.span className="lp-cue-ball" style={{ top, rotate }} />
    </div>
  );
  return <div ref={ref}><CueList items={items} label={label} reached={reached} rail={rail} /></div>;
}
