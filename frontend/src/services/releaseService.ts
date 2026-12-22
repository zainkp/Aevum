import type { SupabaseClient } from '@supabase/supabase-js';
import { getAddress } from 'ethers';
import {
  ownerReleaseAuthorizationPayload,
  parseAssetReleaseDescriptor,
  parseReleaseKeyDescriptor,
  releaseDomain,
  type AssetReleaseDescriptor,
  type OwnerReleaseAuthorization,
  type ReleaseContext,
  type ReleaseKeyDescriptor,
  type SealedEnvelopePayload,
} from '../../../shared/releaseContract.mts';
import {
  importReleasePublicKey,
  sealBeneficiaryDekForRelease,
} from '../crypto/index.ts';
import {
  deserializeReleaseEnvelope,
  serializeReleaseEnvelope,
  type ReleaseEnvelopeColumns,
} from '../persistence/cryptoPersistence.ts';
import type { VaultAsset } from '../types/aevum.ts';
import { registrationDigest, type BeneficiaryRegistration } from './beneficiaryRegistration.ts';
import { deriveOnChainVaultId } from './contractService.ts';
import {
  approvedDeployment,
  currentUnixTime,
  enrollmentAddress,
  type EnrollmentSigner,
} from './enrollmentInvitation.ts';
import {
  readEnrollmentVault,
  requireEnrollmentWallet,
  requireUnchangedDesignation,
} from './enrollmentWallet.ts';
import type { InjectedEthereumProvider } from './injectedWallet.ts';
import { readRegistrationState, verifyStoredRegistration } from './registrationPersistence.ts';
import { readOwnerFileAsset } from './vaultService.ts';

export interface PreparedAssetRelease {
  assetId: string;
  enrollmentGeneration: string;
  envelopeHash: string;
  dbRow: ReleaseEnvelopeColumns;
  registrationProof: BeneficiaryRegistration;
  sealedEnvelope: SealedEnvelopePayload;
  ownerAuthorization: OwnerReleaseAuthorization;
  assetDescriptor: AssetReleaseDescriptor;
}

export interface ReleaseSyncScope {
  ownerId: string;
  vaultId: string;
  onChainVaultId: string;
  chainId: number;
  contractAddress: string;
  beneficiaryId: string;
  beneficiaryWallet: string;
  ownerWallet: string;
}

function isMissingReleaseTableError(error: { code?: string; message?: string } | null): boolean {
  if (!error) return false;
  return (
    ['42P01', 'PGRST205'].includes(error.code ?? '') ||
    /asset_release_envelopes/i.test(error.message ?? '')
  );
}

export function releaseServiceOrigin(
  configured: string | undefined = import.meta.env?.VITE_RELEASE_SERVICE_URL
): string | null {
  const trimmed = configured?.trim();
  if (!trimmed) return null;
  try {
    const url = new URL(trimmed);
    const isLocalHttp =
      url.protocol === 'http:' && (url.hostname === '127.0.0.1' || url.hostname === 'localhost');
    if (
      (url.protocol !== 'https:' && !isLocalHttp) ||
      url.username ||
      url.password ||
      url.pathname !== '/' ||
      url.search ||
      url.hash
    ) {
      return null;
    }
    return url.origin;
  } catch {
    return null;
  }
}

