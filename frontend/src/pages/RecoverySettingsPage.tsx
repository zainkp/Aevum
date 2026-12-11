import { CheckCircle2, Clock } from 'lucide-react';
import { useEffect, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { CheckInTimeline } from '../components/CheckInTimeline';
import { StatusPill, type StatusTone } from '../components/StatusPill';
import {
  CHECK_IN_INTERVAL_OPTIONS,
  GRACE_PERIOD_OPTIONS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import { useVault } from '../context/VaultContext';
import { useCurrentDate } from '../utils/dateUtils';

export function RecoverySettingsPage() {
  const currentDate = useCurrentDate();
  const {
    beneficiary,
    checkedIn,
    lastCheckInAt,
    intervalDays,
    graceDays,
    recordCheckIn,
    updateSchedule,
  } = useVault();

  const [draftInterval, setDraftInterval] = useState<CheckInIntervalDays>(intervalDays);
  const [draftGrace, setDraftGrace] = useState<GracePeriodDays>(graceDays);
  const [savedNotice, setSavedNotice] = useState(false);

  useEffect(() => {
    setDraftInterval(intervalDays);
    setDraftGrace(graceDays);
  }, [intervalDays, graceDays]);

  const hasChanges = draftInterval !== intervalDays || draftGrace !== graceDays;
  const beneficiaryFirstName = beneficiary?.name.split(' ')[0] ?? 'your beneficiary';

  const recoverySteps = [
    {
      title: 'Check-in window elapses',
      detail: `Your scheduled ${draftInterval}-day continuity check-in period passes without confirmation.`,
      planned: false,
    },
    {
      title: 'Grace period begins',
      detail: `A ${draftGrace}-day recovery grace period starts and reminders are sent to you.`,
      planned: false,
    },
    {
      title: `${beneficiaryFirstName} may request access`,
      detail: 'Your designated beneficiary can submit a recovery request during the grace window.',
      planned: true,
    },
    {
      title: 'Release after the grace period ends',
      detail: `Shared assets become eligible for release to ${beneficiaryFirstName} only after the full ${draftInterval}-day check-in period and ${draftGrace}-day grace period pass without a check-in.`,
      planned: true,
    },
  ];

  const safeguards: {
    label: string;
    status: string;
    tone: StatusTone;
    icon: typeof CheckCircle2;
  }[] = [
    {
      label: 'Any check-in cancels an open request',
      status: 'Active',
      tone: 'sage',
      icon: CheckCircle2,
    },
    {
      label: 'You are notified at every stage',
      status: 'Active',
      tone: 'sage',
      icon: CheckCircle2,
    },
    {
      label: 'Cancelling needs a wallet confirmation',
      status: 'Planned',
      tone: 'sunken',
      icon: Clock,
    },
  ];

  const handleSave = () => {
    if (!hasChanges) return;
    updateSchedule(draftInterval, draftGrace);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  return (
    <AppShell title="Recovery Settings">
      <div className="max-w-[800px] mx-auto flex flex-col gap-card">
        {/* Continuity Schedule Summary (no duplicate page title) */}
        <section className="pb-md border-b border-border flex flex-col gap-1">
          <span className="font-caption text-caption uppercase text-ink-secondary">
            Continuity schedule
          </span>
          <p className="font-body text-body text-ink-secondary text-pretty">
            Configured for a {draftInterval}-day check-in cycle followed by a {draftGrace}-day recovery grace period.
          </p>
        </section>

        {/* Card 1: Check-in interval */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <div>
              <h2 className="font-body text-card-title text-ink">Check-in interval</h2>
              <p className="font-body text-body text-ink-secondary mt-1">
                How often you confirm that everything is in order (default {CHECK_IN_INTERVAL_OPTIONS[1]} days).
              </p>
            </div>

            <div
              className="inline-flex p-1 rounded-control bg-sunken border border-border"
              role="radiogroup"
              aria-label="Check-in interval"
            >
              {CHECK_IN_INTERVAL_OPTIONS.map((days) => {
                const isSelected = draftInterval === days;
                return (
                  <button
                    key={days}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => {
                      setDraftInterval(days);
                      setSavedNotice(false);
                    }}
                    className={`min-h-[36px] px-4 py-1.5 rounded-[8px] font-label text-label tabular-nums transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                      isSelected ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {days} days
                  </button>
                );
              })}
            </div>
          </div>

          <div className="pt-2">
            <CheckInTimeline
              checkedIn={checkedIn}
              lastCheckInAt={lastCheckInAt}
              currentDate={currentDate}
              intervalDays={draftInterval}
            />
          </div>

          <footer className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-4">
            <StatusPill
              tone="sage"
              icon={CheckCircle2}
              label={checkedIn ? 'Check-in recorded' : 'On schedule'}
            />
            <button
              type="button"
              onClick={recordCheckIn}
              className="min-h-[44px] px-5 py-2.5 rounded-control border border-ink text-ink bg-surface font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              {checkedIn ? 'Check-in recorded' : "I'm still here"}
            </button>
          </footer>
        </article>

        {/* Card 2: Grace period */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
          <div className="flex flex-wrap items-center justify-between gap-4">
            <h2 className="font-body text-card-title text-ink">Grace period</h2>

            <div
              className="inline-flex p-1 rounded-control bg-sunken border border-border"
              role="radiogroup"
              aria-label="Grace period"
            >
              {GRACE_PERIOD_OPTIONS.map((days) => {
                const isSelected = draftGrace === days;
                return (
                  <button
                    key={days}
                    type="button"
                    role="radio"
                    aria-checked={isSelected}
                    onClick={() => {
                      setDraftGrace(days);
                      setSavedNotice(false);
                    }}
                    className={`min-h-[36px] px-4 py-1.5 rounded-[8px] font-label text-label tabular-nums transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                      isSelected ? 'bg-surface text-ink shadow-sm' : 'text-ink-secondary hover:text-ink'
                    }`}
                  >
                    {days} days
                  </button>
                );
              })}
            </div>
          </div>

          <p className="font-body text-body text-ink-secondary text-pretty">
            If your {draftInterval}-day check-in is missed, this {draftGrace}-day waiting window gives you time to respond before anything shared is eligible for release.
          </p>
        </article>

        {/* Card 3: How recovery works */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
          <h2 className="font-body text-card-title text-ink">How recovery works</h2>

          <ol className="relative flex flex-col gap-lg">
            {recoverySteps.map((step, idx) => (
              <li key={step.title} className="relative flex items-start gap-4">
                {idx < recoverySteps.length - 1 && (
                  <span
                    aria-hidden="true"
                    className="absolute left-[11px] top-6 bottom-[-24px] w-px bg-border"
                  />
                )}
                <span
                  aria-hidden="true"
                  className={`mt-1 w-6 h-6 rounded-full border flex items-center justify-center shrink-0 font-caption text-caption tabular-nums ${
                    step.planned
                      ? 'bg-sunken border-border text-ink-secondary'
                      : 'bg-sage-tint border-sage/50 text-ink'
                  }`}
                >
                  {idx + 1}
                </span>
                <div className="flex-1 flex flex-wrap items-start justify-between gap-2">
                  <div>
                    <p className="font-body text-body-medium text-ink">{step.title}</p>
                    <p className="font-body text-body text-ink-secondary mt-0.5 text-pretty">
                      {step.detail}
                    </p>
                  </div>
                  {step.planned && <StatusPill tone="sunken" label="Planned" />}
                </div>
              </li>
            ))}
          </ol>
        </article>

        {/* Card 4: Owner cancellation safeguards */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
          <h2 className="font-body text-card-title text-ink">Owner cancellation safeguards</h2>

          <ul className="divide-y divide-border/70">
            {safeguards.map((item) => (
              <li
                key={item.label}
                className="py-3.5 first:pt-1 last:pb-0 flex flex-wrap items-center justify-between gap-4"
              >
                <span className="font-body text-body text-ink">{item.label}</span>
                <StatusPill tone={item.tone} icon={item.icon} label={item.status} />
              </li>
            ))}
          </ul>
        </article>

        {/* Footer: Save changes */}
        <div className="pt-2 flex items-center justify-end gap-4">
          {savedNotice && (
            <span className="font-label text-label text-sage-deep" role="status">
              Changes saved
            </span>
          )}
          <button
            type="button"
            disabled={!hasChanges}
            onClick={handleSave}
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
          >
            Save changes
          </button>
        </div>
      </div>
    </AppShell>
  );
}
