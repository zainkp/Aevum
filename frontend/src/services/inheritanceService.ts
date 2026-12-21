import type { SupabaseClient } from '@supabase/supabase-js';
import { getAddress, hexlify, verifyTypedData } from 'ethers';
import {
  ACCOUNT_LINK_PROOF_TTL_SECONDS,
  BENEFICIARY_ACCOUNT_LINK_PURPOSE,
  BENEFICIARY_ACCOUNT_LINK_TYPES,
  accountLinkDomain,
  beneficiaryAccountLinkPayload,
  parseBeneficiaryAccountLinkProof,
  type BeneficiaryAccountLinkProof,
} from '../../../shared/releaseContract.mts';
import { randomBytes } from '../crypto/index.ts';
import type {
  AssetCategory,
  InheritanceAssetSummary,
  InheritanceOwnerGroup,
} from '../types/aevum.ts';
import { verifySignedRegistration } from './beneficiaryRegistration.ts';
import { currentUnixTime, enrollmentAddress, type EnrollmentSigner } from './enrollmentInvitation.ts';

const VALID_CATEGORIES = new Set<AssetCategory>([
  'Financial & Investment Records',
  'Digital Accounts & Services',
  'Cryptocurrency & Web3',
  'Personal Memories & Messages',
  'Private Files & Instructions',
]);

function isMissingInheritanceMigrationError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    ['42883', '42P01', 'PGRST202', 'PGRST205'].includes(error.code ?? '') ||
    /link_beneficiary_account|get_beneficiary_inheritance|beneficiary_account_links/i.test(
      error.message ?? ''
    )
  );
}

export async function verifyBeneficiaryAccountLinkProof(
  value: unknown,
  expected: { userId: string; beneficiary: string },
  options?: { checkExpiry?: boolean; now?: number }
): Promise<BeneficiaryAccountLinkProof> {
  const proof = parseBeneficiaryAccountLinkProof(value);
  const expectedUserId = expected.userId.trim().toLowerCase();
  const expectedBeneficiary = enrollmentAddress(expected.beneficiary);
  if (proof.userId !== expectedUserId) {
    throw new Error('Wallet ownership proof belongs to a different Aevum account.');
  }
  if (getAddress(proof.beneficiary) !== expectedBeneficiary) {
    throw new Error('Wallet ownership proof does not match the beneficiary wallet.');
  }

  if (options?.checkExpiry !== false) {
    const now = options?.now ?? currentUnixTime();
    if (proof.issuedAt > now + 30 || now >= proof.expiresAt) {
      throw new Error('Wallet ownership proof has expired. Sign again to link your account.');
    }
  }

  const message = {
    version: proof.version,
    purpose: proof.purpose,
    userId: proof.userId,
    beneficiary: proof.beneficiary,
    nonce: proof.nonce,
    issuedAt: proof.issuedAt,
    expiresAt: proof.expiresAt,
  };
  let signer: string;
  try {
    signer = verifyTypedData(
      accountLinkDomain(proof.chainId),
      BENEFICIARY_ACCOUNT_LINK_TYPES,
      message,
      proof.signature
    );
  } catch {
    throw new Error('Beneficiary wallet ownership signature is invalid.');
  }
  if (getAddress(signer) !== expectedBeneficiary) {
    throw new Error('Beneficiary wallet ownership signature is invalid.');
  }
  return proof;
}

export async function createBeneficiaryAccountLinkProof(params: {
  userId: string;
  beneficiaryWallet: string;
  chainId: number;
  signTypedData: EnrollmentSigner;
  challenge?: { nonce: string; issuedAt: number; expiresAt: number };
  now?: number;
}): Promise<BeneficiaryAccountLinkProof> {
  const issuedAt = params.challenge?.issuedAt ?? params.now ?? currentUnixTime();
  const expiresAt = params.challenge?.expiresAt ?? issuedAt + ACCOUNT_LINK_PROOF_TTL_SECONDS;
  const nonce = params.challenge?.nonce ?? hexlify(randomBytes(32)).toLowerCase();
  const beneficiary = enrollmentAddress(params.beneficiaryWallet);
  const unsigned = {
    version: 1 as const,
    purpose: BENEFICIARY_ACCOUNT_LINK_PURPOSE,
    chainId: params.chainId,
    userId: params.userId.trim().toLowerCase(),
    beneficiary,
    nonce,
    issuedAt,
    expiresAt,
  };
  const signature = await params.signTypedData(beneficiaryAccountLinkPayload(unsigned));
  return verifyBeneficiaryAccountLinkProof(
    { ...unsigned, signature },
    { userId: params.userId, beneficiary },
    { checkExpiry: true, now: issuedAt }
  );
}

