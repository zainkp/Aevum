import { getAddress, TypedDataEncoder, verifyTypedData, ZeroAddress, ZeroHash } from 'ethers';

export const ACCOUNT_LINK_PROOF_PURPOSE = 'beneficiary-account-link';
export const ACCOUNT_LINK_CHALLENGE_TTL_SECONDS = 300;
export const ACCOUNT_LINK_PROOF_TTL_SECONDS = 900;
const INVITATION_PURPOSE = 'beneficiary-enrollment';
const REGISTRATION_PURPOSE = 'beneficiary-public-key-registration';
const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const LOWER_BYTES32_PATTERN = /^0x[0-9a-f]{64}$/;
const HEX_BYTES32_PATTERN = /^0x[0-9a-fA-F]{64}$/;
const ADDRESS_PATTERN = /^0x[0-9a-fA-F]{40}$/;
const SIGNATURE_PATTERN = /^0x[0-9a-fA-F]{130}$/;

export interface BeneficiaryAccountLinkProof {
  version: 1;
  purpose: typeof ACCOUNT_LINK_PROOF_PURPOSE;
  chainId: number;
  userId: string;
  beneficiary: string;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface BeneficiaryLinkChallengeRequest {
  action: 'challenge';
  beneficiaryWallet: string;
  chainId: number;
}

export interface RegistrationCandidateRow {
  id: string;
  vault_id: string;
  owner_id: string;
  wallet_address: string | null;
  enrollment_generation: string;
  encryption_key_version: number | null;
  encryption_key_registered_at: string | null;
  public_encryption_key?: string | null;
  public_key_fingerprint: string | null;
  registration_proof: unknown;
  vault?: {
    id: string;
    owner_id: string;
    owner_wallet_address?: string | null;
    chain_id: number | null;
    contract_address: string | null;
    on_chain_vault_id: string | null;
  } | null;
}

const BENEFICIARY_ACCOUNT_LINK_TYPES = {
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

const REGISTRATION_INVITATION_TYPES = {
  EnrollmentInvitation: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'designationBlock', type: 'uint64' },
    { name: 'designationBlockHash', type: 'bytes32' },
  ],
};

