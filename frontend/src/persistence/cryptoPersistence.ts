import {
  decodeBase64,
  exportBeneficiaryPublicKey,
  importBeneficiaryPublicKey,
  parseDekEnvelope,
  publicKeyFingerprint,
  type DekEnvelope,
  type EncryptedAsset,
  type EncryptedFile,
  type EncryptedMetadata,
  type OwnerKeyRecord,
} from '../crypto/index.ts';
import {
  canonicalEnvelopeHash,
  normalizeReleaseContext,
  parseSealedEnvelope,
  type OwnerReleaseAuthorization,
  type ReleaseContext,
  type SealedEnvelopePayload,
} from '../../../shared/releaseContract.mts';
import { parseKdfSalt } from '../crypto/kdf.ts';
import { check, fields, readBytes } from '../crypto/validation.ts';

// Column projections only. Other vault, beneficiary and asset fields stay with the caller.
export interface VaultEncryptionColumns {
  encryption_version: 1 | null;
  encryption_enabled_at: string | null;
  owner_key_record: OwnerKeyRecord | null;
}

export interface BeneficiaryEncryptionColumns {
  encryption_key_version: 1 | null;
  encryption_key_registered_at: string | null;
  wallet_address: string | null;
  public_encryption_key: string | null;
  public_key_fingerprint: string | null;
}

export interface AssetEncryptionColumns {
  encryption_version: 1 | null;
  encrypted_metadata: EncryptedMetadata | null;
  encrypted_dek_envelope: DekEnvelope | null;
  encryption_algorithm: string | null;
  encryption_iv: string | null;
  storage_status: string | null;
  ipfs_cid: string | null;
  file_size_bytes: number | null;
  share_with_beneficiary: boolean | null;
  title: string;
  description: string | null;
  note: string | null;
  file_name: string | null;
  file_size_label: string | null;
  file_mime_type: string | null;
}

function timestamp(value: unknown): string {
  check(typeof value === 'string' && Number.isFinite(Date.parse(value)));
  return value;
}

function base64(value: unknown, length: number): string {
  check(typeof value === 'string');
  readBytes(value, length);
  return value;
}

// Structural validation only. unlockOwnerKey authenticates the tag with the passphrase.
function ownerRecord(record: OwnerKeyRecord | null): OwnerKeyRecord {
  check(record);
  fields(record, 'version', 'purpose', 'algorithm', 'kdf', 'iv', 'tag');
  check(record.version === 1 && record.purpose === 'owner-key-check');
  check(record.algorithm === 'AES-256-GCM');
  parseKdfSalt(record.kdf);
  return {
    version: record.version,
    purpose: record.purpose,
    algorithm: record.algorithm,
    kdf: { ...record.kdf },
    iv: base64(record.iv, 12),
    tag: base64(record.tag, 16),
  };
}

export function serializeOwnerKeyRecord(record: OwnerKeyRecord, enabledAt: string) {
  return {
    encryption_version: 1,
    encryption_enabled_at: timestamp(enabledAt),
    owner_key_record: ownerRecord(record),
  } satisfies VaultEncryptionColumns;
}

export function deserializeOwnerKeyRecord(row: VaultEncryptionColumns): OwnerKeyRecord | null {
  if (row.encryption_version === null) {
    check(row.owner_key_record === null && row.encryption_enabled_at === null);
    return null;
  }
  check(row.encryption_version === 1);
  timestamp(row.encryption_enabled_at);
  return ownerRecord(row.owner_key_record);
}

export async function serializeBeneficiaryKey(
  publicKey: CryptoKey,
  walletAddress: string,
  registeredAt: string
) {
  check(typeof walletAddress === 'string' && walletAddress.trim().length > 0);
  return {
    encryption_key_version: 1,
    encryption_key_registered_at: timestamp(registeredAt),
    wallet_address: walletAddress,
    public_encryption_key: await exportBeneficiaryPublicKey(publicKey),
    public_key_fingerprint: await publicKeyFingerprint(publicKey),
  } satisfies BeneficiaryEncryptionColumns;
}

export async function deserializeBeneficiaryKey(
  row: BeneficiaryEncryptionColumns
): Promise<CryptoKey | null> {
  if (row.encryption_key_version === null) {
    check(row.public_key_fingerprint === null && row.encryption_key_registered_at === null);
    return null;
  }
  check(row.encryption_key_version === 1 && typeof row.public_encryption_key === 'string');
  check(typeof row.wallet_address === 'string' && row.wallet_address.trim().length > 0);
  timestamp(row.encryption_key_registered_at);
  const fingerprint = base64(row.public_key_fingerprint, 32);
  const key = await importBeneficiaryPublicKey(row.public_encryption_key);
  check((await publicKeyFingerprint(key)) === fingerprint);
  return key;
}

