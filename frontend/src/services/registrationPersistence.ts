import type { SupabaseClient } from '@supabase/supabase-js';
import { deriveOnChainVaultId } from './contractService.ts';
import { serializeBeneficiaryKey, type BeneficiaryEncryptionColumns } from '../persistence/cryptoPersistence.ts';
import {
  registrationDigest, requireCurrentRegistration, verifySignedRegistration, type BeneficiaryRegistration,
} from './beneficiaryRegistration.ts';
import { enrollmentAddress, sameEnrollmentVault, validEnrollmentGeneration, type EnrollmentVault } from './enrollmentInvitation.ts';

export interface BeneficiaryRegistrationScope {
  ownerId: string;
  vaultId: string;
  beneficiaryId: string;
  beneficiaryWallet: string;
}

interface RegistrationRow extends BeneficiaryEncryptionColumns {
  id: string;
  owner_id: string;
  vault_id: string;
  enrollment_generation: string;
  registration_proof: unknown;
}

const columns = 'id,owner_id,vault_id,wallet_address,enrollment_generation,registration_proof,' +
  'public_encryption_key,public_key_fingerprint,encryption_key_version,encryption_key_registered_at';

function scopeFilters(scope: BeneficiaryRegistrationScope) {
  return { id: scope.beneficiaryId, owner_id: scope.ownerId, vault_id: scope.vaultId };
}

function checkRowScope(row: RegistrationRow | null, scope: BeneficiaryRegistrationScope): asserts row is RegistrationRow {
  if (!row || row.id !== scope.beneficiaryId || row.owner_id !== scope.ownerId || row.vault_id !== scope.vaultId ||
    enrollmentAddress(row.wallet_address) !== enrollmentAddress(scope.beneficiaryWallet)) {
    throw new Error('Could not confirm the saved beneficiary wallet for this vault.');
  }
}

export async function readRegistrationState(client: SupabaseClient, scope: BeneficiaryRegistrationScope, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.from('vault_beneficiaries').select(columns)
    .match(scopeFilters(scope)).ilike('wallet_address', enrollmentAddress(scope.beneficiaryWallet))
    .abortSignal(signal).maybeSingle<RegistrationRow>();
  signal.throwIfAborted();
  if (error && ['42703', 'PGRST204'].includes(error.code) && /enrollment_generation|registration_proof/.test(error.message)) return null;
  if (error) throw new Error('Could not read the beneficiary registration.');
  checkRowScope(data, scope);
  // Older service projections may omit the Phase 5.5B fields until the migration is applied.
  if (data.enrollment_generation === undefined && data.registration_proof === undefined) return null;
  if (!validEnrollmentGeneration(data.enrollment_generation)) throw new Error('The saved enrollment generation is invalid.');
  return data;
}

export function requireRegistrationContext(registration: BeneficiaryRegistration, expected: EnrollmentVault, generation: string) {
  if (!sameEnrollmentVault(registration.invitation, expected)) throw new Error('This registration belongs to a different vault or wallet.');
  if (registration.invitation.enrollmentGeneration !== generation) {
    throw new Error('This enrollment invitation was superseded. Create a new invitation.');
  }
}

const keyIsEmpty = (row: RegistrationRow) => row.registration_proof === null && row.public_encryption_key === null &&
  row.public_key_fingerprint === null && row.encryption_key_version === null && row.encryption_key_registered_at === null;

/** Verify the signed receipt and the exact key columns before exposing the key to any future caller. */
export async function verifyStoredRegistration(row: RegistrationRow, expected: EnrollmentVault) {
  if (keyIsEmpty(row)) return null;
  if (row.registration_proof === null) throw new Error('The existing key has no signed registration receipt.');
  const { registration, publicKey } = await verifySignedRegistration(row.registration_proof);
  requireRegistrationContext(registration, expected, row.enrollment_generation);
  const registeredAt = Date.parse(row.encryption_key_registered_at ?? '') / 1000;
  if (row.encryption_key_version !== 1 || row.public_encryption_key !== registration.publicEncryptionKey ||
    row.public_key_fingerprint !== registration.publicKeyFingerprint || row.wallet_address === null ||
    enrollmentAddress(row.wallet_address) !== registration.invitation.beneficiary || !Number.isFinite(registeredAt) ||
    registeredAt < registration.issuedAt || registeredAt >= registration.expiresAt) {
    throw new Error('The stored key does not match its signed registration receipt.');
  }
  return { registration, publicKey };
}

