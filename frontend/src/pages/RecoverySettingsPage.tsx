import { AlertCircle, CheckCircle2, Clock, RefreshCw, ShieldCheck, Wallet } from 'lucide-react';
import { useEffect, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { AccountEmailCard } from '../components/AccountEmailCard';
import { AppShell } from '../components/AppShell';
import { CheckInTimeline } from '../components/CheckInTimeline';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { VaultEncryptionControls } from '../components/VaultEncryptionControls';
import { StatusPill, type StatusTone } from '../components/StatusPill';
import {
  CHECK_IN_INTERVAL_OPTIONS,
  GRACE_PERIOD_OPTIONS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import { useVault } from '../context/VaultContext';
import { useWallet } from '../context/WalletContext';
import { getAevumVaultAddress } from '../contracts/aevumVault';
import { isStaleOnChainStatus } from '../services/contractService';
import { formatShortAddress, getChainLabel } from '../services/walletService';
import type { OnChainVaultStatus } from '../types/aevum';
import { formatShortDateTime, useCurrentDate } from '../utils/dateUtils';

function formatUnixTimestamp(seconds: number | undefined): string {
  if (!seconds || seconds <= 0) return '—';
  return formatShortDateTime(new Date(seconds * 1000));
}

function getSnapshotStatusPill(status: OnChainVaultStatus): {
  label: string;
  tone: StatusTone;
} {
  switch (status) {
    case 'Active':
      return { label: 'Active', tone: 'sage' };
    case 'GracePeriod':
      return { label: 'GracePeriod', tone: 'amber' };
    case 'RecoveryEligible':
      return { label: 'RecoveryEligible', tone: 'amber' };
    case 'Recovered':
      return { label: 'Recovered', tone: 'sunken' };
  }
}

export function RecoverySettingsPage() {
  const currentDate = useCurrentDate();
  const location = useLocation();
  const {
    beneficiary,
    checkedIn,
    lastCheckInAt,
    intervalDays,
    graceDays,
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
    activateVaultOnChain,
    reRegisterVaultOnChain,
    refreshOnChainState,
    recordCheckIn,
    updateSchedule,
  } = useVault();

  const {
    address,
    savedAddress,
    chainId,
    isMetaMaskInstalled,
    isConnected,
    isVerified,
    isConnecting,
    error: walletError,
    connectAndVerify,
    disconnectWallet,
    switchToLocalhost,
    clearError: clearWalletError,
  } = useWallet();

  const [draftInterval, setDraftInterval] = useState<CheckInIntervalDays>(intervalDays);
  const [draftGrace, setDraftGrace] = useState<GracePeriodDays>(graceDays);
  const [savedNotice, setSavedNotice] = useState(false);
  const [isSwitchingNetwork, setIsSwitchingNetwork] = useState(false);
  const [disconnectDialogOpen, setDisconnectDialogOpen] = useState(false);
  const [disconnecting, setDisconnecting] = useState(false);
  const [disconnectError, setDisconnectError] = useState<string | null>(null);

  useEffect(() => {
    setDraftInterval(intervalDays);
    setDraftGrace(graceDays);
  }, [intervalDays, graceDays]);

  useEffect(() => {
    if (location.hash === '#account-email') {
      document.getElementById('account-email')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  }, [location.hash]);

  const handleConfirmDisconnect = async () => {
    if (disconnecting) return;
    setDisconnectError(null);
    setDisconnecting(true);
    const result = await disconnectWallet();
    setDisconnecting(false);
    if (result.error) {
      setDisconnectError(result.error);
      return;
    }
    setDisconnectDialogOpen(false);
  };

  const hasChanges = draftInterval !== intervalDays || draftGrace !== graceDays;
  const beneficiaryFirstName = beneficiary?.name.split(' ')[0] ?? 'your beneficiary';
  const isWalletMismatch = Boolean(savedAddress && address && !isVerified);
  const deployedOnCurrentChain = Boolean(getAevumVaultAddress(chainId));
  const isOnChainVerified = Boolean(
    onChainVaultId && onChainSnapshot && onChainInspection?.status === 'verified'
  );
  const isOnChainStale = Boolean(
    onChainVaultId && isStaleOnChainStatus(onChainInspection?.status)
  );
  const isWrongChain = Boolean(onChainVaultId && onChainInspection?.status === 'wrong_network');
  const isLocalChainTarget = onChainChainId === 31337 || chainId === 31337;
  const canReRegisterLocal = Boolean(
    onChainVaultId &&
      isOnChainStale &&
      isLocalChainTarget &&
      savedAddress &&
      isVerified &&
      isConnected &&
      chainId === 31337 &&
      deployedOnCurrentChain &&
      !isOnChainBusy
  );
  const canActivateOnChain =
    !onChainVaultId &&
    Boolean(savedAddress) &&
    isVerified &&
    isConnected &&
    deployedOnCurrentChain &&
    !isOnChainBusy;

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
      status: isOnChainVerified ? 'Active' : 'Planned',
      tone: isOnChainVerified ? 'sage' : 'sunken',
      icon: isOnChainVerified ? CheckCircle2 : Clock,
    },
  ];

  const handleSave = async () => {
    if (!hasChanges) return;
    clearOnChainError();
    await updateSchedule(draftInterval, draftGrace);
    setSavedNotice(true);
    setTimeout(() => setSavedNotice(false), 3000);
  };

  const isUnsupportedNetwork = Boolean(
    savedAddress && isVerified && isConnected && !deployedOnCurrentChain
  );

  const activationHint = !savedAddress || !isVerified
    ? 'Connect and verify your Vault Ownership Wallet below before activating on-chain.'
    : !isConnected
      ? 'Unlock or connect your browser wallet to sign the activation transaction.'
      : !deployedOnCurrentChain
        ? `AevumVault is not deployed on ${getChainLabel(chainId)}. Switch MetaMask to a supported network (e.g. Localhost 31337).`
        : null;

  const handleSwitchToLocalhost = async () => {
    clearOnChainError();
    clearOnChainNotice();
    setIsSwitchingNetwork(true);
    try {
      await switchToLocalhost();
      if (onChainVaultId) {
        await refreshOnChainState();
      }
    } finally {
      setIsSwitchingNetwork(false);
    }
  };

  const snapshotStatusPill = onChainSnapshot ? getSnapshotStatusPill(onChainSnapshot.status) : null;
  const card5Pill = !onChainVaultId
    ? { tone: 'sunken' as StatusTone, icon: Clock, label: 'Draft (Off-chain)' }
    : isOnChainVerified
      ? { tone: 'sage' as StatusTone, icon: ShieldCheck, label: 'Protected On-Chain' }
      : isOnChainStale
        ? { tone: 'amber' as StatusTone, icon: AlertCircle, label: 'Stale On-Chain State' }
        : isWrongChain
          ? { tone: 'amber' as StatusTone, icon: AlertCircle, label: 'Wrong Network' }
          : { tone: 'sunken' as StatusTone, icon: Clock, label: 'Unverified On-Chain' };

  const staleReRegisterHint =
    !savedAddress || !isVerified
      ? 'Connect and verify your Vault Ownership Wallet above before re-registering.'
      : !isConnected
        ? 'Unlock or connect your browser wallet to sign the re-registration transaction.'
        : chainId !== 31337
          ? `Switch your wallet from ${getChainLabel(chainId)} to Hardhat Local (31337) to re-register.`
          : null;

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
              disabled={isOnChainBusy}
              onClick={() => void recordCheckIn()}
              className="min-h-[44px] px-5 py-2.5 rounded-control border border-ink text-ink bg-surface font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
            >
              {isOnChainBusy
                ? 'Confirming transaction…'
                : checkedIn
                  ? 'Check-in recorded'
                  : "I'm still here"}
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

        <VaultEncryptionControls />

        <AccountEmailCard />

        {/* Card 4: Vault Ownership Wallet */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-body text-card-title text-ink">Vault Ownership Wallet</h2>
              <p className="font-body text-body text-ink-secondary mt-1 text-pretty">
                Link an Ethereum-compatible wallet by signing a free verification message. No gas fee or transaction is required.
              </p>
            </div>

            <StatusPill
              tone={isWalletMismatch ? 'amber' : isVerified && savedAddress ? 'sage' : 'sunken'}
              icon={isWalletMismatch ? AlertCircle : isVerified && savedAddress ? CheckCircle2 : Wallet}
              label={
                isWalletMismatch
                  ? 'Mismatch — re-verify'
                  : isVerified && savedAddress
                    ? 'Verified'
                    : 'Not linked'
              }
            />
          </div>

          {(savedAddress || address || chainId !== null) && (
            <dl className="p-4 rounded-control bg-sunken/70 border border-border flex flex-col gap-2.5">
              <div className="flex flex-wrap items-baseline justify-between gap-2">
                <dt className="font-caption text-caption uppercase text-ink-secondary">
                  Linked wallet
                </dt>
                <dd className="font-mono text-[13px] text-ink break-all">
                  {savedAddress ?? 'Not linked'}
                </dd>
              </div>

              {isWalletMismatch && address && (
                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                  <dt className="font-caption text-caption uppercase text-ink-secondary">
                    Connected wallet
                  </dt>
                  <dd className="font-mono text-[13px] text-ink break-all">{address}</dd>
                </div>
              )}

              {(isConnected || chainId !== null) && (
                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                  <dt className="font-caption text-caption uppercase text-ink-secondary">
                    Network
                  </dt>
                  <dd className="font-body text-label text-ink tabular-nums">
                    {getChainLabel(chainId)}
                  </dd>
                </div>
              )}
            </dl>
          )}

          {!isMetaMaskInstalled && !walletError && (
            <div
              role="status"
              className="p-3.5 rounded-control bg-sunken border border-border flex items-start gap-2.5 text-ink-secondary"
            >
              <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
              <span className="font-body text-label text-ink">
                No browser wallet detected. Install MetaMask or another EIP-1193 wallet extension to verify ownership.
              </span>
            </div>
          )}

          {walletError && (
            <div
              role="alert"
              className="p-3.5 rounded-control bg-sunken border border-clay/40 flex items-start justify-between gap-3 text-clay"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" strokeWidth={1.75} />
                <span className="font-label text-label">{walletError}</span>
              </div>
              <button
                type="button"
                onClick={clearWalletError}
                className="font-label text-caption text-ink-secondary hover:text-ink shrink-0"
              >
                Dismiss
              </button>
            </div>
          )}

          <footer className="pt-4 border-t border-border flex flex-wrap items-center justify-end gap-3">
            {savedAddress && (
              <button
                type="button"
                disabled={isConnecting || disconnecting}
                onClick={() => {
                  setDisconnectError(null);
                  setDisconnectDialogOpen(true);
                }}
                className="min-h-[44px] px-4 py-2 rounded-control border border-border bg-surface text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
              >
                Disconnect wallet
              </button>
            )}

            {(!savedAddress || isWalletMismatch) && (
              <button
                type="button"
                disabled={isConnecting || !isMetaMaskInstalled}
                onClick={() => void connectAndVerify()}
                className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
              >
                <Wallet className="w-4 h-4" strokeWidth={1.75} />
                <span>
                  {isConnecting
                    ? 'Verifying signature…'
                    : isWalletMismatch
                      ? 'Re-verify Wallet'
                      : 'Connect & Verify Wallet'}
                </span>
              </button>
            )}
          </footer>
        </article>

        {/* Card 5: On-Chain Vault Protection */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-body text-card-title text-ink">On-Chain Vault Protection</h2>
              <p className="font-body text-body text-ink-secondary mt-1 text-pretty">
                {!onChainVaultId
                  ? 'Anchor your vault continuity schedule on-chain so check-ins and recovery timing are enforced by AevumVault.sol.'
                  : isOnChainVerified
                    ? 'Your continuity schedule and deadlines are anchored to the AevumVault smart contract.'
                    : isOnChainStale
                      ? 'A saved on-chain vault reference was found, but the vault could not be verified on the current deployment.'
                      : 'Verify your live on-chain vault state using the connected wallet on the saved network.'}
              </p>
            </div>

            <StatusPill
              tone={card5Pill.tone}
              icon={card5Pill.icon}
              label={card5Pill.label}
            />
          </div>

          {!onChainVaultId ? (
            <>
              <div className="p-4 rounded-control bg-sunken/70 border border-border flex flex-col gap-1.5">
                <span className="font-caption text-caption uppercase text-ink-secondary">
                  Privacy-preserving on-chain record
                </span>
                <p className="font-body text-label text-ink-secondary text-pretty">
                  Only your hashed vault ID, owner and beneficiary wallet addresses, check-in interval ({draftInterval} days), grace period ({draftGrace} days), and check-in timestamps are stored on-chain. No personal details, files, or keys ever leave your vault.
                </p>
              </div>

              {activationHint && (
                <div
                  role="status"
                  className="p-3.5 rounded-control bg-sunken border border-border flex flex-wrap items-center justify-between gap-3"
                >
                  <div className="flex items-start gap-2.5 flex-1 min-w-[220px]">
                    <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                    <span className="font-body text-label text-ink">{activationHint}</span>
                  </div>
                  {isUnsupportedNetwork && (
                    <button
                      type="button"
                      disabled={isSwitchingNetwork}
                      onClick={() => void handleSwitchToLocalhost()}
                      className="min-h-[36px] px-3.5 py-1.5 rounded-control border border-ink bg-surface text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 shrink-0"
                    >
                      {isSwitchingNetwork
                        ? 'Switching network…'
                        : 'Switch to Hardhat Local (31337)'}
                    </button>
                  )}
                </div>
              )}
            </>
          ) : (
            <dl className="p-4 rounded-control bg-sunken/70 border border-border flex flex-col gap-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <dt className="font-caption text-caption uppercase text-ink-secondary">
                  On-chain status
                </dt>
                <dd>
                  {snapshotStatusPill ? (
                    <StatusPill tone={snapshotStatusPill.tone} label={snapshotStatusPill.label} />
                  ) : isOnChainStale ? (
                    <StatusPill
                      tone="amber"
                      icon={AlertCircle}
                      label={
                        onChainInspection?.status === 'contract_mismatch'
                          ? 'Deployment mismatch'
                          : onChainInspection?.status === 'no_contract_code'
                            ? 'Contract missing'
                            : 'Not found on-chain'
                      }
                    />
                  ) : isWrongChain ? (
                    <span className="font-body text-label text-ink-secondary">
                      Switch wallet to {getChainLabel(onChainChainId)} to read live state
                    </span>
                  ) : (
                    <span className="font-body text-label text-ink-secondary">
                      {onChainInspection?.message ?? 'Click Refresh On-Chain State to verify live state'}
                    </span>
                  )}
                </dd>
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                <dt className="font-caption text-caption uppercase text-ink-secondary">
                  {isOnChainStale && onChainInspection?.configuredContractAddress
                    ? 'Saved contract address'
                    : 'Contract address'}
                </dt>
                <dd className="font-mono text-[13px] text-ink break-all">
                  {contractAddress ?? '—'}
                </dd>
              </div>

              {isOnChainStale && onChainInspection?.configuredContractAddress && (
                <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                  <dt className="font-caption text-caption uppercase text-ink-secondary">
                    Current deployment
                  </dt>
                  <dd className="font-mono text-[13px] text-ink break-all">
                    {onChainInspection.configuredContractAddress}
                  </dd>
                </div>
              )}

              <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                <dt className="font-caption text-caption uppercase text-ink-secondary">
                  Network
                </dt>
                <dd className="font-body text-label text-ink tabular-nums">
                  {getChainLabel(onChainChainId)}
                </dd>
              </div>

              <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                <dt className="font-caption text-caption uppercase text-ink-secondary">
                  On-chain vault ID
                </dt>
                <dd className="font-mono text-[12px] text-ink-secondary break-all">
                  {formatShortAddress(onChainVaultId)}
                </dd>
              </div>

              {onChainSnapshot && (
                <>
                  <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                    <dt className="font-caption text-caption uppercase text-ink-secondary">
                      Check-in deadline
                    </dt>
                    <dd className="font-body text-label text-ink tabular-nums">
                      {formatUnixTimestamp(onChainSnapshot.checkInDeadline)}
                    </dd>
                  </div>

                  <div className="flex flex-wrap items-baseline justify-between gap-2 pt-2 border-t border-border/70">
                    <dt className="font-caption text-caption uppercase text-ink-secondary">
                      Recovery eligible
                    </dt>
                    <dd className="font-body text-label text-ink tabular-nums">
                      {formatUnixTimestamp(onChainSnapshot.recoveryEligibleAt)}
                    </dd>
                  </div>
                </>
              )}
            </dl>
          )}

          {isOnChainStale && (
            <div
              role="status"
              className="p-3.5 rounded-control bg-amber-tint/40 border border-amber/40 flex flex-col gap-2.5"
            >
              <div className="flex items-start gap-2.5">
                <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                <div className="flex flex-col gap-1">
                  <span className="font-label text-label text-ink">
                    Stale local-chain state detected
                  </span>
                  <span className="font-body text-label text-ink-secondary text-pretty">
                    {onChainInspection?.message}
                  </span>
                  {isLocalChainTarget && (
                    <span className="font-body text-caption text-ink-secondary text-pretty">
                      Re-registering re-anchors your existing vault ID and schedule on the current Hardhat deployment without modifying encrypted assets, owner encryption keys, or beneficiary recovery data.
                    </span>
                  )}
                  {isLocalChainTarget && staleReRegisterHint && (
                    <span className="font-body text-caption text-ink text-pretty">
                      {staleReRegisterHint}
                    </span>
                  )}
                </div>
              </div>
              {isConnected && chainId !== 31337 && isLocalChainTarget && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    disabled={isSwitchingNetwork}
                    onClick={() => void handleSwitchToLocalhost()}
                    className="min-h-[36px] px-3.5 py-1.5 rounded-control border border-ink bg-surface text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
                  >
                    {isSwitchingNetwork
                      ? 'Switching network…'
                      : 'Switch to Hardhat Local (31337)'}
                  </button>
                </div>
              )}
            </div>
          )}

          {isWrongChain && onChainChainId === 31337 && (
            <div
              role="status"
              className="p-3.5 rounded-control bg-sunken border border-border flex flex-wrap items-center justify-between gap-3"
            >
              <div className="flex items-start gap-2.5 flex-1 min-w-[220px]">
                <AlertCircle className="w-4 h-4 text-amber shrink-0 mt-0.5" strokeWidth={1.75} />
                <span className="font-body text-label text-ink">
                  {onChainInspection?.message}
                </span>
              </div>
              <button
                type="button"
                disabled={isSwitchingNetwork}
                onClick={() => void handleSwitchToLocalhost()}
                className="min-h-[36px] px-3.5 py-1.5 rounded-control border border-ink bg-surface text-ink font-label text-label hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 shrink-0"
              >
                {isSwitchingNetwork
                  ? 'Switching network…'
                  : 'Switch to Hardhat Local (31337)'}
              </button>
            </div>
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

          <footer className="pt-4 border-t border-border flex flex-wrap items-center justify-end gap-3">
            {!onChainVaultId ? (
              <button
                type="button"
                disabled={!canActivateOnChain}
                onClick={() => void activateVaultOnChain()}
                className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
              >
                <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
                <span>{isOnChainBusy ? 'Activating on-chain…' : 'Activate Vault On-Chain'}</span>
              </button>
            ) : (
              <>
                <button
                  type="button"
                  disabled={isOnChainBusy}
                  onClick={() => void refreshOnChainState()}
                  className="min-h-[44px] px-4 py-2 rounded-control border border-ink bg-surface text-ink font-label text-label inline-flex items-center gap-2 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60"
                >
                  <RefreshCw className={`w-4 h-4 ${isOnChainBusy ? 'animate-spin' : ''}`} strokeWidth={1.75} />
                  <span>{isOnChainBusy ? 'Refreshing…' : 'Refresh On-Chain State'}</span>
                </button>
                {isOnChainStale && isLocalChainTarget && (
                  <button
                    type="button"
                    disabled={!canReRegisterLocal}
                    onClick={() => void reRegisterVaultOnChain()}
                    className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-surface disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
                  >
                    <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
                    <span>{isOnChainBusy ? 'Re-registering…' : 'Re-register Vault On-Chain'}</span>
                  </button>
                )}
              </>
            )}
          </footer>
        </article>

        {/* Card 6: Owner cancellation safeguards */}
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
          {savedNotice && !onChainError && (
            <span className="font-label text-label text-sage-deep" role="status">
              Changes saved
            </span>
          )}
          <button
            type="button"
            disabled={!hasChanges || isOnChainBusy}
            onClick={() => void handleSave()}
            className="min-h-[44px] px-5 py-2.5 rounded-control bg-ink text-surface font-label text-label hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage focus-visible:ring-offset-2 focus-visible:ring-offset-canvas disabled:bg-sunken disabled:text-ink-secondary disabled:border disabled:border-border disabled:cursor-not-allowed"
          >
            {isOnChainBusy && hasChanges ? 'Updating schedule…' : 'Save changes'}
          </button>
        </div>
      </div>

      <ConfirmDialog
        open={disconnectDialogOpen}
        title="Disconnect wallet?"
        description="Are you sure you want to disconnect your wallet from Aevum?"
        details={
          <>
            {savedAddress && (
              <p className="font-mono text-[12px] text-ink break-all">{savedAddress}</p>
            )}
            <p className="font-body text-caption text-ink-secondary text-pretty">
              This clears the saved wallet link from your Aevum profile and vault record. You will need to sign a verification message again to reconnect for on-chain actions or inheritance linking. It does not delete your vault, assets, or beneficiaries, change on-chain registrations, or revoke permissions in your browser wallet extension.
            </p>
          </>
        }
        cancelLabel="Cancel"
        confirmLabel="Disconnect wallet"
        confirmingLabel="Disconnecting…"
        tone="danger"
        busy={disconnecting}
        error={disconnectError}
        onCancel={() => {
          setDisconnectError(null);
          setDisconnectDialogOpen(false);
        }}
        onConfirm={() => void handleConfirmDisconnect()}
      />
    </AppShell>
  );
}
