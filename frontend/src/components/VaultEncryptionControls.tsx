import { AlertCircle, KeyRound, Loader2, Lock, LockOpen } from 'lucide-react';
import { useEncryption } from '../context/EncryptionContext';
import type { EncryptionStatus } from '../context/encryptionSession';

const states = {
  loading: { icon: Loader2, label: 'Checking', action: 'Checking vault' },
  unconfigured: { icon: KeyRound, label: 'Not set up', action: 'Set up encryption' },
  locked: { icon: Lock, label: 'Locked', action: 'Unlock vault' },
  unlocked: { icon: LockOpen, label: 'Unlocked', action: 'Lock vault' },
  error: { icon: AlertCircle, label: 'Unavailable', action: 'Retry' },
};

export function encryptionLabel(status: EncryptionStatus) {
  return states[status].label;
}

export function VaultEncryptionControls({ compact = false }: { compact?: boolean }) {
  const { status, message, busy, requestPassphrase, lockVault, refreshEncryptionStatus } = useEncryption();
  const { icon: Icon, label, action } = states[status];
  const activate = status === 'unlocked' ? lockVault : status === 'error' ? refreshEncryptionStatus : requestPassphrase;
  const loading = status === 'loading';
  const description = {
    loading: 'Checking your vault encryption settings…',
    unconfigured: 'Set a separate vault passphrase. Existing assets and new entries remain unencrypted.',
    locked: 'Encryption is configured. Unlock this tab with your vault passphrase. Unencrypted entries remain available.',
    unlocked: 'This tab locks after 15 minutes of inactivity. Setup leaves existing assets unchanged. New entries still save without encryption.',
    error: message,
  }[status];
  const title = `Vault encryption · ${label} · ${action}`;
  const icon = <Icon aria-hidden="true" strokeWidth={1.75}
    className={`w-4 h-4 shrink-0 ${loading ? 'animate-spin' : status === 'error' ? 'text-clay' : 'text-ink-secondary'}`} />;
  const button = (
    <button
      type="button" disabled={loading || busy} onClick={activate}
      title={compact ? title : undefined} aria-label={compact ? title : undefined}
      aria-haspopup={status === 'locked' || status === 'unconfigured' ? 'dialog' : undefined}
      className={`min-h-[44px] min-w-[44px] inline-flex shrink-0 items-center justify-center gap-2 rounded-control font-label text-label text-ink hover:bg-sunken transition-colors duration-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 ${compact ? 'xl:px-3' : 'px-4 border border-border bg-surface'}`}
    >
      {compact ? <>{icon}<span className="hidden xl:inline">{label}</span></> : action}
    </button>
  );
  if (compact) return button;
  return (
    <section aria-label="Vault encryption" className="bg-surface rounded-card border border-border shadow-card px-5 py-4 sm:px-6 flex flex-wrap sm:flex-nowrap gap-4 items-center justify-between">
      <div className="min-w-0" aria-live="polite">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <h2 className="font-body text-card-title text-ink">Vault encryption</h2>
          <span className="inline-flex items-center gap-1.5 font-label text-label text-ink-secondary">{icon}{label}</span>
        </div>
        <p className="font-body text-label text-ink-secondary mt-1 text-pretty">{description}</p>
      </div>
      {button}
    </section>
  );
}
