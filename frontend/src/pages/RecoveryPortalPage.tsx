import {
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  FileText,
  KeyRound,
  Lock,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { AevumLogo } from '../components/AevumLogo';
import { StatusPill } from '../components/StatusPill';
import { useEnrollmentOperation } from '../context/useEnrollmentOperation';
import {
  AEVUM_VAULT_DEFAULT_ADDRESS,
  AEVUM_VAULT_DEFAULT_CHAIN_ID,
} from '../contracts/aevumVault';
import { DEFAULT_HARDHAT_CONFIRMATIONS } from '../../../shared/releaseContract.mts';
import { initiateRecoveryOnChain } from '../services/contractService';
import { approvedDeployment, enrollmentAddress } from '../services/enrollmentInvitation';
import {
  MAX_ENROLLMENT_KIT_BYTES,
  unlockEnrollmentRecoveryKit,
} from '../services/enrollmentRecoveryKit';
import {
  connectEnrollmentWallet,
  enrollmentWalletSigner,
  requireEnrollmentWallet,
} from '../services/enrollmentWallet';
import {
  decryptAuthorizedRecoveryAsset,
  discoverBeneficiaryVaults,
  downloadRecoveredAssetFile,
  fetchAuthorizedRecoveryAssets,
  fetchRecoveryClaimStatus,
  parseVaultLookupInput,
  requestAssetOuterKeyRelease,
  type DecryptedRecoveredAsset,
  type DiscoveredRecoveryVault,
  type RecoveryClaimStatus,
} from '../services/recoveryPortalService';
import { fetchReleaseKeyDescriptor, releaseServiceOrigin } from '../services/releaseService';

const primaryBtn =
  'min-h-[44px] w-fit rounded-control bg-ink px-4 py-2 font-label text-label text-surface hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 inline-flex items-center gap-2';
const secondaryBtn =
  'min-h-[44px] w-fit rounded-control border border-ink px-4 py-2 font-label text-label text-ink hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 inline-flex items-center gap-2';
const inputCls =
  'min-h-[44px] w-full min-w-0 rounded-control border border-border bg-surface px-3 font-body text-body text-ink focus:outline-none focus:ring-2 focus:ring-sage';

function formatUnixTimestamp(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return '—';
  return new Date(seconds * 1000).toLocaleString();
}

function stageBadge(status: RecoveryClaimStatus) {
  switch (status.stage) {
    case 'Active':
      return { tone: 'sunken' as const, icon: Clock, label: 'Vault active' };
    case 'GracePeriod':
      return { tone: 'amber' as const, icon: Clock, label: 'Grace period' };
    case 'RecoveryEligible':
      return { tone: 'amber' as const, icon: ShieldCheck, label: 'Recovery eligible' };
    case 'AwaitingConfirmations':
      return {
        tone: 'amber' as const,
        icon: RefreshCw,
        label: `Awaiting confirmations (${status.confirmations}/${status.requiredConfirmations})`,
      };
    case 'Ready':
      return {
        tone: 'sage' as const,
        icon: CheckCircle2,
        label: `Ready (${status.confirmations}/${status.requiredConfirmations} confirmations)`,
      };
  }
}

export function RecoveryPortalPage() {
  const [connectedAddress, setConnectedAddress] = useState<string | null>(null);
  const [discoveredVaults, setDiscoveredVaults] = useState<DiscoveredRecoveryVault[]>([]);
  const [selectedVaultId, setSelectedVaultId] = useState('');
  const [manualVaultInput, setManualVaultInput] = useState('');
  const [claimStatus, setClaimStatus] = useState<RecoveryClaimStatus | null>(null);
  const [requiredConfirmations, setRequiredConfirmations] = useState(DEFAULT_HARDHAT_CONFIRMATIONS);

  const [kitUnlocked, setKitUnlocked] = useState(false);
  const [unlockedPrivateKey, setUnlockedPrivateKey] = useState<CryptoKey | null>(null);
  const [unlockedFingerprint, setUnlockedFingerprint] = useState<string | null>(null);
  const [recoveredAssets, setRecoveredAssets] = useState<DecryptedRecoveredAsset[]>([]);
  const [selectedAssetId, setSelectedAssetId] = useState('');
  const [hasLoadedAssets, setHasLoadedAssets] = useState(false);

  const [passphraseVisible, setPassphraseVisible] = useState(false);
  const [busy, setBusy] = useState(false);
  const [downloadingId, setDownloadingId] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState('');
  const [error, setError] = useState('');

  const permissionPending = useRef(false);
  const kitFormRef = useRef<HTMLFormElement>(null);

  const clearRecoverySecrets = useCallback(() => {
    setKitUnlocked(false);
    setUnlockedPrivateKey(null);
    setUnlockedFingerprint(null);
    setRecoveredAssets([]);
    setSelectedAssetId('');
    setHasLoadedAssets(false);
    setDownloadingId(null);
    setPassphraseVisible(false);
    kitFormRef.current?.reset();
  }, []);

  const clearSessionState = useCallback(() => {
    clearRecoverySecrets();
    setConnectedAddress(null);
    setDiscoveredVaults([]);
    setSelectedVaultId('');
    setClaimStatus(null);
    setStatusMessage('');
  }, [clearRecoverySecrets]);

  const onWalletChange = useCallback(() => {
    clearSessionState();
    if (!permissionPending.current) {
      setBusy(false);
      setError('Wallet or network changed. Reconnect your designated wallet on chain 31337.');
    }
  }, [clearSessionState]);

  const { provider, begin, mounted } = useEnrollmentOperation(onWalletChange);

  useEffect(() => {
    const onPageHide = () => clearRecoverySecrets();
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      clearRecoverySecrets();
    };
  }, [clearRecoverySecrets]);

  const deployment = approvedDeployment(AEVUM_VAULT_DEFAULT_CHAIN_ID, AEVUM_VAULT_DEFAULT_ADDRESS);
  const releaseBaseUrl = releaseServiceOrigin();

  type Operation = ReturnType<typeof begin>;

  async function resolveRequiredConfirmations(signal: AbortSignal): Promise<number> {
    if (!releaseBaseUrl) return DEFAULT_HARDHAT_CONFIRMATIONS;
    try {
      const { descriptor } = await fetchReleaseKeyDescriptor(releaseBaseUrl, signal);
      if (
        descriptor.chainId === deployment.chainId &&
        descriptor.contractAddress.toLowerCase() === deployment.contractAddress.toLowerCase()
      ) {
        setRequiredConfirmations(descriptor.confirmationsRequired);
        return descriptor.confirmationsRequired;
      }
    } catch {
      // Keep default confirmation count if release service is temporarily unreachable.
    }
    return requiredConfirmations;
  }

  async function loadVaultStatus(
    operation: Operation,
    vaultIdHex: string,
    beneficiary: string,
    confirmationsThreshold: number
  ) {
    const status = await fetchRecoveryClaimStatus(
      operation.provider,
      deployment.chainId,
      deployment.contractAddress,
      vaultIdHex,
      beneficiary,
      confirmationsThreshold
    );
    operation.check();
    setSelectedVaultId(status.onChainVaultId);
    setClaimStatus(status);
    return status;
  }

  async function run(action: (operation: Operation) => Promise<void>) {
    setBusy(true);
    setError('');
    let operation: Operation | undefined;
    try {
      operation = begin();
      await action(operation);
    } catch (err) {
      if (!operation || operation.isCurrent()) {
        setError(err instanceof Error ? err.message : 'Recovery operation could not complete.');
      }
    } finally {
      if (!operation || operation.isCurrent()) {
        setBusy(false);
      }
    }
  }

  async function connectWallet() {
    if (!provider) {
      setError('Install MetaMask or another browser wallet to continue.');
      return;
    }
    setBusy(true);
    setError('');
    setStatusMessage('');
    permissionPending.current = true;
    try {
      await connectEnrollmentWallet(provider);
    } catch (err) {
      if (mounted.current) {
        setBusy(false);
        setError(err instanceof Error ? err.message : 'Wallet connection did not complete.');
      }
      return;
    } finally {
      permissionPending.current = false;
    }
    if (!mounted.current) return;

    await run(async (operation) => {
      const account = await requireEnrollmentWallet(operation.provider, deployment.chainId);
      const threshold = await resolveRequiredConfirmations(operation.signal);
      const vaults = await discoverBeneficiaryVaults(
        operation.provider,
        deployment.chainId,
        deployment.contractAddress,
        account
      );
      operation.check();
      setConnectedAddress(account);
      setDiscoveredVaults(vaults);
      if (vaults.length === 1) {
        await loadVaultStatus(operation, vaults[0].onChainVaultId, account, threshold);
      } else {
        setSelectedVaultId('');
        setClaimStatus(null);
      }
    });
  }

  async function handleSelectVault(vaultIdHex: string) {
    clearRecoverySecrets();
    setStatusMessage('');
    if (!connectedAddress || !vaultIdHex) {
      setSelectedVaultId('');
      setClaimStatus(null);
      return;
    }
    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const threshold = await resolveRequiredConfirmations(operation.signal);
      await loadVaultStatus(operation, vaultIdHex, account, threshold);
    });
  }

  async function handleManualLookup(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectedAddress) return;
    clearRecoverySecrets();
    setStatusMessage('');
    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const vaultHex = parseVaultLookupInput(manualVaultInput);
      const threshold = await resolveRequiredConfirmations(operation.signal);
      const status = await loadVaultStatus(operation, vaultHex, account, threshold);
      setDiscoveredVaults((prev) =>
        prev.some((v) => v.onChainVaultId === status.onChainVaultId)
          ? prev
          : [...prev, { onChainVaultId: status.onChainVaultId, snapshot: status.snapshot }]
      );
    });
  }

  async function handleRefreshStatus() {
    if (!connectedAddress || !selectedVaultId) return;
    setStatusMessage('');
    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const threshold = await resolveRequiredConfirmations(operation.signal);
      await loadVaultStatus(operation, selectedVaultId, account, threshold);
    });
  }

  async function handleInitiateRecovery() {
    if (!connectedAddress || !claimStatus || claimStatus.stage !== 'RecoveryEligible') return;
    setStatusMessage('');
    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const threshold = await resolveRequiredConfirmations(operation.signal);
      const fresh = await loadVaultStatus(operation, claimStatus.onChainVaultId, account, threshold);
      if (fresh.stage !== 'RecoveryEligible') {
        throw new Error('This vault is not currently eligible to initiate recovery.');
      }
      const tx = await initiateRecoveryOnChain(fresh.onChainVaultId);
      operation.check();
      const updated = await loadVaultStatus(operation, fresh.onChainVaultId, account, threshold);
      setStatusMessage(
        updated.stage === 'Ready'
          ? `Recovery claim confirmed (${tx.txHash.slice(0, 10)}…).`
          : `Recovery claim submitted (${tx.txHash.slice(0, 10)}…). Waiting for ${updated.requiredConfirmations} confirmations.`
      );
    });
  }

  async function decryptAssetsWithKey(
    operation: Operation,
    account: string,
    status: RecoveryClaimStatus,
    privateKey: CryptoKey,
    fingerprint: string
  ) {
    if (!releaseBaseUrl) {
      throw new Error('Release service URL is not configured (VITE_RELEASE_SERVICE_URL).');
    }
    const sign = enrollmentWalletSigner(operation.provider, account);
    const manifest = await fetchAuthorizedRecoveryAssets({
      releaseBaseUrl,
      chainId: deployment.chainId,
      contractAddress: deployment.contractAddress,
      onChainVaultId: status.onChainVaultId,
      beneficiary: account,
      signTypedData: async (payload) => {
        await requireEnrollmentWallet(operation.provider, deployment.chainId, account);
        operation.check();
        return sign(payload);
      },
      signal: operation.signal,
    });
    operation.check();

    const matchingAssets = manifest.assets.filter(
      (item) => item.publicKeyFingerprint === fingerprint
    );
    const decrypted: DecryptedRecoveredAsset[] = [];
    for (const item of matchingAssets) {
      await requireEnrollmentWallet(operation.provider, deployment.chainId, account);
      operation.check();
      const released = await requestAssetOuterKeyRelease({
        releaseBaseUrl,
        chainId: deployment.chainId,
        contractAddress: deployment.contractAddress,
        asset: item,
        signTypedData: async (payload) => {
          await requireEnrollmentWallet(operation.provider, deployment.chainId, account);
          operation.check();
          return sign(payload);
        },
        signal: operation.signal,
      });
      operation.check();
      const asset = await decryptAuthorizedRecoveryAsset({
        beneficiaryPrivateKey: privateKey,
        chainId: deployment.chainId,
        contractAddress: deployment.contractAddress,
        asset: item,
        released,
      });
      operation.check();
      decrypted.push(asset);
    }

    setRecoveredAssets(decrypted);
    setSelectedAssetId(decrypted[0]?.assetId ?? '');
    setHasLoadedAssets(true);
    setStatusMessage(
      decrypted.length > 0
        ? `Unlocked ${decrypted.length} shared ${decrypted.length === 1 ? 'asset' : 'assets'}.`
        : 'No shared assets match this recovery key for this vault.'
    );
  }

  async function handleUnlockKit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!connectedAddress || !claimStatus || claimStatus.stage !== 'Ready') return;
    const formData = new FormData(event.currentTarget);
    const file = formData.get('kit');
    const passphrase = String(formData.get('passphrase') ?? '');
    if (!(file instanceof File) || file.size === 0 || file.size > MAX_ENROLLMENT_KIT_BYTES) {
      setError('Select a recovery kit JSON file up to 16 KiB.');
      return;
    }
    if (!passphrase) {
      setError('Enter your recovery passphrase.');
      return;
    }
    event.currentTarget.reset();
    setPassphraseVisible(false);
    setStatusMessage('');

    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const threshold = await resolveRequiredConfirmations(operation.signal);
      const freshStatus = await loadVaultStatus(
        operation,
        claimStatus.onChainVaultId,
        account,
        threshold
      );
      if (freshStatus.stage !== 'Ready') {
        throw new Error(
          `Waiting for confirmations (${freshStatus.confirmations} of ${freshStatus.requiredConfirmations}).`
        );
      }

      const json = await file.text();
      operation.check();
      const unlocked = await unlockEnrollmentRecoveryKit(json, passphrase, {
        chainId: deployment.chainId,
        contractAddress: deployment.contractAddress,
        vaultId: freshStatus.onChainVaultId,
        owner: enrollmentAddress(freshStatus.snapshot.owner),
        beneficiary: account,
      });
      operation.check();

      setUnlockedPrivateKey(unlocked.privateKey);
      setUnlockedFingerprint(unlocked.proof.manifest.publicKeyFingerprint);
      setKitUnlocked(true);

      await decryptAssetsWithKey(
        operation,
        account,
        freshStatus,
        unlocked.privateKey,
        unlocked.proof.manifest.publicKeyFingerprint
      );
    });
  }

  async function handleReloadAssets() {
    if (!connectedAddress || !claimStatus || !unlockedPrivateKey || !unlockedFingerprint) return;
    setStatusMessage('');
    await run(async (operation) => {
      const account = await requireEnrollmentWallet(
        operation.provider,
        deployment.chainId,
        connectedAddress
      );
      const threshold = await resolveRequiredConfirmations(operation.signal);
      const fresh = await loadVaultStatus(operation, claimStatus.onChainVaultId, account, threshold);
      if (fresh.stage !== 'Ready') {
        throw new Error('Recovery claim is not finalized yet.');
      }
      await decryptAssetsWithKey(operation, account, fresh, unlockedPrivateKey, unlockedFingerprint);
    });
  }

  async function handleDownloadFile(item: DecryptedRecoveredAsset) {
    if (!connectedAddress || downloadingId) return;
    setError('');
    setDownloadingId(item.assetId);
    let operation: Operation | undefined;
    try {
      operation = begin();
      await requireEnrollmentWallet(operation.provider, deployment.chainId, connectedAddress);
      await downloadRecoveredAssetFile(item, operation.signal, operation.check);
    } catch (err) {
      if (!operation || operation.isCurrent()) {
        setError(err instanceof Error ? err.message : 'Could not download and decrypt this file.');
      }
    } finally {
      if (!operation || operation.isCurrent()) {
        setDownloadingId(null);
      }
    }
  }

  const selectedAsset =
    recoveredAssets.find((item) => item.assetId === selectedAssetId) ?? recoveredAssets[0] ?? null;
  const badge = claimStatus ? stageBadge(claimStatus) : null;

  return (
    <main className="min-h-screen bg-canvas px-4 py-8 sm:py-14 text-ink font-body text-body">
      <div className="max-w-3xl mx-auto flex flex-col gap-6">
        <div className="flex items-center justify-between gap-4">
          <div className="flex items-center">
            <AevumLogo className="h-8 w-auto" />
          </div>
          {kitUnlocked && (
            <button
              type="button"
              onClick={clearRecoverySecrets}
              className={secondaryBtn}
            >
              <Lock size={16} aria-hidden="true" />
              <span>Lock recovery key</span>
            </button>
          )}
        </div>

        <section className="rounded-card border border-border bg-surface shadow-card p-6 sm:p-card flex flex-col gap-6">
          <header>
            <h1 className="font-title text-section-title text-ink">Beneficiary recovery portal</h1>
            <p className="mt-2 text-ink-secondary">
              Connect your designated wallet to check vault continuity status, initiate an eligible claim,
              and decrypt shared assets locally while the owner is offline.
            </p>
          </header>

          <dl className="grid sm:grid-cols-2 gap-3 rounded-control bg-sunken p-4 text-ink-secondary">
            <div>
              <dt className="font-label text-label text-ink">Approved network</dt>
              <dd className="text-caption">Hardhat Local (Chain ID {deployment.chainId})</dd>
            </div>
            <div>
              <dt className="font-label text-label text-ink">Approved contract</dt>
              <dd className="break-all font-mono text-caption">{deployment.contractAddress}</dd>
            </div>
            {connectedAddress && (
              <div className="sm:col-span-2">
                <dt className="font-label text-label text-ink">Connected designated wallet</dt>
                <dd className="break-all font-mono text-caption">{connectedAddress}</dd>
              </div>
            )}
          </dl>

          {!connectedAddress ? (
            <button
              type="button"
              className={primaryBtn}
              disabled={busy}
              onClick={() => void connectWallet()}
            >
              <Wallet size={16} aria-hidden="true" />
              <span>{busy ? 'Checking wallet…' : 'Connect designated wallet'}</span>
            </button>
          ) : (
            <div className="flex flex-col gap-5">
              {/* Vault discovery & selection */}
              <div className="flex flex-col gap-3">
                <h2 className="font-title text-card-title text-ink">Select vault</h2>
                {discoveredVaults.length > 0 ? (
                  <label className="grid gap-1.5 font-label text-label text-ink">
                    Discovered vaults for your wallet
                    <select
                      aria-label="Discovered vaults"
                      value={selectedVaultId}
                      onChange={(e) => void handleSelectVault(e.target.value)}
                      disabled={busy}
                      className={inputCls}
                    >
                      {discoveredVaults.length > 1 && <option value="">Select a vault…</option>}
                      {discoveredVaults.map((v) => (
                        <option key={v.onChainVaultId} value={v.onChainVaultId}>
                          {v.onChainVaultId.slice(0, 12)}…{v.onChainVaultId.slice(-6)} · {v.snapshot.status}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : (
                  <p className="text-label text-ink-secondary">
                    No vaults designating this wallet were found in recent contract events. Look up a vault by ID below.
                  </p>
                )}

                <form onSubmit={(e) => void handleManualLookup(e)} className="flex flex-col sm:flex-row gap-2">
                  <input
                    type="text"
                    value={manualVaultInput}
                    onChange={(e) => setManualVaultInput(e.target.value)}
                    placeholder="Look up vault UUID or 0x on-chain vault ID"
                    aria-label="Vault ID lookup"
                    className={inputCls}
                  />
                  <button type="submit" disabled={busy || !manualVaultInput.trim()} className={secondaryBtn}>
                    Load vault
                  </button>
                </form>
              </div>

              {/* Selected vault contract status & claim controls */}
              {claimStatus && badge && (
                <section
                  aria-label="Vault recovery status"
                  className="rounded-control border border-border bg-sunken p-5 flex flex-col gap-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <span className="font-caption text-caption uppercase text-ink-secondary">
                        On-chain vault
                      </span>
                      <p className="font-mono text-caption text-ink break-all mt-0.5">
                        {claimStatus.onChainVaultId}
                      </p>
                    </div>
                    <StatusPill tone={badge.tone} icon={badge.icon} label={badge.label} />
                  </div>

                  <dl className="grid sm:grid-cols-2 gap-3 text-label">
                    <div>
                      <dt className="text-ink-secondary">Vault owner</dt>
                      <dd className="font-mono text-caption text-ink break-all">
                        {claimStatus.snapshot.owner}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-secondary">Check-in deadline</dt>
                      <dd className="text-ink">
                        {formatUnixTimestamp(claimStatus.snapshot.checkInDeadline)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-secondary">Recovery eligible after</dt>
                      <dd className="text-ink">
                        {formatUnixTimestamp(claimStatus.snapshot.recoveryEligibleAt)}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-ink-secondary">Claim finality policy</dt>
                      <dd className="text-ink tabular-nums">
                        {claimStatus.snapshot.recovered
                          ? `${claimStatus.confirmations} / ${claimStatus.requiredConfirmations} block confirmations`
                          : `${claimStatus.requiredConfirmations} block confirmations required after claim`}
                      </dd>
                    </div>
                    {claimStatus.claimTxHash && (
                      <div className="sm:col-span-2">
                        <dt className="text-ink-secondary">Recovery claim transaction</dt>
                        <dd className="font-mono text-caption text-ink break-all">
                          {claimStatus.claimTxHash}
                          {claimStatus.claimBlockNumber !== null && ` (Block ${claimStatus.claimBlockNumber})`}
                        </dd>
                      </div>
                    )}
                  </dl>

                  <div className="flex flex-wrap items-center gap-3 pt-2 border-t border-border">
                    <button
                      type="button"
                      disabled={busy || claimStatus.stage !== 'RecoveryEligible'}
                      onClick={() => void handleInitiateRecovery()}
                      className={primaryBtn}
                    >
                      <KeyRound size={16} aria-hidden="true" />
                      <span>
                        {claimStatus.snapshot.recovered
                          ? 'Claim recorded'
                          : busy && claimStatus.stage === 'RecoveryEligible'
                          ? 'Submitting claim…'
                          : 'Initiate recovery'}
                      </span>
                    </button>

                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleRefreshStatus()}
                      className={secondaryBtn}
                    >
                      <RefreshCw size={16} aria-hidden="true" />
                      <span>Refresh status</span>
                    </button>
                  </div>

                  {claimStatus.stage === 'Active' && (
                    <p className="text-label text-ink-secondary">
                      Vault is active. Recovery cannot be initiated until both the check-in interval and grace period pass.
                    </p>
                  )}
                  {claimStatus.stage === 'GracePeriod' && (
                    <p className="text-label text-ink-secondary">
                      Vault is in its grace period. Wait until the recovery-eligible deadline passes before initiating recovery.
                    </p>
                  )}
                  {claimStatus.stage === 'AwaitingConfirmations' && (
                    <p role="status" className="text-label text-ink-secondary">
                      Your recovery claim is recorded on-chain ({claimStatus.confirmations} of{' '}
                      {claimStatus.requiredConfirmations} confirmations). Wait for additional blocks and click Refresh status before unlocking assets.
                    </p>
                  )}
                </section>
              )}

              {/* Kit unlock & recovery step (only when Ready) */}
              {claimStatus?.stage === 'Ready' && !kitUnlocked && (
                <form ref={kitFormRef} onSubmit={(e) => void handleUnlockKit(e)} className="flex flex-col gap-4 pt-2 border-t border-border">
                  <div>
                    <h2 className="font-title text-card-title text-ink">Unlock your recovery kit</h2>
                    <p className="mt-1 text-ink-secondary">
                      Your recovery kit, passphrase, and private key remain in this browser. The release service never sees your passphrase or inner asset keys.
                    </p>
                  </div>
                  <label className="grid gap-1 font-label text-label text-ink">
                    Recovery kit file
                    <input
                      type="file"
                      name="kit"
                      accept=".json,application/json"
                      className={`${inputCls} py-2`}
                      required
                    />
                  </label>
                  <label className="grid gap-1 font-label text-label text-ink">
                    Recovery passphrase
                    <input
                      type={passphraseVisible ? 'text' : 'password'}
                      name="passphrase"
                      autoComplete="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      className={inputCls}
                      required
                    />
                  </label>
                  <div>
                    <button
                      type="button"
                      onClick={() => setPassphraseVisible((v) => !v)}
                      aria-pressed={passphraseVisible}
                      className="min-h-[44px] px-2 inline-flex items-center gap-1 font-label text-label text-ink-secondary hover:text-ink"
                    >
                      {passphraseVisible ? <EyeOff size={16} aria-hidden="true" /> : <Eye size={16} aria-hidden="true" />}
                      <span>{passphraseVisible ? 'Hide passphrase' : 'Show passphrase'}</span>
                    </button>
                  </div>
                  <button type="submit" disabled={busy} className={primaryBtn}>
                    <ShieldCheck size={16} aria-hidden="true" />
                    <span>{busy ? 'Unlocking & releasing assets…' : 'Unlock kit and recover shared assets'}</span>
                  </button>
                </form>
              )}

              {/* Decrypted shared assets */}
              {claimStatus?.stage === 'Ready' && kitUnlocked && (
                <section aria-label="Recovered shared assets" className="flex flex-col gap-4 pt-2 border-t border-border">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                      <h2 className="font-title text-card-title text-ink">Authorized shared assets</h2>
                      <p className="text-label text-ink-secondary">
                        Only active shared assets released for your finalized claim are displayed. Private and draft assets remain excluded.
                      </p>
                    </div>
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void handleReloadAssets()}
                      className={secondaryBtn}
                    >
                      <RefreshCw size={16} aria-hidden="true" />
                      <span>Retry release</span>
                    </button>
                  </div>

                  {hasLoadedAssets && recoveredAssets.length === 0 ? (
                    <p className="rounded-control bg-sunken p-4 text-ink-secondary">
                      No shared encrypted assets were released for this vault and recovery key.
                    </p>
                  ) : (
                    <div className="grid grid-cols-1 md:grid-cols-12 gap-4 items-start">
                      <ul className="md:col-span-5 divide-y divide-border rounded-control border border-border overflow-hidden" role="listbox" aria-label="Recovered assets">
                        {recoveredAssets.map((item) => {
                          const isSelected = selectedAsset?.assetId === item.assetId;
                          return (
                            <li key={item.assetId}>
                              <button
                                type="button"
                                role="option"
                                aria-selected={isSelected}
                                onClick={() => setSelectedAssetId(item.assetId)}
                                className={`w-full text-left px-4 py-3 flex items-center gap-3 transition-colors ${
                                  isSelected ? 'bg-sunken' : 'bg-surface hover:bg-sunken/50'
                                }`}
                              >
                                <span className="w-9 h-9 rounded-control border border-border bg-surface flex items-center justify-center shrink-0">
                                  {item.storageStatus === 'encrypted_ipfs' ? (
                                    <Paperclip size={16} aria-hidden="true" />
                                  ) : (
                                    <FileText size={16} aria-hidden="true" />
                                  )}
                                </span>
                                <div className="min-w-0">
                                  <p className="font-body text-body-medium text-ink truncate">{item.title}</p>
                                  <p className="font-caption text-caption text-ink-secondary truncate">{item.category}</p>
                                </div>
                              </button>
                            </li>
                          );
                        })}
                      </ul>

                      {selectedAsset && (
                        <article className="md:col-span-7 rounded-control border border-border bg-sunken p-5 flex flex-col gap-4">
                          <div>
                            <span className="font-caption text-caption uppercase text-ink-secondary">
                              {selectedAsset.category}
                            </span>
                            <h3 className="font-title text-card-title text-ink mt-1">{selectedAsset.title}</h3>
                            <p className="text-body text-ink-secondary mt-2 whitespace-pre-wrap">
                              {selectedAsset.description || 'No description provided.'}
                            </p>
                          </div>

                          <div>
                            <span className="font-caption text-caption uppercase text-ink-secondary block mb-1">
                              Continuity instruction
                            </span>
                            <p className="text-body text-ink whitespace-pre-wrap">
                              {selectedAsset.note || 'No instruction note provided.'}
                            </p>
                          </div>

                          {selectedAsset.file && (
                            <div className="rounded-control border border-border bg-surface p-3.5 flex flex-wrap items-center justify-between gap-3">
                              <div className="flex items-center gap-2 min-w-0">
                                <Paperclip size={16} className="text-ink-secondary shrink-0" aria-hidden="true" />
                                <span className="font-label text-label text-ink truncate">
                                  {selectedAsset.file.name}
                                </span>
                                <span className="font-caption text-caption text-ink-secondary shrink-0">
                                  ({selectedAsset.file.size})
                                </span>
                              </div>
                              <button
                                type="button"
                                disabled={downloadingId === selectedAsset.assetId}
                                onClick={() => void handleDownloadFile(selectedAsset)}
                                className={primaryBtn}
                              >
                                <Download size={16} aria-hidden="true" />
                                <span>
                                  {downloadingId === selectedAsset.assetId
                                    ? 'Decrypting file…'
                                    : 'Download original file'}
                                </span>
                              </button>
                            </div>
                          )}
                        </article>
                      )}
                    </div>
                  )}
                </section>
              )}
            </div>
          )}

          {statusMessage && (
            <p role="status" className="text-label text-sage-deep">
              {statusMessage}
            </p>
          )}
          {error && (
            <p role="alert" className="text-label text-clay">
              {error}
            </p>
          )}
        </section>
      </div>
    </main>
  );
}
