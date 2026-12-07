import { useEffect, useRef, useState } from 'react';
import type { WheelPrizePublic } from '../api';
import { Fireworks } from './Fireworks';
import { Wheel } from './Wheel';

const IDLE_MS = 40000; // một vòng chậm khi để yên
const SPIN_MS = 3600;
const noop = () => {};

/**
 * Vòng quay trên trang giới thiệu: tự xoay chậm, bấm vào thì quay nhanh vài vòng rồi chậm lại.
 * Chỉ để xem, không chọn quà (quà thật do máy chủ quyết định khi chơi thử). Giảm chuyển động: đứng yên.
 */
export function LandingWheel({ prizes }: { prizes: WheelPrizePublic[] }) {
  const box = useRef<HTMLButtonElement>(null);
  const angle = useRef(0);
  const anim = useRef<Animation | null>(null);
  const [busy, setBusy] = useState(false);
  const [cheers, setCheers] = useState(0);

  const disc = () => box.current?.querySelector<SVGElement>('.wheel-disc') ?? null;
  const still = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

  // Góc hiện tại của hoạt ảnh đang chạy, để chuyển giữa xoay chậm và quay nhanh không bị giật.
  const current = () => {
    const a = anim.current;
    if (!a || a.currentTime === null) return angle.current;
    const effect = a.effect as KeyframeEffect | null;
    const frames = effect?.getKeyframes?.();
    if (!frames || frames.length < 2) return angle.current;
    const from = parseFloat(String(frames[0].rotate)), to = parseFloat(String(frames[frames.length - 1].rotate));
    const progress = effect?.getComputedTiming().progress ?? 0;
    return from + (to - from) * progress;
  };

  const idle = () => {
    const el = disc();
    if (!el?.animate || still()) return;
    const from = angle.current % 360;
    anim.current = el.animate([{ rotate: `${from}deg` }, { rotate: `${from + 360}deg` }], { duration: IDLE_MS, iterations: Infinity });
  };

  useEffect(() => {
    idle();
    return () => anim.current?.cancel();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [prizes.length]);

  const spin = () => {
    const el = disc();
    if (busy || !el?.animate || still()) return;
    const from = current();
    anim.current?.cancel();
    const to = from + 4 * 360 + Math.random() * 360;
    setBusy(true);
    const a = el.animate([{ rotate: `${from}deg` }, { rotate: `${to}deg` }], { duration: SPIN_MS, easing: 'cubic-bezier(.12, .7, .15, 1)', fill: 'forwards' });
    anim.current = a;
    a.onfinish = () => { angle.current = to; a.cancel(); setBusy(false); setCheers(c => c + 1); idle(); };
  };

  return (
    <div className="landing-wheel-wrap">
      <button type="button" ref={box} className="landing-wheel" onClick={spin} aria-label="Bấm để quay thử vòng quay" disabled={busy}>
        <Wheel prizes={prizes} targetIndex={null} spinning={busy} onDone={noop} />
      </button>
      <Fireworks trigger={cheers} />
    </div>
  );
}
