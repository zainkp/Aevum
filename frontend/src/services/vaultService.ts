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
import {
  deserializeAssetEncryption, type AssetEncryptionColumns, type serializeOwnerKeyRecord, type VaultEncryptionColumns,
} from '../persistence/cryptoPersistence';
import { isFileCid } from './ipfsCid.ts';
import { readRegistrationState } from './registrationPersistence.ts';
import { fetchActiveReleaseAssetHashes } from './releaseService.ts';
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

interface AssetRow extends Omit<AssetEncryptionColumns, 'encryption_version' | 'description' | 'note'> {
  id: string;
  vault_id: string;
  owner_id: string;
  title: string;
  category: string;
  description: string | null;
  note: string | null;
  share_with_beneficiary: boolean | null;
  beneficiary_label?: string | null;
  is_draft: boolean | null;
  recovery_status: string;
  encryption_version: number | null;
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
  // Match the two null checks used by the v1 adapter and the legacy update/delete filters.
  const legacy = row.encryption_version === null && row.encrypted_metadata == null;
  let encrypted: VaultAsset['encrypted'];
  if (!legacy) {
    try {
      encrypted = deserializeAssetEncryption(row as AssetEncryptionColumns) ?? undefined;
      if (row.storage_status === 'encrypted_ipfs' && !isFileCid(row.ipfs_cid)) encrypted = undefined;
    } catch {
      // Fail closed per asset so a malformed row cannot reveal text or hide the rest of the vault.
      encrypted = undefined;
    }
  }
  return {
    id: row.id,
    encryptionVersion: legacy ? null : row.encryption_version ?? undefined,
    encrypted,
    storage: encrypted && row.storage_status === 'encrypted_ipfs' ? 'encrypted_ipfs' :
      encrypted ? 'metadata_only' : undefined,
    metadataState: !legacy && !encrypted ? 'invalid' : undefined,
    title: legacy ? row.title : 'Encrypted asset',
    category: toAssetCategory(row.category),
    sharedWithMeera: Boolean(row.share_with_beneficiary),
    ...(row.beneficiary_label ? { beneficiaryLabel: row.beneficiary_label } : {}),
    updated: formatShortDate(row.updated_at || row.created_at),
    description: legacy ? row.description ?? '' : '',
    file: legacy && row.file_name
      ? {
          name: row.file_name,
          size: row.file_size_label || '—',
        }
      : undefined,
    note: legacy ? row.note ?? '' : '',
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

const ASSET_COLUMNS_BASE =
  'id, vault_id, owner_id, title, category, description, note, share_with_beneficiary, is_draft, recovery_status, file_name, file_size_label, created_at, updated_at, encryption_version, encrypted_metadata, encrypted_dek_envelope, encryption_algorithm, encryption_iv, storage_status, ipfs_cid, file_size_bytes, file_mime_type';
const ASSET_COLUMNS = `${ASSET_COLUMNS_BASE}, beneficiary_label`;

function isMissingBeneficiaryLabelError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    ['42703', 'PGRST204'].includes(error.code ?? '') &&
    /beneficiary_label/i.test(error.message ?? '')
  );
}

export async function readOwnerFileAsset(ownerId: string, vaultId: string, assetId: string, signal: AbortSignal) {
  const { data, error } = await getClient()
    .from('assets')
    .select(ASSET_COLUMNS_BASE)
    .eq('id', assetId)
    .eq('vault_id', vaultId)
    .eq('owner_id', ownerId)
    .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(20_000)]))
    .single<AssetRow>();
  signal.throwIfAborted();
  if (error || !data || data.owner_id !== ownerId || data.vault_id !== vaultId || data.id !== assetId ||
      data.encryption_version !== 1 || data.storage_status !== 'encrypted_ipfs') {
    throw new Error('Could not verify this file in your vault. Try again.');
  }
  return { ...data, encryption_version: 1 as const };
}

