import { useEffect, useState } from 'react';
import cameraImg from '../assets/hero/camera.webp';
import confirmImg from '../assets/hero/confirm.webp';
import hintImg from '../assets/hero/hint.webp';

const STAGES = [
  ['Camera', 'Camera quan sát từ trên cao, khoanh vùng mặt bàn và người chơi.'],
  ['Gợi ý', 'Máy gửi lời nhắc tới chủ quán: bàn này có vẻ vừa có người chơi.'],
  ['Xác nhận', 'Chủ quán xem lại rồi bấm mở bàn. Máy chỉ gợi ý, người mới là người quyết định.'],
];

const SCENES = [
  [cameraImg, 'Hình vẽ camera trên trần chiếu xuống bàn, có khung quanh bàn và người chơi'],
  [hintImg, 'Hình vẽ người đứng quầy nhận lời nhắc trên máy tính bảng'],
  [confirmImg, 'Hình vẽ người đứng quầy bấm xác nhận mở bàn trên máy tính bảng'],
];

/** Thẻ minh hoạ cách camera sẽ hỗ trợ: ảnh vẽ, ba chặng tự chuyển và bấm chọn được. */
export function AiCard() {
  const [stage, setStage] = useState(0);
  const [auto, setAuto] = useState(true);
  useEffect(() => {
    if (!auto || window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => setStage(s => (s + 1) % STAGES.length), 3200);
    return () => clearInterval(timer);
  }, [auto]);

  return (
    <figure className="landing-ai">
      <div className={`landing-ai-view stage-${stage}`}>
        {SCENES.map(([src, alt], i) => (
          <img key={src} src={src} alt={alt} width={1200} height={896} aria-hidden={stage !== i} className={stage === i ? 'on' : undefined} />
        ))}
        <span className="landing-ai-chip" key={stage} aria-hidden="true">{STAGES[stage][0]}</span>
      </div>
      <div className="landing-ai-stages" role="group" aria-label="Ba chặng hỗ trợ của camera">
        {STAGES.map(([title], i) => (
          <button key={title} type="button" aria-pressed={stage === i} onClick={() => { setStage(i); setAuto(false); }}>{title}</button>
        ))}
      </div>
      <figcaption>
        <span>{STAGES[stage][1]}</span>
        <small>Ảnh minh hoạ.</small>
      </figcaption>
    </figure>
  );
}
