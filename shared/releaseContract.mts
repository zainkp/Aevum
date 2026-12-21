import { getAddress, keccak256, toUtf8Bytes, TypedDataEncoder, ZeroAddress, ZeroHash } from 'ethers';

export const RELEASE_ENVELOPE_VERSION = 1 as const;
export const RELEASE_KEY_ALGORITHM = 'RSA-OAEP-3072-SHA256' as const;
export const RELEASE_OUTER_ALGORITHM = 'AES-256-GCM' as const;
export const RELEASE_KEY_PURPOSE = 'beneficiary-key-release' as const;
export const RELEASE_MANIFEST_PURPOSE = 'beneficiary-recovery-manifest' as const;
export const RELEASE_REGISTRATION_PURPOSE = 'beneficiary-release-envelope' as const;
export const BENEFICIARY_ACCOUNT_LINK_PURPOSE = 'beneficiary-account-link' as const;
export const KEY_RELEASE_REQUEST_TTL_SECONDS = 300;
export const ACCOUNT_LINK_PROOF_TTL_SECONDS = 900;
export const DEFAULT_HARDHAT_CONFIRMATIONS = 3;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BYTES32_PATTERN = /^0x[\da-fA-F]{64}$/;
const ADDRESS_PATTERN = /^0x[\da-fA-F]{40}$/;
const SIGNATURE_PATTERN = /^0x[\da-fA-F]{130}$/;
const FINGERPRINT_PATTERN = /^[A-Za-z0-9+/]{43}=$/;
const BASE64_PATTERN = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

export interface ReleaseContext {
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  vaultId: string;
  assetId: string;
  owner: string;
  beneficiary: string;
  publicKeyFingerprint: string;
  enrollmentGeneration: string;
  registrationDigest: string;
  releaseKeyId: string;
  releaseKeyFingerprint: string;
}

export interface SealedEnvelopePayload {
  version: 1;
  outerAlgorithm: typeof RELEASE_KEY_ALGORITHM;
  innerAlgorithm: typeof RELEASE_OUTER_ALGORITHM;
  iv: string;
  sealedBeneficiaryDek: string;
  wrappedOuterKey: string;
}

export interface ReleaseKeyDescriptor {
  version: 1;
  releaseKeyId: string;
  releaseKeyFingerprint: string;
  algorithm: typeof RELEASE_KEY_ALGORITHM;
  publicKeySpki: string;
  chainId: number;
  contractAddress: string;
  confirmationsRequired: number;
}

export interface OwnerReleaseAuthorization extends ReleaseContext {
  version: 1;
  purpose: typeof RELEASE_REGISTRATION_PURPOSE;
  envelopeHash: string;
  issuedAt: number;
  signature: string;
}

