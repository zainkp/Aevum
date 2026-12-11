import type { LucideIcon } from 'lucide-react';

export type StatusTone = 'sage' | 'amber' | 'sunken';

interface StatusPillProps {
  tone?: StatusTone;
  icon?: LucideIcon;
  label: string;
}

const TONE_STYLES: Record<StatusTone, string> = {
  sage: 'bg-sage-tint text-ink',
  amber: 'bg-amber-tint text-ink',
  sunken: 'bg-sunken text-ink-secondary',
};

const ICON_COLORS: Record<StatusTone, string> = {
  sage: 'text-sage-deep',
  amber: 'text-amber',
  sunken: 'text-ink-secondary',
};

export function StatusPill({ tone = 'sunken', icon: PillIcon, label }: StatusPillProps) {
  return (
    <span
      role="status"
      className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full font-label text-caption whitespace-nowrap ${TONE_STYLES[tone]}`}
    >
      {PillIcon && (
        <PillIcon className={`w-3.5 h-3.5 shrink-0 ${ICON_COLORS[tone]}`} strokeWidth={1.75} />
      )}
      <span>{label}</span>
    </span>
  );
}
