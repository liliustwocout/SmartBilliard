import { useEffect, useState } from 'react';
import { api } from '../../api';
import type { GuestWheel } from '../../api';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, ErrorState, Skeleton, useToast } from '../../ui/components';
import { PrizeRows, SAMPLE, newPrize, toDraft, toPayload, totalBp } from '../../ui/PrizeEditor';
import type { PrizeDraft } from '../../ui/PrizeEditor';

export function AdminGuestWheelPage() {
  const toast = useToast();
  const wheel = useLoad(() => api<GuestWheel>('/admin/guest-wheel'), []);
  const [rows, setRows] = useState<PrizeDraft[]>([]);
  const [on, setOn] = useState(true);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!wheel.data) return;
    setRows(wheel.data.prizes.map(toDraft));
    setOn(wheel.data.wheel_enabled);
  }, [wheel.data]);

  async function save() {
    setError('');
    const { prizes, problem } = toPayload(rows);
    if (problem) { setError(problem); return; }
    setBusy(true);
    try {
      await api('/admin/guest-wheel', { method: 'PUT', body: { wheel_enabled: on, prizes } });
      toast('success', 'Đã lưu quà quay thử.');
      wheel.reload();
    } catch (failure) { setError((failure as Error).message); } finally { setBusy(false); }
  }

  const total = totalBp(rows);
  return (
    <>
      <div className="page-head"><h1>Quà quay thử</h1></div>
      {wheel.error && <ErrorState message={wheel.error} onRetry={wheel.reload} />}
      {!wheel.data && !wheel.error && <Skeleton height={200} />}
      {wheel.data && !wheel.data.enabled && (
        <Card><p>Chế độ chơi thử đang tắt. Đặt <code>MANAGE_GUEST_VENUE_SLUG</code> trỏ tới một quán đang hoạt động rồi khởi động lại máy chủ.</p></Card>
      )}
      {wheel.data?.enabled && (
        <Card><div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <h2>{wheel.data.venue_name}</h2>
            <Badge tone={total === 10000 ? 'ok' : 'danger'}>Tổng {total / 100}%</Badge>
          </div>
          <p className="muted">Quà của vòng quay chơi thử. Khách chơi thử không bị giới hạn số quà mỗi ngày: tỷ lệ và số lượng còn quyết định kết quả. Phải có ít nhất một ô "Chúc may mắn".</p>
          <label className="row"><input type="checkbox" checked={on} onChange={e => setOn(e.target.checked)} /> Bật vòng quay</label>
          <PrizeRows rows={rows} onChange={setRows} />
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row">
            <Button onClick={() => setRows([...rows, newPrize()])} disabled={rows.length >= 12}>Thêm ô</Button>
            <Button variant="ghost" onClick={() => setRows(SAMPLE)}>Điền cấu hình mẫu</Button>
            <Button variant="primary" loading={busy} onClick={() => void save()}>Lưu quà</Button>
          </div>
        </div></Card>
      )}
    </>
  );
}