export interface KeyReleaseRequest {
  version: 1;
  purpose: typeof RELEASE_KEY_PURPOSE;
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  vaultId: string;
  assetId: string;
  beneficiary: string;
  enrollmentGeneration: string;
  publicKeyFingerprint: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface EncryptedMetadataDescriptor {
  version: 1;
  iv: string;
  ciphertext: string;
}

export interface AssetReleaseDescriptor {
  category: string;
  storageStatus: 'metadata_only' | 'encrypted_ipfs';
  encryptedMetadata: EncryptedMetadataDescriptor;
  ipfsCid: string | null;
  encryptionIv: string | null;
  fileSizeBytes: number | null;
}

export interface RegisterReleaseEnvelopeBody {
  sealedEnvelope: SealedEnvelopePayload;
  ownerAuthorization: OwnerReleaseAuthorization;
  registrationProof: unknown;
  isShared: boolean;
  isDraft: boolean;
  assetDescriptor?: AssetReleaseDescriptor;
}

export interface RecoveryManifestRequest {
  version: 1;
  purpose: typeof RELEASE_MANIFEST_PURPOSE;
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  beneficiary: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface BeneficiaryAccountLinkProof {
  version: 1;
  purpose: typeof BENEFICIARY_ACCOUNT_LINK_PURPOSE;
  chainId: number;
  userId: string;
  beneficiary: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface AuthorizedRecoveryAsset {
  vaultId: string;
  assetId: string;
  onChainVaultId: string;
  owner: string;
  beneficiary: string;
  enrollmentGeneration: string;
  publicKeyFingerprint: string;
  registrationDigest: string;
  releaseKeyId: string;
  releaseKeyFingerprint: string;
  envelopeHash: string;
  sealedEnvelope: SealedEnvelopePayload;
  category: string;
  storageStatus: 'metadata_only' | 'encrypted_ipfs';
  encryptedMetadata: EncryptedMetadataDescriptor;
  ipfsCid: string | null;
  encryptionIv: string | null;
  fileSizeBytes: number | null;
}

export interface RecoveryManifestResponse {
  version: 1;
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  vaultId: string | null;
  beneficiary: string;
  claim: {
    blockNumber: number;
    blockHash: string;
    txHash: string;
    confirmations: number;
    requiredConfirmations: number;
  };
  assets: AuthorizedRecoveryAsset[];
}

export interface KeyReleaseResponse {
  version: 1;
  vaultId: string;
  assetId: string;
  enrollmentGeneration: string;
  publicKeyFingerprint: string;
  releaseKeyId: string;
  releaseKeyFingerprint: string;
  envelopeHash: string;
  outerKey: string;
  sealedEnvelope: SealedEnvelopePayload;
  claim: {
    blockNumber: number;
    blockHash: string;
    txHash: string;
    confirmations: number;
    requiredConfirmations: number;
  };
}

export const RELEASE_ENVELOPE_AUTH_TYPES = {
  ReleaseEnvelopeRegistration: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'string' },
    { name: 'assetId', type: 'string' },
    { name: 'onChainVaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'publicKeyFingerprint', type: 'string' },
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'registrationDigest', type: 'bytes32' },
    { name: 'releaseKeyId', type: 'string' },
    { name: 'releaseKeyFingerprint', type: 'string' },
    { name: 'envelopeHash', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
  ],
};

export const KEY_RELEASE_REQUEST_TYPES = {
  KeyReleaseRequest: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'string' },
    { name: 'assetId', type: 'string' },
    { name: 'onChainVaultId', type: 'bytes32' },
    { name: 'beneficiary', type: 'address' },
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'publicKeyFingerprint', type: 'string' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

export const RECOVERY_MANIFEST_REQUEST_TYPES = {
  RecoveryManifestRequest: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'onChainVaultId', type: 'bytes32' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

export const BENEFICIARY_ACCOUNT_LINK_TYPES = {
  BeneficiaryAccountLink: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'userId', type: 'string' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

export function hasExactFields<K extends string>(
  value: unknown,
  ...keys: K[]
): value is Record<K, unknown> {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key))
  );
}

export function normalizeUuid(value: unknown, label = 'identifier'): string {
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value.toLowerCase();
}

export function normalizeAddress(value: unknown, label = 'wallet address'): string {
  if (typeof value !== 'string' || !ADDRESS_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  const address = getAddress(value);
  if (address === ZeroAddress) {
    throw new Error(`Invalid ${label}.`);
  }
  return address;
}

export function normalizeBytes32(value: unknown, label = 'bytes32 value'): string {
  if (typeof value !== 'string' || !BYTES32_PATTERN.test(value) || value === ZeroHash) {
    throw new Error(`Invalid ${label}.`);
  }
  return value.toLowerCase();
}

export function normalizeSignature(value: unknown): string {
  if (typeof value !== 'string' || !SIGNATURE_PATTERN.test(value)) {
    throw new Error('Invalid EIP-712 signature.');
  }
  return value;
}

export function normalizeFingerprint(value: unknown, label = 'key fingerprint'): string {
  if (typeof value !== 'string' || !FINGERPRINT_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  return value;
}

function decodeStrictBase64Length(value: unknown, minBytes: number, maxBytes: number, label: string): string {
  if (typeof value !== 'string' || !value.length || !BASE64_PATTERN.test(value)) {
    throw new Error(`Invalid ${label}.`);
  }
  const padding = value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0;
  const byteLength = (value.length / 4) * 3 - padding;
  if (byteLength < minBytes || byteLength > maxBytes) {
    throw new Error(`Invalid ${label} length.`);
  }
  return value;
}

export function releaseDomain(chainId: number, contractAddress: string) {
  return {
    name: 'Aevum',
    version: '1',
    chainId,
    verifyingContract: normalizeAddress(contractAddress, 'contract address'),
  };
}

export function normalizeReleaseContext(input: ReleaseContext): ReleaseContext {
  if (!Number.isSafeInteger(input.chainId) || input.chainId < 1) {
    throw new Error('Invalid chain ID.');
  }
  if (typeof input.releaseKeyId !== 'string' || !/^[a-zA-Z0-9._-]{1,64}$/.test(input.releaseKeyId)) {
    throw new Error('Invalid release key identifier.');
  }
  const context: ReleaseContext = {
    chainId: input.chainId,
    contractAddress: normalizeAddress(input.contractAddress, 'contract address'),
    onChainVaultId: normalizeBytes32(input.onChainVaultId, 'on-chain vault ID'),
    vaultId: normalizeUuid(input.vaultId, 'vault ID'),
    assetId: normalizeUuid(input.assetId, 'asset ID'),
    owner: normalizeAddress(input.owner, 'owner wallet'),
    beneficiary: normalizeAddress(input.beneficiary, 'beneficiary wallet'),
    publicKeyFingerprint: normalizeFingerprint(input.publicKeyFingerprint, 'beneficiary key fingerprint'),
    enrollmentGeneration: normalizeUuid(input.enrollmentGeneration, 'enrollment generation'),
    registrationDigest: normalizeBytes32(input.registrationDigest, 'registration digest'),
    releaseKeyId: input.releaseKeyId,
    releaseKeyFingerprint: normalizeFingerprint(input.releaseKeyFingerprint, 'release key fingerprint'),
  };
  if (context.owner === context.beneficiary) {
    throw new Error('Owner and beneficiary wallets must differ.');
  }
  return context;
}

export function releaseContextTuple(context: ReleaseContext): (string | number)[] {
  const c = normalizeReleaseContext(context);
  return [
    c.chainId,
    c.contractAddress,
    c.onChainVaultId,
    c.vaultId,
    c.assetId,
    c.owner,
    c.beneficiary,
    c.publicKeyFingerprint,
    c.enrollmentGeneration,
    c.registrationDigest,
    c.releaseKeyId,
    c.releaseKeyFingerprint,
  ];
}

export function sealedEnvelopeAad(context: ReleaseContext): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify(['AEVUM', RELEASE_ENVELOPE_VERSION, RELEASE_REGISTRATION_PURPOSE, ...releaseContextTuple(context)])
  ) as Uint8Array<ArrayBuffer>;
}

export function outerKeyWrapLabel(context: ReleaseContext): Uint8Array<ArrayBuffer> {
  return new TextEncoder().encode(
    JSON.stringify(['AEVUM', RELEASE_ENVELOPE_VERSION, 'release-outer-key', ...releaseContextTuple(context)])
  ) as Uint8Array<ArrayBuffer>;
}

export function parseSealedEnvelope(value: unknown): SealedEnvelopePayload {
  if (
    !hasExactFields(
      value,
      'version',
      'outerAlgorithm',
      'innerAlgorithm',
      'iv',
      'sealedBeneficiaryDek',
      'wrappedOuterKey'
    )
  ) {
    throw new Error('Invalid sealed release envelope.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.outerAlgorithm !== RELEASE_KEY_ALGORITHM ||
    value.innerAlgorithm !== RELEASE_OUTER_ALGORITHM
  ) {
    throw new Error('Unsupported sealed release envelope version or algorithm.');
  }
  return {
    version: RELEASE_ENVELOPE_VERSION,
    outerAlgorithm: RELEASE_KEY_ALGORITHM,
    innerAlgorithm: RELEASE_OUTER_ALGORITHM,
    iv: decodeStrictBase64Length(value.iv, 12, 12, 'release IV'),
    sealedBeneficiaryDek: decodeStrictBase64Length(value.sealedBeneficiaryDek, 512, 2048, 'sealed beneficiary DEK'),
    wrappedOuterKey: decodeStrictBase64Length(value.wrappedOuterKey, 384, 384, 'wrapped outer key'),
  };
}

export function canonicalEnvelopeHash(sealed: SealedEnvelopePayload, context: ReleaseContext): string {
  const valid = parseSealedEnvelope(sealed);
  const c = normalizeReleaseContext(context);
  return keccak256(
    toUtf8Bytes(
      JSON.stringify([
        'AEVUM',
        RELEASE_ENVELOPE_VERSION,
        'release-envelope-hash',
        ...releaseContextTuple(c),
        valid.outerAlgorithm,
        valid.innerAlgorithm,
        valid.iv,
        valid.sealedBeneficiaryDek,
        valid.wrappedOuterKey,
      ])
    )
  ).toLowerCase();
}

export function ownerReleaseAuthorizationPayload(
  authorization: Omit<OwnerReleaseAuthorization, 'signature'>
) {
  const c = normalizeReleaseContext(authorization);
  if (
    authorization.version !== RELEASE_ENVELOPE_VERSION ||
    authorization.purpose !== RELEASE_REGISTRATION_PURPOSE ||
    typeof authorization.issuedAt !== 'number' ||
    !Number.isSafeInteger(authorization.issuedAt) ||
    authorization.issuedAt <= 0
  ) {
    throw new Error('Invalid owner release authorization.');
  }
  const message = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_REGISTRATION_PURPOSE,
    vaultId: c.vaultId,
    assetId: c.assetId,
    onChainVaultId: c.onChainVaultId,
    owner: c.owner,
    beneficiary: c.beneficiary,
    publicKeyFingerprint: c.publicKeyFingerprint,
    enrollmentGeneration: c.enrollmentGeneration,
    registrationDigest: c.registrationDigest,
    releaseKeyId: c.releaseKeyId,
    releaseKeyFingerprint: c.releaseKeyFingerprint,
    envelopeHash: normalizeBytes32(authorization.envelopeHash, 'envelope hash'),
    issuedAt: authorization.issuedAt,
  };
  return TypedDataEncoder.getPayload(
    releaseDomain(c.chainId, c.contractAddress),
    RELEASE_ENVELOPE_AUTH_TYPES,
    message
  );
}

export function parseOwnerReleaseAuthorization(value: unknown): OwnerReleaseAuthorization {
  if (
    !hasExactFields(
      value,
      'version',
      'purpose',
      'chainId',
      'contractAddress',
      'onChainVaultId',
      'vaultId',
      'assetId',
      'owner',
      'beneficiary',
      'publicKeyFingerprint',
      'enrollmentGeneration',
      'registrationDigest',
      'releaseKeyId',
      'releaseKeyFingerprint',
      'envelopeHash',
      'issuedAt',
      'signature'
    )
  ) {
    throw new Error('Invalid owner release authorization payload.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.purpose !== RELEASE_REGISTRATION_PURPOSE ||
    typeof value.issuedAt !== 'number' ||
    !Number.isSafeInteger(value.issuedAt) ||
    value.issuedAt <= 0
  ) {
    throw new Error('Invalid owner release authorization fields.');
  }
  const context = normalizeReleaseContext(value as unknown as ReleaseContext);
  return {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_REGISTRATION_PURPOSE,
    ...context,
    envelopeHash: normalizeBytes32(value.envelopeHash, 'envelope hash'),
    issuedAt: value.issuedAt,
    signature: normalizeSignature(value.signature),
  };
}

export function keyReleaseRequestPayload(request: Omit<KeyReleaseRequest, 'signature'>) {
  if (
    request.version !== RELEASE_ENVELOPE_VERSION ||
    request.purpose !== RELEASE_KEY_PURPOSE ||
    !Number.isSafeInteger(request.chainId) ||
    request.chainId < 1 ||
    typeof request.issuedAt !== 'number' ||
    typeof request.expiresAt !== 'number' ||
    !Number.isSafeInteger(request.issuedAt) ||
    !Number.isSafeInteger(request.expiresAt) ||
    request.issuedAt <= 0 ||
    request.expiresAt <= request.issuedAt ||
    request.expiresAt - request.issuedAt > KEY_RELEASE_REQUEST_TTL_SECONDS
  ) {
    throw new Error('Invalid key release request timing or version.');
  }
  const contractAddress = normalizeAddress(request.contractAddress, 'contract address');
  const message = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_KEY_PURPOSE,
    vaultId: normalizeUuid(request.vaultId, 'vault ID'),
    assetId: normalizeUuid(request.assetId, 'asset ID'),
    onChainVaultId: normalizeBytes32(request.onChainVaultId, 'on-chain vault ID'),
    beneficiary: normalizeAddress(request.beneficiary, 'beneficiary wallet'),
    enrollmentGeneration: normalizeUuid(request.enrollmentGeneration, 'enrollment generation'),
    publicKeyFingerprint: normalizeFingerprint(request.publicKeyFingerprint, 'beneficiary key fingerprint'),
    nonce: normalizeBytes32(request.nonce, 'request nonce'),
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  };
  return TypedDataEncoder.getPayload(
    releaseDomain(request.chainId, contractAddress),
    KEY_RELEASE_REQUEST_TYPES,
    message
  );
}

export function parseKeyReleaseRequest(value: unknown): KeyReleaseRequest {
  if (
    !hasExactFields(
      value,
      'version',
      'purpose',
      'chainId',
      'contractAddress',
      'onChainVaultId',
      'vaultId',
      'assetId',
      'beneficiary',
      'enrollmentGeneration',
      'publicKeyFingerprint',
      'nonce',
      'issuedAt',
      'expiresAt',
      'signature'
    )
  ) {
    throw new Error('Invalid key release request payload.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.purpose !== RELEASE_KEY_PURPOSE ||
    typeof value.chainId !== 'number' ||
    !Number.isSafeInteger(value.chainId) ||
    value.chainId < 1 ||
    typeof value.issuedAt !== 'number' ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.issuedAt) ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.issuedAt <= 0 ||
    value.expiresAt <= value.issuedAt ||
    value.expiresAt - value.issuedAt > KEY_RELEASE_REQUEST_TTL_SECONDS
  ) {
    throw new Error('Invalid key release request format or TTL.');
  }
  return {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_KEY_PURPOSE,
    chainId: value.chainId,
    contractAddress: normalizeAddress(value.contractAddress, 'contract address'),
    onChainVaultId: normalizeBytes32(value.onChainVaultId, 'on-chain vault ID'),
    vaultId: normalizeUuid(value.vaultId, 'vault ID'),
    assetId: normalizeUuid(value.assetId, 'asset ID'),
    beneficiary: normalizeAddress(value.beneficiary, 'beneficiary wallet'),
    enrollmentGeneration: normalizeUuid(value.enrollmentGeneration, 'enrollment generation'),
    publicKeyFingerprint: normalizeFingerprint(value.publicKeyFingerprint, 'beneficiary key fingerprint'),
    nonce: normalizeBytes32(value.nonce, 'request nonce'),
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
    signature: normalizeSignature(value.signature),
  };
}

export function parseReleaseKeyDescriptor(value: unknown): ReleaseKeyDescriptor {
  if (
    !hasExactFields(
      value,
      'version',
      'releaseKeyId',
      'releaseKeyFingerprint',
      'algorithm',
      'publicKeySpki',
      'chainId',
      'contractAddress',
      'confirmationsRequired'
    )
  ) {
    throw new Error('Invalid release key descriptor.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.algorithm !== RELEASE_KEY_ALGORITHM ||
    typeof value.releaseKeyId !== 'string' ||
    !/^[a-zA-Z0-9._-]{1,64}$/.test(value.releaseKeyId) ||
    typeof value.chainId !== 'number' ||
    !Number.isSafeInteger(value.chainId) ||
    value.chainId < 1 ||
    typeof value.confirmationsRequired !== 'number' ||
    !Number.isSafeInteger(value.confirmationsRequired) ||
    value.confirmationsRequired < 1
  ) {
    throw new Error('Unsupported release key descriptor.');
  }
  return {
    version: RELEASE_ENVELOPE_VERSION,
    releaseKeyId: value.releaseKeyId,
    releaseKeyFingerprint: normalizeFingerprint(value.releaseKeyFingerprint, 'release key fingerprint'),
    algorithm: RELEASE_KEY_ALGORITHM,
    publicKeySpki: decodeStrictBase64Length(value.publicKeySpki, 384, 512, 'release SPKI public key'),
    chainId: value.chainId,
    contractAddress: normalizeAddress(value.contractAddress, 'contract address'),
    confirmationsRequired: value.confirmationsRequired,
  };
}

export function parseAssetReleaseDescriptor(value: unknown): AssetReleaseDescriptor {
  if (
    !hasExactFields(
      value,
      'category',
      'storageStatus',
      'encryptedMetadata',
      'ipfsCid',
      'encryptionIv',
      'fileSizeBytes'
    )
  ) {
    throw new Error('Invalid asset release descriptor.');
  }
  if (typeof value.category !== 'string' || !value.category.trim() || value.category.length > 100) {
    throw new Error('Invalid asset category.');
  }
  if (!hasExactFields(value.encryptedMetadata, 'version', 'iv', 'ciphertext')) {
    throw new Error('Invalid encrypted metadata descriptor.');
  }
  const meta = value.encryptedMetadata;
  if (meta.version !== RELEASE_ENVELOPE_VERSION) {
    throw new Error('Unsupported encrypted metadata version.');
  }
  const metadataIv = decodeStrictBase64Length(meta.iv, 12, 12, 'metadata IV');
  decodeStrictBase64Length(meta.ciphertext, 17, 64 * 1024, 'encrypted metadata ciphertext');
  const encryptedMetadata: EncryptedMetadataDescriptor = {
    version: RELEASE_ENVELOPE_VERSION,
    iv: metadataIv,
    ciphertext: meta.ciphertext as string,
  };

  if (value.storageStatus === 'metadata_only') {
    if (value.ipfsCid !== null || value.encryptionIv !== null || value.fileSizeBytes !== null) {
      throw new Error('Metadata-only asset descriptor cannot include file fields.');
    }
    return {
      category: value.category,
      storageStatus: 'metadata_only',
      encryptedMetadata,
      ipfsCid: null,
      encryptionIv: null,
      fileSizeBytes: null,
    };
  }
  if (value.storageStatus === 'encrypted_ipfs') {
    if (
      typeof value.ipfsCid !== 'string' ||
      !/^[a-z0-9]{10,128}$/i.test(value.ipfsCid) ||
      typeof value.fileSizeBytes !== 'number' ||
      !Number.isInteger(value.fileSizeBytes) ||
      value.fileSizeBytes < 1 ||
      value.fileSizeBytes > 10 * 1024 * 1024
    ) {
      throw new Error('Invalid encrypted IPFS file descriptor.');
    }
    const fileIv = decodeStrictBase64Length(value.encryptionIv, 12, 12, 'file IV');
    if (fileIv === metadataIv) {
      throw new Error('File IV must differ from metadata IV.');
    }
    return {
      category: value.category,
      storageStatus: 'encrypted_ipfs',
      encryptedMetadata,
      ipfsCid: value.ipfsCid,
      encryptionIv: fileIv,
      fileSizeBytes: value.fileSizeBytes,
    };
  }
  throw new Error('Unsupported asset storage status.');
}

export function recoveryManifestRequestPayload(request: Omit<RecoveryManifestRequest, 'signature'>) {
  if (
    request.version !== RELEASE_ENVELOPE_VERSION ||
    request.purpose !== RELEASE_MANIFEST_PURPOSE ||
    !Number.isSafeInteger(request.chainId) ||
    request.chainId < 1 ||
    typeof request.issuedAt !== 'number' ||
    typeof request.expiresAt !== 'number' ||
    !Number.isSafeInteger(request.issuedAt) ||
    !Number.isSafeInteger(request.expiresAt) ||
    request.issuedAt <= 0 ||
    request.expiresAt <= request.issuedAt ||
    request.expiresAt - request.issuedAt > KEY_RELEASE_REQUEST_TTL_SECONDS
  ) {
    throw new Error('Invalid recovery manifest request timing or version.');
  }
  const contractAddress = normalizeAddress(request.contractAddress, 'contract address');
  const message = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_MANIFEST_PURPOSE,
    onChainVaultId: normalizeBytes32(request.onChainVaultId, 'on-chain vault ID'),
    beneficiary: normalizeAddress(request.beneficiary, 'beneficiary wallet'),
    nonce: normalizeBytes32(request.nonce, 'request nonce'),
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  };
  return TypedDataEncoder.getPayload(
    releaseDomain(request.chainId, contractAddress),
    RECOVERY_MANIFEST_REQUEST_TYPES,
    message
  );
}

export function parseRecoveryManifestRequest(value: unknown): RecoveryManifestRequest {
  if (
    !hasExactFields(
      value,
      'version',
      'purpose',
      'chainId',
      'contractAddress',
      'onChainVaultId',
      'beneficiary',
      'nonce',
      'issuedAt',
      'expiresAt',
      'signature'
    )
  ) {
    throw new Error('Invalid recovery manifest request payload.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.purpose !== RELEASE_MANIFEST_PURPOSE ||
    typeof value.chainId !== 'number' ||
    !Number.isSafeInteger(value.chainId) ||
    value.chainId < 1 ||
    typeof value.issuedAt !== 'number' ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.issuedAt) ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.issuedAt <= 0 ||
    value.expiresAt <= value.issuedAt ||
    value.expiresAt - value.issuedAt > KEY_RELEASE_REQUEST_TTL_SECONDS
  ) {
    throw new Error('Invalid recovery manifest request format or TTL.');
  }
  return {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_MANIFEST_PURPOSE,
    chainId: value.chainId,
    contractAddress: normalizeAddress(value.contractAddress, 'contract address'),
    onChainVaultId: normalizeBytes32(value.onChainVaultId, 'on-chain vault ID'),
    beneficiary: normalizeAddress(value.beneficiary, 'beneficiary wallet'),
    nonce: normalizeBytes32(value.nonce, 'request nonce'),
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
    signature: normalizeSignature(value.signature),
  };
}

export function accountLinkDomain(chainId: number) {
  return {
    name: 'Aevum',
    version: '1',
    chainId,
  };
}

export function beneficiaryAccountLinkPayload(
  proof: Omit<BeneficiaryAccountLinkProof, 'signature'>
) {
  if (
    proof.version !== RELEASE_ENVELOPE_VERSION ||
    proof.purpose !== BENEFICIARY_ACCOUNT_LINK_PURPOSE ||
    !Number.isSafeInteger(proof.chainId) ||
    proof.chainId < 1 ||
    typeof proof.issuedAt !== 'number' ||
    typeof proof.expiresAt !== 'number' ||
    !Number.isSafeInteger(proof.issuedAt) ||
    !Number.isSafeInteger(proof.expiresAt) ||
    proof.issuedAt <= 0 ||
    proof.expiresAt <= proof.issuedAt ||
    proof.expiresAt - proof.issuedAt > ACCOUNT_LINK_PROOF_TTL_SECONDS
  ) {
    throw new Error('Invalid beneficiary account link proof timing or version.');
  }
  const message = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: BENEFICIARY_ACCOUNT_LINK_PURPOSE,
    userId: normalizeUuid(proof.userId, 'account ID'),
    beneficiary: normalizeAddress(proof.beneficiary, 'beneficiary wallet'),
    nonce: normalizeBytes32(proof.nonce, 'link proof nonce'),
    issuedAt: proof.issuedAt,
    expiresAt: proof.expiresAt,
  };
  return TypedDataEncoder.getPayload(
    accountLinkDomain(proof.chainId),
    BENEFICIARY_ACCOUNT_LINK_TYPES,
    message
  );
}

