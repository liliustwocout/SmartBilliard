import { FEATURE_LABEL, FEATURE_PLAN, PLAN_LABEL } from '../plans';
import type { Feature } from '../plans';
import { Card } from './components';

/** Thay cho trang thuộc gói cao hơn gói hiện tại của quán. */
export function UpgradeCard({ feature, customer = false }: { feature: Feature; customer?: boolean }) {
  const plan = PLAN_LABEL[FEATURE_PLAN[feature]];
  return (
    <Card className="upgrade-card">
      <div className="stack">
        <span className="upgrade-badge">Gói {plan}</span>
        <h1>{FEATURE_LABEL[feature]}</h1>
        {customer ? (
          <p className="muted">Quán chưa mở tính năng này. Bạn vẫn xem được lịch sử chơi của mình.</p>
        ) : (
          <p className="muted">Tính năng này thuộc gói {plan}. Liên hệ SmartBilliard để nâng cấp; dữ liệu cũ của quán vẫn được giữ nguyên.</p>
        )}
        <a className="btn btn-secondary" href="#/">{customer ? 'Về trang chủ' : 'Về quầy'}</a>
      </div>
    </Card>
  );
}
