import { ethers } from 'ethers';
import { AlertCircle, X } from 'lucide-react';
import { useEffect, useState, type FormEvent } from 'react';
import { useWallet } from '../context/WalletContext';
import type { Beneficiary } from '../types/aevum';

interface BeneficiaryDialogProps {
  open: boolean;
  initialData?: Beneficiary | null;
  onClose: () => void;
  onSave: (data: {
    name: string;
    relationship: string;
    email: string;
    personalNote?: string;
    walletAddress?: string | null;
  }) => void;
}

const RELATIONSHIPS = [
  'Mother',
  'Father',
  'Spouse / Partner',
  'Sibling',
  'Child',
  'Trusted friend',
];

export function BeneficiaryDialog({
  open,
  initialData,
  onClose,
  onSave,
}: BeneficiaryDialogProps) {
  const { address: connectedAddress, savedAddress } = useWallet();

  const [fullName, setFullName] = useState(initialData?.name ?? '');
  const [relationship, setRelationship] = useState(initialData?.relationship ?? 'Mother');
  const [email, setEmail] = useState(initialData?.email ?? '');
  const [walletAddress, setWalletAddress] = useState(initialData?.walletAddress ?? '');
  const [note, setNote] = useState(initialData?.personalNote ?? '');
  const [acknowledged, setAcknowledged] = useState(Boolean(initialData));
  const [walletChangeAcknowledged, setWalletChangeAcknowledged] = useState(false);
  const [walletError, setWalletError] = useState<string | null>(null);

  useEffect(() => {
    if (open) {
      setFullName(initialData?.name ?? '');
      setRelationship(initialData?.relationship ?? 'Mother');
      setEmail(initialData?.email ?? '');
      setWalletAddress(initialData?.walletAddress ?? '');
      setNote(initialData?.personalNote ?? '');
      setAcknowledged(Boolean(initialData));
      setWalletChangeAcknowledged(false);
      setWalletError(null);
    }
  }, [open, initialData]);

  useEffect(() => {
    if (!open) return;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') onClose();
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [open, onClose]);

  if (!open) return null;

  const firstName = fullName.trim().split(/\s+/)[0] || 'your beneficiary';
  const replacingWallet = Boolean(initialData?.walletAddress &&
    initialData.walletAddress.toLowerCase() !== walletAddress.trim().toLowerCase());
  const canSubmit = fullName.trim().length > 0 && email.trim().length > 0 && acknowledged &&
    (!replacingWallet || walletChangeAcknowledged);

  const validateWalletAddress = (raw: string): string | null | undefined => {
    const trimmed = raw.trim();
    if (!trimmed) {
      setWalletError(null);
      return null;
    }

    if (!ethers.isAddress(trimmed)) {
      setWalletError('Please enter a valid Ethereum wallet address (0x...).');
      return undefined;
    }

    const checksummed = ethers.getAddress(trimmed);
    const ownerMatches =
      (savedAddress && checksummed.toLowerCase() === savedAddress.toLowerCase()) ||
      (connectedAddress && checksummed.toLowerCase() === connectedAddress.toLowerCase());

    if (ownerMatches) {
      setWalletError('Beneficiary wallet address cannot match your own wallet address.');
      return undefined;
    }

    setWalletError(null);
    return checksummed;
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!canSubmit) return;

    const validatedWallet = validateWalletAddress(walletAddress);
    if (validatedWallet === undefined) return;

    onSave({
      name: fullName,
      relationship,
      email,
      personalNote: note,
      walletAddress: validatedWallet,
    });
    onClose();
  };

  return (
    <div
      className="animate-quiet-fade fixed inset-0 z-50 bg-ink/30 flex items-center justify-center p-4 sm:p-lg"
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="beneficiary-dialog-title"
        className="animate-modal-in w-full max-w-[540px] bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg max-h-[90vh] overflow-y-auto"
      >
        <div className="flex items-center justify-between gap-4">
          <h2
            id="beneficiary-dialog-title"
            className="font-title text-section-title text-ink"
          >
            {initialData ? 'Edit beneficiary' : 'Add beneficiary'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close dialog"
            className="w-11 h-11 -mr-2 rounded-control inline-flex items-center justify-center text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
          >
            <X className="w-4 h-4" strokeWidth={1.75} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="flex flex-col gap-md">
          <div className="flex flex-col gap-sm">
            <label htmlFor="ben-name" className="font-label text-label text-ink">
              Full name
            </label>
            <input
              id="ben-name"
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="e.g. Meera Mehta"
              className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
            />
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-md">
            <div className="flex flex-col gap-sm">
              <label htmlFor="ben-rel" className="font-label text-label text-ink">
                Relationship
              </label>
              <select
                id="ben-rel"
                value={relationship}
                onChange={(e) => setRelationship(e.target.value)}
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
              >
                {RELATIONSHIPS.map((rel) => (
                  <option key={rel} value={rel}>
                    {rel}
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col gap-sm">
              <label htmlFor="ben-email" className="font-label text-label text-ink">
                Email
              </label>
              <input
                id="ben-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="name@example.com"
                className="w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30"
              />
            </div>
          </div>

          <div className="flex flex-col gap-sm">
            <label htmlFor="ben-wallet" className="font-label text-label text-ink">
              Beneficiary Wallet Address (optional)
            </label>
            <input
              id="ben-wallet"
              type="text"
              value={walletAddress}
              onChange={(e) => {
                setWalletAddress(e.target.value);
                if (walletError) setWalletError(null);
              }}
              placeholder="0x..."
              aria-invalid={walletError ? 'true' : undefined}
              aria-describedby={walletError ? 'ben-wallet-error' : undefined}
              className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border font-mono text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 ${
                walletError
                  ? 'border-clay focus:border-clay focus:ring-clay/25'
                  : 'border-border focus:border-sage focus:ring-sage/30'
              }`}
            />
            {walletError ? (
              <div id="ben-wallet-error" className="flex items-center gap-1.5 text-clay" role="alert">
                <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                <span className="font-label text-label">{walletError}</span>
              </div>
            ) : (
              <p className="font-body text-caption text-ink-secondary">
                Required only when syncing this beneficiary to the AevumVault smart contract.
              </p>
            )}
          </div>

          <div className="flex flex-col gap-sm">
            <label htmlFor="ben-note" className="font-label text-label text-ink">
              Personal note (optional)
            </label>
            <textarea
              id="ben-note"
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Add a brief note to include in the invitation email."
              className="w-full px-3.5 py-2.5 rounded-control bg-surface border border-border font-body text-body text-ink placeholder:text-ink-tertiary focus:outline-none focus:border-sage focus:ring-2 focus:ring-sage/30 resize-none"
            />
          </div>

          <label className="flex items-start gap-3 pt-2 cursor-pointer">
            <input
              type="checkbox"
              checked={acknowledged}
              onChange={(e) => setAcknowledged(e.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-sage-deep focus:ring-sage"
            />
            <span className="font-body text-body text-ink-secondary">
              I understand {firstName} can only access shared assets after a recovery
            </span>
          </label>

          {replacingWallet && <label className="flex items-start gap-3 cursor-pointer">
            <input type="checkbox" checked={walletChangeAcknowledged}
              onChange={(event) => setWalletChangeAcknowledged(event.target.checked)}
              className="mt-1 h-4 w-4 rounded border-border text-sage-deep focus:ring-sage" />
            <span className="font-body text-body text-ink-secondary">
              I understand that changing this wallet clears its current key registration and invalidates its outstanding invitations. Previously distributed asset keys remain usable with their original recovery kit.
            </span>
          </label>}

          <div className="pt-4 border-t border-border flex items-center justify-end gap-md">
            <button
              type="button"
              onClick={onClose}
              className="min-h-[44px] px-3 py-2 rounded-control font-label text-label text-ink-secondary hover:text-ink transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={!canSubmit}
              className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
            >
              {initialData ? 'Save changes' : 'Send invitation'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