export async function fetchReleaseKeyDescriptor(
  baseUrl: string,
  signal: AbortSignal,
  fetcher: typeof fetch = fetch
): Promise<{ descriptor: ReleaseKeyDescriptor; publicKey: CryptoKey }> {
  const response = await fetcher(`${baseUrl}/v1/release-key`, {
    method: 'GET',
    credentials: 'omit',
    cache: 'no-store',
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    throw new Error('Release service is unavailable. Asset stays saved with Key pending.');
  }
  const descriptor = parseReleaseKeyDescriptor(await response.json());
  const publicKey = await importReleasePublicKey(
    descriptor.publicKeySpki,
    descriptor.releaseKeyFingerprint
  );
  return { descriptor, publicKey };
}

const RELEASE_ENVELOPE_SELECT =
  'vault_id,asset_id,owner_id,beneficiary_id,enrollment_generation,status,release_version,chain_id,' +
  'contract_address,on_chain_vault_id,beneficiary_wallet,public_key_fingerprint,registration_digest,' +
  'release_key_id,release_key_fingerprint,envelope_hash,sealed_envelope,owner_authorization';

export async function fetchActiveReleaseAssetHashes(
  client: SupabaseClient,
  scope: { ownerId: string; vaultId: string; enrollmentGeneration?: string | null },
  signal?: AbortSignal
): Promise<Map<string, string>> {
  const hashes = new Map<string, string>();
  if (!scope.enrollmentGeneration) return hashes;
  const query = client
    .from('asset_release_envelopes')
    .select(RELEASE_ENVELOPE_SELECT)
    .eq('owner_id', scope.ownerId)
    .eq('vault_id', scope.vaultId)
    .eq('enrollment_generation', scope.enrollmentGeneration)
    .eq('status', 'active');
  const { data, error } = await (signal ? query.abortSignal(signal) : query).returns<ReleaseEnvelopeColumns[]>();
  if (error) {
    if (isMissingReleaseTableError(error)) return hashes;
    throw new Error('Could not read conditional key release records.');
  }
  for (const row of data ?? []) {
    try {
      const parsed = deserializeReleaseEnvelope(row);
      if (parsed.status === 'active') {
        hashes.set(parsed.context.assetId, parsed.envelopeHash);
      }
    } catch {
      // Ignore malformed rows; they stay Key pending.
    }
  }
  return hashes;
}

export async function persistReleaseEnvelopeRow(
  client: SupabaseClient,
  row: ReleaseEnvelopeColumns,
  signal: AbortSignal
): Promise<{ dbPersisted: boolean }> {
  const { data, error } = await client
    .from('asset_release_envelopes')
    .insert(row)
    .select(RELEASE_ENVELOPE_SELECT)
    .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
    .maybeSingle<ReleaseEnvelopeColumns>();

  if (!error && data) {
    const parsed = deserializeReleaseEnvelope(data);
    if (parsed.envelopeHash !== row.envelope_hash || parsed.status !== 'active') {
      throw new Error('Saved release envelope could not be verified.');
    }
    return { dbPersisted: true };
  }
  if (isMissingReleaseTableError(error)) {
    return { dbPersisted: false };
  }

  // Reconcile idempotently on duplicate active record or ambiguous write.
  const { data: existing, error: readError } = await client
    .from('asset_release_envelopes')
    .select(RELEASE_ENVELOPE_SELECT)
    .eq('asset_id', row.asset_id)
    .eq('owner_id', row.owner_id)
    .eq('vault_id', row.vault_id)
    .eq('status', 'active')
    .abortSignal(AbortSignal.any([signal, AbortSignal.timeout(15_000)]))
    .maybeSingle<ReleaseEnvelopeColumns>();

  if (readError) {
    if (isMissingReleaseTableError(readError)) return { dbPersisted: false };
    throw new Error('Could not confirm release envelope persistence.');
  }
  if (
    existing &&
    existing.enrollment_generation === row.enrollment_generation &&
    existing.envelope_hash.toLowerCase() === row.envelope_hash.toLowerCase()
  ) {
    deserializeReleaseEnvelope(existing);
    return { dbPersisted: true };
  }
  throw new Error('Could not save release envelope to the vault registry.');
}

export async function prepareAssetReleaseEnvelope(params: {
  client: SupabaseClient;
  provider: InjectedEthereumProvider;
  signTypedData: EnrollmentSigner;
  kek: CryptoKey;
  asset: VaultAsset;
  scope: ReleaseSyncScope;
  releaseBaseUrl: string;
  signal: AbortSignal;
  checkSession: () => void;
  fetcher?: typeof fetch;
}): Promise<PreparedAssetRelease> {
  const {
    client,
    provider,
    signTypedData,
    kek,
    asset,
    scope,
    releaseBaseUrl,
    signal,
    checkSession,
    fetcher = fetch,
  } = params;

  if (asset.encryptionVersion !== 1 || !asset.sharedWithMeera || asset.isDraft || !asset.encrypted?.metadata) {
    throw new Error('Only shared, non-draft encrypted assets can be sealed for release.');
  }

  const deployment = approvedDeployment(scope.chainId, scope.contractAddress);
  const expectedVaultId = deriveOnChainVaultId(scope.vaultId);
  if (expectedVaultId !== scope.onChainVaultId.toLowerCase()) {
    throw new Error('Saved on-chain vault identifier does not match.');
  }

  const owner = enrollmentAddress(scope.ownerWallet);
  const beneficiary = enrollmentAddress(scope.beneficiaryWallet);
  const expectedVault = {
    ...deployment,
    vaultId: expectedVaultId,
    owner,
    beneficiary,
  };

  checkSession();
  const connected = await requireEnrollmentWallet(provider, deployment.chainId);
  if (connected !== owner) {
    throw new Error('Connect the registered owner wallet to synchronize beneficiary keys.');
  }

  const regRow = await readRegistrationState(
    client,
    {
      ownerId: scope.ownerId,
      vaultId: scope.vaultId,
      beneficiaryId: scope.beneficiaryId,
      beneficiaryWallet: beneficiary,
    },
    signal
  );
  if (!regRow) {
    throw new Error('Public key registration requires the Phase 5.5B migration.');
  }
  const stored = await verifyStoredRegistration(regRow, expectedVault);
  if (!stored) {
    throw new Error('Enroll and register the beneficiary public key before synchronizing asset keys.');
  }

  const live = await readEnrollmentVault(provider, expectedVault);
  if (getAddress(live.owner) !== owner) {
    throw new Error('Connected wallet is not the on-chain vault owner.');
  }
  await requireUnchangedDesignation(provider, stored.registration.invitation);

  const { descriptor, publicKey: releasePublicKey } = await fetchReleaseKeyDescriptor(
    releaseBaseUrl,
    signal,
    fetcher
  );
  if (
    descriptor.chainId !== deployment.chainId ||
    descriptor.contractAddress.toLowerCase() !== deployment.contractAddress.toLowerCase()
  ) {
    throw new Error('Release service deployment does not match this vault.');
  }

  checkSession();
  const context: ReleaseContext = {
    chainId: deployment.chainId,
    contractAddress: deployment.contractAddress,
    onChainVaultId: expectedVaultId,
    vaultId: scope.vaultId.toLowerCase(),
    assetId: asset.id.toLowerCase(),
    owner,
    beneficiary,
    publicKeyFingerprint: stored.registration.publicKeyFingerprint,
    enrollmentGeneration: regRow.enrollment_generation.toLowerCase(),
    registrationDigest: registrationDigest(stored.registration).toLowerCase(),
    releaseKeyId: descriptor.releaseKeyId,
    releaseKeyFingerprint: descriptor.releaseKeyFingerprint,
  };

  const { sealedEnvelope, envelopeHash } = await sealBeneficiaryDekForRelease(
    kek,
    { vaultId: scope.vaultId, assetId: asset.id },
    { metadata: asset.encrypted.metadata, envelope: asset.encrypted.envelope },
    stored.publicKey,
    releasePublicKey,
    context
  );

  checkSession();
  const unsignedAuth = {
    version: 1 as const,
    purpose: 'beneficiary-release-envelope' as const,
    ...context,
    envelopeHash,
    issuedAt: currentUnixTime(),
  };
  const signature = await signTypedData(ownerReleaseAuthorizationPayload(unsignedAuth));
  checkSession();

  const ownerAuthorization: OwnerReleaseAuthorization = { ...unsignedAuth, signature };
  const dbRow = serializeReleaseEnvelope(
    { ownerId: scope.ownerId, beneficiaryId: scope.beneficiaryId },
    context,
    sealedEnvelope,
    ownerAuthorization
  );

  let assetDescriptor: AssetReleaseDescriptor;
  if (asset.storage === 'encrypted_ipfs') {
    const fileRow = await readOwnerFileAsset(scope.ownerId, scope.vaultId, asset.id, signal);
    assetDescriptor = parseAssetReleaseDescriptor({
      category: fileRow.category,
      storageStatus: 'encrypted_ipfs',
      encryptedMetadata: fileRow.encrypted_metadata,
      ipfsCid: fileRow.ipfs_cid,
      encryptionIv: fileRow.encryption_iv,
      fileSizeBytes: fileRow.file_size_bytes,
    });
  } else {
    assetDescriptor = parseAssetReleaseDescriptor({
      category: asset.category,
      storageStatus: 'metadata_only',
      encryptedMetadata: asset.encrypted.metadata,
      ipfsCid: null,
      encryptionIv: null,
      fileSizeBytes: null,
    });
  }

  return {
    assetId: context.assetId,
    enrollmentGeneration: context.enrollmentGeneration,
    envelopeHash,
    dbRow,
    registrationProof: stored.registration,
    sealedEnvelope,
    ownerAuthorization,
    assetDescriptor,
  };
}

export async function submitPreparedRelease(params: {
  prepared: PreparedAssetRelease;
  releaseBaseUrl: string;
  client?: SupabaseClient | null;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<{ envelopeHash: string }> {
  const { prepared, releaseBaseUrl, client, signal, fetcher = fetch } = params;
  const response = await fetcher(`${releaseBaseUrl}/v1/release-envelopes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify({
      sealedEnvelope: prepared.sealedEnvelope,
      ownerAuthorization: prepared.ownerAuthorization,
      registrationProof: prepared.registrationProof,
      isShared: true,
      isDraft: false,
      assetDescriptor: prepared.assetDescriptor,
    }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  if (!response.ok) {
    const errBody = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
    throw new Error(
      errBody?.error?.message ?? 'Release service rejected the sealed envelope. Asset stays Key pending.'
    );
  }
  const confirmed = (await response.json()) as { envelopeHash?: string; status?: string };
  if (
    confirmed.status !== 'active' ||
    confirmed.envelopeHash?.toLowerCase() !== prepared.envelopeHash.toLowerCase()
  ) {
    throw new Error('Release service confirmation did not match this asset.');
  }

  if (client) {
    await persistReleaseEnvelopeRow(client, prepared.dbRow, signal);
  }
  return { envelopeHash: prepared.envelopeHash };
}

const RETIRE_GENERATION_TYPES = {
  RetireEnrollmentGeneration: [
    { name: 'vaultId', type: 'string' },
    { name: 'onChainVaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'issuedAt', type: 'uint64' },
  ],
};

/**
 * Optionally asks the configured local release service to retire all active envelopes
 * bound to a superseded enrollment generation. Even if unreachable, the release service
 * rejects stale envelopes at recovery/release time via chain checkpoint verification.
 */
export async function retireReleaseGeneration(params: {
  releaseBaseUrl: string;
  chainId: number;
  contractAddress: string;
  vaultId: string;
  onChainVaultId: string;
  ownerWallet: string;
  enrollmentGeneration: string;
  signTypedData: EnrollmentSigner;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<{ retired: number }> {
  const {
    releaseBaseUrl,
    chainId,
    contractAddress,
    vaultId,
    onChainVaultId,
    ownerWallet,
    enrollmentGeneration,
    signTypedData,
    signal,
    fetcher = fetch,
  } = params;
  const deployment = approvedDeployment(chainId, contractAddress);
  const owner = enrollmentAddress(ownerWallet);
  const issuedAt = currentUnixTime();
  const message = {
    vaultId: vaultId.toLowerCase(),
    onChainVaultId: onChainVaultId.toLowerCase(),
    owner,
    enrollmentGeneration: enrollmentGeneration.toLowerCase(),
    issuedAt,
  };
  const signature = await signTypedData({
    domain: releaseDomain(deployment.chainId, deployment.contractAddress),
    types: {
      EIP712Domain: [
        { name: 'name', type: 'string' },
        { name: 'version', type: 'string' },
        { name: 'chainId', type: 'uint256' },
        { name: 'verifyingContract', type: 'address' },
      ],
      ...RETIRE_GENERATION_TYPES,
    },
    primaryType: 'RetireEnrollmentGeneration',
    message,
  });
  signal.throwIfAborted();
  const response = await fetcher(`${releaseBaseUrl}/v1/retire-generation`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify({ ...message, signature }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]),
  });
  if (!response.ok) {
    throw new Error('Could not retire previous envelopes on the local release service.');
  }
  const body = (await response.json()) as { retired?: unknown };
  return { retired: typeof body.retired === 'number' ? body.retired : 0 };
}
