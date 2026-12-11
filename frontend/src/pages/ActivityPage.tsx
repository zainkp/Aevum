import {
  Archive,
  CheckCircle2,
  Clock,
  Mail,
  Pencil,
  Plus,
  Users,
  type LucideIcon,
} from 'lucide-react';
import { useMemo, useState } from 'react';
import { AppShell } from '../components/AppShell';
import { StatusPill } from '../components/StatusPill';
import { useVault } from '../context/VaultContext';
import type { ActivityEvent } from '../types/aevum';

const FILTERS = ['All', 'Check-ins', 'Vault changes', 'Recovery'] as const;
type FilterTab = (typeof FILTERS)[number];

const EVENT_ICON: Record<ActivityEvent['iconName'], LucideIcon> = {
  pencil: Pencil,
  plus: Plus,
  mail: Mail,
  check: CheckCircle2,
  users: Users,
  archive: Archive,
};

const TILE_TONE: Record<ActivityEvent['tileTone'], string> = {
  sunken: 'bg-sunken text-ink',
  amber: 'bg-amber-tint text-amber',
  sage: 'bg-sage-tint text-sage-deep',
};

export function ActivityPage() {
  const { events, checkInHistory } = useVault();
  const [activeFilter, setActiveFilter] = useState<FilterTab>('All');
  const [dateRange, setDateRange] = useState<'all' | '30' | '90'>('all');

  const filteredEvents = useMemo(() => {
    return events.filter((ev) => {
      const matchesCat = activeFilter === 'All' || ev.category === activeFilter;
      const matchesRange =
        dateRange === 'all' ||
        (dateRange === '30' && ev.daysAgo <= 30) ||
        (dateRange === '90' && ev.daysAgo <= 90);
      return matchesCat && matchesRange;
    });
  }, [events, activeFilter, dateRange]);

  const emptyMessage =
    activeFilter === 'Recovery'
      ? {
          title: 'No recovery events.',
          body: 'Requests, cancellations and releases will appear here.',
        }
      : {
          title: 'No activity recorded yet.',
          body: 'Check-ins, vault updates, and recovery activity will appear here.',
        };

  return (
    <AppShell title="Activity">
      <div className="max-w-[1080px] mx-auto flex flex-col gap-lg">
        {/* Audit Summary Bar (no duplicate page title) */}
        <section className="pb-md border-b border-border flex flex-col gap-1">
          <span className="font-caption text-caption uppercase text-ink-secondary">
            Audit log
          </span>
          <p className="font-body text-body text-ink-secondary text-pretty">
            Chronological record of continuity check-ins, vault updates, and recovery activity.
          </p>
        </section>

        {/* Filter Chips + Date-Range Select */}
        <section className="flex flex-wrap items-center justify-between gap-md">
          <div className="flex flex-wrap items-center gap-sm" role="tablist" aria-label="Activity filter">
            {FILTERS.map((f) => {
              const isActive = activeFilter === f;
              return (
                <button
                  key={f}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setActiveFilter(f)}
                  className={`min-h-[44px] px-4 py-2 rounded-control font-label text-label border transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage whitespace-nowrap ${
                    isActive
                      ? 'bg-sage-tint border-sage/40 text-ink'
                      : 'bg-surface border-border text-ink-secondary hover:text-ink hover:bg-sunken/60'
                  }`}
                >
                  {f}
                </button>
              );
            })}
          </div>

          <div>
            <label htmlFor="date-range" className="sr-only">
              Date range
            </label>
            <select
              id="date-range"
              value={dateRange}
              onChange={(e) => setDateRange(e.target.value as 'all' | '30' | '90')}
              className="min-h-[44px] px-3.5 py-2 pr-9 rounded-control bg-surface border border-border font-label text-label text-ink focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
            >
              <option value="all">All time</option>
              <option value="30">Last 30 days</option>
              <option value="90">Last 90 days</option>
            </select>
          </div>
        </section>

        {/* 8 + 4 Columns */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-card items-start">
          {/* Left: Events Grouped by Date (8 cols) */}
          <div className="lg:col-span-8 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card">
            {filteredEvents.length === 0 ? (
              <div className="py-12 flex flex-col items-center text-center gap-3">
                <span className="w-11 h-11 rounded-full bg-sunken flex items-center justify-center text-ink-secondary">
                  <Clock className="w-5 h-5" strokeWidth={1.75} />
                </span>
                <p className="font-body text-card-title text-ink">{emptyMessage.title}</p>
                <p className="font-body text-body text-ink-secondary max-w-sm text-pretty">
                  {emptyMessage.body}
                </p>
              </div>
            ) : (
              <div className="flex flex-col divide-y divide-border/70">
                {filteredEvents.map((ev) => {
                  const EvIcon = EVENT_ICON[ev.iconName];
                  return (
                    <div
                      key={ev.id}
                      className="py-4 first:pt-0 last:pb-0 flex items-center justify-between gap-4"
                    >
                      <div className="flex items-center gap-4 min-w-0">
                        <span
                          className={`w-10 h-10 rounded-control flex items-center justify-center shrink-0 ${TILE_TONE[ev.tileTone]}`}
                        >
                          <EvIcon className="w-[18px] h-[18px]" strokeWidth={1.75} />
                        </span>
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2.5">
                            <p className="font-body text-body-medium text-ink">{ev.title}</p>
                            {ev.pill && (
                              <StatusPill
                                tone={ev.pill.tone}
                                icon={ev.pill.iconName === 'check' ? CheckCircle2 : Clock}
                                label={ev.pill.label}
                              />
                            )}
                          </div>
                          <p className="font-body text-label text-ink-secondary mt-0.5">
                            {ev.detail}
                          </p>
                        </div>
                      </div>

                      <div className="text-right shrink-0">
                        <span className="font-caption text-caption uppercase text-ink-secondary block tabular-nums">
                          {ev.date}
                        </span>
                        <span className="font-label text-label text-ink-secondary tabular-nums">
                          {ev.time}
                        </span>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Right: Check-in History (4 cols) */}
          <aside
            aria-label="Check-in history"
            className="lg:col-span-4 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg"
          >
            <div>
              <h2 className="font-body text-card-title text-ink">Check-in history</h2>
              <p className="font-caption text-caption uppercase text-ink-secondary mt-1">
                {checkInHistory.length > 0
                  ? `Last ${Math.min(4, checkInHistory.length)} check-ins`
                  : 'No check-ins yet'}
              </p>
            </div>

            {checkInHistory.length === 0 ? (
              <p className="font-body text-body text-ink-secondary">
                No check-ins recorded yet. Confirmed check-ins will appear here.
              </p>
            ) : (
              <ol className="flex flex-col">
                {checkInHistory.slice(0, 4).map((item, idx) => (
                  <li key={`${item.date}-${idx}`} className="relative">
                    {item.gap && (
                      <div className="flex items-center gap-3 py-2 pl-1.5">
                        <span aria-hidden="true" className="w-px h-5 bg-border ml-[3px]" />
                        <span className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
                          {item.gap}
                        </span>
                      </div>
                    )}
                    <div className="flex items-center justify-between gap-3 py-1">
                      <div className="flex items-center gap-3">
                        <span aria-hidden="true" className="w-2.5 h-2.5 rounded-full bg-sage shrink-0" />
                        <span className="font-body text-body-medium text-ink tabular-nums">
                          {item.date}
                        </span>
                      </div>
                      <span className="font-caption text-caption text-ink-secondary tabular-nums">
                        {item.time}
                      </span>
                    </div>
                  </li>
                ))}
              </ol>
            )}
          </aside>
        </section>
      </div>
    </AppShell>
  );
}
