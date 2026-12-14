import { ethers } from 'ethers';
import {
  CHECK_IN_INTERVAL_OPTIONS,
  DEFAULT_CHECK_IN_INTERVAL_DAYS,
  DEFAULT_GRACE_PERIOD_DAYS,
  GRACE_PERIOD_OPTIONS,
  type CheckInIntervalDays,
  type GracePeriodDays,
} from '../config/recoveryConfig';
import { supabase, SUPABASE_CONFIG_ERROR_MESSAGE } from '../lib/supabase';
import type {
  ActivityCategory,
  ActivityEvent,
  AssetCategory,
  Beneficiary,
  CheckInRecord,
  VaultAsset,
} from '../types/aevum';
import {
  diffCalendarDays,
  formatShortDate,
  formatShortTime,
  parseValidDate,
} from '../utils/dateUtils';

const VALID_ASSET_CATEGORIES: readonly AssetCategory[] = [
  'Financial & Investment Records',
  'Digital Accounts & Services',
  'Cryptocurrency & Web3',
  'Personal Memories & Messages',
  'Private Files & Instructions',
];

const VALID_ACTIVITY_CATEGORIES: readonly ActivityCategory[] = [
  'Check-ins',
  'Vault changes',
  'Recovery',
];

const VALID_ICON_NAMES: readonly ActivityEvent['iconName'][] = [
  'pencil',
  'plus',
  'mail',
  'check',
  'users',
  'archive',
];

const VALID_TILE_TONES: readonly ActivityEvent['tileTone'][] = ['sunken', 'amber', 'sage'];

interface VaultRow {
  id: string;
  owner_id: string;
  name: string | null;
  description: string | null;
  status: string | null;
  checkin_interval_days: number | null;
  grace_period_days: number | null;
  last_checkin_at: string | null;
  checklist_dismissed: boolean | null;
  on_chain_vault_id: string | null;
  chain_id: number | null;
  contract_address: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface AssetRow {
  id: string;
  vault_id: string;
  owner_id: string;
  title: string;
  category: string;
  description: string | null;
  note: string | null;
  share_with_beneficiary: boolean | null;
  is_draft: boolean | null;
  file_name: string | null;
  file_size_label: string | null;
  created_at: string | null;
  updated_at: string | null;
}

interface BeneficiaryRow {
  id: string;
  vault_id: string;
  owner_id: string;
  name: string;
  relationship: string;
  email: string;
  personal_note: string | null;
  status: string | null;
  invited_at: string | null;
  wallet_address: string | null;
  is_synced_on_chain: boolean | null;
  created_at: string | null;
  updated_at: string | null;
}

interface CheckInRow {
  id: string;
  vault_id: string;
  owner_id: string;
  checked_in_at: string | null;
  tx_hash: string | null;
  created_at: string | null;
}

interface ActivityEventRow {
  id: string;
  vault_id: string;
  owner_id: string;
  title: string;
  detail: string | null;
  category: string | null;
  icon_name: string | null;
  tile_tone: string | null;
  pill_label: string | null;
  pill_tone: string | null;
  pill_icon_name: string | null;
  created_at: string | null;
}

export interface UserVaultBundle {
  vaultId: string | null;
  hasVault: boolean;
  vaultStatus: string;
  onChainVaultId: string | null;
  onChainChainId: number | null;
  contractAddress: string | null;
  intervalDays: CheckInIntervalDays;
  graceDays: GracePeriodDays;
  lastCheckInAt: string | null;
  checklistDismissed: boolean;
  assets: VaultAsset[];
  beneficiary: Beneficiary | null;
  checkInHistory: CheckInRecord[];
  events: ActivityEvent[];
}

export interface EnsureVaultDefaults {
  name?: string;
  description?: string;
  checkinIntervalDays?: CheckInIntervalDays;
  gracePeriodDays?: GracePeriodDays;
  checklistDismissed?: boolean;
}

export interface CreateActivityEventInput {
  title: string;
  detail: string;
  category: ActivityCategory;
  iconName: ActivityEvent['iconName'];
  tileTone: ActivityEvent['tileTone'];
  pill?: ActivityEvent['pill'];
}

function getClient() {
  if (!supabase) {
    throw new Error(SUPABASE_CONFIG_ERROR_MESSAGE);
  }
  return supabase;
}

function deriveInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return 'BN';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}

