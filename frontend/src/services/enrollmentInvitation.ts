import { getAddress, hexlify, TypedDataEncoder, verifyTypedData, ZeroAddress, ZeroHash } from 'ethers';
import { getAevumVaultAddress } from '../contracts/aevumVault.ts';
import { randomBytes } from '../crypto/index.ts';
import { fields } from '../crypto/validation.ts';

export const INVITATION_LIFETIME_SECONDS = 7 * 24 * 60 * 60;
const PURPOSE = 'beneficiary-enrollment';
const FRAGMENT_PREFIX = '#invitation=';

export interface EnrollmentVault {
  chainId: number;
  contractAddress: string;
  vaultId: string;
  owner: string;
  beneficiary: string;
}

interface InvitationFields extends EnrollmentVault {
  purpose: typeof PURPOSE;
  nonce: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

export interface EnrollmentDesignation {
  enrollmentGeneration: string;
  designationBlock: number;
  designationBlockHash: string;
}

export type RegistrationInvitation = InvitationFields & EnrollmentDesignation & { version: 2 };
export type EnrollmentInvitation = (InvitationFields & { version: 1 }) | RegistrationInvitation;

export type EnrollmentSigner = (payload: ReturnType<typeof TypedDataEncoder.getPayload>) => Promise<string>;

const invitationTypes = {
  EnrollmentInvitation: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

const registrationInvitationTypes = {
  EnrollmentInvitation: [...invitationTypes.EnrollmentInvitation,
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'designationBlock', type: 'uint64' },
    { name: 'designationBlockHash', type: 'bytes32' },
  ],
};

export function validEnrollmentGeneration(value: unknown): value is string {
  return typeof value === 'string' && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(value);
}

function designationFields(value: Record<keyof EnrollmentDesignation, unknown>): EnrollmentDesignation {
  if (!validEnrollmentGeneration(value.enrollmentGeneration) || typeof value.designationBlock !== 'number' ||
      !Number.isSafeInteger(value.designationBlock) || value.designationBlock < 0) {
    throw new Error('The enrollment designation is invalid.');
  }
  return { enrollmentGeneration: value.enrollmentGeneration, designationBlock: value.designationBlock,
    designationBlockHash: bytes32(value.designationBlockHash) };
}

export function enrollmentDomain(vault: EnrollmentVault) {
  return { name: 'Aevum', version: '1', chainId: vault.chainId, verifyingContract: vault.contractAddress };
}

export function currentUnixTime() {
  return Math.floor(Date.now() / 1000);
}

export function enrollmentAddress(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[\da-fA-F]{40}$/.test(value)) throw new Error('Invalid wallet address.');
  const address = getAddress(value);
  if (address === ZeroAddress) throw new Error('Invalid wallet address.');
  return address;
}

function bytes32(value: unknown): string {
  if (typeof value !== 'string' || !/^0x[\da-fA-F]{64}$/.test(value) || value === ZeroHash) {
    throw new Error('Invalid enrollment identifier.');
  }
  return value.toLowerCase();
}

export function approvedDeployment(chainId: unknown, contractAddress: unknown) {
  if (typeof chainId !== 'number' || !Number.isSafeInteger(chainId) || chainId < 1) {
    throw new Error('The enrollment network is unsupported.');
  }
  const approved = getAevumVaultAddress(chainId);
  if (!approved || typeof contractAddress !== 'string' || approved.toLowerCase() !== contractAddress.toLowerCase()) {
    throw new Error('The enrollment contract is unsupported.');
  }
  return { chainId, contractAddress: getAddress(approved) };
}

export function sameEnrollmentVault(a: EnrollmentVault, b: EnrollmentVault): boolean {
  return a.chainId === b.chainId && a.contractAddress === b.contractAddress && a.vaultId === b.vaultId &&
    a.owner === b.owner && a.beneficiary === b.beneficiary;
}

export function enrollmentDigest(invitation: EnrollmentInvitation): string {
  const types = invitation.version === 2 ? registrationInvitationTypes : invitationTypes;
  return TypedDataEncoder.hash(enrollmentDomain(invitation), types, invitation);
}

