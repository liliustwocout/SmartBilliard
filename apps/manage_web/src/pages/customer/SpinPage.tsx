import { useRef, useState } from 'react';
import { api } from '../../api';
import type { GameState, SpinResultView } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { useMascotMuted } from '../../mascotPrefs';
import { useLoad } from '../../useLoad';
import { Button, Card, EmptyState, ErrorState, Skeleton } from '../../ui/components';
import { Wheel } from '../../ui/Wheel';
import { WinOverlay } from '../../ui/WinOverlay';
import { prizeText } from './prize';

/** Vòng quay may mắn. Không hiển thị tỷ lệ trúng: khách chỉ thấy các phần thưởng và kết quả máy chủ trả về. */
export function SpinPage() {
  const { state } = useAuth();
  const [muted] = useMascotMuted();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const isGuest = Boolean(state.status === 'ready' && state.user.is_guest);
  const game = useLoad(() => api<GameState>(`/venues/${venueId}/my/game`), [venueId]);
  const [spinning, setSpinning] = useState<{ ticketId: number; result: SpinResultView | null } | null>(null);
  const [revealed, setRevealed] = useState<SpinResultView | null>(null);
  const [spinError, setSpinError] = useState('');
  const spinningRef = useRef(false);

  async function startSpin(ticketId: number) {
    if (spinningRef.current || spinning !== null) return;
    spinningRef.current = true;
    setSpinError(''); setSpinning({ ticketId, result: null });
    try {
      const result = await api<SpinResultView>(`/venues/${venueId}/my/spins/${ticketId}/spin`, { method: 'POST', body: {} });
      setSpinning({ ticketId, result });
    } catch (failure) { spinningRef.current = false; setSpinning(null); setSpinError((failure as Error).message); game.reload(); }
  }

  function finishSpin() {
    if (spinning?.result) setRevealed(spinning.result);
    spinningRef.current = false;
    setSpinning(null);
    game.reload();
  }

  if (game.error && !game.data) return <Card><ErrorState message={game.error} onRetry={game.reload} /></Card>;
  const data = game.data;
  if (!data) return <Skeleton height={380} />;
  const target = spinning?.result?.prize_index ?? null;
  const lucky = revealed !== null && revealed.prize.kind !== 'nothing';

  return (
    <>
      <div className="page-title"><h1>Vòng quay may mắn</h1><span className="chip-count num">{data.tickets.length} lượt</span></div>
      {!data.wheel.enabled ? <Card><EmptyState title="Vòng quay đang tạm tắt" description="Vòng quay của quán đang tạm tắt." /></Card> : (
        <Card className="spin-stage">
          <Wheel prizes={data.wheel.prizes} targetIndex={target} spinning={spinning !== null} onDone={finishSpin}
            onSpin={data.tickets.length > 0 ? () => void startSpin(data.tickets[0].id) : undefined}
            hubDisabled={spinning !== null} hubLabel="Quay vòng may mắn" />
          {data.tickets.length > 0
            ? <Button variant="primary" size="lg" block disabled={spinning !== null} onClick={() => { if (spinning === null) void startSpin(data.tickets[0].id); }}>Quay ({data.tickets.length} lượt)</Button>
            : (
              <p className="muted" style={{ textAlign: 'center' }}>
                {isGuest
                  ? 'Bạn chưa có lượt quay. Giả lập thêm ngày check-in ở trang chủ để nhận lượt.'
                  : 'Bạn chưa có lượt quay. Check-in mỗi ngày để nhận lượt.'}{' '}
                <a href="#/">Về trang chủ</a>
              </p>
            )}
          {spinError && <p className="field-error" role="alert">{spinError}</p>}
          <p className="muted" style={{ textAlign: 'center' }}>Phần thưởng chỉ dùng tại quán, không quy đổi thành tiền.</p>
        </Card>
      )}

      {revealed !== null && (
        <WinOverlay
          prize={prizeText(revealed.prize.kind, revealed.prize.value, revealed.prize.name)}
          lucky={lucky}
          title={lucky ? 'Chúc mừng bạn!' : 'Lần này chưa may mắn'}
          prizeTestId="prize-result"
          secondary={{ href: '#/my/wallet', label: 'Xem ví' }}
          showMascot={!muted}
          onClose={() => setRevealed(null)}
        >
          {revealed.voucher && <p>Mã voucher: <strong className="num voucher-code">{revealed.voucher.code}</strong><br /><span className="muted">Dùng trước {dateTime(revealed.voucher.expires_at)}</span></p>}
          {revealed.prize.kind === 'points' && <p className="muted">Tổng điểm của bạn: {revealed.points}.</p>}
          {revealed.prize.kind === 'gift' && <p className="muted">Đưa màn hình này cho nhân viên quầy để nhận quà.</p>}
          {revealed.prize.kind === 'nothing' && (
            <p className="muted">
              {isGuest
                ? 'Về trang chủ giả lập thêm một ngày check-in để quay tiếp.'
                : 'Mai bạn check-in để nhận thêm lượt quay nhé.'}
            </p>
          )}
        </WinOverlay>
      )}
    </>
  );
}
