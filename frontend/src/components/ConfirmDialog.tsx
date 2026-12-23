import { AlertCircle, Loader2, X } from 'lucide-react';
import { useId, useLayoutEffect, useRef, type ReactNode } from 'react';

export interface ConfirmDialogProps {
  open: boolean;
  title: string;
  description: ReactNode;
  details?: ReactNode;
  confirmLabel: string;
  confirmingLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'neutral';
  busy?: boolean;
  error?: string | null;
  onConfirm: () => void | Promise<void>;
  onCancel: () => void;
}

export function ConfirmDialog({
  open,
  title,
  description,
  details,
  confirmLabel,
  confirmingLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}: ConfirmDialogProps) {
  if (!open) return null;

  return (
    <ConfirmDialogContent
      title={title}
      description={description}
      details={details}
      confirmLabel={confirmLabel}
      confirmingLabel={confirmingLabel}
      cancelLabel={cancelLabel}
      tone={tone}
      busy={busy}
      error={error}
      onConfirm={onConfirm}
      onCancel={onCancel}
    />
  );
}

function ConfirmDialogContent({
  title,
  description,
  details,
  confirmLabel,
  confirmingLabel,
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  error = null,
  onConfirm,
  onCancel,
}: Omit<ConfirmDialogProps, 'open'>) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const previousFocus = document.activeElement;
    if (!dialog.open) {
      dialog.showModal();
    }
    // Safe initial focus: default to Cancel so accidental Enter never triggers a destructive action.
    cancelButtonRef.current?.focus();

    return () => {
      if (dialog.open) {
        dialog.close();
      }
      if (previousFocus instanceof HTMLElement && previousFocus.isConnected) {
        previousFocus.focus();
      }
    };
  }, []);

  const handleConfirm = () => {
    if (busy) return;
    void onConfirm();
  };

  const confirmClasses =
    tone === 'danger'
      ? 'bg-[#9B4F3B] text-surface hover:bg-[#874331] focus-visible:ring-[#9B4F3B]'
      : 'bg-ink text-surface hover:bg-ink/90 focus-visible:ring-sage';

  return (
    <dialog
      ref={dialogRef}
      aria-modal="true"
      aria-labelledby={titleId}
      aria-describedby={descriptionId}
      onCancel={(event) => {
        event.preventDefault();
        if (!busy) onCancel();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget && !busy) {
          onCancel();
        }
      }}
      className="animate-modal-in m-auto w-[calc(100%-2rem)] max-w-[480px] max-h-[90dvh] overflow-y-auto rounded-card bg-surface border border-border p-5 sm:p-card text-ink shadow-card backdrop:bg-ink/30"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id={titleId} className="font-title text-section-title text-ink">
          {title}
        </h2>
        <button
          type="button"
          disabled={busy}
          onClick={onCancel}
          aria-label="Close dialog"
          className="w-11 h-11 shrink-0 -mr-2 -mt-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-50"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </div>

      <p
        id={descriptionId}
        className="font-body text-body text-ink-secondary mt-2 text-pretty"
      >
        {description}
      </p>

      {details && (
        <div className="mt-md p-3.5 rounded-control bg-sunken/70 border border-border flex flex-col gap-2">
          {details}
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="mt-md p-3.5 rounded-control bg-sunken border border-clay/40 flex items-start gap-2.5 text-clay"
        >
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
          <span className="font-label text-label text-pretty">{error}</span>
        </div>
      )}

      <div className="mt-lg pt-4 border-t border-border flex flex-wrap items-center justify-end gap-2.5">
        <button
          ref={cancelButtonRef}
          type="button"
          disabled={busy}
          onClick={onCancel}
          className="min-h-[44px] px-4 py-2 rounded-control border border-border bg-surface text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-50"
        >
          {cancelLabel}
        </button>
        <button
          type="button"
          disabled={busy}
          aria-busy={busy}
          onClick={handleConfirm}
          className={`min-h-[44px] px-4 py-2 rounded-control font-label text-label inline-flex items-center justify-center gap-2 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:opacity-60 disabled:cursor-not-allowed ${confirmClasses}`}
        >
          {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
          <span>{busy ? (confirmingLabel ?? confirmLabel) : confirmLabel}</span>
        </button>
      </div>
    </dialog>
  );
}
