import type { MascotMood } from '../api';
import guideImg from '../assets/mascot/guide.webp';
import happyImg from '../assets/mascot/happy.webp';
import headImg from '../assets/mascot/head.webp';
import pleadImg from '../assets/mascot/plead.webp';
import remindImg from '../assets/mascot/remind.webp';
import warnImg from '../assets/mascot/warn.webp';
import waveImg from '../assets/mascot/wave.webp';

const MOOD_SRC: Record<MascotMood, string> = {
  wave: waveImg,
  happy: happyImg,
  remind: remindImg,
  guide: guideImg,
  warn: warnImg,
  plead: pleadImg,
};

export function Mascot({
  mood,
  size = 'full',
  className = '',
}: {
  mood: MascotMood;
  size?: 'full' | 'head';
  className?: string;
}) {
  const src = size === 'head' ? headImg : MOOD_SRC[mood];
  return (
    <img
      src={src}
      alt=""
      aria-hidden="true"
      className={`tronvo-img tronvo-${size} ${className}`.trim()}
      draggable={false}
    />
  );
}
