import { useAuth } from '../auth';
import { snoozedIds, useMascotMuted, venueDay } from '../mascotPrefs';
import { useHints } from '../useHints';

function MutedWarnHints({ userId }: { userId: number }) {
  const { hints, serverTime } = useHints();
  const day = serverTime ? venueDay(serverTime) : null;
  const snoozed = day ? snoozedIds(userId, day) : new Set<string>();
  const warns = hints.filter(hint => hint.severity === 'warn' && !snoozed.has(hint.id));

  if (warns.length === 0) return null;

  return (
    <>
      {warns.map(hint => (
        <div key={hint.id} className="tronvo-alert" role="status">
          <span className="tronvo-msg">{hint.message}</span>
          {hint.action && (
            <a className="btn btn-primary btn-sm" href={hint.action.href}>
              {hint.action.label}
            </a>
          )}
        </div>
      ))}
    </>
  );
}

export function MascotHints() {
  const { state } = useAuth();
  const [muted] = useMascotMuted();

  if (state.status !== 'ready' || !muted) return null;

  return <MutedWarnHints userId={state.user.id} />;
}
