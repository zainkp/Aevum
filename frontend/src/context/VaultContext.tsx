import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import {
  DEFAULT_CHECK_IN_INTERVAL_DAYS,
  DEFAULT_GRACE_PERIOD_DAYS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import { isSupabaseConfigured } from '../lib/supabase';
import {
  createActivityEvent,
  createAsset,
  createCheckIn,
  deleteAssetRecord,
  deleteBeneficiary,
  ensureVault,
  fetchUserVaultBundle,
  updateAssetRecord,
  updateChecklistDismissed,
  updateVaultSchedule,
  upsertBeneficiary,
  type CreateActivityEventInput,
} from '../services/vaultService';
import type { ActivityEvent, Beneficiary, CheckInRecord, VaultAsset } from '../types/aevum';
import {
  diffCalendarDays,
  formatShortDate,
  formatShortTime,
  parseValidDate,
} from '../utils/dateUtils';
import { useAuth } from './AuthContext';

interface VaultContextValue {
  vaultId: string | null;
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
  addAsset: (asset: Omit<VaultAsset, 'id' | 'updated'>) => VaultAsset;
  updateAsset: (id: string, patch: Partial<VaultAsset>) => void;
  deleteAsset: (id: string) => void;
  saveBeneficiary: (data: {
    name: string;
    relationship: string;
    email: string;
    personalNote?: string;
  }) => void;
  removeBeneficiary: () => void;
  resendInvitation: () => void;
  recordCheckIn: () => void;
  updateSchedule: (intervalDays: CheckInIntervalDays, graceDays: GracePeriodDays) => void;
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

  const [vaultId, setVaultId] = useState<string | null>(null);
  const [hasVault, setHasVault] = useState(false);
  const [loading, setLoading] = useState(false);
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

  const userIdRef = useRef<string | null>(userId);
  const vaultIdRef = useRef<string | null>(null);
  const intervalDaysRef = useRef<CheckInIntervalDays>(intervalDays);
  const graceDaysRef = useRef<GracePeriodDays>(graceDays);
  const checklistDismissedRef = useRef<boolean>(checklistDismissed);
  const pendingVaultPromiseRef = useRef<Promise<string> | null>(null);
  const pendingAssetIdsRef = useRef<Map<string, Promise<string | null>>>(new Map());

  userIdRef.current = userId;
  intervalDaysRef.current = intervalDays;
  graceDaysRef.current = graceDays;
  checklistDismissedRef.current = checklistDismissed;

  const resetState = () => {
    vaultIdRef.current = null;
    pendingVaultPromiseRef.current = null;
    pendingAssetIdsRef.current.clear();
    setVaultId(null);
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
  };

  useEffect(() => {
    resetState();

    if (!userId || !isSupabaseConfigured) {
      setLoading(false);
      return;
    }

    let cancelled = false;
    setLoading(true);

    fetchUserVaultBundle(userId)
      .then((bundle) => {
        if (cancelled) return;
        vaultIdRef.current = bundle.vaultId;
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

        const parsedLast = parseValidDate(bundle.lastCheckInAt);
        const checkedInToday = parsedLast ? diffCalendarDays(parsedLast, new Date()) === 0 : false;
        setCheckedIn(checkedInToday);
        setError(null);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(getErrorMessage(err, 'Unable to load vault data.'));
      })
      .finally(() => {
        if (!cancelled) {
          setLoading(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [userId]);

  const resolveOrCreateVaultId = async (ownerId: string): Promise<string> => {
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
        if (userIdRef.current === ownerId) {
          vaultIdRef.current = id;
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
  };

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

  const addAsset = (assetInput: Omit<VaultAsset, 'id' | 'updated'>): VaultAsset => {
    const now = new Date();
    const todayLabel = formatShortDate(now);
    const tempId = `temp-asset-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
    const optimisticAsset: VaultAsset = {
      ...assetInput,
      id: tempId,
      updated: todayLabel,
    };

    const eventInput: CreateActivityEventInput = {
      title: assetInput.isDraft ? 'Asset draft saved' : 'Asset added',
      detail: optimisticAsset.title,
      category: 'Vault changes',
      iconName: 'plus',
      tileTone: 'sunken',
    };

    setHasVault(true);
    setAssets((prev) => [optimisticAsset, ...prev]);
    const tempEventId = appendOptimisticEvent(eventInput);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      const creationPromise = (async (): Promise<string | null> => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          const savedAsset = await createAsset(activeVaultId, ownerId, assetInput);
          if (userIdRef.current === ownerId) {
            setAssets((prev) => prev.map((a) => (a.id === tempId ? savedAsset : a)));
            setError(null);
          }
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          return savedAsset.id;
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to save asset to database.'));
          }
          return null;
        } finally {
          pendingAssetIdsRef.current.delete(tempId);
        }
      })();

      pendingAssetIdsRef.current.set(tempId, creationPromise);
    }

    return optimisticAsset;
  };

  const updateAsset = (id: string, patch: Partial<VaultAsset>) => {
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
    setAssets((prev) => prev.filter((a) => a.id !== id));

    const eventInput: CreateActivityEventInput | null = target
      ? {
          title: 'Asset removed',
          detail: target.title,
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
  }) => {
    const now = new Date();
    const todayLabel = formatShortDate(now);
    const isNew = !beneficiary;
    const optimisticBeneficiary: Beneficiary = {
      id: beneficiary?.id ?? `temp-ben-${Date.now()}`,
      initials: getInitials(data.name),
      name: data.name.trim(),
      relationship: data.relationship,
      email: data.email.trim(),
      personalNote: data.personalNote?.trim() || undefined,
      invitedDate: beneficiary ? beneficiary.invitedDate : todayLabel,
      status: beneficiary?.status ?? 'Invitation sent',
    };

    const eventInput: CreateActivityEventInput = {
      title: isNew
        ? `Invitation sent to ${optimisticBeneficiary.name.split(' ')[0]}`
        : 'Beneficiary updated',
      detail: `Email sent to ${optimisticBeneficiary.email}`,
      category: 'Vault changes',
      iconName: 'mail',
      tileTone: 'amber',
      pill: isNew ? { tone: 'amber', label: 'Invitation sent', iconName: 'clock' } : undefined,
    };

    setHasVault(true);
    setBeneficiary(optimisticBeneficiary);
    setInvitationResent(false);
    const tempEventId = appendOptimisticEvent(eventInput);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured) {
      void (async () => {
        try {
          const activeVaultId = await resolveOrCreateVaultId(ownerId);
          const savedBeneficiary = await upsertBeneficiary(activeVaultId, ownerId, data);
          if (userIdRef.current === ownerId) {
            setBeneficiary(savedBeneficiary);
            setError(null);
          }
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to save beneficiary to database.'));
          }
        }
      })();
    }
  };

  const removeBeneficiary = () => {
    if (!beneficiary) return;
    const removedName = beneficiary.name;
    setBeneficiary(null);
    setInvitationResent(false);

    const eventInput: CreateActivityEventInput = {
      title: 'Beneficiary removed',
      detail: removedName,
      category: 'Vault changes',
      iconName: 'users',
      tileTone: 'sunken',
    };
    const tempEventId = appendOptimisticEvent(eventInput);

    const ownerId = userIdRef.current;
    if (ownerId && isSupabaseConfigured && vaultIdRef.current) {
      const activeVaultId = vaultIdRef.current;
      void (async () => {
        try {
          await deleteBeneficiary(activeVaultId, ownerId);
          await persistEvent(activeVaultId, ownerId, tempEventId, eventInput);
          if (userIdRef.current === ownerId) {
            setError(null);
          }
        } catch (err) {
          if (userIdRef.current === ownerId) {
            setError(getErrorMessage(err, 'Unable to remove beneficiary from database.'));
          }
        }
      })();
    }
  };

  const resendInvitation = () => {
    setInvitationResent(true);
    if (!beneficiary) return;

    const eventInput: CreateActivityEventInput = {
      title: `Invitation resent to ${beneficiary.name.split(' ')[0]}`,
      detail: `Email sent to ${beneficiary.email}`,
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

  const recordCheckIn = () => {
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

    const ownerId = userIdRef.current;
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

  const updateSchedule = (nextInterval: CheckInIntervalDays, nextGrace: GracePeriodDays) => {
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

    const ownerId = userIdRef.current;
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

  return (
    <VaultContext.Provider
      value={{
        vaultId,
        hasVault,
        loading,
        error,
        assets,
        beneficiary,
        events,
        checkInHistory,
        checkedIn,
        lastCheckInAt,
        intervalDays,
        graceDays,
        checklistDismissed,
        invitationResent,
        addAsset,
        updateAsset,
        deleteAsset,
        saveBeneficiary,
        removeBeneficiary,
        resendInvitation,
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
