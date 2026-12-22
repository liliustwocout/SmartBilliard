import { useState } from 'react';
import { api } from '../../api';
import { money } from '../../format';
import { PAYROLL_STATUS_LABEL, PAYROLL_STATUS_TONE, UNVERIFIED_NOTICE, monthLabel } from '../../payroll';
import type { MyPayslip } from '../../payroll';
import { useLoad } from '../../useLoad';
import { Badge, Button, ErrorState, Modal, Skeleton } from '../../ui/components';
import { PayslipLines } from './PayslipDialog';

/** Phiếu lương đã chốt của chính nhân viên đang đăng nhập. */
export function MyPayslips({ venueId }: { venueId: number }) {
  const slips = useLoad(() => api<{ items: MyPayslip[] }>(`/venues/${venueId}/my/payslips`), [venueId]);
  const [picked, setPicked] = useState<MyPayslip | null>(null);
  return (
    <div className="stack">
      <h2>Phiếu lương</h2>
      {slips.error ? <ErrorState message={slips.error} onRetry={slips.reload} />
        : !slips.data ? <Skeleton height={64} />
        : slips.data.items.length === 0 ? <p className="muted">Chưa có phiếu lương. Chủ quán chốt lương xong sẽ hiện ở đây.</p>
        : (
          <ul className="pay-list">
            {slips.data.items.map(slip => (
              <li key={slip.month}>
                <button type="button" onClick={() => setPicked(slip)}>
                  <span><strong>Tháng {monthLabel(slip.month)}</strong> <Badge tone={PAYROLL_STATUS_TONE[slip.status]}>{PAYROLL_STATUS_LABEL[slip.status]}</Badge></span>
                  <span className="num">{money(slip.net_vnd)}</span>
                </button>
              </li>
            ))}
          </ul>
        )}
      {picked && (
        <Modal open title={`Phiếu lương tháng ${monthLabel(picked.month)}`} onClose={() => setPicked(null)}
          actions={<>
            <a className="btn btn-secondary" href={`/api/venues/${venueId}/my/payslips/${picked.month}.docx`} download>Tải Word</a>
            <Button variant="primary" onClick={() => setPicked(null)}>Đóng</Button>
          </>}>
          <PayslipLines slip={picked} />
          {!picked.rules_verified && <p className="muted">{UNVERIFIED_NOTICE}.</p>}
        </Modal>
      )}
    </div>
  );
}
