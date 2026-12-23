import { ethers } from 'ethers';
import {
  AlertCircle,
  ArrowUpRight,
  CheckCircle2,
  ChevronRight,
  Clock,
  EyeOff,
  Mail,
  RefreshCw,
  Trash2,
  Wallet,
} from 'lucide-react';
import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { BeneficiaryDialog } from '../components/BeneficiaryDialog';
import { BeneficiaryRegistrationAction } from '../components/BeneficiaryRegistrationAction';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { EnrollmentInvitationAction } from '../components/EnrollmentInvitationAction';
import { SharedKeySyncAction } from '../components/SharedKeySyncAction';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { useVault } from '../context/VaultContext';
import { sharingPending } from '../services/assetContent';
import { isStaleOnChainStatus } from '../services/contractService';
import { useWallet } from '../context/WalletContext';
import { formatShortAddress } from '../services/walletService';

const RELATIONSHIPS = [
  'Mother',
  'Father',
  'Spouse / Partner',
  'Sibling',
  'Child',
  'Trusted friend',
];

export function BeneficiariesPage() {
  const { user } = useAuth();
  const {
    assets,
    beneficiary,
    invitationResent,
    vaultId,
    onChainVaultId,
    onChainChainId,
    contractAddress,
    onChainSnapshot,
    onChainInspection,
    isOnChainBusy,
    onChainError,
    onChainNotice,
    clearOnChainError,
    clearOnChainNotice,
    saveBeneficiary,
    removeBeneficiary,
    resendInvitation,
    syncBeneficiaryOnChain,
    recordBeneficiaryRegistration,
  } = useVault();

  const { address: connectedAddress, savedAddress, chainId: activeChainId } = useWallet();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [removeDialogOpen, setRemoveDialogOpen] = useState(false);
  const [removingBeneficiary, setRemovingBeneficiary] = useState(false);
  const [removeError, setRemoveError] = useState<string | null>(null);
  const [registrationRevision, setRegistrationRevision] = useState(0);

  // Empty-state inline form fields
  const [fullName, setFullName] = useState('');
  const [relationship, setRelationship] = useState('Mother');
  const [email, setEmail] = useState('');
  const [walletAddress, setWalletAddress] = useState('');
  const [walletError, setWalletError] = useState<string | null>(null);
  const [note, setNote] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);

  const sharedAssets = assets.filter((a) => a.sharedWithMeera && !a.isDraft && a.encryptionVersion === null);
  const pendingCount = assets.filter(sharingPending).length;
  const privateCount = assets.filter((a) => !a.sharedWithMeera).length;

  const validateInlineWallet = (raw: string): string | null | undefined => {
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

  const handleInlineSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!fullName.trim() || !email.trim() || !acknowledged) return;
    const validatedWallet = validateInlineWallet(walletAddress);
    if (validatedWallet === undefined) return;

    saveBeneficiary({
      name: fullName,
      relationship,
      email,
      personalNote: note,
      walletAddress: validatedWallet,
    });
    setFullName('');
    setEmail('');
    setWalletAddress('');
    setWalletError(null);
    setNote('');
    setAcknowledged(false);
  };

  if (!beneficiary) {
    const inlineFirstName = fullName.trim().split(/\s+/)[0] || 'your beneficiary';
    const canSendInline =
      fullName.trim().length > 0 && email.trim().length > 0 && acknowledged;

    return (
      <AppShell title="Beneficiaries">
        <div className="max-w-[1080px] mx-auto flex flex-col gap-card">
          <section className="pb-md border-b border-border">
            <span className="font-caption text-caption uppercase text-ink-secondary">
              Trusted contact · 0 of 1
            </span>
            <p className="font-body text-body text-ink-secondary mt-1.5 max-w-xl text-pretty">
              Designate one trusted person who can receive your shared assets if you stop checking in.
            </p>
          </section>

          <section className="max-w-[640px] bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
            <div>
              <h2 className="font-title text-section-title text-ink">Invite your beneficiary</h2>
              <p className="font-body text-body text-ink-secondary mt-1">
                Save their contact details first. Once their wallet is designated on-chain, you can create an enrollment link.
              </p>
            </div>

            <form onSubmit={handleInlineSubmit} className="flex flex-col gap-md">
              <div className="flex flex-col gap-sm">
                <label htmlFor="ben-name-inline" className="font-label text-label text-ink">
                  Full name
                </label>
                <input
                  id="ben-name-inline"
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
                  <label htmlFor="ben-rel-inline" className="font-label text-label text-ink">
                    Relationship
                  </label>
                  <select
                    id="ben-rel-inline"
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
                  <label htmlFor="ben-email-inline" className="font-label text-label text-ink">
                    Email
                  </label>
                  <input
                    id="ben-email-inline"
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
                <label htmlFor="ben-wallet-inline" className="font-label text-label text-ink">
                  Beneficiary Wallet Address (optional)
                </label>
                <input
                  id="ben-wallet-inline"
                  type="text"
                  value={walletAddress}
                  onChange={(e) => {
                    setWalletAddress(e.target.value);
                    if (walletError) setWalletError(null);
                  }}
                  placeholder="0x..."
                  aria-invalid={walletError ? 'true' : undefined}
                  aria-describedby={walletError ? 'ben-wallet-inline-error' : undefined}
                  className={`w-full min-h-[44px] px-3.5 py-2.5 rounded-control bg-surface border font-mono text-[13px] text-ink placeholder:text-ink-tertiary focus:outline-none focus:ring-2 ${
                    walletError
                      ? 'border-clay focus:border-clay focus:ring-clay/25'
                      : 'border-border focus:border-sage focus:ring-sage/30'
                  }`}
                />
                {walletError ? (
                  <div
                    id="ben-wallet-inline-error"
                    className="flex items-center gap-1.5 text-clay"
                    role="alert"
                  >
                    <AlertCircle className="w-4 h-4 shrink-0" strokeWidth={1.75} />
                    <span className="font-label text-label">{walletError}</span>
                  </div>
                ) : (
                  <p className="font-body text-caption text-ink-secondary">
                    Ethereum address authorized to claim recovery on-chain after grace period.
                  </p>
                )}
              </div>

              <div className="flex flex-col gap-sm">
                <label htmlFor="ben-note-inline" className="font-label text-label text-ink">
                  Personal note (optional)
                </label>
                <textarea
                  id="ben-note-inline"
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
                  I understand {inlineFirstName} can only access shared assets after a recovery
                </span>
              </label>

              <div className="pt-4 border-t border-border flex items-center justify-end">
                <button
                  type="submit"
                  disabled={!canSendInline}
                  className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
                >
                  Send invitation
                </button>
              </div>
            </form>
          </section>
        </div>
      </AppShell>
    );
  }

  const firstName = beneficiary.name.split(' ')[0];
  const isOnChainStale = Boolean(
    onChainVaultId && isStaleOnChainStatus(onChainInspection?.status)
  );
  const isOnChainVerified = Boolean(
    onChainVaultId && onChainSnapshot && onChainInspection?.status === 'verified'
  );
  const beneficiaryDiffersOnChain = Boolean(
    isOnChainVerified &&
      onChainSnapshot &&
      beneficiary.walletAddress &&
      onChainSnapshot.beneficiary.toLowerCase() !== beneficiary.walletAddress.toLowerCase()
  );
  const handleConfirmRemove = async () => {
    if (removingBeneficiary) return;
    setRemoveError(null);
    setRemovingBeneficiary(true);
    const result = await removeBeneficiary();
    setRemovingBeneficiary(false);
    if (result.error) {
      setRemoveError(result.error);
      return;
    }
    setRemoveDialogOpen(false);
  };

  const canSyncBeneficiary = Boolean(
    onChainVaultId &&
      beneficiary.walletAddress &&
      !isOnChainStale &&
      (!beneficiary.isSyncedOnChain || beneficiaryDiffersOnChain)
  );

  return (
    <AppShell title="Beneficiaries">
      <div className="max-w-[1080px] mx-auto flex flex-col gap-card">
        {/* Contact Summary Bar (no duplicate page title) */}
        <section className="pb-md border-b border-border flex flex-col gap-1">
          <span className="font-caption text-caption uppercase text-ink-secondary">
            Trusted contact · 1 of 1
          </span>
          <p className="font-body text-body text-ink-secondary text-pretty">
            One trusted person designated to receive shared assets if recovery is needed.
          </p>
        </section>

        {/* Main Beneficiary Card */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-lg">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex items-center gap-4">
              <span
                aria-hidden="true"
                className="w-14 h-14 rounded-full bg-sunken border border-border flex items-center justify-center font-title text-section-title text-ink shrink-0"
              >
                {beneficiary.initials}
              </span>
              <div>
                <div className="flex items-baseline gap-2.5 flex-wrap">
                  <h2 className="font-title text-section-title text-ink">{beneficiary.name}</h2>
                  <span className="font-body text-body text-ink-secondary">
                    · {beneficiary.relationship}
                  </span>
                </div>
                <p className="font-body text-body text-ink-secondary mt-0.5">{beneficiary.email}</p>
                <div className="flex flex-wrap items-center gap-3 mt-1.5">
                  <p className="font-caption text-caption uppercase text-ink-secondary tabular-nums">
                    Invited {beneficiary.invitedDate}
                  </p>
                  <span className="text-ink-tertiary">·</span>
                  <span className="inline-flex items-center gap-1.5 font-mono text-[12px] text-ink-secondary">
                    <Wallet className="w-3.5 h-3.5 text-ink-tertiary" strokeWidth={1.75} />
                    {beneficiary.walletAddress
                      ? formatShortAddress(beneficiary.walletAddress)
                      : 'No wallet address'}
                  </span>
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {canSyncBeneficiary && beneficiary.walletAddress && (
                <button
                  type="button"
                  disabled={isOnChainBusy}
                  onClick={() => void syncBeneficiaryOnChain(beneficiary.walletAddress ?? null)}
                  className="min-h-[44px] px-4 py-2 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
                >
                  <RefreshCw className="w-4 h-4" strokeWidth={1.75} />
                  <span>{isOnChainBusy ? 'Syncing…' : 'Sync to Smart Contract'}</span>
                </button>
              )}

              <button
                type="button"
                onClick={resendInvitation}
                className="min-h-[44px] px-4 py-2 rounded-control border border-ink text-ink bg-surface font-label text-label inline-flex items-center gap-2 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
              >
                <Mail className="w-4 h-4" strokeWidth={1.75} />
                <span>{invitationResent ? 'Invitation resent' : 'Resend invitation'}</span>
              </button>

              <button
                type="button"
                onClick={() => setDialogOpen(true)}
                className="min-h-[44px] px-3 py-2 rounded-control font-label text-label text-ink-secondary hover:text-ink hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage"
              >
                Edit details
              </button>

              <button
                type="button"
                disabled={removingBeneficiary}
                onClick={() => {
                  setRemoveError(null);
                  setRemoveDialogOpen(true);
                }}
                className="min-h-[44px] px-3 py-2 rounded-control font-label text-label text-ink inline-flex items-center gap-1.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
              >
                <Trash2 className="w-4 h-4 text-clay" strokeWidth={1.75} />
                <span>Remove</span>
              </button>
            </div>
          </div>

          {user && vaultId && onChainVaultId && onChainChainId && contractAddress && beneficiary.walletAddress && !isOnChainStale ? (
            !isOnChainBusy && <div className="grid gap-4"
              key={[user.id, vaultId, beneficiary.id, beneficiary.walletAddress, onChainVaultId, onChainChainId, contractAddress].join(':')}>
              <EnrollmentInvitationAction
                key={registrationRevision}
                ownerId={user.id} vaultId={vaultId} beneficiaryId={beneficiary.id} beneficiaryWallet={beneficiary.walletAddress}
                onChainVaultId={onChainVaultId} chainId={onChainChainId} contractAddress={contractAddress}
              />
              <BeneficiaryRegistrationAction
                ownerId={user.id} vaultId={vaultId} beneficiaryId={beneficiary.id} beneficiaryWallet={beneficiary.walletAddress}
                onChainVaultId={onChainVaultId} chainId={onChainChainId} contractAddress={contractAddress}
                savedAddress={savedAddress} connectedAddress={connectedAddress} activeChainId={activeChainId}
                onRegistered={() => {
                  setRegistrationRevision((revision) => revision + 1);
                  recordBeneficiaryRegistration(user.id, vaultId);
                }}
                onRenewed={() => {
                  setRegistrationRevision((revision) => revision + 1);
                  recordBeneficiaryRegistration(user.id, vaultId, { renewal: true });
                }}
              />
            </div>
          ) : isOnChainStale ? (
            <div
              role="status"
              className="p-3.5 rounded-control bg-amber-tint/40 border border-amber/40 flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 flex-1 min-w-[220px]">
                <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                <div className="flex flex-col gap-0.5">
                  <span className="font-label text-label text-ink">
                    Owner vault was not found on-chain for this network
                  </span>
                  <span className="font-body text-caption text-ink-secondary text-pretty">
                    {onChainInspection?.message ?? 'Re-register your vault in Recovery Settings before syncing or enrolling your beneficiary.'}
                  </span>
                </div>
              </div>
              <Link
                to="/recovery"
                className="min-h-[36px] px-3.5 py-1.5 rounded-control border border-ink bg-surface text-ink font-label text-label inline-flex items-center gap-1.5 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0"
              >
                <span>Open Recovery Settings</span>
                <ArrowUpRight className="w-3.5 h-3.5" strokeWidth={1.75} />
              </Link>
            </div>
          ) : (
            <p className="pt-4 border-t border-border font-body text-caption text-ink-secondary">
              Register your vault and designate your beneficiary’s wallet on-chain to create an enrollment link.
            </p>
          )}

          {onChainNotice && !onChainError && (
            <div
              role="status"
              className="p-3.5 rounded-control bg-sage-tint/40 border border-sage/40 flex items-start justify-between gap-3 text-sage-deep"
            >
              <div className="flex items-start gap-2.5">
                <CheckCircle2 className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
                <span className="font-label text-label">{onChainNotice}</span>
              </div>
              <button
                type="button"
                onClick={clearOnChainNotice}
                className="font-label text-caption text-ink-secondary hover:text-ink shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {onChainError && (
            <div
              role="alert"
              className="p-3.5 rounded-control bg-sunken border border-clay/40 flex items-start justify-between gap-3 text-clay"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
                <span className="font-label text-label">{onChainError}</span>
              </div>
              <button
                type="button"
                onClick={clearOnChainError}
                className="font-label text-caption text-ink-secondary hover:text-ink shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          {/* Status Progression & On-Chain Sync Line */}
          <div className="pt-4 border-t border-border flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <StatusPill tone="sage" icon={CheckCircle2} label="Invited" />
              <ChevronRight className="w-4 h-4 text-ink-tertiary hidden sm:block" strokeWidth={1.75} />
              <StatusPill
                tone={beneficiary.status === 'Verified' ? 'sage' : 'amber'}
                icon={beneficiary.status === 'Verified' ? CheckCircle2 : Clock}
                label={beneficiary.status === 'Verified' ? 'Contact accepted' : 'Contact acceptance pending'}
              />
              <ChevronRight className="w-4 h-4 text-ink-tertiary hidden sm:block" strokeWidth={1.75} />
              <StatusPill
                tone={
                  isOnChainStale
                    ? 'amber'
                    : beneficiary.isSyncedOnChain && !beneficiaryDiffersOnChain
                      ? 'sage'
                      : 'sunken'
                }
                icon={
                  isOnChainStale
                    ? AlertCircle
                    : beneficiary.isSyncedOnChain && !beneficiaryDiffersOnChain
                      ? CheckCircle2
                      : Clock
                }
                label={
                  isOnChainStale
                    ? 'Stale on-chain state'
                    : beneficiary.isSyncedOnChain && !beneficiaryDiffersOnChain
                      ? 'Synced on-chain'
                      : 'Not synced on-chain'
                }
              />
            </div>

            {onChainVaultId && !beneficiary.walletAddress && (
              <span className="font-body text-caption text-ink-secondary">
                Add a wallet address in Edit details to sync on-chain.
              </span>
            )}
          </div>
        </article>

        {/* Below: 7 + 5 columns */}
        <section className="grid grid-cols-1 lg:grid-cols-12 gap-card items-start">
          {/* Left: What beneficiary can access */}
          <article className="lg:col-span-7 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
            <div className="flex flex-wrap items-baseline justify-between gap-4">
              <div>
                <h2 className="font-body text-card-title text-ink">
                  What {firstName} can access
                </h2>
                <p className="font-caption text-caption uppercase text-ink-secondary mt-1 tabular-nums">
                  {sharedAssets.length} legacy assets marked for sharing
                </p>
              </div>
              <Link
                to="/vault"
                className="min-h-[44px] inline-flex items-center gap-1 font-label text-label text-ink hover:text-sage-deep transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage rounded-control px-1 whitespace-nowrap shrink-0"
              >
                <span>Manage in My Vault</span>
                <ArrowUpRight className="w-4 h-4" strokeWidth={1.75} />
              </Link>
            </div>

            {pendingCount > 0 && (
              <div className="flex flex-col gap-3">
                <p className="font-body text-label text-ink-secondary">
                  Beneficiary key synchronization is pending for {pendingCount} encrypted {pendingCount === 1 ? 'asset' : 'assets'}.
                  Only you can decrypt them.
                </p>
                <SharedKeySyncAction />
              </div>
            )}
            {sharedAssets.length === 0 ? (
              <p className="font-body text-body text-ink-secondary py-4">
                No legacy assets are currently marked for sharing with {firstName}.
              </p>
            ) : (
              <ul className="divide-y divide-border/70">
                {sharedAssets.map((item) => (
                  <li key={item.id} className="py-2.5 flex items-center justify-between gap-4">
                    <span className="font-body text-body text-ink">{item.title}</span>
                    <span className="font-caption text-caption uppercase text-ink-secondary shrink-0">
                      {item.category}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </article>

          {/* Right: Quiet card "What beneficiary cannot see" */}
          <article className="lg:col-span-5 bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
            <div className="flex items-center gap-2.5">
              <EyeOff className="w-[18px] h-[18px] text-sage-deep shrink-0" strokeWidth={1.75} />
              <h2 className="font-body text-card-title text-ink">What {firstName} cannot see</h2>
            </div>
            <p className="font-body text-body text-ink-secondary text-pretty">
              Nothing while you are active. Your vault, notes, and files remain completely private as long as your continuity check-in is on schedule.
            </p>
            <p className="font-body text-body text-ink-secondary text-pretty">
              Unshared assets ({privateCount} currently marked Private) are never visible to {firstName}, even after a recovery.
            </p>
          </article>
        </section>
      </div>

      <BeneficiaryDialog
        open={dialogOpen}
        initialData={beneficiary}
        onClose={() => setDialogOpen(false)}
        onSave={saveBeneficiary}
      />

      <ConfirmDialog
        open={removeDialogOpen}
        title="Remove beneficiary?"
        description={`Are you sure you want to remove ${
          beneficiary.name || (beneficiary.walletAddress ? formatShortAddress(beneficiary.walletAddress) : 'this beneficiary')
        } from this vault?`}
        details={
          <>
            <div className="flex flex-col gap-0.5">
              <p className="font-body text-body-medium text-ink">{beneficiary.name}</p>
              <p className="font-body text-caption text-ink-secondary">{beneficiary.email}</p>
              {beneficiary.walletAddress && (
                <p className="font-mono text-[12px] text-ink-secondary break-all">
                  {beneficiary.walletAddress}
                </p>
              )}
            </div>
            <p className="pt-2 border-t border-border/70 font-body text-caption text-ink-secondary text-pretty">
              This deletes their beneficiary record, public key registration, and any associated conditional key-release envelopes and inheritance account links. Your vault and encrypted assets are not deleted.
              {onChainVaultId && beneficiary.walletAddress && (
                <>
                  {' '}
                  Removing them here does not update the AevumVault smart contract; a separate on-chain transaction is required if you need to change or clear the designated wallet on-chain.
                </>
              )}
            </p>
          </>
        }
        cancelLabel="Cancel"
        confirmLabel="Remove beneficiary"
        confirmingLabel="Removing…"
        tone="danger"
        busy={removingBeneficiary}
        error={removeError}
        onCancel={() => {
          setRemoveError(null);
          setRemoveDialogOpen(false);
        }}
        onConfirm={() => void handleConfirmRemove()}
      />
    </AppShell>
  );
}