export const TAG_BYTES = 16;
export const MAX_FILE_BYTES = 10 * 1024 * 1024;
const REDACTED = {
  title: 'Encrypted asset',
  description: '',
  note: '',
  file_name: null,
  file_size_label: null,
  file_mime_type: null,
} as const;

function metadataRecord(value: unknown): EncryptedMetadata {
  const data = fields(value, 'version', 'iv', 'ciphertext');
  check(data.version === 1 && typeof data.ciphertext === 'string');
  // Even the shortest JSON value needs one byte in addition to the GCM tag.
  check(decodeBase64(data.ciphertext).length > TAG_BYTES);
  return { version: 1, iv: base64(data.iv, 12), ciphertext: data.ciphertext };
}

function assetEnvelope(value: unknown, shared: boolean | null): DekEnvelope {
  const envelope = parseDekEnvelope(value);
  check(!envelope.beneficiary || shared === true);
  return envelope;
}

function fileStorage(cid: unknown, iv: unknown, size: number | null, metadataIv: string) {
  check(typeof cid === 'string' && cid.trim().length > 0);
  if (size === null || !Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) {
    throw new Error('Version 1 storage requires a file size between 1 byte and 10 MiB.');
  }
  const fileIv = base64(iv, 12);
  check(fileIv !== metadataIv);
  return {
    storage_status: 'encrypted_ipfs',
    ipfs_cid: cid,
    encryption_iv: fileIv,
    file_size_bytes: size,
  } as const;
}

function serializeFile(file: EncryptedFile | undefined, cid: string | undefined, metadataIv: string) {
  if (file === undefined) {
    check(cid === undefined);
    return {
      storage_status: 'metadata_only',
      ipfs_cid: null,
      encryption_iv: null,
      file_size_bytes: null,
    } as const;
  }
  check(file.version === 1 && file.ciphertext instanceof Uint8Array);
  // Count original file bytes so a 10 MiB file still fits after GCM adds its tag.
  return fileStorage(cid, file.iv, file.ciphertext.byteLength - TAG_BYTES, metadataIv);
}

/** Produce only the SQL columns for a v1 write. File ciphertext stays external. */
export function serializeAssetEncryption(
  asset: EncryptedAsset,
  options: { shareWithBeneficiary: boolean; ipfsCid?: string }
) {
  if (!asset.metadata) throw new Error('Version 1 storage requires encrypted metadata.');
  const metadata = metadataRecord(asset.metadata);
  const { shareWithBeneficiary, ipfsCid } = options;
  check(typeof shareWithBeneficiary === 'boolean');
  return {
    ...REDACTED,
    encryption_version: 1,
    encryption_algorithm: 'AES-256-GCM',
    encrypted_metadata: metadata,
    encrypted_dek_envelope: assetEnvelope(asset.envelope, shareWithBeneficiary),
    share_with_beneficiary: shareWithBeneficiary,
    ...serializeFile(asset.file, ipfsCid, metadata.iv),
  } satisfies AssetEncryptionColumns;
}

/** Omit external bytes for a metadata read. Only a null version denotes a legacy row. */
export function deserializeAssetEncryption(
  row: AssetEncryptionColumns,
  fileCiphertext?: Uint8Array<ArrayBuffer>
): EncryptedAsset | null {
  if (row.encryption_version === null) {
    check(row.encrypted_metadata === null && fileCiphertext === undefined);
    return null;
  }
  check(row.encryption_version === 1 && row.encryption_algorithm === 'AES-256-GCM');
  for (const key of Object.keys(REDACTED) as (keyof typeof REDACTED)[]) {
    check(row[key] === REDACTED[key]);
  }
  const metadata = metadataRecord(row.encrypted_metadata);
  const envelope = assetEnvelope(row.encrypted_dek_envelope, row.share_with_beneficiary);
  if (row.storage_status === 'metadata_only') {
    check(row.ipfs_cid === null && row.encryption_iv === null && row.file_size_bytes === null);
    check(fileCiphertext === undefined);
    return { metadata, envelope };
  }
  check(row.storage_status === 'encrypted_ipfs');
  const storage = fileStorage(row.ipfs_cid, row.encryption_iv, row.file_size_bytes, metadata.iv);
  if (fileCiphertext === undefined) return { metadata, envelope };
  check(fileCiphertext instanceof Uint8Array);
  check(fileCiphertext.byteLength === storage.file_size_bytes + TAG_BYTES);
  return {
    metadata,
    envelope,
    file: { version: 1, iv: storage.encryption_iv, ciphertext: fileCiphertext },
  };
}

