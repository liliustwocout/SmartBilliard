import { useEffect, useState } from 'react';
import type { FormEvent } from 'react';
import { api } from '../../api';
import type { OpeningDay, OpeningHours } from '../../api';
import { clockLabel } from '../../format';
import { useLoad } from '../../useLoad';
import { Button, ErrorState, SelectField, Skeleton, Switch, useToast } from '../../ui/components';

const STEP = 30;
const MINUTES_PER_DAY = 1440;
const MAX_CLOSE_MINUTE = 1800;

const DAY_LABELS = [
  'Thứ 2',
  'Thứ 3',
  'Thứ 4',
  'Thứ 5',
  'Thứ 6',
  'Thứ 7',
  'Chủ nhật',
] as const;

const OPEN_OPTIONS = Array.from({ length: MINUTES_PER_DAY / STEP }, (_, i) => i * STEP);

function closeOptionsFor(openMinute: number): number[] {
  const options: number[] = [];
  for (let minute = openMinute + STEP; minute <= MAX_CLOSE_MINUTE; minute += STEP) {
    options.push(minute);
  }
  return options;
}

function minuteOptionLabel(minute: number): string {
  if (minute === MINUTES_PER_DAY) return '24:00';
  if (minute > MINUTES_PER_DAY) return `${clockLabel(minute - MINUTES_PER_DAY)} (hôm sau)`;
  return clockLabel(minute);
}

function sortDays(days: OpeningDay[]): OpeningDay[] {
  return [...days].sort((a, b) => a.weekday - b.weekday);
}

export function OpeningHoursEditor({ venueId }: { venueId: number }) {
  const toast = useToast();
  const hours = useLoad(() => api<OpeningHours>(`/venues/${venueId}/opening-hours`), [venueId]);
  const [days, setDays] = useState<OpeningDay[]>([]);
  const [isDefault, setIsDefault] = useState(false);
  const [outsideBookings, setOutsideBookings] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (hours.data) {
      setDays(sortDays(hours.data.days));
      setIsDefault(hours.data.is_default);
    }
  }, [hours.data]);

  if (!hours.data) {
    return hours.error ? <ErrorState message={hours.error} onRetry={hours.reload} /> : <Skeleton height={160} />;
  }

  const activeDays = days.length === 7 ? days : sortDays(hours.data.days);

  function updateDays(updater: (current: OpeningDay[]) => OpeningDay[]) {
    setDays(prev => updater(prev.length === 7 ? prev : sortDays(hours.data!.days)));
  }

  function toggleOpen(weekday: number, open: boolean) {
    updateDays(prev => prev.map(d => (d.weekday === weekday ? { ...d, closed: !open } : d)));
  }

  function updateOpen(weekday: number, open_minute: number) {
    updateDays(prev => prev.map(d => {
      if (d.weekday !== weekday) return d;
      const close_minute = d.close_minute <= open_minute ? Math.min(MAX_CLOSE_MINUTE, open_minute + STEP) : d.close_minute;
      return { ...d, open_minute, close_minute };
    }));
  }

  function updateClose(weekday: number, close_minute: number) {
    updateDays(prev => prev.map(d => (d.weekday === weekday ? { ...d, close_minute } : d)));
  }

  function applyMondayToAll() {
    updateDays(prev => {
      const monday = prev[0];
      if (!monday) return prev;
      return prev.map(d => ({
        weekday: d.weekday,
        closed: monday.closed,
        open_minute: monday.open_minute,
        close_minute: monday.close_minute,
      }));
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError('');
    try {
      const saved = await api<OpeningHours>(`/venues/${venueId}/opening-hours`, {
        method: 'PUT',
        body: { days: activeDays },
      });
      setDays(sortDays(saved.days));
      setIsDefault(saved.is_default);
      setOutsideBookings(saved.outside_bookings ?? 0);
      toast('success', 'Đã lưu giờ mở cửa.');
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="stack" onSubmit={save} noValidate>
      {isDefault && <p className="muted hours-hint">Đang dùng giờ mặc định 07:00–22:00.</p>}
      <div className="hours-list">
        {activeDays.map(day => {
          const label = DAY_LABELS[day.weekday] ?? `Thứ ${day.weekday + 2}`;
          return (
            <div
              key={day.weekday}
              className={`hours-row${day.closed ? ' hours-row-closed' : ''}`}
              role="group"
              aria-label={label}
            >
              <div className="hours-row-head">
                <span className="hours-day">{label}</span>
                <Switch label="Mở cửa" checked={!day.closed} onChange={open => toggleOpen(day.weekday, open)} />
              </div>
              {day.closed ? (
                <span className="hours-closed-note muted">Nghỉ cả ngày</span>
              ) : (
                <div className="hours-times">
                  <SelectField
                    label="Mở"
                    value={day.open_minute}
                    onChange={e => updateOpen(day.weekday, Number(e.target.value))}
                  >
                    {OPEN_OPTIONS.map(m => (
                      <option key={m} value={m}>{minuteOptionLabel(m)}</option>
                    ))}
                  </SelectField>
                  <SelectField
                    label="Đóng"
                    value={day.close_minute}
                    onChange={e => updateClose(day.weekday, Number(e.target.value))}
                  >
                    {closeOptionsFor(day.open_minute).map(m => (
                      <option key={m} value={m}>{minuteOptionLabel(m)}</option>
                    ))}
                  </SelectField>
                </div>
              )}
            </div>
          );
        })}
      </div>
      {outsideBookings > 0 && (
        <p className="notice notice-warn" role="status">
          Có {outsideBookings} lịch đặt sắp tới nằm ngoài giờ mới. Các lịch này không tự huỷ. Hãy liên hệ khách hoặc huỷ trong danh sách bên trên.
        </p>
      )}
      {error && <p className="field-error" role="alert">{error}</p>}
      <div className="hours-actions">
        <Button variant="secondary" onClick={applyMondayToAll}>Áp dụng giờ Thứ 2 cho cả tuần</Button>
        <Button type="submit" variant="primary" loading={busy}>Lưu giờ mở cửa</Button>
      </div>
    </form>
  );
}
