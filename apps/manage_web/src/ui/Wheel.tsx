import { useEffect, useRef, useState } from 'react';
import type { WheelPrizePublic } from '../api';

const COLORS = ['#f2c230', '#3b82c4', '#d6453d', '#2f9e6e', '#e8812c', '#5b3a8c', '#0e6b6b', '#8a2d2d'];
const SIZE = 300;
const R = 140;
const HUB_R = 30; // chừa chỗ cho nút tâm
const RIM = 340; // khung viền gỗ (lớn hơn đĩa)
const RIM_C = RIM / 2;
const BULBS = 24;

function polar(angle: number, radius: number, center = SIZE / 2): [number, number] {
  const rad = ((angle - 90) * Math.PI) / 180;
  return [center + radius * Math.cos(rad), center + radius * Math.sin(rad)];
}

/** Chữ chạy dọc theo bán kính và luôn đọc được (không bị lộn ngược ở nửa dưới vòng). */
function labelAngle(mid: number): number {
  return mid < 180 ? mid - 90 : mid + 90;
}

function splitLabel(name: string): string[] {
  const clean = name.trim();
  if (clean.length <= 9 || !clean.includes(' ')) return [clean];
  const words = clean.split(/\s+/);
  let best = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i += 1) {
    const first = words.slice(0, i).join(' ').length;
    const second = words.slice(i).join(' ').length;
    const diff = Math.abs(first - second);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return [words.slice(0, best).join(' '), words.slice(best).join(' ')];
}

/** Vòng quay: các ô chia đều để dễ nhìn (tỷ lệ thật hiển thị ở bảng bên cạnh). Đích dừng do máy chủ quyết định
 *  (`targetIndex`); component chỉ chạy hoạt ảnh tới đúng ô đó. */
