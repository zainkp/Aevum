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
  const progressPercent =
    parsedLastCheckIn && intervalDays > 0
      ? Math.round((clampedElapsed / intervalDays) * 100)
      : 0;
  const isOverdue = Boolean(parsedLastCheckIn && rawElapsed > intervalDays);
  const showTodayLabel = Boolean(parsedLastCheckIn && progressPercent > 28 && progressPercent < 72);

  const lastCheckInLabel = checkedIn
    ? 'Just now'
    : parsedLastCheckIn
      ? formatShortDateTime(parsedLastCheckIn)
      : 'Not recorded';

  const todayLabel = formatShortDate(currentDate);
  const nextDueLabel = nextDueDate ? formatShortDate(nextDueDate) : '—';

  return (
    <div className="overflow-x-clip px-1.5 -mx-1.5">
      <div className="relative h-3 flex items-center" aria-hidden="true">
        {/* Base track */}
        <div className="w-full h-px bg-border" />

        {/* Elapsed progress track (GPU scaleX) */}
        <div
          className={`timeline-track-fill absolute inset-x-0 h-[2px] rounded-full ${
            isOverdue ? 'bg-amber' : 'bg-sage'
          }`}
          style={{ transform: `scaleX(${progressPercent / 100})` }}
        />

        {/* Start dot */}
        <span
          className={`absolute left-0 w-2.5 h-2.5 rounded-full ${
            parsedLastCheckIn ? 'bg-sage' : 'bg-surface border border-ink-tertiary'
          }`}
        />

        {/* End dot */}
        <span
          className={`absolute right-0 w-2.5 h-2.5 rounded-full ${
            isOverdue
              ? 'bg-amber border border-amber'
              : 'bg-surface border border-ink-tertiary'
          }`}
        />

        {/* Current progress marker (GPU translate3d) */}
        {parsedLastCheckIn && (
          <div
            className="timeline-marker absolute inset-x-0 top-1/2 pointer-events-none"
            style={{ transform: `translate3d(${progressPercent}%, -50%, 0)` }}
          >
            <span
              className={`block -ml-1.5 w-3 h-3 rounded-full bg-surface border-2 ${
                isOverdue ? 'border-amber' : 'border-ink'
              }`}
            />
          </div>
        )}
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

        {showTodayLabel && (
          <div
            className="timeline-today-label absolute inset-x-0 top-0 pointer-events-none"
            style={{ transform: `translate3d(${progressPercent}%, 0, 0)` }}
          >
            <div className="w-max -translate-x-1/2 text-center">
              <span className="font-caption text-caption uppercase text-ink-secondary block whitespace-nowrap">
                Today
              </span>
              <span className="font-label text-label text-ink tabular-nums block whitespace-nowrap">
                {todayLabel}
              </span>
            </div>
          </div>
        )}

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
