import { useState } from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { Odometer } from './TableClock';
import { useLively } from './Effects';

/**
 * Bảng tỉ số thử trên trang giới thiệu: người xem ghi điểm cho "Bạn" và một đối thủ tên giả.
 * Ai chạm RACE trước thì thắng; Elo tính theo đúng công thức của máy chủ (apps/manage_api/rating.py)
 * với K = 24, rồi bảng xếp hạng đổi chỗ. Chỉ chạy trên trình duyệt, không gọi máy chủ, không lưu.
 */

export const RACE = 5;
const K = 24;
const MIN_ELO = 100;
const TIERS: [number, string][] = [[0, 'Tân thủ'], [950, 'Phong trào'], [1050, 'Khá'], [1150, 'Bán chuyên'], [1300, 'Cao thủ'], [1500, 'Kiện tướng']];
export const tierName = (elo: number) => [...TIERS].reverse().find(([min]) => elo >= min)![1];

/** Elo mới của hai người sau một trận, giống calculate_elo_update ở máy chủ (cùng K). */
export function eloAfter(a: number, b: number, aWon: boolean): [number, number] {
  const expA = 1 / (1 + 10 ** ((b - a) / 400));
  const dA = Math.round(K * ((aWon ? 1 : 0) - expA));
  const dB = Math.round(K * ((aWon ? 0 : 1) - (1 - expA)));
  return [Math.max(MIN_ELO, a + dA), Math.max(MIN_ELO, b + dB)];
}

type Player = { id: string; name: string; elo: number };
const START: Player[] = [
  { id: 'gold', name: 'Bi Vàng', elo: 1124 },
  { id: 'rival', name: 'Gậy Thần', elo: 1040 },
  { id: 'cush', name: 'Vua Băng Đôi', elo: 1016 },
  { id: 'you', name: 'Bạn', elo: 1000 },
  { id: 'rookie', name: 'Gà Mờ Có Võ', elo: 962 },
];

type Result = { youWon: boolean; dYou: number; dRival: number; score: string };

export function MatchDemo() {
  const live = useLively();
  const [players, setPlayers] = useState(START);
  const [score, setScore] = useState<[number, number]>([0, 0]);
  const [result, setResult] = useState<Result | null>(null);
  const you = players.find(p => p.id === 'you')!;
  const rival = players.find(p => p.id === 'rival')!;
  const ladder = [...players].sort((x, y) => y.elo - x.elo);

  const point = (side: 0 | 1) => {
    if (result) return;
    const next: [number, number] = side === 0 ? [score[0] + 1, score[1]] : [score[0], score[1] + 1];
    setScore(next);
    if (next[side] < RACE) return;
    const youWon = side === 0;
    const [nYou, nRival] = eloAfter(you.elo, rival.elo, youWon);
    setResult({ youWon, dYou: nYou - you.elo, dRival: nRival - rival.elo, score: `${next[0]}–${next[1]}` });
    setPlayers(ps => ps.map(p => (p.id === 'you' ? { ...p, elo: nYou } : p.id === 'rival' ? { ...p, elo: nRival } : p)));
  };
  const again = () => { setScore([0, 0]); setResult(null); };
  const sign = (n: number) => (n > 0 ? `+${n}` : `${n}`);

  return (
    <section className="lp-score" aria-label="Thử ghi tỷ số một trận">
      <div className="lp-score-top">
        <span className="lp-score-table">Bàn 3</span>
        <span>Ai chạm {RACE} điểm trước thắng</span>
      </div>

      <div className="lp-score-board">
        {([[you, 0], [rival, 1]] as const).map(([p, side]) => (
          <div key={p.id} className={`lp-score-side${result && (result.youWon === (side === 0)) ? ' is-win' : ''}`}>
            <p className="lp-score-name">{p.name}</p>
            <p className="lp-score-elo">Elo {p.elo}</p>
            <Odometer text={String(score[side])} className="lp-score-num" />
            <button type="button" className="btn lp-score-btn" onClick={() => point(side)} disabled={!!result}
              aria-label={`Ghi một điểm cho ${p.name}`}>+1</button>
          </div>
        ))}
        <span className="lp-score-colon" aria-hidden="true">:</span>
      </div>

      <div className="lp-score-msg" aria-live="polite">
        <AnimatePresence mode="wait" initial={false}>
          {result ? (
            <motion.div key="done" className="lp-score-result" initial={{ opacity: 0, scale: 0.9 }} animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0 }} transition={{ type: 'spring', stiffness: 380, damping: 24 }}>
              <p><strong>{result.youWon ? 'Bạn thắng' : 'Gậy Thần thắng'} {result.score}.</strong> Elo của bạn {sign(result.dYou)}, đối thủ {sign(result.dRival)}.</p>
              <button type="button" className="btn btn-primary" onClick={again}>Ván mới</button>
            </motion.div>
          ) : (
            <motion.p key="hint" className="lp-score-hint" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }}>
              Bấm +1 cho người vừa ăn điểm. Thắng nhiều ván để leo bảng.
            </motion.p>
          )}
        </AnimatePresence>
      </div>

      <ol className="lp-ladder" aria-label="Bảng xếp hạng mô phỏng">
        {ladder.map((p, i) => (
          <motion.li key={p.id} layout={live} transition={{ type: 'spring', stiffness: 420, damping: 34 }} className={p.id === 'you' ? 'is-you' : undefined}>
            <span className="lp-ladder-rank">{i + 1}</span>
            <span className="lp-ladder-name">{p.name}</span>
            <span className="lp-ladder-tier">{tierName(p.elo)}</span>
            <span className="lp-ladder-elo num">{p.elo}</span>
          </motion.li>
        ))}
      </ol>
      <p className="lp-score-note">Bản mô phỏng: đối thủ là tên giả, Elo tính theo cùng công thức của hệ thống.</p>
    </section>
  );
}