export async function fetchEnrollmentBeneficiaryWallet(ownerId: string, vaultId: string, beneficiaryId: string) {
  const { data, error } = await getClient()
    .from('vault_beneficiaries')
    .select('wallet_address')
    .eq('owner_id', ownerId)
    .eq('vault_id', vaultId)
    .eq('id', beneficiaryId)
    .maybeSingle<{ wallet_address: string | null }>();
  if (error || !data?.wallet_address) throw new Error('Could not confirm the saved beneficiary wallet.');
  return data.wallet_address;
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
      .select(ASSET_COLUMNS)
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

  let assetRows: AssetRow[];
  if (assetsRes.error && isMissingBeneficiaryLabelError(assetsRes.error)) {
    const fallbackAssets = await client
      .from('assets')
      .select(ASSET_COLUMNS_BASE)
      .eq('vault_id', vaultData.id)
      .eq('owner_id', userId)
      .order('updated_at', { ascending: false });
    if (fallbackAssets.error) throw new Error(fallbackAssets.error.message);
    assetRows = (fallbackAssets.data ?? []) as AssetRow[];
  } else {
    if (assetsRes.error) throw new Error(assetsRes.error.message);
    assetRows = (assetsRes.data ?? []) as AssetRow[];
  }
  if (beneficiaryRes.error) throw new Error(beneficiaryRes.error.message);
  if (checkInsRes.error) throw new Error(checkInsRes.error.message);
  if (eventsRes.error) throw new Error(eventsRes.error.message);

  const checkInRows = (checkInsRes.data ?? []) as CheckInRow[];
  const resolvedLastCheckIn =
    vaultData.last_checkin_at || checkInRows[0]?.checked_in_at || checkInRows[0]?.created_at || null;

  let releaseHashes = new Map<string, string>();
  let hasRegisteredEncryptionKey = false;
  if (beneficiaryRes.data?.wallet_address) {
    try {
      const reg = await readRegistrationState(
        client,
        {
          ownerId: userId,
          vaultId: vaultData.id,
          beneficiaryId: beneficiaryRes.data.id,
          beneficiaryWallet: beneficiaryRes.data.wallet_address,
        },
        AbortSignal.timeout(10_000)
      );
      hasRegisteredEncryptionKey = Boolean(
        reg?.registration_proof &&
        reg.public_encryption_key &&
        reg.public_key_fingerprint &&
        reg.encryption_key_version === 1
      );
      if (reg?.enrollment_generation) {
        releaseHashes = await fetchActiveReleaseAssetHashes(
          client,
          { ownerId: userId, vaultId: vaultData.id, enrollmentGeneration: reg.enrollment_generation },
          AbortSignal.timeout(10_000)
        );
      }
    } catch {
      // Older schemas or transient release-table lookup errors leave assets safely in Key pending.
    }
  }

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
    assets: assetRows.map((row) => {
      const mapped = mapAssetRow(row);
      const releaseEnvelopeHash = releaseHashes.get(row.id.toLowerCase());
      const releaseSynced = Boolean(
        releaseEnvelopeHash &&
        mapped.encryptionVersion === 1 &&
        mapped.sharedWithMeera &&
        !mapped.isDraft
      );
      return releaseSynced
        ? { ...mapped, releaseSynced: true, releaseEnvelopeHash }
        : mapped;
    }),
    beneficiary: beneficiaryRes.data
      ? { ...mapBeneficiaryRow(beneficiaryRes.data), hasRegisteredEncryptionKey }
      : null,
    checkInHistory: mapCheckInRows(checkInRows),
    events: ((eventsRes.data ?? []) as ActivityEventRow[]).map(mapActivityEventRow),
  };
}

export async function ensureVault(
  userId: string,
  defaults?: EnsureVaultDefaults
): Promise<string> {
  // Coordinate first creation across cooperating tabs. Other devices still
  // require database uniqueness to arbitrate simultaneous inserts.
  const resolve = () => findOrCreateVault(userId, defaults);
  return navigator.locks
    ? navigator.locks.request(`aevum:vault:${userId}`, { signal: AbortSignal.timeout(20000) }, resolve)
    : resolve();
}

async function findOrCreateVault(userId: string, defaults?: EnsureVaultDefaults): Promise<string> {
  const client = getClient();

  const findLatest = () => client
    .from('vaults')
    .select('id')
    .eq('owner_id', userId)
    .order('created_at', { ascending: false })
    .limit(1)
    .abortSignal(AbortSignal.timeout(20000))
    .maybeSingle<{ id: string }>();

  const { data: existing, error: fetchError } = await findLatest();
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
    .abortSignal(AbortSignal.timeout(20000))
    .single<{ id: string }>();

  if (insertError?.code === '23505') {
    const winner = await findLatest();
    if (!winner.error && winner.data?.id) return winner.data.id;
  }
  if (insertError || !inserted) {
    throw new Error(insertError?.message ?? 'Failed to initialize vault.');
  }

  return inserted.id;
}

export interface VaultEncryptionRow extends VaultEncryptionColumns {
  id: string;
  owner_id: string;
}

const ENCRYPTION_COLUMNS = 'id, owner_id, owner_key_record, encryption_version, encryption_enabled_at';

export async function readVaultEncryption(ownerId: string, vaultId: string): Promise<VaultEncryptionRow> {
  const { data, error } = await getClient()
    .from('vaults')
    .select(ENCRYPTION_COLUMNS)
    .eq('id', vaultId)
    .eq('owner_id', ownerId)
    .abortSignal(AbortSignal.timeout(20000))
    .single<VaultEncryptionRow>();
  if (error || !data) throw new Error('Could not read vault encryption settings.');
  return data;
}