const BENEFICIARY_REGISTRATION_TYPES = {
  BeneficiaryRegistration: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'invitationNonce', type: 'bytes32' },
    { name: 'invitationExpiresAt', type: 'uint64' },
    { name: 'invitationDigest', type: 'bytes32' },
    { name: 'publicKeyFingerprint', type: 'string' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

function hasExactKeys<K extends string>(
  value: unknown,
  ...keys: K[]
): value is Record<K, unknown> {
  return value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

function normalizeAddress(value: unknown): string | null {
  if (typeof value !== 'string' || !ADDRESS_PATTERN.test(value)) return null;
  try {
    const checksummed = getAddress(value);
    return checksummed === ZeroAddress ? null : checksummed;
  } catch {
    return null;
  }
}

export function isValidUuid(value: unknown): value is string {
  return typeof value === 'string' && UUID_PATTERN.test(value);
}

export function isValidDigest(value: unknown): value is string {
  return typeof value === 'string' && HEX_BYTES32_PATTERN.test(value) &&
    value.toLowerCase() !== ZeroHash;
}

export function parseChainId(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 9_999_999_999) {
    return null;
  }
  return value;
}

export function parseChallengeRequest(value: unknown): BeneficiaryLinkChallengeRequest | null {
  if (!hasExactKeys(value, 'action', 'beneficiaryWallet', 'chainId')) {
    return null;
  }
  if (value.action !== 'challenge') {
    return null;
  }
  const beneficiaryWallet = normalizeAddress(value.beneficiaryWallet);
  const chainId = parseChainId(value.chainId);
  if (!beneficiaryWallet || !chainId) {
    return null;
  }
  return {
    action: 'challenge',
    beneficiaryWallet,
    chainId,
  };
}

export function parseWalletLinkProof(value: unknown): BeneficiaryAccountLinkProof | null {
  if (
    !hasExactKeys(
      value,
      'version',
      'purpose',
      'chainId',
      'userId',
      'beneficiary',
      'nonce',
      'issuedAt',
      'expiresAt',
      'signature',
    )
  ) {
    return null;
  }
  const {
    version,
    purpose,
    chainId,
    userId,
    beneficiary,
    nonce,
    issuedAt,
    expiresAt,
    signature,
  } = value;
  const normalizedBeneficiary = normalizeAddress(beneficiary);
  if (
    version !== 1 ||
    purpose !== ACCOUNT_LINK_PROOF_PURPOSE ||
    typeof chainId !== 'number' ||
    !Number.isSafeInteger(chainId) ||
    chainId < 1 ||
    chainId > 9_999_999_999 ||
    typeof userId !== 'string' ||
    !UUID_PATTERN.test(userId) ||
    !normalizedBeneficiary ||
    typeof nonce !== 'string' ||
    !LOWER_BYTES32_PATTERN.test(nonce) ||
    nonce === ZeroHash ||
    typeof issuedAt !== 'number' ||
    !Number.isSafeInteger(issuedAt) ||
    issuedAt <= 0 ||
    issuedAt > 999_999_999_999 ||
    typeof expiresAt !== 'number' ||
    !Number.isSafeInteger(expiresAt) ||
    expiresAt <= issuedAt ||
    expiresAt > 999_999_999_999 ||
    typeof signature !== 'string' ||
    !SIGNATURE_PATTERN.test(signature)
  ) {
    return null;
  }
  return {
    version: 1,
    purpose: ACCOUNT_LINK_PROOF_PURPOSE,
    chainId,
    userId: userId.toLowerCase(),
    beneficiary: normalizedBeneficiary,
    nonce,
    issuedAt,
    expiresAt,
    signature,
  };
}

export function verifyWalletLinkProof(
  proof: BeneficiaryAccountLinkProof,
  authenticatedUserId: string,
  nowSeconds: number,
): boolean {
  if (proof.userId !== authenticatedUserId.toLowerCase()) return false;
  if (
    proof.issuedAt > nowSeconds + 30 ||
    nowSeconds >= proof.expiresAt ||
    proof.expiresAt - proof.issuedAt > ACCOUNT_LINK_PROOF_TTL_SECONDS
  ) {
    return false;
  }

  try {
    const recovered = verifyTypedData(
      { name: 'Aevum', version: '1', chainId: proof.chainId },
      BENEFICIARY_ACCOUNT_LINK_TYPES,
      {
        version: proof.version,
        purpose: proof.purpose,
        userId: proof.userId,
        beneficiary: proof.beneficiary,
        nonce: proof.nonce,
        issuedAt: proof.issuedAt,
        expiresAt: proof.expiresAt,
      },
      proof.signature,
    );
    return getAddress(recovered) === getAddress(proof.beneficiary);
  } catch {
    return false;
  }
}

async function computeSpkiFingerprint(spkiBase64: string): Promise<string | null> {
  if (typeof spkiBase64 !== 'string' || spkiBase64.length < 300 || spkiBase64.length > 900) {
    return null;
  }
  try {
    const binary = atob(spkiBase64);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) {
      bytes[i] = binary.charCodeAt(i);
    }
    if (bytes.length < 384 || bytes.length > 512) return null;
    const key = await crypto.subtle.importKey(
      'spki',
      bytes,
      { name: 'RSA-OAEP', hash: 'SHA-256' },
      true,
      ['wrapKey'],
    );
    const algo = key.algorithm as RsaHashedKeyAlgorithm;
    const exponent = algo.publicExponent;
    if (
      algo.modulusLength !== 3072 ||
      algo.hash.name !== 'SHA-256' ||
      exponent.length !== 3 ||
      exponent[0] !== 1 ||
      exponent[1] !== 0 ||
      exponent[2] !== 1
    ) {
      return null;
    }
    const exported = new Uint8Array(await crypto.subtle.exportKey('spki', key));
    if (exported.length !== bytes.length) return null;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', exported));
    let digestBinary = '';
    for (let i = 0; i < digest.length; i += 1) {
      digestBinary += String.fromCharCode(digest[i]);
    }
    return btoa(digestBinary);
  } catch {
    return null;
  }
}