export function verifyEnrollmentSignature(value: unknown): EnrollmentInvitation {
  const keys = ['version', 'purpose', 'chainId', 'contractAddress', 'vaultId', 'owner',
    'beneficiary', 'nonce', 'issuedAt', 'expiresAt', 'signature'] as const;
  const version = (value as { version?: unknown } | null)?.version;
  const designation = version === 2 ? designationFields(fields(value, ...keys,
    'enrollmentGeneration', 'designationBlock', 'designationBlockHash')) : null;
  const data = designation ? value as Record<typeof keys[number], unknown> : fields(value, ...keys);
  const { issuedAt, expiresAt, signature } = data;
  if ((version !== 1 && version !== 2) || data.purpose !== PURPOSE || typeof issuedAt !== 'number' ||
      typeof expiresAt !== 'number' || !Number.isSafeInteger(issuedAt) || !Number.isSafeInteger(expiresAt) ||
      issuedAt <= 0 || expiresAt - issuedAt !== INVITATION_LIFETIME_SECONDS ||
      typeof signature !== 'string' || !/^0x[\da-fA-F]{130}$/.test(signature)) {
    throw new Error('The enrollment invitation is malformed or uses an unsupported format.');
  }
  const common: InvitationFields = {
    purpose: PURPOSE, ...approvedDeployment(data.chainId, data.contractAddress),
    vaultId: bytes32(data.vaultId), owner: enrollmentAddress(data.owner), beneficiary: enrollmentAddress(data.beneficiary),
    nonce: bytes32(data.nonce), issuedAt, expiresAt, signature,
  };
  const invitation: EnrollmentInvitation = designation ? { ...common, ...designation, version: 2 } : { ...common, version: 1 };
  if (invitation.owner === invitation.beneficiary) throw new Error('Choose a different beneficiary wallet.');
  try {
    const types = designation ? registrationInvitationTypes : invitationTypes;
    if (verifyTypedData(enrollmentDomain(invitation), types, invitation, signature) === invitation.owner) {
      return invitation;
    }
  } catch {
    // Report a fixed message for invalid signatures and wallet errors.
  }
  throw new Error('The vault owner’s invitation signature is invalid.');
}

export function requireCurrentInvitation(invitation: EnrollmentInvitation, now = currentUnixTime()) {
  if (invitation.issuedAt > now) throw new Error('The enrollment invitation is dated in the future.');
  if (now >= invitation.expiresAt) throw new Error('The enrollment invitation has expired. Ask the owner for a new link.');
}

export async function createEnrollmentInvitation(
  vault: EnrollmentVault, sign: EnrollmentSigner, now = currentUnixTime(), designation?: EnrollmentDesignation
): Promise<EnrollmentInvitation> {
  const invitation = {
    ...approvedDeployment(vault.chainId, vault.contractAddress), vaultId: bytes32(vault.vaultId),
    owner: enrollmentAddress(vault.owner), beneficiary: enrollmentAddress(vault.beneficiary),
    version: designation ? 2 : 1, purpose: PURPOSE, nonce: hexlify(randomBytes(32)), issuedAt: now,
    expiresAt: now + INVITATION_LIFETIME_SECONDS,
    ...(designation && designationFields({ ...designation })),
  };
  if (invitation.owner === invitation.beneficiary) throw new Error('Choose a different beneficiary wallet.');
  const types = designation ? registrationInvitationTypes : invitationTypes;
  const signature = await sign(TypedDataEncoder.getPayload(enrollmentDomain(invitation), types, invitation));
  return verifyEnrollmentSignature({ ...invitation, signature });
}

export function enrollmentLink(invitation: EnrollmentInvitation, origin: string): string {
  const url = new URL('/enroll', origin);
  url.hash = FRAGMENT_PREFIX + encodeURIComponent(JSON.stringify(invitation));
  return url.href;
}

export function readEnrollmentLink(hash: string): EnrollmentInvitation {
  if (!hash.startsWith(FRAGMENT_PREFIX) || hash.length > 4096) throw new Error('Open the enrollment link from your vault owner.');
  let value: unknown;
  try {
    value = JSON.parse(decodeURIComponent(hash.slice(FRAGMENT_PREFIX.length)));
  } catch {
    throw new Error('The enrollment link is malformed.');
  }
  const invitation = verifyEnrollmentSignature(value);
  requireCurrentInvitation(invitation);
  return invitation;
}