export async function persistRegistration(
  client: SupabaseClient, scope: BeneficiaryRegistrationScope, expected: EnrollmentVault,
  registration: BeneficiaryRegistration, signal: AbortSignal
) {
  if (expected.vaultId !== deriveOnChainVaultId(scope.vaultId) || expected.beneficiary !== enrollmentAddress(scope.beneficiaryWallet)) {
    throw new Error('This registration belongs to a different vault or wallet.');
  }
  const signed = await verifySignedRegistration(registration);
  requireCurrentRegistration(signed.registration);
  const row = await readRegistrationState(client, scope, signal);
  if (!row) throw new Error('Public key registration requires the Phase 5.5B database migration.');
  requireRegistrationContext(signed.registration, expected, row.enrollment_generation);

  async function confirmReceipt(current: RegistrationRow) {
    if (current.enrollment_generation !== row?.enrollment_generation) throw new Error('The beneficiary designation changed before registration.');
    const stored = await verifyStoredRegistration(current, expected);
    if (!stored) return null;
    if (registrationDigest(stored.registration) !== registrationDigest(signed.registration)) {
      throw new Error('A different public key registration is already saved for this beneficiary.');
    }
    return stored.registration;
  }

  const alreadyRegistered = await confirmReceipt(row);
  signal.throwIfAborted();
  if (alreadyRegistered) return { registration: alreadyRegistered, created: false };

  const { wallet_address, ...keyColumns } = await serializeBeneficiaryKey(signed.publicKey, expected.beneficiary, new Date().toISOString());
  signal.throwIfAborted();
  requireCurrentRegistration(signed.registration);
  const { data, error } = await client.from('vault_beneficiaries')
    .update({ ...keyColumns, registration_proof: signed.registration })
    .match(scopeFilters(scope)).ilike('wallet_address', wallet_address)
    .eq('enrollment_generation', row.enrollment_generation)
    .is('public_encryption_key', null).is('public_key_fingerprint', null).is('encryption_key_version', null)
    .is('encryption_key_registered_at', null).is('registration_proof', null)
    .select(columns).abortSignal(signal).maybeSingle<RegistrationRow>();
  signal.throwIfAborted();

  const current = await readRegistrationState(client, scope, signal);
  if (!current) throw new Error('Could not confirm a saved public key registration.');
  const confirmed = await confirmReceipt(current);
  if (!confirmed) throw new Error('Could not confirm a saved public key registration. Import the file and try again.');
  if (data) {
    checkRowScope(data, scope);
    if (!await confirmReceipt(data) || data.encryption_key_registered_at !== current.encryption_key_registered_at) {
      throw new Error('Could not confirm the returned public key registration.');
    }
  }
  signal.throwIfAborted();
  return { registration: confirmed, created: Boolean(data && !error) };
}

export interface PendingRegistrationRenewal {
  id: string;
  owner_id: string;
  vault_id: string;
  beneficiary_id: string;
  previous_enrollment_generation: string;
  pending_enrollment_generation: string;
  beneficiary_wallet: string;
  status: 'pending' | 'confirmed' | 'cancelled';
  created_at: string;
  expires_at: string;
}

const renewalColumns =
  'id,owner_id,vault_id,beneficiary_id,previous_enrollment_generation,' +
  'pending_enrollment_generation,beneficiary_wallet,status,created_at,expires_at';

function isMissingRenewalMigrationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    ['42P01', '42883', 'PGRST202', 'PGRST205'].includes(error.code ?? '') ||
    /beneficiary_registration_renewals|start_beneficiary_registration_renewal|confirm_beneficiary_registration_renewal|cancel_beneficiary_registration_renewal/i.test(
      error.message ?? ''
    )
  );
}

function validRenewalRow(raw: unknown, scope: BeneficiaryRegistrationScope): PendingRegistrationRenewal | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const row = raw as Partial<PendingRegistrationRenewal>;
  if (
    typeof row.id !== 'string' ||
    row.owner_id !== scope.ownerId ||
    row.vault_id !== scope.vaultId ||
    row.beneficiary_id !== scope.beneficiaryId ||
    !validEnrollmentGeneration(row.previous_enrollment_generation) ||
    !validEnrollmentGeneration(row.pending_enrollment_generation) ||
    row.previous_enrollment_generation === row.pending_enrollment_generation ||
    typeof row.beneficiary_wallet !== 'string' ||
    enrollmentAddress(row.beneficiary_wallet) !== enrollmentAddress(scope.beneficiaryWallet) ||
    row.status !== 'pending' ||
    typeof row.created_at !== 'string' ||
    typeof row.expires_at !== 'string'
  ) {
    return null;
  }
  return row as PendingRegistrationRenewal;
}

export async function readPendingRenewal(
  client: SupabaseClient,
  scope: BeneficiaryRegistrationScope,
  signal: AbortSignal
): Promise<{ supported: boolean; renewal: PendingRegistrationRenewal | null }> {
  signal.throwIfAborted();
  const { data, error } = await client
    .from('beneficiary_registration_renewals')
    .select(renewalColumns)
    .match({
      owner_id: scope.ownerId,
      vault_id: scope.vaultId,
      beneficiary_id: scope.beneficiaryId,
      status: 'pending',
    })
    .order('created_at', { ascending: false })
    .limit(1)
    .abortSignal(signal)
    .maybeSingle<PendingRegistrationRenewal>();
  signal.throwIfAborted();
  if (isMissingRenewalMigrationError(error)) {
    return { supported: false, renewal: null };
  }
  if (error) {
    throw new Error('Could not read the pending registration renewal.');
  }
  if (!data) {
    return { supported: true, renewal: null };
  }
  const expiresAt = Date.parse(data.expires_at);
  if (!Number.isFinite(expiresAt) || expiresAt <= Date.now()) {
    return { supported: true, renewal: null };
  }
  const valid = validRenewalRow(data, scope);
  if (!valid) {
    throw new Error('The pending registration renewal record is invalid.');
  }
  return { supported: true, renewal: valid };
}

export async function startRegistrationRenewal(
  client: SupabaseClient,
  scope: BeneficiaryRegistrationScope,
  signal: AbortSignal
): Promise<PendingRegistrationRenewal> {
  signal.throwIfAborted();
  const { data, error } = await client
    .rpc('start_beneficiary_registration_renewal', {
      p_vault_id: scope.vaultId,
      p_beneficiary_id: scope.beneficiaryId,
    })
    .abortSignal(signal);
  signal.throwIfAborted();
  if (isMissingRenewalMigrationError(error)) {
    throw new Error(
      'Registration renewal requires the Phase 6.2B Supabase migration (supabase/proposals/phase_6_2b_registration_renewal.sql).'
    );
  }
  if (error) {
    throw new Error(error.message || 'Could not start registration renewal.');
  }
  const renewal = validRenewalRow(data, scope);
  if (!renewal) {
    throw new Error('The returned registration renewal record is invalid.');
  }
  return renewal;
}

export async function cancelRegistrationRenewal(
  client: SupabaseClient,
  renewalId: string,
  signal: AbortSignal
): Promise<boolean> {
  signal.throwIfAborted();
  const { data, error } = await client
    .rpc('cancel_beneficiary_registration_renewal', { p_renewal_id: renewalId })
    .abortSignal(signal);
  signal.throwIfAborted();
  if (isMissingRenewalMigrationError(error)) {
    throw new Error(
      'Registration renewal requires the Phase 6.2B Supabase migration (supabase/proposals/phase_6_2b_registration_renewal.sql).'
    );
  }
  if (error) {
    throw new Error(error.message || 'Could not cancel the pending registration renewal.');
  }
  return Boolean(data);
}

