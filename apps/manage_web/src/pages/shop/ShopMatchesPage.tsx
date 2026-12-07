import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { MatchView } from '../../api';
import { useAuth } from '../../auth';
import { dateTime } from '../../format';
import { GAME_LABEL, MATCH_MODE_LABEL, MATCH_STATUS_LABEL } from '../../labels';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, Skeleton, Tabs, useToast } from '../../ui/components';

export function ShopMatchesPage() {
  const { state } = useAuth();
  const toast = useToast();
  const venueId = state.status === 'ready' ? state.user.venue?.id ?? 0 : 0;
  const [filter, setFilter] = useState<'all' | 'DISPUTED' | 'ACTIVE'>('all');
  const matches = useLoad(() => api<{ items: MatchView[] }>(`/venues/${venueId}/matches`), [venueId]);

  const [resolving, setResolving] = useState<MatchView | null>(null);
  const [score1, setScore1] = useState('0');
  const [score2, setScore2] = useState('0');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    if (!resolving) return;
    setScore1(String(resolving.score1));
    setScore2(String(resolving.score2));
    setReason(resolving.dispute_reason ?? '');
    setErr('');
  }, [resolving]);

  async function resolveComplete(e: FormEvent) {
    e.preventDefault();
    if (!resolving) return;
    setBusy(true); setErr('');
    try {
      await api(`/venues/${venueId}/matches/${resolving.id}/resolve`, {
        body: { action: 'complete', score1: Number(score1), score2: Number(score2), reason },
      });
      toast('success', 'Đã chốt kết quả trận đấu.');
      setResolving(null);
      matches.reload();
    } catch (failure) { setErr((failure as Error).message); } finally { setBusy(false); }
  }

  async function resolveCancel() {
    if (!resolving) return;
    setBusy(true); setErr('');
    try {
      await api(`/venues/${venueId}/matches/${resolving.id}/resolve`, {
        body: { action: 'cancel', reason },
      });
      toast('info', 'Đã huỷ trận đấu.');
      setResolving(null);
      matches.reload();
    } catch (failure) { setErr((failure as Error).message); } finally { setBusy(false); }
  }

  const rows = (matches.data?.items ?? []).filter(m => {
    if (filter === 'DISPUTED') return m.status === 'DISPUTED';
    if (filter === 'ACTIVE') return m.status === 'WAITING' || m.status === 'IN_PROGRESS' || m.status === 'PENDING_CONFIRM';
    return true;
  });

  return (
    <div className="stack">
      <div className="page-head">
        <h1>Thi đấu QR</h1>
        <Button variant="secondary" onClick={matches.reload}>Làm mới</Button>
      </div>
      <Tabs
        label="Lọc trận đấu"
        value={filter}
        onChange={setFilter}
        tabs={[
          { id: 'all', label: 'Tất cả' },
          { id: 'DISPUTED', label: 'Cần phân xử' },
          { id: 'ACTIVE', label: 'Đang diễn ra' },
        ]}
      />
      {matches.error ? <Card><ErrorState message={matches.error} onRetry={matches.reload} /></Card>
        : !matches.data ? <Skeleton height={220} />
        : (
          <DataTable
            rows={rows}
            rowKey={m => m.id}
            empty={<EmptyState title="Chưa có trận đấu QR nào" description="In mã QR từng bàn trong mục Bàn và giá để khách quét lập trận." />}
            columns={[
              { key: 'table', header: 'Bàn', render: m => <strong>{m.table_name ?? `Bàn #${m.table_id}`}</strong> },
              {
                key: 'players',
                header: 'Cặp đấu',
                render: m => (
                  <span>
                    {m.player1?.name} <strong className="num">{m.score1} – {m.score2}</strong> {m.player2?.name ?? '(chờ)'}
                  </span>
                ),
              },
              { key: 'meta', header: 'Thể thức', render: m => `${GAME_LABEL[m.game_type]} · ${MATCH_MODE_LABEL[m.mode]}` },
              {
                key: 'status',
                header: 'Trạng thái',
                render: m => {
                  const meta = MATCH_STATUS_LABEL[m.status];
                  return <Badge tone={meta.tone}>{meta.text}</Badge>;
                },
              },
              { key: 'time', header: 'Thời gian', render: m => dateTime(m.created_at) },
              {
                key: 'act',
                header: '',
                align: 'right',
                render: m => ['WAITING', 'IN_PROGRESS', 'PENDING_CONFIRM', 'DISPUTED'].includes(m.status) ? (
                  <Button size="sm" onClick={() => setResolving(m)}>Xử lý</Button>
                ) : null,
              },
            ]}
          />
        )}

      <Modal open={resolving !== null} title="Phân xử / xử lý trận" onClose={() => setResolving(null)}>
        {resolving && (
          <form className="stack" onSubmit={resolveComplete} noValidate>
            <p><strong>{resolving.player1?.name}</strong> vs <strong>{resolving.player2?.name ?? 'Chưa có đối thủ'}</strong></p>
            {resolving.dispute_reason && <p className="notice">Ghi chú khiếu nại: {resolving.dispute_reason}</p>}
            {resolving.player2 && (
              <div className="row">
                <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${resolving.player1?.name}`} inputMode="numeric" value={score1} onChange={e => setScore1(e.target.value)} /></div>
                <div style={{ flex: '1 1 120px' }}><Field label={`Điểm ${resolving.player2?.name}`} inputMode="numeric" value={score2} onChange={e => setScore2(e.target.value)} /></div>
              </div>
            )}
            <Field label="Ghi chú quầy" value={reason} onChange={e => setReason(e.target.value)} placeholder="VD: Đã đối chiếu camera / xác nhận tại quầy" />
            {err && <p className="field-error" role="alert">{err}</p>}
            <div className="row" style={{ justifyContent: 'space-between' }}>
              <Button variant="danger" loading={busy} onClick={() => void resolveCancel()}>Huỷ trận</Button>
              <div className="row">
                <Button variant="ghost" onClick={() => setResolving(null)}>Đóng</Button>
                {resolving.player2 && <Button type="submit" variant="primary" loading={busy}>Chốt kết quả</Button>}
              </div>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