function toCheckInInterval(value: number | null | undefined): CheckInIntervalDays {
  if (
    typeof value === 'number' &&
    (CHECK_IN_INTERVAL_OPTIONS as readonly number[]).includes(value)
  ) {
    return value as CheckInIntervalDays;
  }
  return DEFAULT_CHECK_IN_INTERVAL_DAYS;
}

function toGracePeriod(value: number | null | undefined): GracePeriodDays {
  if (
    typeof value === 'number' &&
    (GRACE_PERIOD_OPTIONS as readonly number[]).includes(value)
  ) {
    return value as GracePeriodDays;
  }
  return DEFAULT_GRACE_PERIOD_DAYS;
}

function toAssetCategory(value: string): AssetCategory {
  if ((VALID_ASSET_CATEGORIES as readonly string[]).includes(value)) {
    return value as AssetCategory;
  }
  return 'Private Files & Instructions';
}

function toActivityCategory(value: string | null): ActivityCategory {
  if (value && (VALID_ACTIVITY_CATEGORIES as readonly string[]).includes(value)) {
    return value as ActivityCategory;
  }
  return 'Vault changes';
}

function toIconName(value: string | null): ActivityEvent['iconName'] {
  if (value && (VALID_ICON_NAMES as readonly string[]).includes(value)) {
    return value as ActivityEvent['iconName'];
  }
  return 'archive';
}

function toTileTone(value: string | null): ActivityEvent['tileTone'] {
  if (value && (VALID_TILE_TONES as readonly string[]).includes(value)) {
    return value as ActivityEvent['tileTone'];
  }
  return 'sunken';
}

function mapAssetRow(row: AssetRow): VaultAsset {
  return {
    id: row.id,
    title: row.title,
    category: toAssetCategory(row.category),
    sharedWithMeera: Boolean(row.share_with_beneficiary),
    updated: formatShortDate(row.updated_at || row.created_at),
    description: row.description ?? '',
    file: row.file_name
      ? {
          name: row.file_name,
          size: row.file_size_label || '—',
        }
      : undefined,
    note: row.note ?? '',
    isDraft: Boolean(row.is_draft),
  };
}

function safeChecksumAddress(address: string | null | undefined): string | null {
  const trimmed = address?.trim();
  if (!trimmed) return null;
  try {
    return ethers.getAddress(trimmed);
  } catch {
    return trimmed;
  }
}

function mapBeneficiaryRow(row: BeneficiaryRow): Beneficiary {
  const normalizedStatus = row.status?.trim().toLowerCase();
  return {
    id: row.id,
    initials: deriveInitials(row.name),
    name: row.name,
    relationship: row.relationship,
    email: row.email,
    personalNote: row.personal_note ?? undefined,
    invitedDate: formatShortDate(row.invited_at || row.created_at),
    status: normalizedStatus === 'verified' ? 'Verified' : 'Invitation sent',
    walletAddress: safeChecksumAddress(row.wallet_address),
    isSyncedOnChain: Boolean(row.is_synced_on_chain),
  };
}

function mapCheckInRows(rows: CheckInRow[]): CheckInRecord[] {
  return rows.map((row, index) => {
    const currentTimestamp = row.checked_in_at || row.created_at;
    const currentDate = parseValidDate(currentTimestamp);
    let gap: string | undefined;

    if (index > 0) {
      const newerRow = rows[index - 1];
      const newerDate = parseValidDate(newerRow.checked_in_at || newerRow.created_at);
      if (currentDate && newerDate) {
        const days = Math.max(0, diffCalendarDays(currentDate, newerDate));
        gap = `${days} ${days === 1 ? 'day' : 'days'}`;
      }
    }

    return {
      date: formatShortDate(currentTimestamp),
      time: formatShortTime(currentTimestamp),
      gap,
    };
  });
}