export function Wheel({ prizes, targetIndex, spinning, onDone, spinId, onSpin, hubLabel = 'Quay', hubDisabled = false }:
  { prizes: WheelPrizePublic[]; targetIndex: number | null; spinning: boolean; onDone: () => void;
    /** Đổi giá trị này để quay lại dù trúng đúng ô cũ (trang quay thử). Bỏ trống: quay khi targetIndex đổi. */
    spinId?: number;
    /** Có thì bấm vào vòng hoặc nút QUAY ở tâm để quay. */
    onSpin?: () => void; hubLabel?: string; hubDisabled?: boolean }) {
  const [rotation, setRotation] = useState(0);
  const lastTarget = useRef<number | null>(null);
  const slice = 360 / Math.max(1, prizes.length);

  useEffect(() => {
    const key = spinId ?? targetIndex;
    if (targetIndex === null || key === lastTarget.current) return;
    lastTarget.current = key;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    const landing = 360 - (targetIndex + 0.5) * slice; // kim chỉ ở đỉnh vòng
    setRotation(previous => Math.ceil(previous / 360) * 360 + (reduced ? 0 : 5 * 360) + landing);
    const timer = setTimeout(onDone, reduced ? 50 : 4200);
    return () => clearTimeout(timer);
  }, [targetIndex, spinId, slice, onDone]);

  const bulbs = Array.from({ length: BULBS }, (_, i) => polar((i / BULBS) * 360, R + 16, RIM_C));
  return (
    <div className={`wheel${onSpin ? ' wheel-live' : ''}`} aria-busy={spinning || undefined}>
      {/* Viền gỗ đứng yên với đèn chạy quanh, như bảng quay ở hội chợ */}
      <svg className="wheel-rim" viewBox={`0 0 ${RIM} ${RIM}`} aria-hidden="true">
        <circle cx={RIM_C} cy={RIM_C} r={R + 22} fill="#6b3f23" stroke="#10282a" strokeWidth="4" />
        <circle cx={RIM_C} cy={RIM_C} r={R + 10} fill="none" stroke="#8d5a35" strokeWidth="6" />
        {bulbs.map(([x, y], i) => <circle key={i} className={`wheel-bulb ${i % 2 ? 'odd' : 'even'}`} cx={x} cy={y} r="4.2" />)}
      </svg>
      <div className="wheel-pointer" aria-hidden="true" />
      <svg viewBox={`0 0 ${SIZE} ${SIZE}`} role="img" aria-label={`Vòng quay may mắn gồm ${prizes.length} ô`}
        style={{ transform: `rotate(${rotation}deg)` }} className="wheel-disc" onClick={spinning || hubDisabled ? undefined : onSpin}>
        <defs>
          <radialGradient id="wheel-shine" cx="50%" cy="40%" r="60%">
            <stop offset="0%" stopColor="#fff" stopOpacity=".28" />
            <stop offset="70%" stopColor="#fff" stopOpacity="0" />
          </radialGradient>
        </defs>
        <circle cx={SIZE / 2} cy={SIZE / 2} r={R + 3} fill="#fff3d6" />
        {prizes.map((prize, i) => {
          const a0 = i * slice, a1 = (i + 1) * slice, mid = (i + 0.5) * slice;
          const [ox1, oy1] = polar(a0, R);
          const [ox2, oy2] = polar(a1, R);
          const [ix1, iy1] = polar(a1, HUB_R);
          const [ix2, iy2] = polar(a0, HUB_R);
          const large = slice > 180 ? 1 : 0;
          const [tx, ty] = polar(mid, R * 0.52);
          const [cx, cy] = polar(mid, R * 0.86);
          const lines = splitLabel(prize.name);
          const lineHeight = 13;
          const startDy = lines.length === 1 ? 0 : -((lines.length - 1) * lineHeight) / 2;
          const color = COLORS[i % COLORS.length];
          const ink = i % COLORS.length === 0 ? '#10282a' : '#fff';
          return (
            <g key={prize.id}>
              <path d={`M ${ox1} ${oy1} A ${R} ${R} 0 ${large} 1 ${ox2} ${oy2} L ${ix1} ${iy1} A ${HUB_R} ${HUB_R} 0 ${large} 0 ${ix2} ${iy2} Z`}
                fill={color} stroke="#fff3d6" strokeWidth="5" strokeLinejoin="round" />
              <g transform={`translate(${cx} ${cy}) rotate(${mid})`} fill="none" stroke={ink} strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round">
                <PrizeIcon kind={prize.kind} color={ink} />
              </g>
              <text x={tx} y={ty} textAnchor="middle" dominantBaseline="middle" fontSize="12.5" fontWeight="700" fill={ink}
                transform={`rotate(${labelAngle(mid)} ${tx} ${ty})`}>
                {lines.map((line, lineIdx) => (
                  <tspan key={lineIdx} x={tx} dy={lineIdx === 0 ? startDy : lineHeight}>{line}</tspan>
                ))}
              </text>
            </g>
          );
        })}
        <circle cx={SIZE / 2} cy={SIZE / 2} r={R} fill="url(#wheel-shine)" pointerEvents="none" />
      </svg>
      {onSpin
        ? <button type="button" className="wheel-hub" onClick={onSpin} disabled={spinning || hubDisabled} aria-label={hubLabel}><span>QUAY</span></button>
        : <div className="wheel-hub" aria-hidden="true"><span>8</span></div>}
    </div>
  );
}

/** Icon nhỏ theo loại quà, vẽ quanh gốc (0,0), cao khoảng 18px. */
function PrizeIcon({ kind, color }: { kind: WheelPrizePublic['kind']; color: string }) {
  if (kind === 'points') return <path d="M0 -9 L2.6 -2.8 L9.2 -2.6 L4 1.6 L5.8 8.2 L0 4.4 L-5.8 8.2 L-4 1.6 L-9.2 -2.6 L-2.6 -2.8 Z" fill={color} stroke="none" />;
  if (kind === 'discount_vnd') return <><path d="M-8 -3 L-3 -8 L8 -8 L8 3 L3 8 Z" /><circle cx="3.5" cy="-3.5" r="1.6" fill={color} stroke="none" /></>;
  if (kind === 'free_minutes') return <><circle r="8.2" /><path d="M0 -4.5 V0 L3.4 2.2" /></>;
  if (kind === 'gift') return <><rect x="-8" y="-3" width="16" height="11" /><path d="M-9 -3 H9 M0 -3 V8 M0 -3 C-2 -9 -8 -8 -5 -4 M0 -3 C2 -9 8 -8 5 -4" /></>;
  return <><circle cx="-3.6" cy="-3.6" r="3.4" fill={color} stroke="none" /><circle cx="3.6" cy="-3.6" r="3.4" fill={color} stroke="none" />
    <circle cx="-3.6" cy="3.6" r="3.4" fill={color} stroke="none" /><circle cx="3.6" cy="3.6" r="3.4" fill={color} stroke="none" /><path d="M0 0 L3 9" /></>;
}