export function parseBeneficiaryAccountLinkProof(value: unknown): BeneficiaryAccountLinkProof {
  if (
    !hasExactFields(
      value,
      'version',
      'purpose',
      'chainId',
      'userId',
      'beneficiary',
      'nonce',
      'issuedAt',
      'expiresAt',
      'signature'
    )
  ) {
    throw new Error('Invalid beneficiary account link proof payload.');
  }
  if (
    value.version !== RELEASE_ENVELOPE_VERSION ||
    value.purpose !== BENEFICIARY_ACCOUNT_LINK_PURPOSE ||
    typeof value.chainId !== 'number' ||
    !Number.isSafeInteger(value.chainId) ||
    value.chainId < 1 ||
    typeof value.issuedAt !== 'number' ||
    typeof value.expiresAt !== 'number' ||
    !Number.isSafeInteger(value.issuedAt) ||
    !Number.isSafeInteger(value.expiresAt) ||
    value.issuedAt <= 0 ||
    value.expiresAt <= value.issuedAt ||
    value.expiresAt - value.issuedAt > ACCOUNT_LINK_PROOF_TTL_SECONDS
  ) {
    throw new Error('Invalid beneficiary account link proof format or TTL.');
  }
  return {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: BENEFICIARY_ACCOUNT_LINK_PURPOSE,
    chainId: value.chainId,
    userId: normalizeUuid(value.userId, 'account ID'),
    beneficiary: normalizeAddress(value.beneficiary, 'beneficiary wallet'),
    nonce: normalizeBytes32(value.nonce, 'link proof nonce'),
    issuedAt: value.issuedAt,
    expiresAt: value.expiresAt,
    signature: normalizeSignature(value.signature),
  };
}