function mapActivityEventRow(row: ActivityEventRow): ActivityEvent {
  const createdDate = parseValidDate(row.created_at);
  const daysAgo = createdDate ? Math.max(0, diffCalendarDays(createdDate, new Date())) : 0;

  let pill: ActivityEvent['pill'];
  if (row.pill_label) {
    const tone: NonNullable<ActivityEvent['pill']>['tone'] =
      row.pill_tone === 'sage' || row.pill_tone === 'amber' || row.pill_tone === 'sunken'
        ? row.pill_tone
        : 'sunken';
    const iconName: NonNullable<ActivityEvent['pill']>['iconName'] =
      row.pill_icon_name === 'check' ? 'check' : 'clock';
    pill = {
      label: row.pill_label,
      tone,
      iconName,
    };
  }

  return {
    id: row.id,
    date: formatShortDate(row.created_at),
    title: row.title,
    detail: row.detail ?? '',
    time: formatShortTime(row.created_at),
    category: toActivityCategory(row.category),
    daysAgo,
    iconName: toIconName(row.icon_name),
    tileTone: toTileTone(row.tile_tone),
    pill,
  };
}

export async function fetchUserVaultBundle(userId: string): Promise<UserVaultBundle> {
  const client = getClient();

  const { data: vaultData, error: vaultError } = await client
    .from('vaults')
    .select(
      'id, owner_id, name, description, status, checkin_interval_days, grace_period_days, last_checkin_at, checklist_dismissed, on_chain_vault_id, chain_id, contract_address, created_at, updated_at'
    )
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<VaultRow>();

  if (vaultError) {
    throw new Error(vaultError.message);
  }

  if (!vaultData) {
    return {
      vaultId: null,
      hasVault: false,
      vaultStatus: 'draft',
      onChainVaultId: null,
      onChainChainId: null,
      contractAddress: null,
      intervalDays: DEFAULT_CHECK_IN_INTERVAL_DAYS,
      graceDays: DEFAULT_GRACE_PERIOD_DAYS,
      lastCheckInAt: null,
      checklistDismissed: false,
      assets: [],
      beneficiary: null,
      checkInHistory: [],
      events: [],
    };
  }

  const [assetsRes, beneficiaryRes, checkInsRes, eventsRes] = await Promise.all([
    client
      .from('assets')
      .select(
        'id, vault_id, owner_id, title, category, description, note, share_with_beneficiary, is_draft, file_name, file_size_label, created_at, updated_at'
      )
      .eq('vault_id', vaultData.id)
      .eq('owner_id', userId)
      .order('updated_at', { ascending: false }),
    client
      .from('vault_beneficiaries')
      .select(
        'id, vault_id, owner_id, name, relationship, email, personal_note, status, invited_at, wallet_address, is_synced_on_chain, created_at, updated_at'
      )
      .eq('vault_id', vaultData.id)
      .eq('owner_id', userId)
      .order('created_at', { ascending: true })
      .limit(1)
      .maybeSingle<BeneficiaryRow>(),
    client
      .from('vault_check_ins')
      .select('id, vault_id, owner_id, checked_in_at, tx_hash, created_at')
      .eq('vault_id', vaultData.id)
      .eq('owner_id', userId)
      .order('checked_in_at', { ascending: false }),
    client
      .from('activity_events')
      .select(
        'id, vault_id, owner_id, title, detail, category, icon_name, tile_tone, pill_label, pill_tone, pill_icon_name, created_at'
      )
      .eq('vault_id', vaultData.id)
      .eq('owner_id', userId)
      .order('created_at', { ascending: false }),
  ]);

  if (assetsRes.error) throw new Error(assetsRes.error.message);
  if (beneficiaryRes.error) throw new Error(beneficiaryRes.error.message);
  if (checkInsRes.error) throw new Error(checkInsRes.error.message);
  if (eventsRes.error) throw new Error(eventsRes.error.message);

  const checkInRows = (checkInsRes.data ?? []) as CheckInRow[];
  const resolvedLastCheckIn =
    vaultData.last_checkin_at || checkInRows[0]?.checked_in_at || checkInRows[0]?.created_at || null;

  return {
    vaultId: vaultData.id,
    hasVault: true,
    vaultStatus: vaultData.status ?? 'draft',
    onChainVaultId: vaultData.on_chain_vault_id ?? null,
    onChainChainId: typeof vaultData.chain_id === 'number' ? vaultData.chain_id : null,
    contractAddress: safeChecksumAddress(vaultData.contract_address),
    intervalDays: toCheckInInterval(vaultData.checkin_interval_days),
    graceDays: toGracePeriod(vaultData.grace_period_days),
    lastCheckInAt: resolvedLastCheckIn,
    checklistDismissed: Boolean(vaultData.checklist_dismissed),
    assets: ((assetsRes.data ?? []) as AssetRow[]).map(mapAssetRow),
    beneficiary: beneficiaryRes.data ? mapBeneficiaryRow(beneficiaryRes.data) : null,
    checkInHistory: mapCheckInRows(checkInRows),
    events: ((eventsRes.data ?? []) as ActivityEventRow[]).map(mapActivityEventRow),
  };
}

