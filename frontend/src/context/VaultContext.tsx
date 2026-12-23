import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_CHECK_IN_INTERVAL_DAYS,
  DEFAULT_GRACE_PERIOD_DAYS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  checkInOnChain,
  deriveOnChainVaultId,
  inspectOnChainVaultState,
  isStaleOnChainStatus,
  registerVaultOnChain,
  updateBeneficiaryOnChain,
  updateScheduleOnChain,
} from '../services/contractService';
import {
  createActivityEvent,
  createCheckIn,
  deleteAssetRecord,
  deleteBeneficiary,
  ensureVault,
  fetchUserVaultBundle,
  markBeneficiaryOnChainSync,
  saveVaultOnChainMetadata,
  updateAssetRecord,
  updateChecklistDismissed,
  updateVaultSchedule,
  upsertBeneficiary,
  type CreateActivityEventInput,
} from '../services/vaultService';
import { formatShortAddress } from '../services/walletService';
import type {
  ActivityEvent,
  Beneficiary,
  CheckInRecord,
  OnChainVaultInspection,
  OnChainVaultSnapshot,
  VaultAsset,
} from '../types/aevum';
import {
  diffCalendarDays,
  formatShortDate,
  formatShortTime,
  parseValidDate,
} from '../utils/dateUtils';
import { useAuth } from './AuthContext';

interface VaultContextValue {
  vaultId: string | null;
  vaultIdentityReady: boolean;
  retryVaultLookup: () => void;
  resolveOrCreateVaultId: (ownerId: string) => Promise<string>;
  hasVault: boolean;
  loading: boolean;
  error: string | null;
  assets: VaultAsset[];
  beneficiary: Beneficiary | null;
  events: ActivityEvent[];
  checkInHistory: CheckInRecord[];
  checkedIn: boolean;
  lastCheckInAt: string | null;
  intervalDays: CheckInIntervalDays;
  graceDays: GracePeriodDays;
  checklistDismissed: boolean;
  invitationResent: boolean;
  onChainVaultId: string | null;
  onChainChainId: number | null;
  contractAddress: string | null;
  onChainSnapshot: OnChainVaultSnapshot | null;
  onChainInspection: OnChainVaultInspection | null;
  isOnChainBusy: boolean;
  onChainError: string | null;
  onChainNotice: string | null;
  clearOnChainError: () => void;
  clearOnChainNotice: () => void;
  activateVaultOnChain: () => Promise<boolean>;
  reRegisterVaultOnChain: () => Promise<boolean>;
  syncBeneficiaryOnChain: (walletAddress: string | null) => Promise<boolean>;
  refreshOnChainState: () => Promise<void>;
  confirmAsset: (owner: string, vault: string, asset: VaultAsset, event: ActivityEvent | null) => void;
  markAssetReleaseSynced: (owner: string, vault: string, assetId: string, envelopeHash: string) => void;
  updateAsset: (id: string, patch: Partial<VaultAsset>) => void;
  deleteAsset: (id: string) => void;
  saveBeneficiary: (data: {
    name: string;
    relationship: string;
    email: string;
    personalNote?: string;
    walletAddress?: string | null;
  }) => void;
  removeBeneficiary: () => Promise<{ error: string | null }>;
  resendInvitation: () => void;
  recordBeneficiaryRegistration: (ownerId: string, vaultId: string, options?: { renewal?: boolean }) => void;
  recordCheckIn: () => void | Promise<void>;
  updateSchedule: (
    intervalDays: CheckInIntervalDays,
    graceDays: GracePeriodDays
  ) => void | Promise<void>;
  setChecklistDismissed: (dismissed: boolean) => void;
}

const VaultContext = createContext<VaultContextValue | null>(null);

function getInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'BN';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function VaultProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  // Give each account transition fresh provider and consumer state during reconciliation.
  return <OwnerVaultProvider key={userId ?? ''} userId={userId}>{children}</OwnerVaultProvider>;
}

