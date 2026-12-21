import {
  AlertCircle,
  ArrowUpRight,
  Check,
  CheckCircle2,
  CircleDashed,
  Clock,
  Loader2,
  Plus,
  X,
} from 'lucide-react';
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { BeneficiaryDialog } from '../components/BeneficiaryDialog';
import { CheckInTimeline } from '../components/CheckInTimeline';
import { StatusPill } from '../components/StatusPill';
import { ASSET_CATEGORIES } from '../config/assetCategories';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';
import { useEncryption } from '../context/EncryptionContext';
import { sharingPending, storageLabel } from '../services/assetContent';
import {
  diffCalendarDays,
  formatHeaderDate,
  getGreeting,
  parseValidDate,
  useCurrentDate,
} from '../utils/dateUtils';

function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

function useEasedPercent(target: number, enabled: boolean, durationMs = 1200): number {
  const [displayValue, setDisplayValue] = useState(0);
  const currentRef = useRef(0);

  useEffect(() => {
    if (!enabled) return;

    if (prefersReducedMotion()) {
      currentRef.current = target;
      setDisplayValue(target);
      return;
    }

    const startValue = currentRef.current;
    if (startValue === target) {
      setDisplayValue(target);
      return;
    }

    let frameId = 0;
    const startTime = performance.now();

    const tick = (now: number) => {
      const elapsed = now - startTime;
      const t = Math.min(1, elapsed / durationMs);
      const eased = 1 - Math.pow(1 - t, 4);
      const next = Math.round(startValue + (target - startValue) * eased);
      currentRef.current = next;
      setDisplayValue(next);
      if (t < 1) {
        frameId = requestAnimationFrame(tick);
      }
    };

    frameId = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frameId);
  }, [target, enabled, durationMs]);

  return enabled ? displayValue : 0;
}

function delayStyle(ms: number): CSSProperties {
  return { '--delay': `${ms}ms` } as CSSProperties;
}