export async function ensureVault(
  userId: string,
  defaults?: EnsureVaultDefaults
): Promise<string> {
  const client = getClient();

  const { data: existing, error: fetchError } = await client
    .from('vaults')
    .select('id')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle<{ id: string }>();

  if (fetchError) {
    throw new Error(fetchError.message);
  }

  if (existing?.id) {
    return existing.id;
  }

  const { data: inserted, error: insertError } = await client
    .from('vaults')
    .insert({
      owner_id: userId,
      name: defaults?.name ?? 'My Continuity Vault',
      description: defaults?.description ?? '',
      status: 'draft',
      checkin_interval_days: defaults?.checkinIntervalDays ?? DEFAULT_CHECK_IN_INTERVAL_DAYS,
      grace_period_days: defaults?.gracePeriodDays ?? DEFAULT_GRACE_PERIOD_DAYS,
      checklist_dismissed: defaults?.checklistDismissed ?? false,
    })
    .select('id')
    .single<{ id: string }>();

  if (insertError || !inserted) {
    throw new Error(insertError?.message ?? 'Failed to initialize vault.');
  }

  return inserted.id;
}

export async function createAsset(
  vaultId: string,
  ownerId: string,
  asset: Omit<VaultAsset, 'id' | 'updated'>
): Promise<VaultAsset> {
  const client = getClient();
  const { data, error } = await client
    .from('assets')
    .insert({
      vault_id: vaultId,
      owner_id: ownerId,
      title: asset.title,
      category: asset.category,
      description: asset.description,
      note: asset.note,
      share_with_beneficiary: asset.sharedWithMeera,
      is_draft: Boolean(asset.isDraft),
      file_name: asset.file?.name ?? null,
      file_size_label: asset.file?.size ?? null,
    })
    .select(
      'id, vault_id, owner_id, title, category, description, note, share_with_beneficiary, is_draft, file_name, file_size_label, created_at, updated_at'
    )
    .single<AssetRow>();

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to save asset.');
  }

  return mapAssetRow(data);
}