function OwnerVaultProvider({ userId, children }: { userId: string | null; children: ReactNode }) {
  const [vaultId, setVaultId] = useState<string | null>(null);
  const [resolvedOwner, setResolvedOwner] = useState<string | null>(null);
  const [lookupAttempt, setLookupAttempt] = useState(0);
  const [hasVault, setHasVault] = useState(false);
  const [loading, setLoading] = useState(!!userId && isSupabaseConfigured);
  const [error, setError] = useState<string | null>(null);
  const [assets, setAssets] = useState<VaultAsset[]>([]);
  const [beneficiary, setBeneficiary] = useState<Beneficiary | null>(null);
  const [events, setEvents] = useState<ActivityEvent[]>([]);
  const [checkInHistory, setCheckInHistory] = useState<CheckInRecord[]>([]);
  const [checkedIn, setCheckedIn] = useState(false);
  const [lastCheckInAt, setLastCheckInAt] = useState<string | null>(null);
  const [intervalDays, setIntervalDays] = useState<CheckInIntervalDays>(
    DEFAULT_CHECK_IN_INTERVAL_DAYS
  );
  const [graceDays, setGraceDays] = useState<GracePeriodDays>(DEFAULT_GRACE_PERIOD_DAYS);
  const [checklistDismissed, setChecklistDismissedState] = useState(false);
  const [invitationResent, setInvitationResent] = useState(false);

  const [onChainVaultId, setOnChainVaultId] = useState<string | null>(null);
  const [onChainChainId, setOnChainChainId] = useState<number | null>(null);
  const [contractAddress, setContractAddress] = useState<string | null>(null);
  const [onChainSnapshot, setOnChainSnapshot] = useState<OnChainVaultSnapshot | null>(null);
  const [onChainInspection, setOnChainInspection] = useState<OnChainVaultInspection | null>(null);
  const [isOnChainBusy, setIsOnChainBusy] = useState(false);
  const [onChainError, setOnChainError] = useState<string | null>(null);
  const [onChainNotice, setOnChainNotice] = useState<string | null>(null);

  const userIdRef = useRef<string | null>(userId);
  const vaultIdRef = useRef<string | null>(null);
  const beneficiaryRef = useRef<Beneficiary | null>(beneficiary);
  const lastCheckInAtRef = useRef<string | null>(lastCheckInAt);
  const intervalDaysRef = useRef<CheckInIntervalDays>(intervalDays);
  const graceDaysRef = useRef<GracePeriodDays>(graceDays);
  const checklistDismissedRef = useRef<boolean>(checklistDismissed);
  const onChainVaultIdRef = useRef<string | null>(onChainVaultId);
  const onChainChainIdRef = useRef<number | null>(onChainChainId);
  const contractAddressRef = useRef<string | null>(contractAddress);
  const pendingVaultPromiseRef = useRef<Promise<string> | null>(null);
  const pendingAssetIdsRef = useRef<Map<string, Promise<string | null>>>(new Map());
  const pendingBeneficiarySaveRef = useRef<Promise<Beneficiary | null> | null>(null);
  const removingBeneficiaryRef = useRef(false);

  beneficiaryRef.current = beneficiary;
  lastCheckInAtRef.current = lastCheckInAt;
  intervalDaysRef.current = intervalDays;
  graceDaysRef.current = graceDays;
  checklistDismissedRef.current = checklistDismissed;
  onChainVaultIdRef.current = onChainVaultId;
  onChainChainIdRef.current = onChainChainId;
  contractAddressRef.current = contractAddress;

  useLayoutEffect(() => {
    userIdRef.current = userId;
    return () => {
      userIdRef.current = null;
    };
  }, [userId]);

  const resetState = () => {
    vaultIdRef.current = null;
    onChainVaultIdRef.current = null;
    onChainChainIdRef.current = null;
    contractAddressRef.current = null;
    pendingVaultPromiseRef.current = null;
    pendingBeneficiarySaveRef.current = null;
    removingBeneficiaryRef.current = false;
    pendingAssetIdsRef.current.clear();
    setVaultId(null);
    setResolvedOwner(null);
    setHasVault(false);
    setError(null);
    setAssets([]);
    setBeneficiary(null);
    setEvents([]);
    setCheckInHistory([]);
    setCheckedIn(false);
    setLastCheckInAt(null);
    setIntervalDays(DEFAULT_CHECK_IN_INTERVAL_DAYS);
    setGraceDays(DEFAULT_GRACE_PERIOD_DAYS);
    setChecklistDismissedState(false);
    setInvitationResent(false);
    setOnChainVaultId(null);
    setOnChainChainId(null);
    setContractAddress(null);
    setOnChainSnapshot(null);
    setOnChainInspection(null);
    setIsOnChainBusy(false);
    setOnChainError(null);
    setOnChainNotice(null);
  };

  useEffect(() => {
    resetState();

    if (!userId || !isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    const isCurrent = () => !cancelled && userIdRef.current === userId;
    setLoading(true);

    fetchUserVaultBundle(userId)
      .then(async (bundle) => {
        if (!isCurrent()) return;
        // An explicit action can create a vault while the initial read is in flight.
        if (vaultIdRef.current && vaultIdRef.current !== bundle.vaultId) return;
        setResolvedOwner(userId);
        vaultIdRef.current = bundle.vaultId;
        onChainVaultIdRef.current = bundle.onChainVaultId;
        onChainChainIdRef.current = bundle.onChainChainId;
        contractAddressRef.current = bundle.contractAddress;

        setVaultId(bundle.vaultId);
        setHasVault(bundle.hasVault);
        setIntervalDays(bundle.intervalDays);
        setGraceDays(bundle.graceDays);
        setLastCheckInAt(bundle.lastCheckInAt);
        setChecklistDismissedState(bundle.checklistDismissed);
        setAssets(bundle.assets);
        setBeneficiary(bundle.beneficiary);
        setCheckInHistory(bundle.checkInHistory);
        setEvents(bundle.events);
        setOnChainVaultId(bundle.onChainVaultId);
        setOnChainChainId(bundle.onChainChainId);
        setContractAddress(bundle.contractAddress);

        const parsedLast = parseValidDate(bundle.lastCheckInAt);
        const checkedInToday = parsedLast ? diffCalendarDays(parsedLast, new Date()) === 0 : false;
        setCheckedIn(checkedInToday);
        setError(null);

        if (bundle.onChainVaultId && bundle.onChainChainId) {
          const inspection = await inspectOnChainVaultState({
            onChainVaultId: bundle.onChainVaultId,
            chainId: bundle.onChainChainId,
            savedContractAddress: bundle.contractAddress,
          });
          if (isCurrent()) {
            setOnChainInspection(inspection);
            setOnChainSnapshot(inspection.snapshot);
          }
        }
      })
      .catch((err) => {
        if (!isCurrent()) return;
        setError(getErrorMessage(err, 'Unable to load vault data.'));
      })
      .finally(() => {
        if (isCurrent()) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userId, lookupAttempt]);

  const resolveOrCreateVaultId = useCallback(async (ownerId: string): Promise<string> => {
    if (userIdRef.current !== ownerId) throw new Error('Account changed.');
    if (vaultIdRef.current) {
      return vaultIdRef.current;
    }
    if (pendingVaultPromiseRef.current) {
      return pendingVaultPromiseRef.current;
    }

    const promise = ensureVault(ownerId, {
      checkinIntervalDays: intervalDaysRef.current,
      gracePeriodDays: graceDaysRef.current,
      checklistDismissed: checklistDismissedRef.current,
    })
      .then((id) => {
        if (userIdRef.current !== ownerId) throw new Error('Account changed.');
        if (pendingVaultPromiseRef.current === promise) {
          vaultIdRef.current = id;
          setResolvedOwner(ownerId);
          setVaultId(id);
          setHasVault(true);
        }
        return id;
      })
      .finally(() => {
        if (pendingVaultPromiseRef.current === promise) {
          pendingVaultPromiseRef.current = null;
        }
      });

    pendingVaultPromiseRef.current = promise;
    return promise;
  }, []);

  const appendOptimisticEvent = (input: CreateActivityEventInput): string => {
    const now = new Date();
    const tempId = `temp-ev-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticEvent: ActivityEvent = {
      id: tempId,
      date: formatShortDate(now),
      title: input.title,
      detail: input.detail,
      time: formatShortTime(now),
      category: input.category,
      daysAgo: 0,
      iconName: input.iconName,
      tileTone: input.tileTone,
      pill: input.pill,
    };
    setEvents((prev) => [optimisticEvent, ...prev]);
    return tempId;
  };

  const persistEvent = async (
    targetVaultId: string,
    ownerId: string,
    tempEventId: string,
    input: CreateActivityEventInput
  ) => {
    const saved = await createActivityEvent(targetVaultId, ownerId, input);
    if (userIdRef.current === ownerId) {
      setEvents((prev) => prev.map((ev) => (ev.id === tempEventId ? saved : ev)));
    }
  };

  const clearOnChainError = () => setOnChainError(null);
  const clearOnChainNotice = () => setOnChainNotice(null);

  const recordBeneficiaryRegistration = (ownerId: string, targetVaultId: string, options?: { renewal?: boolean }) => {
    if (userIdRef.current !== ownerId || vaultIdRef.current !== targetVaultId) return;
    setBeneficiary((prev) =>
      prev ? { ...prev, hasRegisteredEncryptionKey: true } : prev
    );
    if (options?.renewal) {
      // Clear stale in-memory release-sync flags immediately so SharedKeySyncAction
      // prompts resynchronization against the new enrollment generation without locking the vault.
      setAssets((prev) =>
        prev.map((asset) =>
          asset.releaseSynced || asset.releaseEnvelopeHash
            ? { ...asset, releaseSynced: undefined, releaseEnvelopeHash: undefined }
            : asset
        )
      );
    }
    const input: CreateActivityEventInput = options?.renewal
      ? {
          title: 'Beneficiary registration renewed',
          detail: 'Enrollment generation rotated and verified',
          category: 'Vault changes',
          iconName: 'users',
          tileTone: 'sage',
        }
      : {
          title: 'Beneficiary encryption key registered',
          detail: 'Public key registration confirmed',
          category: 'Vault changes',
          iconName: 'users',
          tileTone: 'sage',
        };
    const tempId = appendOptimisticEvent(input);
    void persistEvent(targetVaultId, ownerId, tempId, input).catch(() => {
      if (userIdRef.current === ownerId && vaultIdRef.current === targetVaultId) {
        setEvents((previous) => previous.filter((event) => event.id !== tempId));
      }
    });
  };

  const performOnChainRefresh = async (options?: {
    setBusy?: boolean;
    setFeedback?: boolean;
  }): Promise<OnChainVaultInspection | null> => {
    const ownerId = userIdRef.current;
    const activeOnChainId = onChainVaultIdRef.current;
    const activeChainId = onChainChainIdRef.current;
    const savedContract = contractAddressRef.current;
    const setBusy = options?.setBusy ?? false;
    const setFeedback = options?.setFeedback ?? false;

    if (!activeOnChainId || activeChainId === null) {
      setOnChainInspection(null);
      setOnChainSnapshot(null);
      if (setFeedback) {
        setOnChainError('No on-chain vault reference is saved for this vault.');
        setOnChainNotice(null);
      }
      return null;
    }

    if (setFeedback) {
      setOnChainError(null);
      setOnChainNotice(null);
    }
    if (setBusy) {
      setIsOnChainBusy(true);
    }

    try {
      const inspection = await inspectOnChainVaultState({
        onChainVaultId: activeOnChainId,
        chainId: activeChainId,
        savedContractAddress: savedContract,
      });
      if (ownerId && userIdRef.current === ownerId && onChainVaultIdRef.current === activeOnChainId) {
        setOnChainInspection(inspection);
        setOnChainSnapshot(inspection.snapshot);
        if (setFeedback) {
          if (inspection.status === 'verified') {
            setOnChainNotice('Live on-chain vault state verified.');
          } else {
            setOnChainError(inspection.message ?? 'Could not verify on-chain vault state.');
          }
        }
      }
      return inspection;
    } catch (err) {
      const message = getErrorMessage(err, 'Failed to refresh on-chain vault state.');
      if (setFeedback && ownerId && userIdRef.current === ownerId) {
        setOnChainError(message);
      }
      return null;
    } finally {
      if (setBusy && (!ownerId || userIdRef.current === ownerId)) {
        setIsOnChainBusy(false);
      }
    }
  };

  const refreshOnChainState = async (): Promise<void> => {
    await performOnChainRefresh({ setBusy: true, setFeedback: true });
  };

  const activateVaultOnChain = async (): Promise<boolean> => {
    const ownerId = userIdRef.current;
    if (!ownerId) {
      setOnChainError('You must be signed in to activate your vault on-chain.');
      return false;
    }

    setOnChainError(null);
    setOnChainNotice(null);
    setIsOnChainBusy(true);

    try {
      const activeVaultId = await resolveOrCreateVaultId(ownerId);
      const derivedId = deriveOnChainVaultId(activeVaultId);

      const pendingBen = pendingBeneficiarySaveRef.current
        ? await pendingBeneficiarySaveRef.current
        : beneficiaryRef.current;
      const benWallet = pendingBen?.walletAddress ?? null;

      const txResult = await registerVaultOnChain({
        onChainVaultId: derivedId,
        beneficiaryAddress: benWallet,
        checkInIntervalDays: intervalDaysRef.current,
        gracePeriodDays: graceDaysRef.current,
      });

      if (isSupabaseConfigured) {
        await saveVaultOnChainMetadata(activeVaultId, {
          onChainVaultId: derivedId,
          chainId: txResult.chainId,
          contractAddress: txResult.contractAddress,
          status: 'active',
        });

        if (pendingBen && benWallet) {
          await markBeneficiaryOnChainSync(pendingBen.id, true);
        }
      }

      if (userIdRef.current === ownerId) {
        onChainVaultIdRef.current = derivedId;
        onChainChainIdRef.current = txResult.chainId;
        contractAddressRef.current = txResult.contractAddress;
        setOnChainVaultId(derivedId);
        setOnChainChainId(txResult.chainId);
        setContractAddress(txResult.contractAddress);

        if (pendingBen && benWallet) {
          setBeneficiary((prev) =>
            prev ? { ...prev, isSyncedOnChain: true } : prev
          );
        }

        const eventInput: CreateActivityEventInput = {
          title: 'Vault activated on-chain',
          detail: `Contract ${formatShortAddress(txResult.contractAddress)} · Chain ${txResult.chainId}`,
          category: 'Vault changes',
          iconName: 'archive',
          tileTone: 'sage',
          pill: { tone: 'sage', label: 'Protected on-chain', iconName: 'check' },
        };
        const tempEventId = appendOptimisticEvent(eventInput);
        if (isSupabaseConfigured) {
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        }

        const inspection = await inspectOnChainVaultState({
          onChainVaultId: derivedId,
          chainId: txResult.chainId,
          savedContractAddress: txResult.contractAddress,
        });
        if (userIdRef.current === ownerId) {
          setOnChainInspection(inspection);
          setOnChainSnapshot(inspection.snapshot);
          setOnChainNotice('Vault activated and verified on-chain.');
        }
      }

      return true;
    } catch (err) {
      if (userIdRef.current === ownerId) {
        setOnChainError(getErrorMessage(err, 'Failed to activate vault on-chain.'));
      }
      return false;
    } finally {
      if (userIdRef.current === ownerId) {
        setIsOnChainBusy(false);
      }
    }
  };

  const reRegisterVaultOnChain = async (): Promise<boolean> => {
    const ownerId = userIdRef.current;
    const activeVaultId = vaultIdRef.current;
    const savedOnChainId = onChainVaultIdRef.current;

    if (!ownerId || !activeVaultId || !savedOnChainId) {
      setOnChainError('No existing vault reference was found to re-register.');
      return false;
    }

    const targetChainId = onChainChainIdRef.current ?? 31337;
    if (targetChainId !== 31337) {
      setOnChainError(
        'Safe re-registration is only enabled for disposable Hardhat Local (31337) deployments.'
      );
      return false;
    }

    setOnChainError(null);
    setOnChainNotice(null);
    setIsOnChainBusy(true);

    try {
      const expectedOnChainId = deriveOnChainVaultId(activeVaultId);
      const liveCheck = await inspectOnChainVaultState({
        onChainVaultId: expectedOnChainId,
        chainId: targetChainId,
        savedContractAddress: null,
      });

      if (
        liveCheck.status !== 'vault_not_found' &&
        liveCheck.status !== 'verified'
      ) {
        if (userIdRef.current === ownerId) {
          setOnChainInspection(liveCheck);
          setOnChainSnapshot(liveCheck.snapshot);
          setOnChainError(
            liveCheck.message ?? 'Connect your wallet on Hardhat Local (31337) before re-registering.'
          );
        }
        return false;
      }

      const pendingBen = pendingBeneficiarySaveRef.current
        ? await pendingBeneficiarySaveRef.current
        : beneficiaryRef.current;
      const benWallet = pendingBen?.walletAddress ?? null;

      let nextContractAddress = liveCheck.configuredContractAddress;
      let nextChainId = targetChainId;
      let actionTitle = 'On-chain vault reference reconciled';
      let actionDetail = `Contract ${formatShortAddress(nextContractAddress)} · Chain ${nextChainId}`;
      let syncedBeneficiary = Boolean(
        pendingBen &&
          benWallet &&
          liveCheck.snapshot &&
          liveCheck.snapshot.beneficiary.toLowerCase() === benWallet.toLowerCase()
      );

      if (liveCheck.status === 'vault_not_found') {
        const txResult = await registerVaultOnChain({
          onChainVaultId: expectedOnChainId,
          beneficiaryAddress: benWallet,
          checkInIntervalDays: intervalDaysRef.current,
          gracePeriodDays: graceDaysRef.current,
        });
        nextContractAddress = txResult.contractAddress;
        nextChainId = txResult.chainId;
        actionTitle = 'Vault re-registered on-chain';
        actionDetail = `Contract ${formatShortAddress(txResult.contractAddress)} · Chain ${txResult.chainId}`;
        syncedBeneficiary = Boolean(pendingBen && benWallet);
      }

      if (!nextContractAddress) {
        throw new Error('No AevumVault deployment address is configured for Hardhat Local (31337).');
      }

      if (isSupabaseConfigured) {
        await saveVaultOnChainMetadata(activeVaultId, {
          onChainVaultId: expectedOnChainId,
          chainId: nextChainId,
          contractAddress: nextContractAddress,
          status: 'active',
        });

        if (pendingBen && benWallet && syncedBeneficiary !== Boolean(pendingBen.isSyncedOnChain)) {
          await markBeneficiaryOnChainSync(pendingBen.id, syncedBeneficiary);
        }
      }

      if (userIdRef.current === ownerId) {
        onChainVaultIdRef.current = expectedOnChainId;
        onChainChainIdRef.current = nextChainId;
        contractAddressRef.current = nextContractAddress;
        setOnChainVaultId(expectedOnChainId);
        setOnChainChainId(nextChainId);
        setContractAddress(nextContractAddress);

        if (pendingBen && benWallet) {
          setBeneficiary((prev) =>
            prev ? { ...prev, isSyncedOnChain: syncedBeneficiary } : prev
          );
        }

        const eventInput: CreateActivityEventInput = {
          title: actionTitle,
          detail: actionDetail,
          category: 'Vault changes',
          iconName: 'archive',
          tileTone: 'sage',
          pill: { tone: 'sage', label: 'Protected on-chain', iconName: 'check' },
        };
        const tempEventId = appendOptimisticEvent(eventInput);
        if (isSupabaseConfigured) {
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        }

        const verified = await inspectOnChainVaultState({
          onChainVaultId: expectedOnChainId,
          chainId: nextChainId,
          savedContractAddress: nextContractAddress,
        });
        if (userIdRef.current === ownerId) {
          setOnChainInspection(verified);
          setOnChainSnapshot(verified.snapshot);
          setOnChainNotice(
            verified.status === 'verified'
              ? 'Vault re-registered and verified on the current local deployment.'
              : verified.message ?? 'Vault metadata updated, but live verification failed.'
          );
          if (verified.status !== 'verified' && verified.message) {
            setOnChainError(verified.message);
          }
        }
      }

      return true;
    } catch (err) {
      if (userIdRef.current === ownerId) {
        setOnChainError(getErrorMessage(err, 'Failed to re-register vault on-chain.'));
      }
      return false;
    } finally {
      if (userIdRef.current === ownerId) {
        setIsOnChainBusy(false);
      }
    }
  };

  const syncBeneficiaryOnChain = async (walletAddress: string | null): Promise<boolean> => {
    const ownerId = userIdRef.current;
    const activeVaultId = vaultIdRef.current;
    const activeOnChainId = onChainVaultIdRef.current;
    const activeChainId = onChainChainIdRef.current;

    if (!ownerId || !activeVaultId || !activeOnChainId || activeChainId === null) {
      setOnChainError('Activate your vault on-chain before syncing a beneficiary.');
      return false;
    }

    setOnChainError(null);
    setOnChainNotice(null);
    setIsOnChainBusy(true);

    try {
      const preflight = await inspectOnChainVaultState({
        onChainVaultId: activeOnChainId,
        chainId: activeChainId,
        savedContractAddress: contractAddressRef.current,
      });

      if (preflight.status !== 'verified' || !preflight.snapshot) {
        if (userIdRef.current === ownerId) {
          setOnChainInspection(preflight);
          setOnChainSnapshot(preflight.snapshot);
          setOnChainError(
            isStaleOnChainStatus(preflight.status)
              ? 'Vault was not found on-chain for this network. Re-register your vault in Recovery Settings before syncing a beneficiary.'
              : preflight.message ?? 'Could not verify the owner vault on-chain before syncing.'
          );
        }
        return false;
      }

      const pendingBen = pendingBeneficiarySaveRef.current
        ? await pendingBeneficiarySaveRef.current
        : beneficiaryRef.current;

      await updateBeneficiaryOnChain(activeOnChainId, walletAddress);

      if (isSupabaseConfigured && pendingBen) {
        await markBeneficiaryOnChainSync(pendingBen.id, true);
      }

      if (userIdRef.current === ownerId) {
        setBeneficiary((prev) =>
          prev
            ? {
                ...prev,
                walletAddress: walletAddress ?? null,
                isSyncedOnChain: true,
              }
            : prev
        );

        const eventInput: CreateActivityEventInput = {
          title: 'Beneficiary synced on-chain',
          detail: 'Beneficiary wallet settings updated',
          category: 'Vault changes',
          iconName: 'users',
          tileTone: 'sage',
          pill: { tone: 'sage', label: 'Synced on-chain', iconName: 'check' },
        };
        const tempEventId = appendOptimisticEvent(eventInput);
        if (isSupabaseConfigured) {
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        }

        await performOnChainRefresh({ setBusy: false, setFeedback: false });
        if (userIdRef.current === ownerId) {
          setOnChainNotice('Beneficiary designation synced on-chain.');
        }
      }

      return true;
    } catch (err) {
      if (userIdRef.current === ownerId) {
        setOnChainError(getErrorMessage(err, 'Failed to sync beneficiary on-chain.'));
      }
      return false;
    } finally {
      if (userIdRef.current === ownerId) {
        setIsOnChainBusy(false);
      }
    }
  };

  const confirmAsset = useCallback((owner: string, vault: string, asset: VaultAsset, event: ActivityEvent | null) => {
    if (userIdRef.current !== owner || vaultIdRef.current !== vault) throw new Error('Vault changed.');
    setAssets((prev) => [asset, ...prev.filter((item) => item.id !== asset.id)]);
    if (event) setEvents((prev) => [event, ...prev.filter((item) => item.id !== event.id)]);
    setError(null);
  }, []);

  const markAssetReleaseSynced = useCallback(
    (owner: string, vault: string, assetId: string, envelopeHash: string) => {
      if (userIdRef.current !== owner || vaultIdRef.current !== vault) return;
      setAssets((prev) =>
        prev.map((item) =>
          item.id === assetId
            ? { ...item, releaseSynced: true, releaseEnvelopeHash: envelopeHash }
            : item
        )
      );
    },
    []
  );

  const updateAsset = (id: string, patch: Partial<VaultAsset>) => {
    if (assets.find((asset) => asset.id === id)?.encryptionVersion !== null) return;
    const todayLabel = formatShortDate(new Date());
    setAssets((prev) =>
      prev.map((a) => (a.id === id ? { ...a, ...patch, updated: todayLabel } : a))
    );

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const pendingCreate = pendingAssetIdsRef.current.get(id);
          const resolvedAssetId = pendingCreate ? await pendingCreate : id;
          if (!resolvedAssetId) return;

          const updated = await updateAssetRecord(resolvedAssetId, ownerId, patch);
          if (userIdRef.current === ownerId) {
            setAssets((prev) => prev.map((a) => (a.id === resolvedAssetId ? updated : a)));
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to update asset in database.'));
          }
        }
      })();
    }
  };

  const deleteAsset = (id: string) => {
    const target = assets.find((a) => a.id === id);
    if (target?.encryptionVersion !== null) return;
    setAssets((prev) => prev.filter((a) => a.id !== id));

    const eventInput: CreateActivityEventInput | null = target
      ? {
          title: 'Asset removed',
          detail: 'Removed from your vault',
          category: 'Vault changes',
          iconName: 'pencil',
          tileTone: 'sunken',
        }
      : null;

    const tempEventId = eventInput ? appendOptimisticEvent(eventInput) : null;

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const pendingCreate = pendingAssetIdsRef.current.get(id);
          const resolvedAssetId = pendingCreate ? await pendingCreate : id;
          if (!resolvedAssetId) return;

          await deleteAssetRecord(resolvedAssetId, ownerId);
          if (eventInput && tempEventId && vaultIdRef.current) {
            await persistEvent(vaultIdRef.current, ownerId, tempEventId, eventInput);
          }
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to delete asset from database.'));
          }
        }
      })();
    }
  };

  const saveBeneficiary = (data: {
    name: string;
    relationship: string;
    email: string;
    personalNote?: string;
    walletAddress?: string | null;
  }) => {
    const now = new Date();
    const todayLabel = formatShortDate(now);
    const isNew = !beneficiary;
    const prevWallet = beneficiary?.walletAddress?.toLowerCase() ?? null;
    const nextWallet = data.walletAddress?.trim() ? data.walletAddress.trim() : null;
    const walletChanged =
      data.walletAddress !== undefined && (nextWallet?.toLowerCase() ?? null) !== prevWallet;

    const optimisticBeneficiary: Beneficiary = {
      id: beneficiary?.id ?? `temp-ben-${Date.now()}`,
      initials: getInitials(data.name),
      name: data.name.trim(),
      relationship: data.relationship,
      email: data.email.trim(),
      personalNote: data.personalNote?.trim() || undefined,
      invitedDate: beneficiary ? beneficiary.invitedDate : todayLabel,
      status: beneficiary?.status ?? 'Invitation sent',
      walletAddress: data.walletAddress !== undefined ? nextWallet : (beneficiary?.walletAddress ?? null),
      isSyncedOnChain: walletChanged ? false : Boolean(beneficiary?.isSyncedOnChain),
    };

    const eventInput: CreateActivityEventInput = {
      title: isNew ? 'Beneficiary invitation sent' : 'Beneficiary updated',
      detail: 'Beneficiary settings saved',
      category: 'Vault changes',
      iconName: 'mail',
      tileTone: 'amber',
      pill: isNew ? { tone: 'amber', label: 'Invitation sent', iconName: 'clock' } : undefined,
    };

    setHasVault(true);
    setBeneficiary(optimisticBeneficiary);
    setInvitationResent(false);
    if (walletChanged) {
      setAssets((prev) =>
        prev.map((item) => ({ ...item, releaseSynced: false, releaseEnvelopeHash: undefined }))
      );
    }
    const tempEventId = appendOptimisticEvent(eventInput);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      let savePromise: Promise<Beneficiary | null> | null = null;
      savePromise = (async (): Promise<Beneficiary | null> => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          const savedBeneficiary = await upsertBeneficiary(activeVaultId, ownerId, data);
          if (userIdRef.current === ownerId) {
            setBeneficiary(savedBeneficiary);
            setError(null);
          }
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          return savedBeneficiary;
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to save beneficiary to database.'));
          }
          return null;
        } finally {
          if (pendingBeneficiarySaveRef.current === savePromise) {
            pendingBeneficiarySaveRef.current = null;
          }
        }
      })();
      pendingBeneficiarySaveRef.current = savePromise;
    }
  };

  const removeBeneficiary = async (): Promise<{ error: string | null }> => {
    const currentBeneficiary = beneficiaryRef.current;
    if (!currentBeneficiary) return { error: null };
    if (removingBeneficiaryRef.current) {
      return { error: 'Beneficiary removal is already in progress.' };
    }

    const ownerId = userIdRef.current;
    const activeVaultId = vaultIdRef.current;

    const eventInput: CreateActivityEventInput = {
      title: 'Beneficiary removed',
      detail: 'Beneficiary settings cleared',
      category: 'Vault changes',
      iconName: 'users',
      tileTone: 'sunken',
    };

    removingBeneficiaryRef.current = true;
    try {
      if (ownerId && isSupabaseConfigured && pendingBeneficiarySaveRef.current) {
        await pendingBeneficiarySaveRef.current;
      }

      if (ownerId && isSupabaseConfigured && vaultIdRef.current) {
        const persistedVaultId = vaultIdRef.current;
        await deleteBeneficiary(persistedVaultId, ownerId);
        if (userIdRef.current !== ownerId || vaultIdRef.current !== persistedVaultId) {
          return { error: null };
        }

        const tempEventId = appendOptimisticEvent(eventInput);
        void persistEvent(persistedVaultId, ownerId, tempEventId, eventInput).catch(() => {
          if (userIdRef.current === ownerId && vaultIdRef.current === persistedVaultId) {
            setEvents((prev) => prev.filter((event) => event.id !== tempEventId));
          }
        });
      } else {
        appendOptimisticEvent(eventInput);
      }

      if (userIdRef.current === ownerId && (!isSupabaseConfigured || !ownerId || vaultIdRef.current === activeVaultId || pendingBeneficiarySaveRef.current === null)) {
        setBeneficiary(null);
        setInvitationResent(false);
        setAssets((prev) =>
          prev.map((item) => ({ ...item, releaseSynced: false, releaseEnvelopeHash: undefined }))
        );
        setError(null);
      }

      return { error: null };
    } catch (err) {
      const message = getErrorMessage(err, 'Unable to remove beneficiary from database.');
      if (userIdRef.current === ownerId) {
        setError(message);
      }
      return { error: message };
    } finally {
      removingBeneficiaryRef.current = false;
    }
  };

  const resendInvitation = () => {
    setInvitationResent(true);
    if (!beneficiary) return;

    const eventInput: CreateActivityEventInput = {
      title: 'Beneficiary invitation resent',
      detail: 'Invitation requested',
      category: 'Vault changes',
      iconName: 'mail',
      tileTone: 'amber',
      pill: { tone: 'amber', label: 'Invitation sent', iconName: 'clock' },
    };
    const tempEventId = appendOptimisticEvent(eventInput);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to log invitation activity.'));
          }
        }
      })();
    }
  };

  const recordCheckIn = async (): Promise<void> => {
    const ownerId = userIdRef.current;
    const activeOnChainId = onChainVaultIdRef.current;

    if (activeOnChainId) {
      if (!ownerId) return;
      setOnChainError(null);
      setIsOnChainBusy(true);

      try {
        const txResult = await checkInOnChain(activeOnChainId);
        const now = new Date();
        const nowIso = now.toISOString();
        const prevDate = parseValidDate(lastCheckInAtRef.current);
        const gapDays = prevDate ? Math.max(0, diffCalendarDays(prevDate, now)) : null;

        const eventInput: CreateActivityEventInput = {
          title: 'On-chain check-in recorded',
          detail: `Confirmed ${intervalDaysRef.current}-day schedule · Tx ${formatShortAddress(txResult.txHash)}`,
          category: 'Check-ins',
          iconName: 'check',
          tileTone: 'sage',
          pill: { tone: 'sage', label: 'Check-in recorded', iconName: 'check' },
        };

        if (userIdRef.current === ownerId) {
          setHasVault(true);
          setCheckedIn(true);
          setLastCheckInAt(nowIso);
          setCheckInHistory((prev) => [
            { date: formatShortDate(now), time: formatShortTime(now) },
            ...prev.map((item, idx) =>
              idx === 0 && gapDays !== null ? { ...item, gap: `${gapDays} days` } : item
            ),
          ]);
        }

        const tempEventId = appendOptimisticEvent(eventInput);
        if (isSupabaseConfigured) {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          await createCheckIn(activeVaultId, ownerId, nowIso, txResult.txHash);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        }

        await performOnChainRefresh({ setBusy: false, setFeedback: false });
      } catch (err) {
        if (userIdRef.current === ownerId) {
          setOnChainError(getErrorMessage(err, 'On-chain check-in failed.'));
        }
      } finally {
        if (userIdRef.current === ownerId) {
          setIsOnChainBusy(false);
        }
      }
      return;
    }

    // Draft (off-chain) behavior
    if (checkedIn) return;
    const now = new Date();
    const nowIso = now.toISOString();
    const prevDate = parseValidDate(lastCheckInAt);
    const gapDays = prevDate ? Math.max(0, diffCalendarDays(prevDate, now)) : null;

    setHasVault(true);
    setCheckedIn(true);
    setLastCheckInAt(nowIso);

    setCheckInHistory((prev) => [
      { date: formatShortDate(now), time: formatShortTime(now) },
      ...prev.map((item, idx) =>
        idx === 0 && gapDays !== null ? { ...item, gap: `${gapDays} days` } : item
      ),
    ]);

    const eventInput: CreateActivityEventInput = {
      title: 'Check-in recorded',
      detail: `Confirmed ${intervalDaysRef.current}-day continuity schedule`,
      category: 'Check-ins',
      iconName: 'check',
      tileTone: 'sage',
      pill: { tone: 'sage', label: 'Check-in recorded', iconName: 'check' },
    };
    const tempEventId = appendOptimisticEvent(eventInput);

    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          await createCheckIn(activeVaultId, ownerId, nowIso);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to record check-in in database.'));
          }
        }
      })();
    }
  };

  const updateSchedule = async (
    nextInterval: CheckInIntervalDays,
    nextGrace: GracePeriodDays
  ): Promise<void> => {
    const ownerId = userIdRef.current;
    const activeOnChainId = onChainVaultIdRef.current;

    if (activeOnChainId) {
      if (!ownerId) return;
      setOnChainError(null);
      setIsOnChainBusy(true);

      try {
        const txResult = await updateScheduleOnChain(activeOnChainId, nextInterval, nextGrace);

        const eventInput: CreateActivityEventInput = {
          title: 'On-chain recovery schedule updated',
          detail: `${nextInterval}-day check-in · ${nextGrace}-day grace · Tx ${formatShortAddress(txResult.txHash)}`,
          category: 'Vault changes',
          iconName: 'pencil',
          tileTone: 'sunken',
        };

        if (userIdRef.current === ownerId) {
          setHasVault(true);
          setIntervalDays(nextInterval);
          setGraceDays(nextGrace);
        }

        const tempEventId = appendOptimisticEvent(eventInput);
        if (isSupabaseConfigured) {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          await updateVaultSchedule(activeVaultId, ownerId, nextInterval, nextGrace);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        }

        await performOnChainRefresh({ setBusy: false, setFeedback: false });
      } catch (err) {
        if (userIdRef.current === ownerId) {
          setOnChainError(getErrorMessage(err, 'Failed to update schedule on-chain.'));
        }
      } finally {
        if (userIdRef.current === ownerId) {
          setIsOnChainBusy(false);
        }
      }
      return;
    }

    // Draft (off-chain) behavior
    setHasVault(true);
    setIntervalDays(nextInterval);
    setGraceDays(nextGrace);

    const eventInput: CreateActivityEventInput = {
      title: 'Recovery schedule updated',
      detail: `${nextInterval}-day check-in · ${nextGrace}-day grace period`,
      category: 'Vault changes',
      iconName: 'pencil',
      tileTone: 'sunken',
    };
    const tempEventId = appendOptimisticEvent(eventInput);

    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          await updateVaultSchedule(activeVaultId, ownerId, nextInterval, nextGrace);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to update recovery schedule in database.'));
          }
        }
      })();
    }
  };

  const setChecklistDismissed = (dismissed: boolean) => {
    setChecklistDismissedState(dismissed);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const activeVaultId = vaultIdRef.current ?? (await resolveOrCreateVaultId(ownerId));
          await updateChecklistDismissed(activeVaultId, ownerId, dismissed);
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to update checklist preference.'));
          }
        }
      })();
    }
  };

  const vaultIdentityReady = !!userId && resolvedOwner === userId;
  return (
    <VaultContext.Provider
      value={{
        vaultId: vaultIdentityReady ? vaultId : null,
        vaultIdentityReady,
        retryVaultLookup: () => setLookupAttempt((attempt) => attempt + 1),
        resolveOrCreateVaultId,
        hasVault: vaultIdentityReady && hasVault,
        loading,
        error,
        assets: vaultIdentityReady ? assets : [],
        beneficiary: vaultIdentityReady ? beneficiary : null,
        events: vaultIdentityReady ? events : [],
        checkInHistory: vaultIdentityReady ? checkInHistory : [],
        checkedIn: vaultIdentityReady && checkedIn,
        lastCheckInAt: vaultIdentityReady ? lastCheckInAt : null,
        intervalDays: vaultIdentityReady ? intervalDays : DEFAULT_CHECK_IN_INTERVAL_DAYS,
        graceDays: vaultIdentityReady ? graceDays : DEFAULT_GRACE_PERIOD_DAYS,
        checklistDismissed: vaultIdentityReady && checklistDismissed,
        invitationResent: vaultIdentityReady && invitationResent,
        onChainVaultId: vaultIdentityReady ? onChainVaultId : null,
        onChainChainId: vaultIdentityReady ? onChainChainId : null,
        contractAddress: vaultIdentityReady ? contractAddress : null,
        onChainSnapshot: vaultIdentityReady ? onChainSnapshot : null,
        onChainInspection: vaultIdentityReady ? onChainInspection : null,
        isOnChainBusy,
        onChainError,
        onChainNotice,
        clearOnChainError,
        clearOnChainNotice,
        activateVaultOnChain,
        reRegisterVaultOnChain,
        syncBeneficiaryOnChain,
        refreshOnChainState,
        confirmAsset,
        markAssetReleaseSynced,
        updateAsset,
        deleteAsset,
        saveBeneficiary,
        removeBeneficiary,
        resendInvitation,
        recordBeneficiaryRegistration,
        recordCheckIn,
        updateSchedule,
        setChecklistDismissed,
      }}
    >
      {children}
    </VaultContext.Provider>
  );
}

export function useVault(): VaultContextValue {
  const ctx = useContext(VaultContext);
  if (!ctx) {
    throw new Error('useVault must be used within a VaultProvider');
  }
  return ctx;
}