export function OverviewPage() {
  const navigate = useNavigate();
  const currentDate = useCurrentDate();
  const { profile } = useAuth();
  const {
    hasVault,
    loading: vaultLoading,
    error: vaultError,
    retryVaultLookup,
    onChainVaultId,
    isOnChainBusy,
    beneficiary,
    checkedIn,
    lastCheckInAt,
    intervalDays,
    graceDays,
    checklistDismissed,
    invitationResent,
    recordCheckIn,
    resendInvitation,
    saveBeneficiary,
    setChecklistDismissed,
  } = useVault();
  const { visibleAssets: assets } = useEncryption();

  const [inviteOpen, setInviteOpen] = useState(false);
  const [dialReady, setDialReady] = useState(false);

  useEffect(() => {
    if (vaultLoading) {
      setDialReady(false);
      return;
    }
    if (prefersReducedMotion()) {
      setDialReady(true);
      return;
    }
    const frameId = requestAnimationFrame(() => setDialReady(true));
    return () => cancelAnimationFrame(frameId);
  }, [vaultLoading]);

  const firstName = profile?.fullName.split(/\s+/)[0] || 'there';
  const sharedCount = assets.filter((a) => a.sharedWithMeera && !a.isDraft && a.encryptionVersion === null).length;
  const pendingCount = assets.filter(sharingPending).length;

  const parsedLastCheckIn = parseValidDate(lastCheckInAt);
  const rawElapsed = parsedLastCheckIn ? diffCalendarDays(parsedLastCheckIn, currentDate) : 0;
  const elapsedDays = Math.max(0, Math.min(intervalDays, rawElapsed));
  const daysRemaining = parsedLastCheckIn ? Math.max(0, intervalDays - rawElapsed) : intervalDays;
  const isOverdue = Boolean(parsedLastCheckIn && rawElapsed > intervalDays);
  const isDueToday = Boolean(parsedLastCheckIn && rawElapsed === intervalDays);

  // Compute readiness dynamically from actual account/vault milestones
  const checklistSteps = [
    { label: 'Create account', complete: true },
    { label: 'Add first asset', complete: assets.length > 0 },
    { label: 'Invite a trusted beneficiary', complete: Boolean(beneficiary) },
    {
      label: 'Beneficiary accepts invitation',
      complete: beneficiary?.status === 'Verified',
      pendingInvite: Boolean(beneficiary && beneficiary.status !== 'Verified'),
    },
    { label: 'Record initial continuity check-in', complete: Boolean(parsedLastCheckIn) },
  ];

  const completedCount = checklistSteps.filter((s) => s.complete).length;
  const progress = completedCount / checklistSteps.length;
  const readinessPercent = Math.round(progress * 100);
  const animatedPercent = useEasedPercent(readinessPercent, dialReady);
  const stepsRemaining = checklistSteps.length - completedCount;

  // Readiness dial calculation (270° open arc, 60 watch ticks)
  const size = 200;
  const center = size / 2;
  const radius = 78;
  const circumference = 2 * Math.PI * radius;
  const arcLength = circumference * (270 / 360);
  const filledArcLength = arcLength * progress;
  const strokeDashoffset = dialReady ? circumference - filledArcLength : circumference;

  const ticks = Array.from({ length: 60 }, (_, i) => {
    const angleDeg = i * 6 - 90;
    const rad = (angleDeg * Math.PI) / 180;
    const isMajor = i % 5 === 0;
    const rOuter = 94;
    const rInner = isMajor ? 88 : 91;
    return {
      x1: center + rInner * Math.cos(rad),
      y1: center + rInner * Math.sin(rad),
      x2: center + rOuter * Math.cos(rad),
      y2: center + rOuter * Math.sin(rad),
      isMajor,
    };
  });

  const metrics = [
    {
      label: 'Vault status',
      value: onChainVaultId ? 'Active on-chain' : hasVault ? 'Draft ready' : 'Not created yet',
    },
    { label: 'Assets saved', value: String(assets.length) },
    {
      label: 'Beneficiary',
      value: beneficiary
        ? beneficiary.status === 'Verified'
          ? '1 (verified)'
          : '1 (invited)'
        : '0 (none)',
    },
    { label: 'Check-in schedule', value: `Every ${intervalDays} days` },
  ];

  const welcomeSubtitle = vaultLoading
    ? `${getGreeting(currentDate)}, ${firstName}. Preparing your continuity overview…`
    : !hasVault
      ? `${getGreeting(currentDate)}, ${firstName}. Your account is ready—begin preparing your vault by adding an asset or inviting a beneficiary.`
      : parsedLastCheckIn
        ? isOverdue
          ? `${getGreeting(currentDate)}, ${firstName}. Your check-in window has passed—record a check-in to stay on schedule.`
          : isDueToday
            ? `${getGreeting(currentDate)}, ${firstName}. Your continuity check-in is due today.`
            : `${getGreeting(currentDate)}, ${firstName}. Your vault is taking shape. Your next check-in is in ${daysRemaining} ${daysRemaining === 1 ? 'day' : 'days'}.`
        : `${getGreeting(currentDate)}, ${firstName}. Your vault is taking shape. Record your first check-in to begin your ${intervalDays}-day schedule.`;

  const checkInDisabled = isOnChainBusy || (checkedIn && !onChainVaultId);

  return (
    <AppShell title="Overview">
      <div className="max-w-[1080px] mx-auto flex flex-col gap-10 lg:gap-section">
        {/* Load Error Notice */}
        {vaultError && !vaultLoading && (
          <div
            role="alert"
            className="animate-toast-in bg-surface border border-clay/45 rounded-card px-5 py-4 shadow-card flex flex-wrap items-center justify-between gap-4"
          >
            <div className="flex items-start gap-3 min-w-0">
              <AlertCircle className="w-4 h-4 text-clay shrink-0 mt-0.5" strokeWidth={1.75} />
              <div className="min-w-0">
                <p className="font-caption text-caption uppercase text-clay">
                  Unable to refresh vault
                </p>
                <p className="font-body text-label text-ink mt-0.5 text-pretty">
                  {vaultError}
                </p>
              </div>
            </div>
            <button
              type="button"
              onClick={retryVaultLookup}
              className="min-h-[44px] px-4 py-2 rounded-control border border-border bg-surface font-label text-label text-ink hover:bg-sunken active:scale-[0.985] transition-[background-color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage whitespace-nowrap"
            >
              Try again
            </button>
          </div>
        )}

        {/* Row 1: Welcome Header */}
        <section
          aria-labelledby="welcome-heading"
          className="animate-quiet-rise pb-8 border-b border-border"
          style={delayStyle(0)}
        >
          <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 md:gap-card">
            <div className="max-w-[620px] flex flex-col gap-3">
              <p className="font-caption text-caption uppercase text-ink-secondary">
                {formatHeaderDate(currentDate)}
              </p>
              <h2
                id="welcome-heading"
                className="font-h1 text-h1-mobile sm:text-h1 text-ink text-balance"
              >
                Your digital life, thoughtfully prepared.
              </h2>
              <p className="font-body text-body text-ink-secondary text-pretty">
                {welcomeSubtitle}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-md shrink-0 pb-1">
              <button
                type="button"
                onClick={() => (beneficiary ? navigate('/beneficiaries') : setInviteOpen(true))}
                className="min-h-[44px] px-3 py-2 rounded-control font-label text-label text-ink-secondary hover:text-ink hover:bg-sunken/70 active:scale-[0.985] transition-[color,background-color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage whitespace-nowrap"
              >
                {beneficiary ? 'Manage beneficiary' : 'Invite a beneficiary'}
              </button>
              <Link
                to="/vault/new"
                className="group min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 active:scale-[0.985] transition-[background-color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas whitespace-nowrap"
              >
                <Plus
                  className="w-4 h-4 transition-transform duration-200 ease-out group-hover:rotate-90"
                  strokeWidth={1.75}
                />
                <span>Add an asset</span>
              </Link>
            </div>
          </div>
        </section>

        {vaultLoading ? (
          <section
            aria-label="Loading continuity overview"
            aria-busy="true"
            className="grid grid-cols-1 lg:grid-cols-12 gap-card items-stretch"
          >
            <div className="lg:col-span-7 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col sm:flex-row items-center gap-card">
              <div className="w-[200px] h-[200px] rounded-full border-[8px] border-sunken shrink-0" />
              <div className="flex-1 w-full flex flex-col gap-4">
                <div className="h-5 w-40 rounded-control bg-sunken" />
                <div className="h-4 w-full rounded-control bg-sunken/80" />
                <div className="h-4 w-5/6 rounded-control bg-sunken/80" />
                <div className="h-4 w-4/6 rounded-control bg-sunken/80" />
                <div className="h-4 w-3/4 rounded-control bg-sunken/80" />
              </div>
            </div>
            <div className="lg:col-span-5 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col justify-between gap-lg">
              <div className="flex items-center justify-between gap-2">
                <div className="h-5 w-36 rounded-control bg-sunken" />
                <div className="h-6 w-24 rounded-full bg-sunken" />
              </div>
              <div className="h-12 w-32 rounded-control bg-sunken" />
              <div className="h-10 w-full rounded-control bg-sunken/70" />
              <div className="h-[44px] w-full rounded-control bg-sunken" />
            </div>
          </section>
        ) : (
          <>
            {/* Row 2: Continuity Readiness (7 cols) + Check-In (5 cols) */}
            <section
              aria-label="Readiness and check-in"
              className="grid grid-cols-1 lg:grid-cols-12 gap-card items-stretch"
            >
              <article
                className="animate-quiet-rise lg:col-span-7 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg transition-[transform,border-color,box-shadow] duration-state-change ease-state-change hover:-translate-y-0.5 hover:border-ink/20"
                style={delayStyle(80)}
              >
                <div className="flex-1 flex flex-col sm:flex-row items-center gap-card">
                  {/* 200px Signature Dial Ring */}
                  <div className="relative w-[200px] h-[200px] shrink-0 flex items-center justify-center">
                    <svg
                      width={size}
                      height={size}
                      viewBox={`0 0 ${size} ${size}`}
                      role="img"
                      aria-label={`Continuity readiness ${readinessPercent} percent`}
                    >
                      <g className="animate-quiet-fade" style={delayStyle(120)}>
                        {ticks.map((t, idx) => (
                          <line
                            key={idx}
                            x1={t.x1}
                            y1={t.y1}
                            x2={t.x2}
                            y2={t.y2}
                            stroke="#8A90A0"
                            strokeOpacity={t.isMajor ? '0.45' : '0.22'}
                            strokeWidth={t.isMajor ? '1.25' : '1'}
                            strokeLinecap="round"
                          />
                        ))}
                      </g>

                      <circle
                        cx={center}
                        cy={center}
                        r={radius}
                        fill="none"
                        stroke="#F3EEE4"
                        strokeWidth="8"
                        strokeLinecap="round"
                        strokeDasharray={`${arcLength} ${circumference}`}
                        transform={`rotate(135 ${center} ${center})`}
                      />

                      <circle
                        cx={center}
                        cy={center}
                        r={radius}
                        fill="none"
                        stroke="#7E9C84"
                        strokeWidth="8"
                        strokeLinecap="round"
                        strokeDasharray={circumference}
                        strokeDashoffset={strokeDashoffset}
                        strokeOpacity={dialReady && progress > 0 ? 1 : 0}
                        className="dial-arc-progress"
                        transform={`rotate(135 ${center} ${center})`}
                      />
                    </svg>

                    <div
                      className="animate-quiet-fade absolute inset-0 flex flex-col items-center justify-center pt-1"
                      style={delayStyle(180)}
                    >
                      <span
                        className={`font-display text-ink tabular-nums leading-none ${
                          readinessPercent === 100
                            ? 'text-[44px] tracking-[-0.03em]'
                            : 'text-[48px] sm:text-display-numeral'
                        }`}
                      >
                        {animatedPercent}%
                      </span>
                      <span className="font-caption text-caption uppercase text-ink-secondary mt-2">
                        READY
                      </span>
                    </div>
                  </div>

                  {/* Right-side Four Mini-Metrics */}
                  <div className="flex-1 w-full flex flex-col gap-md">
                    <h2 className="font-body text-card-title text-ink">Continuity readiness</h2>
                    <dl className="grid grid-cols-1 gap-3">
                      {metrics.map((m) => (
                        <div
                          key={m.label}
                          className="flex items-baseline justify-between gap-4 pb-2.5 border-b border-border/70 last:border-b-0 last:pb-0"
                        >
                          <dt className="font-body text-body text-ink-secondary">{m.label}</dt>
                          <dd className="font-body text-body-medium text-ink tabular-nums text-right">
                            {m.value}
                          </dd>
                        </div>
                      ))}
                    </dl>
                  </div>
                </div>

                <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-4">
                  <span className="font-body text-body text-ink-secondary">
                    {stepsRemaining === 0
                      ? 'All setup steps complete'
                      : `${stepsRemaining} ${stepsRemaining === 1 ? 'step' : 'steps'} left to reach 100%`}
                  </span>
                  <a
                    href="#getting-started"
                    onClick={(e) => {
                      e.preventDefault();
                      if (checklistDismissed) setChecklistDismissed(false);
                      document.getElementById('getting-started')?.scrollIntoView({
                        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
                      });
                    }}
                    className="group min-h-[44px] inline-flex items-center gap-1 font-label text-label text-ink hover:text-sage-deep transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-control px-1.5"
                  >
                    <span>Review steps</span>
                    <ArrowUpRight
                      className="w-4 h-4 transition-transform duration-200 ease-out group-hover:translate-x-0.5 group-hover:-translate-y-0.5"
                      strokeWidth={1.75}
                    />
                  </a>
                </div>
              </article>

              {/* Check-In Card (5 cols) */}
              <article
                className="animate-quiet-rise lg:col-span-5 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col justify-between gap-lg transition-[transform,border-color,box-shadow] duration-state-change ease-state-change hover:-translate-y-0.5 hover:border-ink/20"
                style={delayStyle(150)}
              >
                <div>
                  <div className="flex flex-wrap items-center justify-between gap-2 mb-lg">
                    <h2 className="font-body text-card-title text-ink whitespace-nowrap">
                      Continuity check-in
                    </h2>
                    <StatusPill
                      tone={isOverdue ? 'amber' : parsedLastCheckIn ? 'sage' : 'sunken'}
                      icon={isOverdue ? AlertCircle : parsedLastCheckIn ? CheckCircle2 : Clock}
                      label={
                        checkedIn
                          ? 'Checked in'
                          : isOverdue
                            ? 'Check-in due'
                            : parsedLastCheckIn
                              ? 'On schedule'
                              : 'Not started'
                      }
                    />
                  </div>

                  <div className="mb-lg">
                    <div className="font-display text-display-numeral-mobile sm:text-display-numeral text-ink tabular-nums leading-none">
                      {daysRemaining} {daysRemaining === 1 ? 'day' : 'days'}
                    </div>
                    <p className="font-caption text-caption uppercase text-ink-secondary mt-2 tabular-nums">
                      {parsedLastCheckIn
                        ? isOverdue
                          ? `Elapsed ${rawElapsed} of ${intervalDays} days`
                          : `Elapsed ${elapsedDays} of ${intervalDays} days`
                        : `${intervalDays}-day cycle · Not started`}
                    </p>
                  </div>

                  <div className="mb-md">
                    <CheckInTimeline
                      checkedIn={checkedIn}
                      lastCheckInAt={lastCheckInAt}
                      currentDate={currentDate}
                      intervalDays={intervalDays}
                    />
                  </div>
                </div>

                <div className="pt-4 border-t border-border flex flex-col gap-4">
                  <p className="font-body text-body text-ink-secondary text-pretty">
                    After {intervalDays} days without a check-in, a {graceDays}-day grace period begins before anything shared can be released.
                  </p>
                  <button
                    type="button"
                    disabled={checkInDisabled}
                    onClick={() => void recordCheckIn()}
                    className={`w-full min-h-[44px] px-5 py-2.5 rounded-control border font-label text-label inline-flex items-center justify-center gap-2 transition-[background-color,border-color,color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage ${
                      checkedIn && !onChainVaultId
                        ? 'border-sage/40 bg-sage-tint/70 text-ink cursor-default'
                        : 'border-ink text-ink bg-surface hover:bg-sunken active:scale-[0.985] disabled:opacity-60 disabled:cursor-not-allowed'
                    }`}
                  >
                    {isOnChainBusy ? (
                      <>
                        <Loader2 className="w-4 h-4 animate-spin shrink-0" aria-hidden="true" />
                        <span>Confirming check-in…</span>
                      </>
                    ) : checkedIn ? (
                      <>
                        <CheckCircle2
                          className="w-4 h-4 text-sage-deep shrink-0 animate-check-pop"
                          strokeWidth={1.75}
                          aria-hidden="true"
                        />
                        <span>Check-in recorded</span>
                      </>
                    ) : parsedLastCheckIn ? (
                      "I'm still here"
                    ) : (
                      'Record first check-in'
                    )}
                  </button>
                </div>
              </article>
            </section>

            {/* Row 3: Asset Overview (5 Categories — balanced 3-over-2 grid on desktop) */}
            <section aria-labelledby="vault-heading" className="flex flex-col gap-lg">
              <div
                className="animate-quiet-rise flex items-baseline justify-between gap-4"
                style={delayStyle(210)}
              >
                <div className="flex items-baseline gap-4 flex-wrap">
                  <h2 id="vault-heading" className="font-title text-section-title text-ink">
                    Your vault
                  </h2>
                  <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
                    {assets.length} {assets.length === 1 ? 'asset' : 'assets'} saved
                  </span>
                </div>
                <Link
                  to="/vault"
                  className="min-h-[44px] inline-flex items-center font-label text-label text-ink hover:text-sage-deep transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-control px-1.5"
                >
                  View all
                </Link>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-card items-stretch">
                {ASSET_CATEGORIES.map((cat, index) => {
                  const CategoryIcon = cat.icon;
                  const categoryAssets = assets.filter((a) => a.category === cat.id);
                  const count = categoryAssets.length;
                  const spanClass =
                    index < 3
                      ? 'lg:col-span-2'
                      : index === 4
                        ? 'sm:col-span-2 lg:col-span-3'
                        : 'lg:col-span-3';
                  return (
                    <Link
                      key={cat.id}
                      to={`/vault?category=${encodeURIComponent(cat.id)}`}
                      style={delayStyle(250 + index * 50)}
                      className={`animate-quiet-rise group ${spanClass} h-full bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col justify-between gap-md transition-[transform,border-color,box-shadow] duration-state-change ease-state-change hover:-translate-y-0.5 hover:border-ink/25 active:scale-[0.995] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2 mb-md">
                          <span className="w-10 h-10 rounded-full bg-sunken flex items-center justify-center text-ink shrink-0 transition-transform duration-200 ease-out group-hover:scale-105">
                            <CategoryIcon className="w-[18px] h-[18px]" strokeWidth={1.75} />
                          </span>
                          <StatusPill
                            tone={count > 0 ? 'sage' : 'sunken'}
                            icon={count > 0 ? CheckCircle2 : CircleDashed}
                            label={count > 0 ? 'Saved' : 'Empty'}
                          />
                        </div>

                        <div className="flex items-start justify-between gap-3 mb-2">
                          <h3 className="font-body text-card-title text-ink leading-snug">
                            {cat.id}
                          </h3>
                          <span className="font-title text-section-title text-ink tabular-nums shrink-0 leading-none pt-0.5">
                            {count}
                          </span>
                        </div>

                        <p className="font-body text-body text-ink-secondary text-pretty break-words">
                          {count ? categoryAssets[0].title : cat.examples}
                        </p>
                        {count > 0 && (
                          <p className="font-label text-label text-ink-secondary mt-2 break-words">
                            {[...new Set(categoryAssets.map(storageLabel))].join(' · ')}
                            {categoryAssets.some(a => a.isDraft) && ' · Drafts'}
                            {categoryAssets.some(sharingPending) && ' · Beneficiary key pending'}
                          </p>
                        )}
                      </div>

                      <p className="font-caption text-caption uppercase text-ink-secondary pt-3 border-t border-border/70 tabular-nums whitespace-nowrap">
                        {count > 0 ? `Updated ${categoryAssets[0].updated}` : 'No items yet'}
                      </p>
                    </Link>
                  );
                })}
              </div>
            </section>

            {/* Row 4: Trusted Beneficiary (7 cols) + Getting Started (5 cols) */}
            <section
              aria-label="Beneficiary and onboarding"
              className="grid grid-cols-1 lg:grid-cols-12 gap-card items-stretch"
            >
              <article
                className="animate-quiet-rise lg:col-span-7 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col justify-between gap-lg transition-[transform,border-color,box-shadow] duration-state-change ease-state-change hover:-translate-y-0.5 hover:border-ink/20"
                style={delayStyle(420)}
              >
                <div>
                  <h2 className="font-body text-card-title text-ink mb-md">Trusted beneficiary</h2>
                  {beneficiary ? (
                    <div className="py-2 flex flex-wrap items-center justify-between gap-4">
                      <div className="flex items-center gap-3.5 min-w-0">
                        <span
                          aria-hidden="true"
                          className="w-10 h-10 rounded-full bg-sunken border border-border flex items-center justify-center font-label text-label text-ink shrink-0"
                        >
                          {beneficiary.initials}
                        </span>
                        <div className="min-w-0">
                          <div className="flex items-baseline gap-2 flex-wrap">
                            <p className="font-body text-body-medium text-ink">{beneficiary.name}</p>
                            <span className="font-body text-body text-ink-secondary">
                              · {beneficiary.relationship}
                            </span>
                          </div>
                          <p className="font-label text-label text-ink-secondary tabular-nums">
                            {sharedCount} legacy assets marked for sharing
                            {pendingCount > 0 && ` · ${pendingCount} pending key enrollment`}
                          </p>
                        </div>
                      </div>

                      <StatusPill
                        tone={beneficiary.status === 'Verified' ? 'sage' : 'amber'}
                        icon={beneficiary.status === 'Verified' ? CheckCircle2 : Clock}
                        label={beneficiary.status}
                      />
                    </div>
                  ) : (
                    <div className="py-4">
                      <p className="font-body text-body text-ink-secondary">
                        No beneficiary designated yet. Invite someone you trust to receive shared assets if recovery is needed.
                      </p>
                    </div>
                  )}
                </div>

                <footer className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-4">
                  <p className="font-body text-body text-ink-secondary">
                    {beneficiary
                      ? `${beneficiary.name.split(' ')[0]} cannot see your vault while you are active.`
                      : 'Your vault remains completely private while you are active.'}
                  </p>
                  <Link
                    to="/beneficiaries"
                    className="min-h-[44px] inline-flex items-center px-2 font-label text-label text-ink hover:text-sage-deep transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-control shrink-0 whitespace-nowrap"
                  >
                    {beneficiary ? 'Manage beneficiary' : 'Invite beneficiary'}
                  </Link>
                </footer>
              </article>

              {checklistDismissed ? (
                <article
                  id="getting-started"
                  className="animate-quiet-rise lg:col-span-5 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col items-start justify-center gap-3"
                  style={delayStyle(480)}
                >
                  <p className="font-body text-card-title text-ink">Setup checklist hidden</p>
                  <p className="font-body text-body text-ink-secondary">
                    You can reopen your remaining steps anytime from Recovery Settings.
                  </p>
                  <button
                    type="button"
                    onClick={() => setChecklistDismissed(false)}
                    className="min-h-[44px] px-2 -ml-2 rounded-control font-label text-label text-ink hover:text-sage-deep hover:bg-sunken/70 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                  >
                    Show checklist
                  </button>
                </article>
              ) : (
                <article
                  id="getting-started"
                  className="animate-quiet-rise lg:col-span-5 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col justify-between gap-md transition-[transform,border-color,box-shadow] duration-state-change ease-state-change hover:-translate-y-0.5 hover:border-ink/20"
                  style={delayStyle(480)}
                >
                  <div>
                    <div className="flex items-center justify-between gap-3 mb-3">
                      <div>
                        <h2 className="font-body text-card-title text-ink">Getting started</h2>
                        <p className="font-caption text-caption uppercase text-ink-secondary mt-1 tabular-nums">
                          {completedCount} of {checklistSteps.length} complete
                        </p>
                      </div>
                      <button
                        type="button"
                        onClick={() => setChecklistDismissed(true)}
                        aria-label="Dismiss getting started checklist"
                        className="w-11 h-11 -mr-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken active:scale-[0.95] transition-[color,background-color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
                      >
                        <X className="w-4 h-4" strokeWidth={1.75} />
                      </button>
                    </div>

                    <div
                      role="progressbar"
                      aria-valuenow={readinessPercent}
                      aria-valuemin={0}
                      aria-valuemax={100}
                      aria-label="Setup checklist progress"
                      className="h-1.5 w-full rounded-full bg-sunken overflow-hidden mb-lg"
                    >
                      <div
                        className="checklist-progress-fill h-full w-full rounded-full bg-sage"
                        style={{ transform: `scaleX(${dialReady ? progress : 0})` }}
                      />
                    </div>

                    <ul className="flex flex-col gap-2.5">
                      {checklistSteps.map((step) => {
                        if (step.complete) {
                          return (
                            <li key={step.label} className="flex items-center gap-3 py-1">
                              <span
                                aria-hidden="true"
                                className="animate-check-pop w-5 h-5 rounded-full bg-sage-tint flex items-center justify-center text-sage-deep shrink-0"
                              >
                                <Check className="w-3 h-3" strokeWidth={2} />
                              </span>
                              <span className="font-body text-body text-ink-secondary line-through decoration-border transition-colors duration-200">
                                {step.label}
                              </span>
                            </li>
                          );
                        }

                        if (step.pendingInvite) {
                          return (
                            <li
                              key={step.label}
                              className="flex flex-wrap items-center justify-between gap-3 p-3 rounded-control bg-amber-tint/50 border border-border"
                            >
                              <div className="flex items-center gap-3 min-w-0">
                                <span
                                  aria-hidden="true"
                                  className="w-5 h-5 rounded-full border border-amber bg-surface flex items-center justify-center shrink-0"
                                >
                                  <span className="w-1.5 h-1.5 rounded-full bg-amber" />
                                </span>
                                <span className="font-body text-body-medium text-ink">
                                  {step.label}
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={invitationResent}
                                onClick={resendInvitation}
                                className={`min-h-[44px] px-3.5 py-2 rounded-control border font-label text-caption inline-flex items-center gap-1.5 transition-[background-color,border-color,color,transform] duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0 whitespace-nowrap ${
                                  invitationResent
                                    ? 'border-sage/40 bg-sage-tint/70 text-ink cursor-default'
                                    : 'border-ink bg-surface text-ink hover:bg-sunken active:scale-[0.985]'
                                }`}
                              >
                                {invitationResent && (
                                  <Check
                                    className="w-3.5 h-3.5 text-sage-deep animate-check-pop"
                                    strokeWidth={2}
                                    aria-hidden="true"
                                  />
                                )}
                                <span>{invitationResent ? 'Invitation resent' : 'Resend invitation'}</span>
                              </button>
                            </li>
                          );
                        }

                        return (
                          <li key={step.label} className="flex items-center gap-3 py-1">
                            <span
                              aria-hidden="true"
                              className="w-5 h-5 rounded-full border border-border bg-surface shrink-0"
                            />
                            <span className="font-body text-body text-ink">{step.label}</span>
                          </li>
                        );
                      })}
                    </ul>
                  </div>
                </article>
              )}
            </section>
          </>
        )}
      </div>

      <BeneficiaryDialog
        open={inviteOpen}
        onClose={() => setInviteOpen(false)}
        onSave={saveBeneficiary}
      />
    </AppShell>
  );
}
