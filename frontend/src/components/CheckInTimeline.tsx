import {
  addDays,
  diffCalendarDays,
  formatShortDate,
  formatShortDateTime,
  parseValidDate,
} from '../utils/dateUtils';

interface CheckInTimelineProps {
  checkedIn: boolean;
  lastCheckInAt: string | null;
  currentDate: Date;
  intervalDays: number;
}

export function CheckInTimeline({
  checkedIn,
  lastCheckInAt,
  currentDate,
  intervalDays,
}: CheckInTimelineProps) {
  const parsedLastCheckIn = parseValidDate(lastCheckInAt);
  const nextDueDate = parsedLastCheckIn ? addDays(parsedLastCheckIn, intervalDays) : null;

  const rawElapsed = parsedLastCheckIn ? diffCalendarDays(parsedLastCheckIn, currentDate) : 0;
  const clampedElapsed = Math.max(0, Math.min(intervalDays, rawElapsed));
  const progressPercent = intervalDays > 0 ? Math.round((clampedElapsed / intervalDays) * 100) : 0;

  const lastCheckInLabel = checkedIn
    ? 'Just now'
    : parsedLastCheckIn
      ? formatShortDateTime(parsedLastCheckIn)
      : 'Not recorded';

  const todayLabel = formatShortDate(currentDate);
  const nextDueLabel = nextDueDate ? formatShortDate(nextDueDate) : '—';

  return (
    <div>
      <div className="relative h-3 flex items-center">
        <div className="w-full h-px bg-border" />
        <span aria-hidden="true" className="absolute left-0 w-2.5 h-2.5 rounded-full bg-sage" />
        <span
          aria-hidden="true"
          style={{ left: `${progressPercent}%` }}
          className="absolute -translate-x-1/2 w-3 h-3 rounded-full bg-surface border-2 border-ink transition-all duration-state-change ease-state-change"
        />
        <span
          aria-hidden="true"
          className="absolute right-0 w-2.5 h-2.5 rounded-full bg-surface border border-ink-tertiary"
        />
      </div>

      <div className="relative mt-2.5 h-10">
        <div className="absolute left-0 top-0 text-left">
          <span className="font-caption text-caption uppercase text-ink-secondary block whitespace-nowrap">
            Last check-in
          </span>
          <span className="font-label text-label text-ink tabular-nums block whitespace-nowrap">
            {lastCheckInLabel}
          </span>
        </div>

        <div
          style={{ left: `${progressPercent}%` }}
          className={`absolute top-0 text-center transition-all duration-state-change ease-state-change ${
            progressPercent <= 10 || progressPercent >= 90
              ? 'opacity-0 pointer-events-none'
              : '-translate-x-1/2'
          }`}
        >
          <span className="font-caption text-caption uppercase text-ink-secondary block whitespace-nowrap">
            Today
          </span>
          <span className="font-label text-label text-ink tabular-nums block whitespace-nowrap">
            {todayLabel}
          </span>
        </div>

        <div className="absolute right-0 top-0 text-right">
          <span className="font-caption text-caption uppercase text-ink-secondary block whitespace-nowrap">
            Next due
          </span>
          <span className="font-label text-label text-ink tabular-nums block whitespace-nowrap">
            {nextDueLabel}
          </span>
        </div>
      </div>
    </div>
  );
}
