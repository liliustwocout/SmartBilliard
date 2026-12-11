import { useAuth } from '../auth';
import { snoozedIds, useMascotMuted, venueDay } from '../mascotPrefs';
import { useHints } from '../useHints';

function MutedWarnHints({ userId }: { userId: number }) {
  const { hints, serverTime } = useHints();
  const day = serverTime ? venueDay(serverTime) : null;
  const snoozed = day ? snoozedIds(userId, day) : new Set<string>();
  const warns = hints.filter(hint => hint.severity === 'warn' && !snoozed.has(hint.id));

  if (warns.length === 0) return null;

  if (warns.length === 1) {
    const hint = warns[0];
    return (
      <div className="tronvo-alert" role="status">
        <span className="tronvo-msg">{hint.message}</span>
        {hint.action && <a className="btn btn-primary btn-sm" href={hint.action.href}>{hint.action.label}</a>}
      </div>
    );
  }

  // Nhiều việc cần xử lý: gom thành một dòng, bấm để mở danh sách, không chiếm cả màn hình.
  return (
    <details className="alert-stack tronvo-alert-group" role="status">
      <summary>
        <span className="alert-stack-count">{warns.length}</span>
        <span className="alert-stack-first">{`${warns.length} việc cần xử lý · ${warns[0].message}`}</span>
      </summary>
      <ul className="alert-stack-list">
        {warns.map(hint => (
          <li key={hint.id} className="tronvo-alert-item">
            <span className="tronvo-msg">{hint.message}</span>
            {hint.action && <a className="btn btn-primary btn-sm" href={hint.action.href}>{hint.action.label}</a>}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function MascotHints() {
  const { state } = useAuth();
  const [muted] = useMascotMuted();

  if (state.status !== 'ready' || !muted) return null;

  return <MutedWarnHints userId={state.user.id} />;
}