export function requireRenewalRegistrationContext(
  registration: BeneficiaryRegistration,
  expected: EnrollmentVault,
  renewal: PendingRegistrationRenewal
) {
  if (!sameEnrollmentVault(registration.invitation, expected)) {
    throw new Error('This registration belongs to a different vault or wallet.');
  }
  if (registration.invitation.enrollmentGeneration === renewal.previous_enrollment_generation) {
    throw new Error('This registration belongs to the previous enrollment generation. Use the fresh renewal link to create a new registration file.');
  }
  if (registration.invitation.enrollmentGeneration !== renewal.pending_enrollment_generation) {
    throw new Error('This registration does not match the active renewal invitation. Import the file signed for the pending renewal.');
  }
}

export async function confirmRegistrationRenewal(
  client: SupabaseClient,
  scope: BeneficiaryRegistrationScope,
  expected: EnrollmentVault,
  renewal: PendingRegistrationRenewal,
  registration: BeneficiaryRegistration,
  signal: AbortSignal
): Promise<{
  registration: BeneficiaryRegistration;
  previousEnrollmentGeneration: string;
  newEnrollmentGeneration: string;
}> {
  if (expected.vaultId !== deriveOnChainVaultId(scope.vaultId) || expected.beneficiary !== enrollmentAddress(scope.beneficiaryWallet)) {
    throw new Error('This registration belongs to a different vault or wallet.');
  }
  const signed = await verifySignedRegistration(registration);
  requireCurrentRegistration(signed.registration);
  requireRenewalRegistrationContext(signed.registration, expected, renewal);

  const row = await readRegistrationState(client, scope, signal);
  if (!row) {
    throw new Error('Public key registration requires the Phase 5.5B database migration.');
  }
  if (row.enrollment_generation !== renewal.previous_enrollment_generation) {
    throw new Error('The beneficiary enrollment generation changed while renewal was pending. Refresh and start a new renewal.');
  }

  const { data, error } = await client
    .rpc('confirm_beneficiary_registration_renewal', {
      p_renewal_id: renewal.id,
      p_registration_proof: signed.registration,
      p_public_encryption_key: signed.registration.publicEncryptionKey,
      p_public_key_fingerprint: signed.registration.publicKeyFingerprint,
    })
    .abortSignal(signal);
  signal.throwIfAborted();
  if (isMissingRenewalMigrationError(error)) {
    throw new Error(
      'Registration renewal requires the Phase 6.2B Supabase migration (supabase/proposals/phase_6_2b_registration_renewal.sql).'
    );
  }
  if (error) {
    throw new Error(error.message || 'Could not confirm registration renewal.');
  }

  const returned = data as (RegistrationRow & { previous_enrollment_generation?: string }) | null;
  if (!returned) {
    throw new Error('Could not confirm the renewed registration record.');
  }
  checkRowScope(returned, scope);
  if (
    returned.enrollment_generation !== renewal.pending_enrollment_generation ||
    returned.previous_enrollment_generation !== renewal.previous_enrollment_generation
  ) {
    throw new Error('The returned renewal generation did not match the pending renewal.');
  }

  const current = await readRegistrationState(client, scope, signal);
  if (!current || current.enrollment_generation !== renewal.pending_enrollment_generation) {
    throw new Error('Could not verify the saved renewed registration.');
  }
  const stored = await verifyStoredRegistration(current, expected);
  if (!stored || registrationDigest(stored.registration) !== registrationDigest(signed.registration)) {
    throw new Error('The saved renewed registration does not match the confirmed proof.');
  }

  return {
    registration: stored.registration,
    previousEnrollmentGeneration: renewal.previous_enrollment_generation,
    newEnrollmentGeneration: renewal.pending_enrollment_generation,
  };
}