export async function verifyCandidateRegistrationProof(
  row: RegistrationCandidateRow,
  beneficiaryWallet: string,
): Promise<boolean> {
  if (
    row.encryption_key_version !== 1 ||
    typeof row.encryption_key_registered_at !== 'string' ||
    !Number.isFinite(Date.parse(row.encryption_key_registered_at)) ||
    typeof row.wallet_address !== 'string' ||
    row.wallet_address.toLowerCase() !== beneficiaryWallet.toLowerCase()
  ) {
    return false;
  }

  if (
    !hasExactKeys(
      row.registration_proof,
      'version',
      'purpose',
      'invitation',
      'invitationDigest',
      'publicEncryptionKey',
      'publicKeyFingerprint',
      'issuedAt',
      'expiresAt',
      'signature',
    )
  ) {
    return false;
  }

  const reg = row.registration_proof;
  if (
    reg.version !== 1 ||
    reg.purpose !== REGISTRATION_PURPOSE ||
    typeof reg.issuedAt !== 'number' ||
    !Number.isSafeInteger(reg.issuedAt) ||
    typeof reg.expiresAt !== 'number' ||
    !Number.isSafeInteger(reg.expiresAt) ||
    reg.expiresAt <= reg.issuedAt ||
    typeof reg.publicEncryptionKey !== 'string' ||
    typeof reg.publicKeyFingerprint !== 'string' ||
    typeof reg.invitationDigest !== 'string' ||
    !HEX_BYTES32_PATTERN.test(reg.invitationDigest) ||
    typeof reg.signature !== 'string' ||
    !SIGNATURE_PATTERN.test(reg.signature)
  ) {
    return false;
  }

  if (
    row.public_encryption_key !== undefined &&
    row.public_encryption_key !== null &&
    row.public_encryption_key !== reg.publicEncryptionKey
  ) {
    return false;
  }

  if (
    row.public_key_fingerprint !== null &&
    row.public_key_fingerprint !== reg.publicKeyFingerprint
  ) {
    return false;
  }

  if (
    !hasExactKeys(
      reg.invitation,
      'version',
      'purpose',
      'chainId',
      'contractAddress',
      'vaultId',
      'owner',
      'beneficiary',
      'nonce',
      'issuedAt',
      'expiresAt',
      'signature',
      'enrollmentGeneration',
      'designationBlock',
      'designationBlockHash',
    )
  ) {
    return false;
  }

  const inv = reg.invitation;
  const owner = normalizeAddress(inv.owner);
  const invBeneficiary = normalizeAddress(inv.beneficiary);
  const contractAddress = normalizeAddress(inv.contractAddress);
  if (
    inv.version !== 2 ||
    inv.purpose !== INVITATION_PURPOSE ||
    typeof inv.chainId !== 'number' ||
    !Number.isSafeInteger(inv.chainId) ||
    inv.chainId < 1 ||
    !contractAddress ||
    !isValidDigest(inv.vaultId) ||
    !owner ||
    !invBeneficiary ||
    owner === invBeneficiary ||
    invBeneficiary.toLowerCase() !== beneficiaryWallet.toLowerCase() ||
    !isValidDigest(inv.nonce) ||
    typeof inv.issuedAt !== 'number' ||
    !Number.isSafeInteger(inv.issuedAt) ||
    inv.issuedAt <= 0 ||
    typeof inv.expiresAt !== 'number' ||
    !Number.isSafeInteger(inv.expiresAt) ||
    inv.expiresAt - inv.issuedAt !== INVITATION_LIFETIME_SECONDS ||
    !isValidUuid(inv.enrollmentGeneration) ||
    inv.enrollmentGeneration !== row.enrollment_generation ||
    typeof inv.designationBlock !== 'number' ||
    !Number.isSafeInteger(inv.designationBlock) ||
    inv.designationBlock < 0 ||
    !isValidDigest(inv.designationBlockHash) ||
    typeof inv.signature !== 'string' ||
    !SIGNATURE_PATTERN.test(inv.signature) ||
    reg.issuedAt < inv.issuedAt ||
    reg.expiresAt > inv.expiresAt
  ) {
    return false;
  }

  if (row.vault) {
    if (row.vault.id !== row.vault_id || row.vault.owner_id !== row.owner_id) {
      return false;
    }
    if (row.vault.chain_id !== null && row.vault.chain_id !== inv.chainId) {
      return false;
    }
    if (
      row.vault.contract_address !== null &&
      row.vault.contract_address.toLowerCase() !== contractAddress.toLowerCase()
    ) {
      return false;
    }
    if (
      row.vault.owner_wallet_address !== undefined &&
      row.vault.owner_wallet_address !== null &&
      row.vault.owner_wallet_address.trim().length > 0 &&
      row.vault.owner_wallet_address.trim().toLowerCase() !== owner.toLowerCase()
    ) {
      return false;
    }
    if (
      row.vault.on_chain_vault_id !== null &&
      row.vault.on_chain_vault_id.toLowerCase() !== inv.vaultId.toLowerCase()
    ) {
      return false;
    }
  }

  const computedFingerprint = await computeSpkiFingerprint(reg.publicEncryptionKey);
  if (!computedFingerprint || computedFingerprint !== reg.publicKeyFingerprint) {
    return false;
  }

  const domain = {
    name: 'Aevum',
    version: '1',
    chainId: inv.chainId,
    verifyingContract: contractAddress,
  };
  const invitationPayload = {
    version: 2,
    purpose: INVITATION_PURPOSE,
    chainId: inv.chainId,
    contractAddress,
    vaultId: inv.vaultId.toLowerCase(),
    owner,
    beneficiary: invBeneficiary,
    nonce: inv.nonce.toLowerCase(),
    issuedAt: inv.issuedAt,
    expiresAt: inv.expiresAt,
    enrollmentGeneration: inv.enrollmentGeneration,
    designationBlock: inv.designationBlock,
    designationBlockHash: inv.designationBlockHash.toLowerCase(),
  };

  try {
    const recoveredOwner = verifyTypedData(
      domain,
      REGISTRATION_INVITATION_TYPES,
      invitationPayload,
      inv.signature,
    );
    if (getAddress(recoveredOwner) !== owner) return false;

    const expectedDigest = TypedDataEncoder.hash(
      domain,
      REGISTRATION_INVITATION_TYPES,
      invitationPayload,
    );
    if (expectedDigest.toLowerCase() !== reg.invitationDigest.toLowerCase()) {
      return false;
    }

    const recoveredBeneficiary = verifyTypedData(
      domain,
      BENEFICIARY_REGISTRATION_TYPES,
      {
        version: 1,
        purpose: REGISTRATION_PURPOSE,
        vaultId: invitationPayload.vaultId,
        owner,
        beneficiary: invBeneficiary,
        invitationNonce: invitationPayload.nonce,
        invitationExpiresAt: invitationPayload.expiresAt,
        invitationDigest: reg.invitationDigest.toLowerCase(),
        publicKeyFingerprint: reg.publicKeyFingerprint,
        issuedAt: reg.issuedAt,
        expiresAt: reg.expiresAt,
      },
      reg.signature,
    );
    return getAddress(recoveredBeneficiary) === invBeneficiary;
  } catch {
    return false;
  }
}
