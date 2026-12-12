import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { HandoverCurrent, HandoverRow } from '../../api';
import { dateTime, money } from '../../format';
import { useLoad } from '../../useLoad';
import { Badge, Button, Card, DataTable, EmptyState, ErrorState, Field, Modal, SelectField, Skeleton, useToast } from '../../ui/components';

function HandoverStatusBadge({ status, variance }: { status: HandoverRow['status']; variance: number | null }) {
  if (status === 'OPEN') return <Badge tone="info">Đang mở két</Badge>;
  if (status === 'APPROVED') return <Badge tone="ok">Đã duyệt</Badge>;
  if (status === 'FLAGGED') return <Badge tone="danger">Cần đối soát</Badge>;
  if (variance !== null && variance !== 0) return <Badge tone="warn">Chờ duyệt (lệch)</Badge>;
  return <Badge tone="ok">Đã chốt (khớp)</Badge>;
}

function varianceText(v: number | null): string {
  if (v === null) return '—';
  if (v === 0) return 'Khớp (0 ₫)';
  return v > 0 ? `Thừa +${money(v)}` : `Thiếu −${money(Math.abs(v))}`;
}

export function CashDrawerCard({ venueId, onChanged }: { venueId: number; onChanged?: () => void }) {
  const toast = useToast();
  const current = useLoad(() => api<HandoverCurrent>(`/venues/${venueId}/handovers/current`), [venueId]);
  const [openModal, setOpenModal] = useState(false);
  const [closeModal, setCloseModal] = useState(false);

  const [openingCash, setOpeningCash] = useState('');
  const [openNote, setOpenNote] = useState('');
  const [actualCash, setActualCash] = useState('');
  const [receivedBy, setReceivedBy] = useState('');
  const [closeNote, setCloseNote] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (openModal && current.data) {
      setOpeningCash(String(current.data.suggested_opening_cash_vnd));
      setOpenNote('');
      setError('');
    }
  }, [openModal, current.data]);

  useEffect(() => {
    if (closeModal && current.data?.open) {
      setActualCash(String(current.data.open.expected_drawer_cash_vnd));
      setReceivedBy('');
      setCloseNote('');
      setError('');
    }
  }, [closeModal, current.data]);

  async function submitOpen(e: FormEvent) {
    e.preventDefault();
    const val = Number(openingCash);
    if (openingCash.trim() === '' || !Number.isInteger(val) || val < 0) {
      setError('Tiền đầu ca phải là số nguyên không âm.');
      return;
    }
    setBusy(true); setError('');
    try {
      await api(`/venues/${venueId}/handovers/open`, {
        body: { opening_cash_vnd: val, note: openNote.trim() || null },
      });
      toast('success', 'Đã mở két thu ngân cho ca mới.');
      setOpenModal(false);
      current.reload();
      onChanged?.();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submitClose(e: FormEvent) {
    e.preventDefault();
    const active = current.data?.open;
    if (!active) return;
    const val = Number(actualCash);
    if (actualCash.trim() === '' || !Number.isInteger(val) || val < 0) {
      setError('Tiền mặt thực đếm phải là số nguyên không âm.');
      return;
    }
    setBusy(true); setError('');
    try {
      const closed = await api<HandoverRow>(`/venues/${venueId}/handovers/${active.id}/close`, {
        body: {
          actual_cash_vnd: val,
          received_by: receivedBy ? Number(receivedBy) : null,
          note: closeNote.trim() || null,
        },
      });
      toast('success', `Đã chốt ca két thu ngân · ${varianceText(closed.variance_vnd)}.`);
      setCloseModal(false);
      current.reload();
      onChanged?.();
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (current.error) return <Card><ErrorState message={current.error} onRetry={current.reload} /></Card>;
  if (!current.data) return <Skeleton height={120} />;

  const active = current.data.open;

  return (
    <>
      <Card>
        <div className="stack">
          <div className="row" style={{ justifyContent: 'space-between' }}>
            <div>
              <h2>Két thu ngân chung của quán</h2>
              {active ? (
                <p className="muted">Mở bởi <strong>{active.opened_by_name}</strong> lúc <span className="num">{dateTime(active.opened_at)}</span></p>
              ) : (
                <p className="muted">Hiện chưa có ca két nào đang mở. Nhập số tiền lẻ đầu két để bắt đầu theo dõi.</p>
              )}
            </div>
            {active ? (
              <Button variant="primary" onClick={() => setCloseModal(true)}>Chốt &amp; bàn giao két</Button>
            ) : (
              <Button variant="primary" onClick={() => setOpenModal(true)}>Mở két đầu ca</Button>
            )}
          </div>

          {active && (
            <>
              <div className="grid-cards" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
                <Card flat><div className="muted">Tiền đầu ca</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(active.opening_cash_vnd)}</div></Card>
                <Card flat><div className="muted">Thu tiền mặt trong ca</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(active.expected_cash_vnd)}</div></Card>
                <Card flat><div className="muted">Dự kiến trong két</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(active.expected_drawer_cash_vnd)}</div></Card>
                <Card flat><div className="muted">Chuyển khoản trong ca</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{money(active.expected_transfer_vnd)}</div></Card>
                <Card flat><div className="muted">Hoá đơn / Huỷ</div><div className="num stat" style={{ fontSize: 'var(--text-xl)' }}>{active.sessions_paid_count} / {active.sessions_voided_count}</div></Card>
              </div>
              {(active.by_cashier ?? []).length > 0 && (
                <div className="muted">
                  Chi tiết thu trong ca:{' '}
                  {(active.by_cashier ?? []).map(c => `${c.display_name} (TM ${money(c.cash)}, CK ${money(c.transfer)})`).join(' · ')}
                </div>
              )}
            </>
          )}
        </div>
      </Card>

      <Modal open={openModal} title="Mở két thu ngân đầu ca" onClose={() => setOpenModal(false)}>
        <form className="stack" onSubmit={submitOpen} noValidate>
          <Field
            label="Tiền mặt đầu két (₫)"
            inputMode="numeric"
            value={openingCash}
            onChange={e => setOpeningCash(e.target.value)}
            hint={current.data.suggested_opening_cash_vnd > 0 ? `Gợi ý theo ca trước bàn giao: ${money(current.data.suggested_opening_cash_vnd)}.` : 'Nhập số tiền lẻ/quỹ đang có trong két.'}
          />
          <Field label="Ghi chú đầu ca (tuỳ chọn)" value={openNote} onChange={e => setOpenNote(e.target.value)} />
          {error && <p className="field-error" role="alert">{error}</p>}
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <Button variant="ghost" onClick={() => setOpenModal(false)}>Huỷ</Button>
            <Button type="submit" variant="primary" loading={busy}>Xác nhận mở két</Button>
          </div>
        </form>
      </Modal>

      <Modal open={closeModal} title="Chốt & bàn giao két thu ngân" onClose={() => setCloseModal(false)}>
        {active && (
          <form className="stack" onSubmit={submitClose} noValidate>
            <dl className="credentials">
              <dt>Tiền đầu ca</dt><dd className="num">{money(active.opening_cash_vnd)}</dd>
              <dt>Thu tiền mặt trong ca</dt><dd className="num">{money(active.expected_cash_vnd)}</dd>
              <dt>Dự kiến trong két</dt><dd className="num">{money(active.expected_drawer_cash_vnd)}</dd>
              <dt>Chuyển khoản trong ca</dt><dd className="num">{money(active.expected_transfer_vnd)}</dd>
            </dl>
            <Field
              label="Tiền mặt thực đếm tại két (₫)"
              inputMode="numeric"
              value={actualCash}
              onChange={e => setActualCash(e.target.value)}
              hint="Đếm toàn bộ tiền mặt trong két (gồm tiền đầu ca + tiền thu trong ca). Nếu lệch vượt ngưỡng, hệ thống tự gửi cảnh báo Telegram cho chủ quán."
            />
            {actualCash.trim() !== '' && Number.isInteger(Number(actualCash)) && (
              <p className="muted">
                Chênh lệch tạm tính: <strong className="num">{varianceText(Number(actualCash) - active.expected_drawer_cash_vnd)}</strong>
              </p>
            )}
            <SelectField label="Bàn giao cho ca sau (tuỳ chọn)" value={receivedBy} onChange={e => setReceivedBy(e.target.value)}>
              <option value="">Chưa chọn người nhận</option>
              {current.data.operators.map(op => <option key={op.id} value={op.id}>{op.display_name}</option>)}
            </SelectField>
            <Field label="Ghi chú bàn giao" value={closeNote} onChange={e => setCloseNote(e.target.value)} placeholder="Ví dụ: Đã gửi chủ quán 1.000.000 ₫, để lại quỹ lẻ 500.000 ₫" />
            {error && <p className="field-error" role="alert">{error}</p>}
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setCloseModal(false)}>Huỷ</Button>
              <Button type="submit" variant="primary" loading={busy}>Xác nhận chốt ca</Button>
            </div>
          </form>
        )}
      </Modal>
    </>
  );
}

