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