export async function initializeVaultEncryption(
  ownerId: string,
  vaultId: string,
  columns: ReturnType<typeof serializeOwnerKeyRecord>
): Promise<VaultEncryptionRow | null> {
  const { owner_key_record, encryption_version, encryption_enabled_at } = columns;
  const { data, error } = await getClient()
    .from('vaults')
    .update({ owner_key_record, encryption_version, encryption_enabled_at })
    .eq('id', vaultId)
    .eq('owner_id', ownerId)
    .is('owner_key_record', null)
    .is('encryption_version', null)
    .is('encryption_enabled_at', null)
    .select(ENCRYPTION_COLUMNS)
    .abortSignal(AbortSignal.timeout(20000))
    .maybeSingle<VaultEncryptionRow>();
  if (error) throw new Error('Could not confirm vault encryption setup.');
  return data;
}

export interface EncryptedInsert extends AssetEncryptionColumns {
  id: string;
  owner_id: string;
  vault_id: string;
  category: AssetCategory;
  is_draft: boolean;
  recovery_status: 'draft' | 'secured';
  beneficiary_label?: string | null;
}

export class AssetConflict extends Error {}

export async function createEncryptedAsset(
  row: EncryptedInsert, retry: boolean, signal: AbortSignal, checkSession: () => void
): Promise<VaultAsset> {
  const expected = deserializeAssetEncryption(row);
  if (!expected || expected.envelope.beneficiary || !VALID_ASSET_CATEGORIES.includes(row.category) ||
      row.recovery_status !== (row.is_draft ? 'draft' : 'secured') ||
      (row.storage_status === 'encrypted_ipfs' && !isFileCid(row.ipfs_cid))) {
    throw new Error('Invalid encrypted asset.');
  }
  const selectColumns = row.beneficiary_label !== undefined ? ASSET_COLUMNS : ASSET_COLUMNS_BASE;
  const client = getClient();
  const timeout = () => AbortSignal.any([signal, AbortSignal.timeout(20_000)]);
  function confirmed(saved: AssetRow) {
    const asset = mapAssetRow(saved);
    // The adapter normalizes JSONB field order and rejects incomplete or extended envelopes.
    const matches = (Object.keys(row) as (keyof EncryptedInsert)[]).every((key) =>
      key === 'encrypted_metadata' || key === 'encrypted_dek_envelope' || row[key] === saved[key]
    );
    if (!matches || JSON.stringify(asset.encrypted) !== JSON.stringify(expected)) {
      throw new AssetConflict('The saved record does not match this asset.');
    }
    return asset;
  }
  async function reconcile() {
    checkSession();
    const { data, error } = await client.from('assets').select(selectColumns)
      .eq('id', row.id).eq('owner_id', row.owner_id).eq('vault_id', row.vault_id)
      .abortSignal(timeout()).maybeSingle<AssetRow>();
    if (error) throw new Error('Could not verify asset.');
    return data ? confirmed(data) : null;
  }
  if (retry) {
    const existing = await reconcile();
    if (existing) return existing;
  }
  checkSession();
  const { data, error } = await client.from('assets').insert(row).select(selectColumns)
    .abortSignal(timeout()).single<AssetRow>();
  if (!error && data) return confirmed(data);

  // A disconnect or duplicate-key response may follow a committed insert. Never upsert.
  const saved = await reconcile();
  if (!saved) throw new Error('Could not confirm asset creation.');
  return saved;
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
  if (patch.sharedWithMeera !== undefined) {
    payload.share_with_beneficiary = patch.sharedWithMeera;
    if (!patch.sharedWithMeera) {
      payload.beneficiary_label = null;
    }
  }
  if (patch.beneficiaryLabel !== undefined && patch.sharedWithMeera !== false) {
    const trimmed = patch.beneficiaryLabel.trim();
    payload.beneficiary_label = trimmed ? trimmed : null;
  }
  if (patch.isDraft !== undefined) payload.is_draft = patch.isDraft;
  if ('file' in patch) {
    payload.file_name = patch.file?.name ?? null;
    payload.file_size_label = patch.file?.size ?? null;
  }

  const selectColumns = payload.beneficiary_label !== undefined ? ASSET_COLUMNS : ASSET_COLUMNS_BASE;
  const { data, error } = await client
    .from('assets')
    .update(payload)
    .eq('id', assetId)
    .eq('owner_id', ownerId)
    .is('encryption_version', null)
    .is('encrypted_metadata', null)
    .select(selectColumns)
    .single<AssetRow>();

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to update asset.');
  }

  return mapAssetRow(data);
}

export async function deleteAssetRecord(assetId: string, ownerId: string): Promise<void> {
  const client = getClient();
  const { data, error } = await client
    .from('assets')
    .delete()
    .eq('id', assetId)
    .eq('owner_id', ownerId)
    .is('encryption_version', null)
    .is('encrypted_metadata', null)
    .select('id')
    .single<{ id: string }>();

  if (error || data?.id !== assetId) {
    throw new Error('Unable to delete this asset.');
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
  event: CreateActivityEventInput,
  signal?: AbortSignal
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
    .abortSignal(signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(20000))
    .single<ActivityEventRow>();

  if (error || !data) {
    throw new Error(error?.message ?? 'Failed to record activity event.');
  }

  return mapActivityEventRow(data);
}
