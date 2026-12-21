import {
  AlertCircle,
  CheckCircle2,
  Clock,
  Download,
  Eye,
  EyeOff,
  KeyRound,
  Link2,
  Lock,
  Paperclip,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ChangeEvent, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { DEFAULT_HARDHAT_CONFIRMATIONS } from '../../../shared/releaseContract.mts';
import { AppShell } from '../components/AppShell';
import { EmptyDialIllustration } from '../components/DialMark';
import { StatusPill, type StatusTone } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { useWallet } from '../context/WalletContext';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import { verifySignedRegistration } from '../services/beneficiaryRegistration';
import { initiateRecoveryOnChain } from '../services/contractService';
import { approvedDeployment, enrollmentAddress } from '../services/enrollmentInvitation';
import {
  MAX_ENROLLMENT_KIT_BYTES,
  unlockEnrollmentRecoveryKit,
} from '../services/enrollmentRecoveryKit';
import { enrollmentWalletSigner, requireEnrollmentWallet } from '../services/enrollmentWallet';
import {
  fetchMyInheritance,
  linkBeneficiaryAccount,
} from '../services/inheritanceService';
import { getInjectedProvider } from '../services/injectedWallet';
import {
  decryptAuthorizedRecoveryAsset,
  downloadRecoveredAssetFile,
  fetchAuthorizedRecoveryAssets,
  fetchRecoveryClaimStatus,
  requestAssetOuterKeyRelease,
  type DecryptedRecoveredAsset,
  type RecoveryClaimStatus,
} from '../services/recoveryPortalService';
import { fetchReleaseKeyDescriptor, releaseServiceOrigin } from '../services/releaseService';
import { formatShortAddress, getChainLabel } from '../services/walletService';
import type { InheritanceAssetSummary, InheritanceOwnerGroup } from '../types/aevum';

const primaryBtn =
  'min-h-[44px] px-4 py-2 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 disabled:cursor-not-allowed';
const secondaryBtn =
  'min-h-[44px] px-4 py-2 rounded-control border border-ink bg-surface text-ink font-label text-label inline-flex items-center gap-2 hover:bg-sunken transition-colors duration-state-change ease-state-change focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 disabled:cursor-not-allowed';
const inputCls =
  'min-h-[44px] w-full min-w-0 rounded-control border border-border bg-surface px-3 font-body text-body text-ink focus:outline-none focus:ring-2 focus:ring-sage';

interface UnlockedGroupState {
  assetsById: Map<string, DecryptedRecoveredAsset>;
  fingerprint: string;
}

function claimStageInfo(status: RecoveryClaimStatus): {
  label: string;
  tone: StatusTone;
} {
  switch (status.stage) {
    case 'Active':
      return { label: 'Vault active', tone: 'sunken' };
    case 'GracePeriod':
      return { label: 'Grace period', tone: 'amber' };
    case 'RecoveryEligible':
      return { label: 'Recovery eligible', tone: 'amber' };
    case 'AwaitingConfirmations':
      return {
        label: `Awaiting confirmations (${status.confirmations}/${status.requiredConfirmations})`,
        tone: 'amber',
      };
    case 'Ready':
      return { label: 'Release ready', tone: 'sage' };
  }
}

export function InheritancePage() {
  const { user } = useAuth();
  return <InheritanceContent key={user?.id ?? ''} userId={user?.id ?? null} />;
}

function InheritanceContent({ userId }: { userId: string | null }) {
  const {
    address,
    savedAddress,
    chainId,
    isConnected,
    isVerified,
    isConnecting,
    connectAndVerify,
    switchToLocalhost,
  } = useWallet();

  const [groups, setGroups] = useState<InheritanceOwnerGroup[]>([]);
  const [loading, setLoading] = useState(Boolean(userId && isSupabaseConfigured));
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const [claimByLink, setClaimByLink] = useState<Record<string, RecoveryClaimStatus>>({});
  const [unlockedByLink, setUnlockedByLink] = useState<Record<string, UnlockedGroupState>>({});
  const [busyLinkId, setBusyLinkId] = useState<string | null>(null);
  const [downloadingAssetId, setDownloadingAssetId] = useState<string | null>(null);
  const [passphraseVisibleByLink, setPassphraseVisibleByLink] = useState<Record<string, boolean>>({});

  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;
  const activeAbortRef = useRef<AbortController | null>(null);
  const regFileInputRef = useRef<HTMLInputElement | null>(null);

  const releaseBaseUrl = releaseServiceOrigin();

  const clearUnlockedSecrets = useCallback(() => {
    setUnlockedByLink({});
    setDownloadingAssetId(null);
    setPassphraseVisibleByLink({});
  }, []);

  const loadInheritance = useCallback(async () => {
    const activeUserId = userIdRef.current;
    if (!activeUserId || !isSupabaseConfigured || !supabase) {
      setGroups([]);
      setLoading(false);
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setLoading(true);
    setError(null);

    try {
      const nextGroups = await fetchMyInheritance({
        client: supabase,
        userId: activeUserId,
        signal: controller.signal,
      });
      if (!controller.signal.aborted && userIdRef.current === activeUserId) {
        setGroups(nextGroups);
      }
    } catch (err) {
      if (!controller.signal.aborted && userIdRef.current === activeUserId) {
        setGroups([]);
        setError(err instanceof Error ? err.message : 'Could not load inheritance records.');
      }
    } finally {
      if (!controller.signal.aborted && userIdRef.current === activeUserId) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    setGroups([]);
    setClaimByLink({});
    clearUnlockedSecrets();
    setNotice(null);
    setError(null);
    void loadInheritance();

    const onPageHide = () => {
      activeAbortRef.current?.abort();
      clearUnlockedSecrets();
    };
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      activeAbortRef.current?.abort();
      clearUnlockedSecrets();
    };
  }, [userId, loadInheritance, clearUnlockedSecrets]);

  // Drop unlocked recovery keys & stale claim snapshots if wallet account or network changes.
  useEffect(() => {
    clearUnlockedSecrets();
    setClaimByLink({});
  }, [address, chainId, clearUnlockedSecrets]);

  const performAccountLink = async (invitationDigest?: string | null) => {
    const activeUserId = userIdRef.current;
    if (!activeUserId || !supabase) return;
    if (!savedAddress || !isVerified || !isConnected || !address) {
      setError('Connect and verify your beneficiary wallet before linking inheritance.');
      return;
    }

    const provider = getInjectedProvider();
    if (!provider) {
      setError('No Ethereum wallet detected. Install MetaMask or another browser wallet.');
      return;
    }

    if (chainId === null) {
      setError('Detect your wallet network before linking inheritance.');
      return;
    }
    const activeChain = chainId;
    const verifiedWallet = enrollmentAddress(savedAddress);
    if (address.toLowerCase() !== verifiedWallet.toLowerCase()) {
      setError('Switch your browser wallet to match your verified Aevum wallet.');
      return;
    }

    activeAbortRef.current?.abort();
    const controller = new AbortController();
    activeAbortRef.current = controller;

    setLinking(true);
    setError(null);
    setNotice(null);

    try {
      const { linkedCount } = await linkBeneficiaryAccount({
        client: supabase,
        userId: activeUserId,
        beneficiaryWallet: verifiedWallet,
        chainId: activeChain,
        signTypedData: enrollmentWalletSigner(provider, verifiedWallet),
        invitationDigest,
        signal: controller.signal,
      });
      if (controller.signal.aborted || userIdRef.current !== activeUserId) return;

      const updatedGroups = await fetchMyInheritance({
        client: supabase,
        userId: activeUserId,
        signal: controller.signal,
      });
      if (controller.signal.aborted || userIdRef.current !== activeUserId) return;

      setGroups(updatedGroups);
      setNotice(
        linkedCount > 0
          ? `Verified and linked ${linkedCount} confirmed inheritance ${linkedCount === 1 ? 'designation' : 'designations'}.`
          : 'No confirmed beneficiary registrations match this verified wallet yet.'
      );
    } catch (err) {
      if (!controller.signal.aborted && userIdRef.current === activeUserId) {
        setError(err instanceof Error ? err.message : 'Could not link inheritance.');
      }
    } finally {
      if (!controller.signal.aborted && userIdRef.current === activeUserId) {
        setLinking(false);
      }
    }
  };

  const handleRegistrationFileImport = async (event: ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    event.target.value = '';
    if (!file) return;

    setError(null);
    setNotice(null);
    try {
      if (!file.size || file.size > 8192) {
        throw new Error('Select a valid registration JSON file up to 8 KiB.');
      }
      const parsed = JSON.parse(await file.text()) as unknown;
      const { registration } = await verifySignedRegistration(parsed);
      if (!savedAddress || enrollmentAddress(savedAddress) !== registration.invitation.beneficiary) {
        throw new Error('This registration file belongs to a different beneficiary wallet.');
      }
      await performAccountLink(registration.invitationDigest);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not verify registration file.');
    }
  };

  const resolveRequiredConfirmations = async (
    groupChainId: number,
    groupContract: string,
    signal: AbortSignal
  ): Promise<number> => {
    if (!releaseBaseUrl) return DEFAULT_HARDHAT_CONFIRMATIONS;
    try {
      const { descriptor } = await fetchReleaseKeyDescriptor(releaseBaseUrl, signal);
      if (
        descriptor.chainId === groupChainId &&
        descriptor.contractAddress.toLowerCase() === groupContract.toLowerCase()
      ) {
        return descriptor.confirmationsRequired;
      }
    } catch {
      // Keep default policy if release service is offline.
    }
    return DEFAULT_HARDHAT_CONFIRMATIONS;
  };

  const checkGroupStatus = async (group: InheritanceOwnerGroup) => {
    const activeUserId = userIdRef.current;
    if (!activeUserId || !group.onChainVaultId || !group.chainId || !group.contractAddress) return;
    const provider = getInjectedProvider();
    if (!provider) {
      setError('No Ethereum wallet detected.');
      return;
    }

    const controller = new AbortController();
    setBusyLinkId(group.linkId);
    setError(null);

    try {
      const deployment = approvedDeployment(group.chainId, group.contractAddress);
      await requireEnrollmentWallet(provider, deployment.chainId, group.beneficiaryWallet);
      const threshold = await resolveRequiredConfirmations(
        deployment.chainId,
        deployment.contractAddress,
        controller.signal
      );
      const status = await fetchRecoveryClaimStatus(
        provider,
        deployment.chainId,
        deployment.contractAddress,
        group.onChainVaultId,
        group.beneficiaryWallet,
        threshold
      );
      if (userIdRef.current === activeUserId) {
        setClaimByLink((prev) => ({ ...prev, [group.linkId]: status }));
      }
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(err instanceof Error ? err.message : 'Could not check on-chain vault status.');
      }
    } finally {
      if (userIdRef.current === activeUserId) {
        setBusyLinkId(null);
      }
    }
  };

  const handleInitiateRecovery = async (group: InheritanceOwnerGroup) => {
    const activeUserId = userIdRef.current;
    const status = claimByLink[group.linkId];
    if (!activeUserId || !status || status.stage !== 'RecoveryEligible' || !group.chainId || !group.contractAddress) {
      return;
    }

    const provider = getInjectedProvider();
    if (!provider) {
      setError('No Ethereum wallet detected.');
      return;
    }

    const controller = new AbortController();
    setBusyLinkId(group.linkId);
    setError(null);
    setNotice(null);

    try {
      const deployment = approvedDeployment(group.chainId, group.contractAddress);
      await requireEnrollmentWallet(provider, deployment.chainId, group.beneficiaryWallet);
      const tx = await initiateRecoveryOnChain(status.onChainVaultId);
      const threshold = await resolveRequiredConfirmations(
        deployment.chainId,
        deployment.contractAddress,
        controller.signal
      );
      const updated = await fetchRecoveryClaimStatus(
        provider,
        deployment.chainId,
        deployment.contractAddress,
        status.onChainVaultId,
        group.beneficiaryWallet,
        threshold
      );
      if (userIdRef.current === activeUserId) {
        setClaimByLink((prev) => ({ ...prev, [group.linkId]: updated }));
        setNotice(
          updated.stage === 'Ready'
            ? `Recovery claim finalized (${formatShortAddress(tx.txHash)}).`
            : `Recovery claim submitted (${formatShortAddress(tx.txHash)}). Waiting for ${updated.requiredConfirmations} confirmations.`
        );
      }
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(err instanceof Error ? err.message : 'Could not initiate recovery.');
      }
    } finally {
      if (userIdRef.current === activeUserId) {
        setBusyLinkId(null);
      }
    }
  };

  const handleUnlockAndRelease = async (
    event: FormEvent<HTMLFormElement>,
    group: InheritanceOwnerGroup
  ) => {
    event.preventDefault();
    const activeUserId = userIdRef.current;
    const claim = claimByLink[group.linkId];
    if (!activeUserId || !claim || claim.stage !== 'Ready' || !group.chainId || !group.contractAddress) {
      return;
    }
    if (!releaseBaseUrl) {
      setError('Release service URL is not configured (VITE_RELEASE_SERVICE_URL).');
      return;
    }

    const form = event.currentTarget;
    const formData = new FormData(form);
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
    form.reset();
    setPassphraseVisibleByLink((prev) => ({ ...prev, [group.linkId]: false }));

    const provider = getInjectedProvider();
    if (!provider) {
      setError('No Ethereum wallet detected.');
      return;
    }

    const controller = new AbortController();
    setBusyLinkId(group.linkId);
    setError(null);
    setNotice(null);

    try {
      const deployment = approvedDeployment(group.chainId, group.contractAddress);
      const account = await requireEnrollmentWallet(
        provider,
        deployment.chainId,
        group.beneficiaryWallet
      );
      const threshold = await resolveRequiredConfirmations(
        deployment.chainId,
        deployment.contractAddress,
        controller.signal
      );
      const freshStatus = await fetchRecoveryClaimStatus(
        provider,
        deployment.chainId,
        deployment.contractAddress,
        claim.onChainVaultId,
        account,
        threshold
      );
      if (freshStatus.stage !== 'Ready') {
        throw new Error(
          `Waiting for confirmations (${freshStatus.confirmations} of ${freshStatus.requiredConfirmations}).`
        );
      }

      const json = await file.text();
      const unlocked = await unlockEnrollmentRecoveryKit(json, passphrase, {
        chainId: deployment.chainId,
        contractAddress: deployment.contractAddress,
        vaultId: freshStatus.onChainVaultId,
        owner: enrollmentAddress(freshStatus.snapshot.owner),
        beneficiary: account,
      });

      const sign = enrollmentWalletSigner(provider, account);
      const manifest = await fetchAuthorizedRecoveryAssets({
        releaseBaseUrl,
        chainId: deployment.chainId,
        contractAddress: deployment.contractAddress,
        onChainVaultId: freshStatus.onChainVaultId,
        beneficiary: account,
        signTypedData: async (payload) => {
          await requireEnrollmentWallet(provider, deployment.chainId, account);
          return sign(payload);
        },
        signal: controller.signal,
      });

      const fingerprint = unlocked.proof.manifest.publicKeyFingerprint;
      const assetsById = new Map<string, DecryptedRecoveredAsset>();

      for (const item of manifest.assets.filter((a) => a.publicKeyFingerprint === fingerprint)) {
        await requireEnrollmentWallet(provider, deployment.chainId, account);
        const released = await requestAssetOuterKeyRelease({
          releaseBaseUrl,
          chainId: deployment.chainId,
          contractAddress: deployment.contractAddress,
          asset: item,
          signTypedData: async (payload) => {
            await requireEnrollmentWallet(provider, deployment.chainId, account);
            return sign(payload);
          },
          signal: controller.signal,
        });
        const decrypted = await decryptAuthorizedRecoveryAsset({
          beneficiaryPrivateKey: unlocked.privateKey,
          chainId: deployment.chainId,
          contractAddress: deployment.contractAddress,
          asset: item,
          released,
        });
        assetsById.set(decrypted.assetId.toLowerCase(), decrypted);
      }

      if (userIdRef.current === activeUserId) {
        setClaimByLink((prev) => ({ ...prev, [group.linkId]: freshStatus }));
        setUnlockedByLink((prev) => ({
          ...prev,
          [group.linkId]: { assetsById, fingerprint },
        }));
        setNotice(
          assetsById.size > 0
            ? `Unlocked ${assetsById.size} released ${assetsById.size === 1 ? 'file' : 'files'}.`
            : 'No sealed files matched this recovery kit.'
        );
      }
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(err instanceof Error ? err.message : 'Could not release shared files.');
      }
    } finally {
      if (userIdRef.current === activeUserId) {
        setBusyLinkId(null);
      }
    }
  };

  const handleDownloadAsset = async (
    group: InheritanceOwnerGroup,
    decrypted: DecryptedRecoveredAsset
  ) => {
    const activeUserId = userIdRef.current;
    if (!activeUserId || downloadingAssetId) return;
    const provider = getInjectedProvider();
    if (!provider || !group.chainId) {
      setError('Connect your beneficiary wallet to download.');
      return;
    }

    const controller = new AbortController();
    setDownloadingAssetId(decrypted.assetId);
    setError(null);

    try {
      await requireEnrollmentWallet(provider, group.chainId, group.beneficiaryWallet);
      await downloadRecoveredAssetFile(decrypted, controller.signal, () => {
        if (controller.signal.aborted || userIdRef.current !== activeUserId) {
          throw new Error('Account changed.');
        }
      });
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(err instanceof Error ? err.message : 'Could not download this file.');
      }
    } finally {
      if (userIdRef.current === activeUserId) {
        setDownloadingAssetId(null);
      }
    }
  };

  const walletMismatch = Boolean(savedAddress && address && !isVerified);
  const canLinkWallet = Boolean(
    userId && savedAddress && isVerified && isConnected && address && !walletMismatch && !linking
  );

  const renderAssetRow = (group: InheritanceOwnerGroup, asset: InheritanceAssetSummary) => {
    const unlockedGroup = unlockedByLink[group.linkId];
    const decrypted = unlockedGroup?.assetsById.get(asset.assetId.toLowerCase()) ?? null;
    const claim = claimByLink[group.linkId];
    const isUnlocked = Boolean(asset.releaseSynced && decrypted);

    let statusDetail = 'Release incomplete';
    if (isUnlocked) {
      statusDetail = 'Unlocked via conditional release';
    } else if (!asset.releaseSynced) {
      statusDetail = 'Awaiting owner key sync';
    } else if (claim?.stage === 'Ready') {
      statusDetail = 'Ready to unlock with recovery kit';
    } else if (claim) {
      statusDetail = `${claimStageInfo(claim).label} — release incomplete`;
    }

    return (
      <li
        key={asset.assetId}
        className="px-5 sm:px-card py-4 flex flex-col gap-3 bg-surface"
      >
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="min-w-0">
            <p className="font-body text-body-medium text-ink break-words">
              {asset.displayLabel}
            </p>
            <p className="font-caption text-caption text-ink-secondary mt-0.5">
              {statusDetail}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <StatusPill
              tone={isUnlocked ? 'sage' : 'sunken'}
              icon={isUnlocked ? CheckCircle2 : Lock}
              label={isUnlocked ? 'Unlocked' : 'Locked'}
            />

            {isUnlocked && decrypted?.storageStatus === 'encrypted_ipfs' && (
              <button
                type="button"
                disabled={downloadingAssetId === decrypted.assetId}
                onClick={() => void handleDownloadAsset(group, decrypted)}
                className={secondaryBtn}
              >
                <Download className="w-4 h-4" strokeWidth={1.75} />
                <span>
                  {downloadingAssetId === decrypted.assetId ? 'Decrypting…' : 'Download'}
                </span>
              </button>
            )}
          </div>
        </div>

        {isUnlocked && decrypted && (
          <div className="rounded-control border border-border bg-sunken/70 p-3.5 flex flex-col gap-2">
            <div className="flex flex-wrap items-baseline justify-between gap-2">
              <span className="font-body text-body-medium text-ink">{decrypted.title}</span>
              <span className="font-caption text-caption uppercase text-ink-secondary">
                {decrypted.category}
              </span>
            </div>
            {decrypted.description && (
              <p className="font-body text-label text-ink-secondary whitespace-pre-wrap break-words">
                {decrypted.description}
              </p>
            )}
            {decrypted.note && (
              <p className="font-body text-label text-ink whitespace-pre-wrap break-words border-t border-border/70 pt-2">
                {decrypted.note}
              </p>
            )}
            {decrypted.file && (
              <div className="flex items-center justify-between gap-2 text-caption text-ink-secondary pt-1">
                <span className="inline-flex items-center gap-1.5 truncate">
                  <Paperclip className="w-3.5 h-3.5 shrink-0" strokeWidth={1.75} />
                  <span className="truncate">{decrypted.file.name}</span>
                </span>
                <span className="tabular-nums shrink-0">{decrypted.file.size}</span>
              </div>
            )}
          </div>
        )}
      </li>
    );
  };

  return (
    <AppShell title="Inheritance">
      <div className="max-w-[1080px] w-full mx-auto flex flex-col gap-lg">
        <section className="pb-md border-b border-border flex flex-col gap-1">
          <span className="font-caption text-caption uppercase text-ink-secondary">
            Designated for you
          </span>
          <p className="font-body text-body text-ink-secondary text-pretty">
            Shared files designated for your verified beneficiary wallet by other Aevum vault owners.
            Private files remain hidden, and downloads stay locked until conditional release is complete.
          </p>
        </section>

        {/* Wallet Ownership Verification & Account Link Card */}
        <article className="bg-surface border border-border rounded-card p-6 sm:p-card shadow-card flex flex-col gap-md">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="font-body text-card-title text-ink">
                Verified beneficiary wallet link
              </h2>
              <p className="font-body text-body text-ink-secondary mt-1 text-pretty">
                Link confirmed registrations to this account using your verified wallet ownership signature.
              </p>
            </div>
            <StatusPill
              tone={walletMismatch ? 'amber' : isVerified && savedAddress ? 'sage' : 'sunken'}
              icon={walletMismatch ? AlertCircle : isVerified && savedAddress ? CheckCircle2 : Wallet}
              label={
                walletMismatch
                  ? 'Wallet mismatch'
                  : isVerified && savedAddress
                    ? `Verified · ${formatShortAddress(savedAddress)}`
                    : 'Wallet not verified'
              }
            />
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {(!savedAddress || walletMismatch) && (
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => void connectAndVerify()}
                className={primaryBtn}
              >
                <Wallet className="w-4 h-4" strokeWidth={1.75} />
                <span>{isConnecting ? 'Verifying wallet…' : 'Connect & Verify Wallet'}</span>
              </button>
            )}

            {savedAddress && isVerified && !isConnected && (
              <button
                type="button"
                disabled={isConnecting}
                onClick={() => void connectAndVerify()}
                className={secondaryBtn}
              >
                <Wallet className="w-4 h-4" strokeWidth={1.75} />
                <span>Reconnect Wallet</span>
              </button>
            )}

            <button
              type="button"
              disabled={!canLinkWallet}
              onClick={() => void performAccountLink()}
              className={savedAddress && isVerified && isConnected ? primaryBtn : secondaryBtn}
            >
              <Link2 className="w-4 h-4" strokeWidth={1.75} />
              <span>{linking ? 'Verifying & linking…' : 'Link inheritance'}</span>
            </button>

            <button
              type="button"
              disabled={!canLinkWallet}
              onClick={() => regFileInputRef.current?.click()}
              className={secondaryBtn}
            >
              <span>Link with registration file</span>
            </button>
            <input
              ref={regFileInputRef}
              type="file"
              hidden
              accept=".json,application/json"
              aria-label="Beneficiary registration JSON file"
              onChange={(e) => void handleRegistrationFileImport(e)}
            />

            <button
              type="button"
              disabled={loading || linking}
              onClick={() => void loadInheritance()}
              className={secondaryBtn}
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} strokeWidth={1.75} />
              <span>Refresh</span>
            </button>
          </div>
        </article>

        {notice && !error && (
          <div
            role="status"
            className="p-3.5 rounded-control bg-sage-tint/40 border border-sage/40 flex items-center justify-between gap-3 text-sage-deep"
          >
            <span className="font-label text-label">{notice}</span>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="font-label text-caption text-ink-secondary hover:text-ink shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {error && (
          <div
            role="alert"
            className="p-3.5 rounded-control bg-sunken border border-clay/40 flex items-center justify-between gap-3 text-clay"
          >
            <span className="font-label text-label">{error}</span>
            <button
              type="button"
              onClick={() => setError(null)}
              className="font-label text-caption text-ink-secondary hover:text-ink shrink-0"
            >
              Dismiss
            </button>
          </div>
        )}

        {loading ? (
          <div role="status" className="bg-surface border border-border rounded-card p-card shadow-card">
            <p className="font-body text-body text-ink-secondary">Loading inheritance records…</p>
          </div>
        ) : groups.length === 0 ? (
          <section
            aria-label="Empty inheritance state"
            className="bg-surface border border-border rounded-card px-6 sm:px-card py-[64px] shadow-card flex flex-col items-center text-center"
          >
            <EmptyDialIllustration />
            <h2 className="font-title text-section-title text-ink mt-lg">
              No inheritance linked to this account
            </h2>
            <p className="font-body text-body text-ink-secondary max-w-md mt-3 text-pretty">
              Once an owner confirms your beneficiary registration and you verify ownership of your designated wallet above, shared files will appear here grouped by owner.
            </p>
          </section>
        ) : (
          <div className="flex flex-col gap-card">
            {groups.map((group) => {
              const claim = claimByLink[group.linkId];
              const unlockedGroup = unlockedByLink[group.linkId];
              const badge = claim ? claimStageInfo(claim) : null;
              const isGroupBusy = busyLinkId === group.linkId;
              const wrongWalletForGroup = Boolean(
                address && address.toLowerCase() !== group.beneficiaryWallet.toLowerCase()
              );
              const wrongChainForGroup = Boolean(
                group.chainId && chainId !== null && chainId !== group.chainId
              );
              const hasSyncedAssets = group.assets.some((a) => a.releaseSynced);

              return (
                <section
                  key={group.linkId}
                  aria-label={`Inheritance from ${group.ownerDisplayName}`}
                  className="bg-surface border border-border rounded-card shadow-card overflow-hidden flex flex-col"
                >
                  <header className="p-6 sm:p-card border-b border-border flex flex-wrap items-center justify-between gap-4">
                    <div>
                      <span className="font-caption text-caption uppercase text-ink-secondary">
                        Vault owner
                      </span>
                      <h2 className="font-title text-section-title text-ink mt-0.5">
                        {group.ownerDisplayName}
                      </h2>
                      <p className="font-mono text-[12px] text-ink-secondary mt-1">
                        Owner {formatShortAddress(group.ownerWallet)} · {getChainLabel(group.chainId)}
                      </p>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {badge ? (
                        <StatusPill tone={badge.tone} label={badge.label} />
                      ) : (
                        <StatusPill
                          tone="sunken"
                          icon={Clock}
                          label={hasSyncedAssets ? 'Release gated' : 'Locked'}
                        />
                      )}

                      {group.chainId === 31337 && wrongChainForGroup && (
                        <button
                          type="button"
                          onClick={() => void switchToLocalhost()}
                          className={secondaryBtn}
                        >
                          Switch to Hardhat Local (31337)
                        </button>
                      )}

                      {group.onChainVaultId && group.chainId && group.contractAddress && (
                        <button
                          type="button"
                          disabled={isGroupBusy || wrongWalletForGroup || wrongChainForGroup}
                          onClick={() => void checkGroupStatus(group)}
                          className={secondaryBtn}
                        >
                          <RefreshCw
                            className={`w-4 h-4 ${isGroupBusy ? 'animate-spin' : ''}`}
                            strokeWidth={1.75}
                          />
                          <span>{isGroupBusy ? 'Checking…' : 'Check release status'}</span>
                        </button>
                      )}
                    </div>
                  </header>

                  {group.assets.length === 0 ? (
                    <div className="p-6 sm:p-card">
                      <p className="font-body text-body text-ink-secondary">
                        This owner hasn’t shared any files with you yet.
                      </p>
                    </div>
                  ) : (
                    <ul className="divide-y divide-border">
                      {group.assets.map((asset) => renderAssetRow(group, asset))}
                    </ul>
                  )}

                  {hasSyncedAssets && (
                    <footer className="p-6 sm:p-card border-t border-border bg-sunken/40 flex flex-col gap-4">
                      {wrongWalletForGroup && (
                        <p className="font-body text-label text-ink-secondary">
                          Switch your connected wallet to{' '}
                          <span className="font-mono text-ink">{formatShortAddress(group.beneficiaryWallet)}</span>{' '}
                          to check release status or unlock files.
                        </p>
                      )}

                      {claim?.stage === 'RecoveryEligible' && (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <p className="font-body text-label text-ink-secondary">
                            The check-in and grace periods have elapsed. Submit the on-chain recovery claim to begin release finality.
                          </p>
                          <button
                            type="button"
                            disabled={isGroupBusy}
                            onClick={() => void handleInitiateRecovery(group)}
                            className={primaryBtn}
                          >
                            <KeyRound className="w-4 h-4" strokeWidth={1.75} />
                            <span>{isGroupBusy ? 'Submitting claim…' : 'Initiate recovery'}</span>
                          </button>
                        </div>
                      )}

                      {claim?.stage === 'Ready' && !unlockedGroup && (
                        <form
                          onSubmit={(e) => void handleUnlockAndRelease(e, group)}
                          className="flex flex-col gap-3"
                        >
                          <div>
                            <h3 className="font-body text-body-medium text-ink">
                              Unlock released files with your recovery kit
                            </h3>
                            <p className="font-body text-caption text-ink-secondary mt-0.5">
                              Your recovery kit and passphrase stay in this browser. Keys are released only for this finalized claim.
                            </p>
                          </div>
                          <div className="grid sm:grid-cols-2 gap-3">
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
                                type={passphraseVisibleByLink[group.linkId] ? 'text' : 'password'}
                                name="passphrase"
                                autoComplete="off"
                                autoCapitalize="none"
                                spellCheck={false}
                                className={inputCls}
                                required
                              />
                            </label>
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() =>
                                setPassphraseVisibleByLink((prev) => ({
                                  ...prev,
                                  [group.linkId]: !prev[group.linkId],
                                }))
                              }
                              className="min-h-[36px] inline-flex items-center gap-1.5 font-label text-caption text-ink-secondary hover:text-ink"
                            >
                              {passphraseVisibleByLink[group.linkId] ? (
                                <EyeOff className="w-4 h-4" strokeWidth={1.75} />
                              ) : (
                                <Eye className="w-4 h-4" strokeWidth={1.75} />
                              )}
                              <span>
                                {passphraseVisibleByLink[group.linkId]
                                  ? 'Hide passphrase'
                                  : 'Show passphrase'}
                              </span>
                            </button>

                            <button type="submit" disabled={isGroupBusy} className={primaryBtn}>
                              <ShieldCheck className="w-4 h-4" strokeWidth={1.75} />
                              <span>
                                {isGroupBusy ? 'Unlocking…' : 'Unlock and release files'}
                              </span>
                            </button>
                          </div>
                        </form>
                      )}

                      {unlockedGroup && (
                        <div className="flex flex-wrap items-center justify-between gap-3">
                          <span className="font-label text-label text-sage-deep">
                            Recovery key unlocked in memory for this session.
                          </span>
                          <button
                            type="button"
                            onClick={clearUnlockedSecrets}
                            className={secondaryBtn}
                          >
                            <Lock className="w-4 h-4" strokeWidth={1.75} />
                            <span>Lock recovery key</span>
                          </button>
                        </div>
                      )}

                      <div className="flex justify-end">
                        <Link
                          to="/recover"
                          className="font-label text-caption text-ink-secondary hover:text-ink underline underline-offset-4"
                        >
                          Open standalone Recovery Portal
                        </Link>
                      </div>
                    </footer>
                  )}
                </section>
              );
            })}
          </div>
        )}
      </div>
    </AppShell>
  );
}