export function StaffHandoverTab({ venueId }: { venueId: number }) {
  const toast = useToast();
  const list = useLoad(() => api<{ items: HandoverRow[] }>(`/venues/${venueId}/handovers?limit=60`), [venueId]);
  const [reviewing, setReviewing] = useState<HandoverRow | null>(null);
  const [reviewStatus, setReviewStatus] = useState<'APPROVED' | 'FLAGGED'>('APPROVED');
  const [reviewNote, setReviewNote] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (reviewing) {
      setReviewStatus(reviewing.variance_vnd && reviewing.variance_vnd !== 0 ? 'FLAGGED' : 'APPROVED');
      setReviewNote(reviewing.review_note ?? '');
    }
  }, [reviewing]);

  async function submitReview(e: FormEvent) {
    e.preventDefault();
    if (!reviewing) return;
    setBusy(true);
    try {
      await api(`/venues/${venueId}/handovers/${reviewing.id}/review`, {
        body: { status: reviewStatus, review_note: reviewNote.trim() || null },
      });
      toast('success', reviewStatus === 'APPROVED' ? 'Đã duyệt biên bản giao ca.' : 'Đã đánh dấu cần đối soát.');
      setReviewing(null);
      list.reload();
    } catch (failure) {
      toast('error', (failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="stack">
      <CashDrawerCard venueId={venueId} onChanged={list.reload} />

      <div className="stack">
        <h2>Lịch sử giao ca két thu ngân</h2>
        {list.error ? <Card><ErrorState message={list.error} onRetry={list.reload} /></Card>
          : !list.data ? <Skeleton height={180} />
          : (
            <DataTable
              rows={list.data.items}
              rowKey={h => h.id}
              empty={<EmptyState title="Chưa có biên bản giao ca" description="Mở két đầu ca và chốt bàn giao cuối ca để theo dõi tiền mặt thu ngân." />}
              columns={[
                {
                  key: 'time',
                  header: 'Thời gian',
                  render: h => (
                    <div>
                      <div className="num">{dateTime(h.opened_at)}</div>
                      {h.closed_at && <div className="muted num">→ {dateTime(h.closed_at)}</div>}
                    </div>
                  ),
                },
                {
                  key: 'who',
                  header: 'Mở / Chốt',
                  render: h => (
                    <div>
                      <strong>{h.opened_by_name}</strong>
                      {h.closed_by_name && h.closed_by_name !== h.opened_by_name && <span> → {h.closed_by_name}</span>}
                      {h.received_by_name && <div className="muted">Giao cho: {h.received_by_name}</div>}
                    </div>
                  ),
                },
                { key: 'exp', header: 'Dự kiến két', align: 'right', render: h => <span className="num">{money(h.expected_drawer_cash_vnd)}</span> },
                { key: 'act_cash', header: 'Thực đếm', align: 'right', render: h => <span className="num">{h.actual_cash_vnd !== null ? money(h.actual_cash_vnd) : '—'}</span> },
                { key: 'var', header: 'Chênh lệch', align: 'right', render: h => <strong className="num">{varianceText(h.variance_vnd)}</strong> },
                { key: 'status', header: 'Trạng thái', render: h => <HandoverStatusBadge status={h.status} variance={h.variance_vnd} /> },
                {
                  key: 'act',
                  header: '',
                  align: 'right',
                  render: h => h.status !== 'OPEN' ? (
                    <Button size="sm" variant="ghost" onClick={() => setReviewing(h)}>
                      {h.status === 'SUBMITTED' ? 'Duyệt' : 'Xem'}
                    </Button>
                  ) : null,
                },
              ]}
            />
          )}
      </div>

      <Modal open={reviewing !== null} title="Đối soát biên bản giao ca" onClose={() => setReviewing(null)}>
        {reviewing && (
          <form className="stack" onSubmit={submitReview}>
            <dl className="credentials">
              <dt>Mở / Chốt</dt><dd>{reviewing.opened_by_name}{reviewing.closed_by_name ? ` → ${reviewing.closed_by_name}` : ''}</dd>
              <dt>Tiền đầu ca</dt><dd className="num">{money(reviewing.opening_cash_vnd)}</dd>
              <dt>Tiền mặt thu trong ca</dt><dd className="num">{money(reviewing.expected_cash_vnd)}</dd>
              <dt>Chuyển khoản trong ca</dt><dd className="num">{money(reviewing.expected_transfer_vnd)}</dd>
              <dt>Thực đếm tại két</dt><dd className="num">{reviewing.actual_cash_vnd !== null ? money(reviewing.actual_cash_vnd) : '—'}</dd>
              <dt>Chênh lệch</dt><dd className="num">{varianceText(reviewing.variance_vnd)}</dd>
              {reviewing.handover_note && <><dt>Ghi chú ca</dt><dd>{reviewing.handover_note}</dd></>}
            </dl>
            <SelectField label="Kết luận của chủ quán" value={reviewStatus} onChange={e => setReviewStatus(e.target.value as 'APPROVED' | 'FLAGGED')}>
              <option value="APPROVED">Đã duyệt (chấp nhận số liệu)</option>
              <option value="FLAGGED">Đánh dấu cần đối soát thêm</option>
            </SelectField>
            <Field label="Ghi chú duyệt (tuỳ chọn)" value={reviewNote} onChange={e => setReviewNote(e.target.value)} />
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Button variant="ghost" onClick={() => setReviewing(null)}>Đóng</Button>
              <Button type="submit" variant="primary" loading={busy}>Lưu duyệt</Button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  );
}