interface ServerLinkChallenge {
  version: 1;
  purpose: typeof BENEFICIARY_ACCOUNT_LINK_PURPOSE;
  chainId: number;
  userId: string;
  beneficiary: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
}

function parseServerLinkChallenge(
  value: unknown,
  expected: { userId: string; beneficiary: string; chainId: number }
): ServerLinkChallenge {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('Trusted account-link challenge response is invalid.');
  }
  const rec = value as Record<string, unknown>;
  const expectedUserId = expected.userId.trim().toLowerCase();
  const expectedBeneficiary = enrollmentAddress(expected.beneficiary);
  if (
    rec.version !== 1 ||
    rec.purpose !== BENEFICIARY_ACCOUNT_LINK_PURPOSE ||
    rec.chainId !== expected.chainId ||
    typeof rec.userId !== 'string' ||
    rec.userId.toLowerCase() !== expectedUserId ||
    typeof rec.beneficiary !== 'string' ||
    getAddress(rec.beneficiary) !== expectedBeneficiary ||
    typeof rec.nonce !== 'string' ||
    !/^0x[0-9a-f]{64}$/.test(rec.nonce) ||
    rec.nonce === '0x' + '00'.repeat(32) ||
    typeof rec.issuedAt !== 'number' ||
    !Number.isSafeInteger(rec.issuedAt) ||
    rec.issuedAt <= 0 ||
    typeof rec.expiresAt !== 'number' ||
    !Number.isSafeInteger(rec.expiresAt) ||
    rec.expiresAt <= rec.issuedAt ||
    rec.expiresAt - rec.issuedAt > ACCOUNT_LINK_PROOF_TTL_SECONDS
  ) {
    throw new Error('Trusted account-link challenge response is invalid.');
  }
  return {
    version: 1,
    purpose: BENEFICIARY_ACCOUNT_LINK_PURPOSE,
    chainId: expected.chainId,
    userId: expectedUserId,
    beneficiary: expectedBeneficiary,
    nonce: rec.nonce,
    issuedAt: rec.issuedAt,
    expiresAt: rec.expiresAt,
  };
}

function formatAccountLinkEdgeError(
  status: number | undefined,
  code: string | undefined
): Error {
  if (code === 'nonce_reused' || status === 409) {
    return new Error('Wallet ownership proof was already used. Sign a fresh proof and try again.');
  }
  if (code === 'wallet_not_verified') {
    return new Error('Verify and save your beneficiary wallet in your profile before linking inheritance.');
  }
  if (code === 'wallet_mismatch') {
    return new Error('Wallet ownership proof does not match the verified account wallet.');
  }
  if (code === 'challenge_invalid_or_expired') {
    return new Error('Account-link challenge is invalid or expired. Request a new challenge and sign again.');
  }
  if (code === 'invalid_registration_proof') {
    return new Error('Confirmed beneficiary registration signature verification failed on the server.');
  }
  if (code === 'wallet_proof_verification_failed') {
    return new Error('Server rejected the beneficiary wallet ownership signature.');
  }
  if (status === 401 || code === 'unauthorized') {
    return new Error('Sign in again before linking your beneficiary account.');
  }
  if (status === 429 || code === 'rate_limited') {
    return new Error('Too many account-link verification attempts. Try again in a minute.');
  }
  if (code === 'origin_not_allowed') {
    return new Error('This app origin is not allowed by the account-link verification service.');
  }
  if (
    status === 404 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === undefined ||
    code === 'server_misconfigured' ||
    code === 'challenge_unavailable' ||
    code === 'authorization_unavailable'
  ) {
    return new Error(
      'Trusted account-link verification service is unavailable. Deploy the beneficiary-account-link Edge Function and apply phase_6_2_inheritance.sql.'
    );
  }
  return new Error('Could not verify and link beneficiary account.');
}