export async function updateAssetRecord(
  assetId: string,
  ownerId: string,
  patch: Partial<VaultAsset>
): Promise<VaultAsset> {
  const client = getClient();
  const payload: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };

  if (patch.title !== undefined) payload.title = patch.title;
  if (patch.category !== undefined) payload.category = patch.category;
  if (patch.description !== undefined) payload.description = patch.description;
  if (patch.note !== undefined) payload.note = patch.note;
  if (patch.sharedWithMeera !== undefined) payload.share_with_beneficiary = patch.sharedWithMeera;
  if (patch.isDraft !== undefined) payload.is_draft = patch.isDraft;
  if ('file' in patch) {
    payload.file_name = patch.file?.name ?? null;
    payload.file_size_label = patch.file?.size ?? null;
  }

  const { data, error } = await client
    .from('assets')
    .update(payload)
    .eq('id', assetId)
    .eq('owner_id', ownerId)
    .select(
      'id, vault_id, owner_id, title, category, description, note, share_with_beneficiary, is_draft, file_name, file_size_label, created_at, updated_at'
    )
    .single<AssetRow>();

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to update asset.');
  }

  return mapAssetRow(data);
}

export async function deleteAssetRecord(assetId: string, ownerId: string): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('assets')
    .delete()
    .eq('id', assetId)
    .eq('owner_id', ownerId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function upsertBeneficiary(
  vaultId: string,
  ownerId: string,
  data: {
    name: string;
    relationship: string;
    email: string;
    personalNote?: string;
    walletAddress?: string | null;
  }
): Promise<Beneficiary> {
  const client = getClient();

  const { data: existing, error: fetchError } = await client
    .from('vault_beneficiaries')
    .select('id, wallet_address, is_synced_on_chain')
    .eq('vault_id', vaultId)
    .eq('owner_id', ownerId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle<{ id: string; wallet_address: string | null; is_synced_on_chain: boolean | null }>();

  if (fetchError) {
    throw new Error(fetchError.message);
  }

  const nowIso = new Date().toISOString();
  const normalizedWalletDb =
    data.walletAddress && data.walletAddress.trim()
      ? ethers.getAddress(data.walletAddress.trim()).toLowerCase()
      : null;

  if (existing?.id) {
    const existingWalletDb = existing.wallet_address?.trim().toLowerCase() || null;
    const walletChanged =
      data.walletAddress !== undefined && normalizedWalletDb !== existingWalletDb;

    const updatePayload: Record<string, unknown> = {
      name: data.name.trim(),
      relationship: data.relationship,
      email: data.email.trim(),
      personal_note: data.personalNote?.trim() || null,
      updated_at: nowIso,
    };

    if (data.walletAddress !== undefined) {
      updatePayload.wallet_address = normalizedWalletDb;
      if (walletChanged) {
        updatePayload.is_synced_on_chain = false;
      }
    }

    const { data: updated, error: updateError } = await client
      .from('vault_beneficiaries')
      .update(updatePayload)
      .eq('id', existing.id)
      .eq('owner_id', ownerId)
      .select(
        'id, vault_id, owner_id, name, relationship, email, personal_note, status, invited_at, wallet_address, is_synced_on_chain, created_at, updated_at'
      )
      .single<BeneficiaryRow>();

    if (updateError || !updated) {
      throw new Error(updateError?.message ?? 'Failed to update beneficiary.');
    }

    return mapBeneficiaryRow(updated);
  }

  const { data: inserted, error: insertError } = await client
    .from('vault_beneficiaries')
    .insert({
      vault_id: vaultId,
      owner_id: ownerId,
      name: data.name.trim(),
      relationship: data.relationship,
      email: data.email.trim(),
      personal_note: data.personalNote?.trim() || null,
      wallet_address: normalizedWalletDb,
      is_synced_on_chain: false,
      status: 'Invitation sent',
      invited_at: nowIso,
    })
    .select(
      'id, vault_id, owner_id, name, relationship, email, personal_note, status, invited_at, wallet_address, is_synced_on_chain, created_at, updated_at'
    )
    .single<BeneficiaryRow>();

  if (insertError || !inserted) {
    throw new Error(insertError?.message ?? 'Failed to invite beneficiary.');
  }

  return mapBeneficiaryRow(inserted);
}

export async function markBeneficiaryOnChainSync(
  beneficiaryId: string,
  isSynced: boolean
): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('vault_beneficiaries')
    .update({
      is_synced_on_chain: isSynced,
      updated_at: new Date().toISOString(),
    })
    .eq('id', beneficiaryId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function saveVaultOnChainMetadata(
  vaultId: string,
  meta: {
    onChainVaultId: string;
    chainId: number;
    contractAddress: string;
    status: string;
  }
): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('vaults')
    .update({
      on_chain_vault_id: meta.onChainVaultId,
      chain_id: meta.chainId,
      contract_address: meta.contractAddress.toLowerCase(),
      status: meta.status,
      updated_at: new Date().toISOString(),
    })
    .eq('id', vaultId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function deleteBeneficiary(vaultId: string, ownerId: string): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('vault_beneficiaries')
    .delete()
    .eq('vault_id', vaultId)
    .eq('owner_id', ownerId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function createCheckIn(
  vaultId: string,
  ownerId: string,
  checkedInAt?: string,
  txHash?: string | null
): Promise<{ id: string; checkedInAt: string }> {
  const client = getClient();
  const timestamp = checkedInAt ?? new Date().toISOString();

  const { data: checkInData, error: insertError } = await client
    .from('vault_check_ins')
    .insert({
      vault_id: vaultId,
      owner_id: ownerId,
      checked_in_at: timestamp,
      tx_hash: txHash ?? null,
    })
    .select('id, checked_in_at')
    .single<{ id: string; checked_in_at: string }>();

  if (insertError || !checkInData) {
    throw new Error(insertError?.message ?? 'Failed to record check-in.');
  }

  const { error: updateError } = await client
    .from('vaults')
    .update({
      last_checkin_at: timestamp,
      updated_at: timestamp,
    })
    .eq('id', vaultId)
    .eq('owner_id', ownerId);

  if (updateError) {
    throw new Error(updateError.message);
  }

  return {
    id: checkInData.id,
    checkedInAt: checkInData.checked_in_at || timestamp,
  };
}

export async function updateVaultSchedule(
  vaultId: string,
  ownerId: string,
  checkinIntervalDays: CheckInIntervalDays,
  gracePeriodDays: GracePeriodDays
): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('vaults')
    .update({
      checkin_interval_days: checkinIntervalDays,
      grace_period_days: gracePeriodDays,
      updated_at: new Date().toISOString(),
    })
    .eq('id', vaultId)
    .eq('owner_id', ownerId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function updateChecklistDismissed(
  vaultId: string,
  ownerId: string,
  dismissed: boolean
): Promise<void> {
  const client = getClient();
  const { error } = await client
    .from('vaults')
    .update({
      checklist_dismissed: dismissed,
      updated_at: new Date().toISOString(),
    })
    .eq('id', vaultId)
    .eq('owner_id', ownerId);

  if (error) {
    throw new Error(error.message);
  }
}

export async function createActivityEvent(
  vaultId: string,
  ownerId: string,
  event: CreateActivityEventInput
): Promise<ActivityEvent> {
  const client = getClient();
  const { data, error } = await client
    .from('activity_events')
    .insert({
      vault_id: vaultId,
      owner_id: ownerId,
      title: event.title,
      detail: event.detail,
      category: event.category,
      icon_name: event.iconName,
      tile_tone: event.tileTone,
      pill_label: event.pill?.label ?? null,
      pill_tone: event.pill?.tone ?? null,
      pill_icon_name: event.pill?.iconName ?? null,
    })
    .select(
      'id, vault_id, owner_id, title, detail, category, icon_name, tile_tone, pill_label, pill_tone, pill_icon_name, created_at'
    )
    .single<ActivityEventRow>();

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to record activity event.');
  }

  return mapActivityEventRow(data);
}
