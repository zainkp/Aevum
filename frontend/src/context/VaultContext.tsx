import { createContext, useContext, useEffect, useState, type ReactNode } from 'react';
import {
  DEFAULT_CHECK_IN_INTERVAL_DAYS,
  DEFAULT_GRACE_PERIOD_DAYS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import type { ActivityEvent, Beneficiary, CheckInRecord, VaultAsset } from '../types/aevum';
import {
  diffCalendarDays,
  formatShortDate,
  formatShortTime,
  parseValidDate,
} from '../utils/dateUtils';
import { useAuth } from './AuthContext';

interface VaultContextValue {
  hasVault: boolean;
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

export function VaultProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const userId = user?.id ?? null;

  const [hasVault, setHasVault] = useState(false);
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
  const [checklistDismissed, setChecklistDismissed] = useState(false);
  const [invitationResent, setInvitationResent] = useState(false);

  // Reset in-memory vault draft state whenever the authenticated user changes
  // so no user's session ever displays another user's information.
  useEffect(() => {
    setHasVault(false);
    setAssets([]);
    setBeneficiary(null);
    setEvents([]);
    setCheckInHistory([]);
    setCheckedIn(false);
    setLastCheckInAt(null);
    setIntervalDays(DEFAULT_CHECK_IN_INTERVAL_DAYS);
    setGraceDays(DEFAULT_GRACE_PERIOD_DAYS);
    setChecklistDismissed(false);
    setInvitationResent(false);
  }, [userId]);

  const addAsset = (assetInput: Omit<VaultAsset, 'id' | 'updated'>): VaultAsset => {
    const now = new Date();
    const todayLabel = formatShortDate(now);
    const newAsset: VaultAsset = {
      ...assetInput,
      id: `asset-${Date.now()}`,
      updated: todayLabel,
    };
    setHasVault(true);
    setAssets((prev) => [newAsset, ...prev]);
    setEvents((prev) => [
      {
        id: `ev-${Date.now()}`,
        date: todayLabel,
        title: assetInput.isDraft ? 'Asset draft saved' : 'Asset added',
        detail: newAsset.title,
        time: formatShortTime(now),
        category: 'Vault changes',
        daysAgo: 0,
        iconName: 'plus',
        tileTone: 'sunken',
      },
      ...prev,
    ]);
    return newAsset;
  };

  const updateAsset = (id: string, patch: Partial<VaultAsset>) => {
    const todayLabel = formatShortDate(new Date());
    setAssets((prev) =>
      prev.map((a) => (a.id === id ? { ...a, ...patch, updated: todayLabel } : a))
    );
  };

  const deleteAsset = (id: string) => {
    const target = assets.find((a) => a.id === id);
    const now = new Date();
    setAssets((prev) => prev.filter((a) => a.id !== id));
    if (target) {
      setEvents((prev) => [
        {
          id: `ev-${Date.now()}`,
          date: formatShortDate(now),
          title: 'Asset removed',
          detail: target.title,
          time: formatShortTime(now),
          category: 'Vault changes',
          daysAgo: 0,
          iconName: 'pencil',
          tileTone: 'sunken',
        },
        ...prev,
      ]);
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
    const next: Beneficiary = {
      id: beneficiary?.id ?? `ben-${Date.now()}`,
      initials: getInitials(data.name),
      name: data.name.trim(),
      relationship: data.relationship,
      email: data.email.trim(),
      personalNote: data.personalNote?.trim() || undefined,
      invitedDate: beneficiary ? beneficiary.invitedDate : todayLabel,
      status: beneficiary?.status ?? 'Invitation sent',
    };
    const isNew = !beneficiary;
    setHasVault(true);
    setBeneficiary(next);
    setInvitationResent(false);
    setEvents((prev) => [
      {
        id: `ev-${Date.now()}`,
        date: todayLabel,
        title: isNew ? `Invitation sent to ${next.name.split(' ')[0]}` : 'Beneficiary updated',
        detail: `Email sent to ${next.email}`,
        time: formatShortTime(now),
        category: 'Vault changes',
        daysAgo: 0,
        iconName: 'mail',
        tileTone: 'amber',
        pill: isNew ? { tone: 'amber', label: 'Invitation sent', iconName: 'clock' } : undefined,
      },
      ...prev,
    ]);
  };

  const removeBeneficiary = () => {
    if (!beneficiary) return;
    const now = new Date();
    const removedName = beneficiary.name;
    setBeneficiary(null);
    setEvents((prev) => [
      {
        id: `ev-${Date.now()}`,
        date: formatShortDate(now),
        title: 'Beneficiary removed',
        detail: removedName,
        time: formatShortTime(now),
        category: 'Vault changes',
        daysAgo: 0,
        iconName: 'users',
        tileTone: 'sunken',
      },
      ...prev,
    ]);
  };

  const resendInvitation = () => {
    setInvitationResent(true);
    if (beneficiary) {
      const now = new Date();
      setEvents((prev) => [
        {
          id: `ev-${Date.now()}`,
          date: formatShortDate(now),
          title: `Invitation resent to ${beneficiary.name.split(' ')[0]}`,
          detail: `Email sent to ${beneficiary.email}`,
          time: formatShortTime(now),
          category: 'Vault changes',
          daysAgo: 0,
          iconName: 'mail',
          tileTone: 'amber',
          pill: { tone: 'amber', label: 'Invitation sent', iconName: 'clock' },
        },
        ...prev,
      ]);
    }
  };

  const recordCheckIn = () => {
    if (checkedIn) return;
    const now = new Date();
    const prevDate = parseValidDate(lastCheckInAt);
    const gapDays = prevDate ? Math.max(0, diffCalendarDays(prevDate, now)) : null;

    setHasVault(true);
    setCheckedIn(true);
    setLastCheckInAt(now.toISOString());

    setCheckInHistory((prev) => [
      { date: formatShortDate(now), time: formatShortTime(now) },
      ...prev.map((item, idx) =>
        idx === 0 && gapDays !== null ? { ...item, gap: `${gapDays} days` } : item
      ),
    ]);
    setEvents((prev) => [
      {
        id: `ev-${Date.now()}`,
        date: formatShortDate(now),
        title: 'Check-in recorded',
        detail: `Confirmed ${intervalDays}-day continuity schedule`,
        time: formatShortTime(now),
        category: 'Check-ins',
        daysAgo: 0,
        iconName: 'check',
        tileTone: 'sage',
        pill: { tone: 'sage', label: 'Check-in recorded', iconName: 'check' },
      },
      ...prev,
    ]);
  };

  const updateSchedule = (nextInterval: CheckInIntervalDays, nextGrace: GracePeriodDays) => {
    const now = new Date();
    setHasVault(true);
    setIntervalDays(nextInterval);
    setGraceDays(nextGrace);
    setEvents((prev) => [
      {
        id: `ev-${Date.now()}`,
        date: formatShortDate(now),
        title: 'Recovery schedule updated',
        detail: `${nextInterval}-day check-in · ${nextGrace}-day grace period`,
        time: formatShortTime(now),
        category: 'Vault changes',
        daysAgo: 0,
        iconName: 'pencil',
        tileTone: 'sunken',
      },
      ...prev,
    ]);
  };

  return (
    <VaultContext.Provider
      value={{
        hasVault,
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