async function invokeAccountLinkFunction(
  client: SupabaseClient,
  body: Record<string, unknown>,
  signal: AbortSignal
): Promise<unknown> {
  let result;
  try {
    result = await client.functions.invoke<unknown>('beneficiary-account-link', {
      body,
      timeout: 20_000,
      signal,
    });
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof Error && /abort/i.test(error.name)) throw error;
    throw formatAccountLinkEdgeError(undefined, undefined);
  }
  signal.throwIfAborted();

  if (result.error) {
    const status = result.response?.status;
    let code: string | undefined;
    try {
      const errBody = (await result.response?.clone().json()) as { error?: { code?: string } } | null;
      code = typeof errBody?.error?.code === 'string' ? errBody.error.code : undefined;
    } catch {
      code = undefined;
    }
    throw formatAccountLinkEdgeError(status, code);
  }
  return result.data;
}

/**
 * Requests a short-lived single-use challenge from the `beneficiary-account-link` Edge Function,
 * signs the EIP-712 `BeneficiaryAccountLink` proof bound to the active Supabase user UUID and
 * server challenge, and submits it exclusively to `beneficiary-account-link`, which verifies the
 * secp256k1 signature and confirmed registration proofs before persisting via `service_role`.
 * Never falls back to an unverified client RPC, even when `VITE_RELEASE_SERVICE_URL` is absent.
 */
export async function linkBeneficiaryAccount(params: {
  client: SupabaseClient;
  userId: string;
  beneficiaryWallet: string;
  chainId: number;
  signTypedData: EnrollmentSigner;
  invitationDigest?: string | null;
  signal: AbortSignal;
}): Promise<{ linkedCount: number }> {
  const {
    client,
    userId,
    beneficiaryWallet,
    chainId,
    signTypedData,
    invitationDigest,
    signal,
  } = params;
  signal.throwIfAborted();

  if (!Number.isSafeInteger(chainId) || chainId < 1 || chainId > 9_999_999_999) {
    throw new Error('Connect to a supported Ethereum network before linking inheritance.');
  }

  let normalizedDigest: string | null = null;
  if (invitationDigest !== undefined && invitationDigest !== null) {
    const trimmed = invitationDigest.trim();
    if (trimmed.length > 0) {
      if (!/^0x[0-9a-fA-F]{64}$/.test(trimmed)) {
        throw new Error('The invitation digest is invalid.');
      }
      normalizedDigest = trimmed.toLowerCase();
    }
  }

  const normalizedWallet = enrollmentAddress(beneficiaryWallet);
  const rawChallenge = await invokeAccountLinkFunction(
    client,
    {
      action: 'challenge',
      beneficiaryWallet: normalizedWallet,
      chainId,
    },
    signal
  );
  const challenge = parseServerLinkChallenge(rawChallenge, {
    userId,
    beneficiary: normalizedWallet,
    chainId,
  });

  const walletProof = await createBeneficiaryAccountLinkProof({
    userId,
    beneficiaryWallet: normalizedWallet,
    chainId,
    signTypedData,
    challenge: {
      nonce: challenge.nonce,
      issuedAt: challenge.issuedAt,
      expiresAt: challenge.expiresAt,
    },
  });
  signal.throwIfAborted();

  const data = await invokeAccountLinkFunction(
    client,
    {
      action: 'verify',
      walletProof,
      invitationDigest: normalizedDigest,
    },
    signal
  );

  const payload = data as { linkedCount?: unknown; beneficiary?: unknown } | null;
  if (
    !payload ||
    typeof payload.linkedCount !== 'number' ||
    !Number.isInteger(payload.linkedCount) ||
    payload.linkedCount < 0 ||
    typeof payload.beneficiary !== 'string' ||
    getAddress(payload.beneficiary) !== getAddress(walletProof.beneficiary)
  ) {
    throw new Error('Trusted account-link verification response is invalid.');
  }

  return { linkedCount: payload.linkedCount };
}

function toAssetCategory(value: unknown): AssetCategory {
  if (typeof value === 'string' && VALID_CATEGORIES.has(value as AssetCategory)) {
    return value as AssetCategory;
  }
  return 'Private Files & Instructions';
}

