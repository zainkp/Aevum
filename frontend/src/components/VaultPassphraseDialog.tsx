import { Eye, EyeOff, Loader2, X } from 'lucide-react';
import { useLayoutEffect, useRef, useState, type FormEvent, type RefObject } from 'react';
import { validateSetup } from '../context/encryptionSession';

interface Props {
  setup: boolean;
  busy: boolean;
  message: string | null;
  onSubmit: (phrase: string, confirmation: string, acknowledged: boolean) => Promise<void>;
  onClose: () => void;
}

function PassphraseField({ label, id, input, busy }: {
  label: string; id: string; input: RefObject<HTMLInputElement>; busy: boolean;
}) {
  const [visible, setVisible] = useState(false);
  const Icon = visible ? EyeOff : Eye;
  return (
    <div className="flex flex-col gap-sm">
      <label htmlFor={id} className="font-label text-label text-ink">{label}</label>
      <div className="relative">
        <input
          ref={input}
          id={id}
          type={visible ? 'text' : 'password'}
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          readOnly={busy}
          required
          aria-describedby="passphrase-description"
          className="w-full min-h-[46px] pl-3.5 pr-12 py-2.5 rounded-control bg-surface border border-border font-body text-base sm:text-body text-ink focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
        />
        <button
          type="button"
          aria-label={`${visible ? 'Hide' : 'Show'} ${label.toLowerCase()}`}
          aria-controls={id}
          onClick={() => setVisible(!visible)}
          className="absolute right-0 inset-y-0 w-11 inline-flex items-center justify-center rounded-control text-ink-secondary hover:text-ink focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
        >
          <Icon className="w-[18px] h-[18px]" strokeWidth={1.75} />
        </button>
      </div>
    </div>
  );
}

export function VaultPassphraseDialog({ setup, busy, message, onSubmit, onClose }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const phrase = useRef<HTMLInputElement>(null);
  const confirmation = useRef<HTMLInputElement>(null);
  const acknowledgement = useRef<HTMLInputElement>(null);
  const [validation, setValidation] = useState<string | null>(null);
  const [edited, setEdited] = useState(false);
  const error = validation ?? (edited ? null : message);

  useLayoutEffect(() => {
    const modal = dialog.current!;
    const form = modal.querySelector('form')!;
    const previous = document.activeElement;
    modal.showModal();
    phrase.current?.focus();
    return () => {
      form.reset();
      modal.close();
      if (previous instanceof HTMLElement && previous.isConnected) previous.focus();
    };
  }, []);

  useLayoutEffect(() => {
    if (!busy && message) phrase.current?.focus();
  }, [busy, message]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const value = phrase.current!.value;
    const repeat = confirmation.current?.value ?? '';
    const accepted = acknowledgement.current?.checked ?? false;
    const problem = setup ? validateSetup(value, repeat, accepted) : !value ? 'Enter your vault passphrase.' : null;
    if (problem) {
      setValidation(problem);
      const target = !setup || Array.from(value).length < 12 || !value.trim()
        ? phrase : repeat !== value ? confirmation : acknowledgement;
      target.current?.focus();
      return;
    }
    setEdited(false);
    setValidation(null);
    void onSubmit(value, repeat, accepted);
    event.currentTarget.reset();
  }

  return (
    <dialog
      ref={dialog}
      aria-labelledby="passphrase-heading"
      aria-describedby="passphrase-description"
      onCancel={(event) => { event.preventDefault(); if (!busy) onClose(); }}
      className="m-auto w-[calc(100%-2rem)] max-w-[500px] max-h-[90dvh] overflow-y-auto rounded-card bg-surface border border-border p-5 sm:p-card text-ink shadow-card backdrop:bg-ink/30"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id="passphrase-heading" className="font-title text-section-title">
          {setup ? 'Set up vault encryption' : 'Unlock your vault'}
        </h2>
        <button
          type="button" onClick={onClose} disabled={busy} aria-label="Close dialog"
          className="w-11 h-11 shrink-0 -mr-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
        >
          <X className="w-4 h-4" strokeWidth={1.75} />
        </button>
      </div>
      <p id="passphrase-description" className="font-body text-body text-ink-secondary mt-2 text-pretty">
        {setup
          ? 'Choose a long, unique passphrase of at least 12 characters. Keep it separate from your account password.'
          : 'Enter your vault passphrase for this tab. Your vault locks after 15 minutes of inactivity.'}
      </p>
      <form
        className="mt-lg flex flex-col gap-md" autoComplete="off" noValidate
        aria-busy={busy} onSubmit={submit} onInput={() => { setEdited(true); setValidation(null); }}
      >
        <PassphraseField input={phrase} id="vault-phrase" label="Vault passphrase" busy={busy} />
        {setup && (
          <>
            <PassphraseField input={confirmation} id="vault-repeat" label="Confirm passphrase" busy={busy} />
            <label className="flex items-start gap-3 p-3.5 bg-sunken rounded-control cursor-pointer">
              <input ref={acknowledgement} type="checkbox" required disabled={busy}
                className="mt-0.5 w-4 h-4 shrink-0 accent-sage-deep focus-visible:ring-2 focus-visible:ring-sage" />
              <span className="font-body text-label text-ink">
                I understand that losing this passphrase may prevent me from accessing my encrypted assets.
              </span>
            </label>
            <p className="font-body text-label text-ink-secondary">
              Setup leaves existing assets unchanged. New entries still save without encryption.
            </p>
          </>
        )}
        {error && <p role="alert" className="font-label text-label text-clay">{error}</p>}
        <div className="pt-4 border-t border-border flex flex-wrap items-center justify-end gap-2">
          <button type="button" onClick={onClose} disabled={busy}
            className="min-h-[44px] px-3 rounded-control font-label text-label text-ink-secondary hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage">
            Cancel
          </button>
          <button type="submit" disabled={busy}
            className="min-h-[44px] px-4 rounded-control inline-flex items-center justify-center gap-2 bg-ink text-surface font-label text-label hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 disabled:opacity-60">
            {busy && <Loader2 className="w-4 h-4 animate-spin" aria-hidden="true" />}
            {busy ? (setup ? 'Enabling…' : 'Unlocking…') : (setup ? 'Enable encryption' : 'Unlock vault')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