export interface ReleaseEnvelopeColumns {
  vault_id: string;
  asset_id: string;
  owner_id: string;
  beneficiary_id: string;
  enrollment_generation: string;
  status: 'active' | 'retired';
  release_version: 1;
  chain_id: number;
  contract_address: string;
  on_chain_vault_id: string;
  beneficiary_wallet: string;
  public_key_fingerprint: string;
  registration_digest: string;
  release_key_id: string;
  release_key_fingerprint: string;
  envelope_hash: string;
  sealed_envelope: SealedEnvelopePayload;
  owner_authorization: OwnerReleaseAuthorization;
}

export function serializeReleaseEnvelope(
  scope: { ownerId: string; beneficiaryId: string },
  context: ReleaseContext,
  sealedEnvelope: SealedEnvelopePayload,
  ownerAuthorization: OwnerReleaseAuthorization
): ReleaseEnvelopeColumns {
  const c = normalizeReleaseContext(context);
  const sealed = parseSealedEnvelope(sealedEnvelope);
  const hash = canonicalEnvelopeHash(sealed, c);
  check(ownerAuthorization.envelopeHash === hash);
  check(ownerAuthorization.vaultId === c.vaultId && ownerAuthorization.assetId === c.assetId);
  check(ownerAuthorization.enrollmentGeneration === c.enrollmentGeneration);
  check(ownerAuthorization.beneficiary === c.beneficiary && ownerAuthorization.owner === c.owner);
  check(ownerAuthorization.publicKeyFingerprint === c.publicKeyFingerprint);
  check(ownerAuthorization.releaseKeyId === c.releaseKeyId && ownerAuthorization.releaseKeyFingerprint === c.releaseKeyFingerprint);
  // Ensure no raw beneficiary-wrapped DEK field leaked into sealedEnvelope.
  check(!('wrappedDek' in sealed));
  return {
    vault_id: c.vaultId,
    asset_id: c.assetId,
    owner_id: scope.ownerId.toLowerCase(),
    beneficiary_id: scope.beneficiaryId.toLowerCase(),
    enrollment_generation: c.enrollmentGeneration,
    status: 'active',
    release_version: 1,
    chain_id: c.chainId,
    contract_address: c.contractAddress,
    on_chain_vault_id: c.onChainVaultId,
    beneficiary_wallet: c.beneficiary,
    public_key_fingerprint: c.publicKeyFingerprint,
    registration_digest: c.registrationDigest,
    release_key_id: c.releaseKeyId,
    release_key_fingerprint: c.releaseKeyFingerprint,
    envelope_hash: hash,
    sealed_envelope: sealed,
    owner_authorization: ownerAuthorization,
  };
}

export function deserializeReleaseEnvelope(row: ReleaseEnvelopeColumns) {
  check(row.release_version === 1);
  check(row.status === 'active' || row.status === 'retired');
  const context = normalizeReleaseContext({
    chainId: row.chain_id,
    contractAddress: row.contract_address,
    onChainVaultId: row.on_chain_vault_id,
    vaultId: row.vault_id,
    assetId: row.asset_id,
    owner: row.owner_authorization.owner,
    beneficiary: row.beneficiary_wallet,
    publicKeyFingerprint: row.public_key_fingerprint,
    enrollmentGeneration: row.enrollment_generation,
    registrationDigest: row.registration_digest,
    releaseKeyId: row.release_key_id,
    releaseKeyFingerprint: row.release_key_fingerprint,
  });
  const sealedEnvelope = parseSealedEnvelope(row.sealed_envelope);
  const expectedHash = canonicalEnvelopeHash(sealedEnvelope, context);
  check(row.envelope_hash.toLowerCase() === expectedHash);
  check(row.owner_authorization.envelopeHash.toLowerCase() === expectedHash);
  return {
    context,
    sealedEnvelope,
    envelopeHash: expectedHash,
    status: row.status,
    ownerAuthorization: row.owner_authorization,
  };
}