function normalizeSharedAssets(rawAssets: unknown): InheritanceAssetSummary[] {
  if (!Array.isArray(rawAssets)) return [];
  const mapped: InheritanceAssetSummary[] = [];
  for (const item of rawAssets) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    if (typeof record.assetId !== 'string' || typeof record.displayLabel !== 'string') continue;
    const label = record.displayLabel.trim();
    if (!label) continue;
    mapped.push({
      assetId: record.assetId,
      displayLabel: label,
      category: toAssetCategory(record.category),
      storageStatus:
        record.storageStatus === 'encrypted_ipfs' || record.storageStatus === 'metadata_only'
          ? record.storageStatus
          : null,
      encryptionVersion: typeof record.encryptionVersion === 'number' ? record.encryptionVersion : null,
      releaseSynced: Boolean(record.releaseSynced),
      updatedAt: typeof record.updatedAt === 'string' ? record.updatedAt : null,
    });
  }
  return mapped;
}

export async function fetchMyInheritance(params: {
  client: SupabaseClient;
  userId: string;
  signal: AbortSignal;
}): Promise<InheritanceOwnerGroup[]> {
  const { client, userId, signal } = params;
  signal.throwIfAborted();

  const { data, error } = await client.rpc('get_beneficiary_inheritance').abortSignal(signal);
  signal.throwIfAborted();

  if (error) {
    if (isMissingInheritanceMigrationError(error)) {
      throw new Error(
        'Inheritance requires the Phase 6.2 Supabase migration (supabase/proposals/phase_6_2_inheritance.sql).'
      );
    }
    throw new Error(error.message || 'Could not load inheritance records.');
  }

  if (!Array.isArray(data)) return [];

  const verifiedGroups: InheritanceOwnerGroup[] = [];
  for (const raw of data) {
    if (!raw || typeof raw !== 'object') continue;
    const row = raw as Record<string, unknown>;
    if (
      typeof row.linkId !== 'string' ||
      typeof row.ownerId !== 'string' ||
      row.ownerId === userId ||
      typeof row.vaultId !== 'string' ||
      typeof row.beneficiaryId !== 'string' ||
      typeof row.beneficiaryWallet !== 'string' ||
      typeof row.enrollmentGeneration !== 'string'
    ) {
      continue;
    }

    try {
      const beneficiaryWallet = enrollmentAddress(row.beneficiaryWallet);
      const { registration } = await verifySignedRegistration(row.registrationProof);
      if (
        registration.invitation.beneficiary !== beneficiaryWallet ||
        registration.invitation.enrollmentGeneration !== row.enrollmentGeneration
      ) {
        continue;
      }

      await verifyBeneficiaryAccountLinkProof(
        row.walletProof,
        { userId, beneficiary: beneficiaryWallet },
        { checkExpiry: false }
      );

      verifiedGroups.push({
        linkId: row.linkId,
        linkedAt: typeof row.linkedAt === 'string' ? row.linkedAt : '',
        ownerId: row.ownerId,
        ownerDisplayName:
          typeof row.ownerDisplayName === 'string' && row.ownerDisplayName.trim()
            ? row.ownerDisplayName.trim()
            : 'Vault owner',
        ownerWallet:
          typeof row.ownerWallet === 'string' && row.ownerWallet.trim()
            ? row.ownerWallet.trim()
            : registration.invitation.owner,
        vaultId: row.vaultId,
        onChainVaultId:
          typeof row.onChainVaultId === 'string' ? row.onChainVaultId : registration.invitation.vaultId,
        chainId:
          typeof row.chainId === 'number' ? row.chainId : registration.invitation.chainId,
        contractAddress:
          typeof row.contractAddress === 'string'
            ? row.contractAddress
            : registration.invitation.contractAddress,
        beneficiaryId: row.beneficiaryId,
        beneficiaryWallet,
        enrollmentGeneration: row.enrollmentGeneration,
        publicKeyFingerprint:
          typeof row.publicKeyFingerprint === 'string'
            ? row.publicKeyFingerprint
            : registration.publicKeyFingerprint,
        registrationProof: row.registrationProof,
        walletProof: row.walletProof,
        assets: normalizeSharedAssets(row.assets),
      });
    } catch {
      // Fail closed: skip any group whose registration or wallet ownership signatures fail verification.
      continue;
    }
  }

  return verifiedGroups;
}

export async function unlinkBeneficiaryAccount(params: {
  client: SupabaseClient;
  userId: string;
  linkId: string;
  signal: AbortSignal;
}): Promise<void> {
  const { client, userId, linkId, signal } = params;
  const { error } = await client
    .from('beneficiary_account_links')
    .delete()
    .eq('id', linkId)
    .eq('beneficiary_user_id', userId)
    .abortSignal(signal);
  if (error) {
    throw new Error(error.message || 'Could not remove inheritance link.');
  }
}
