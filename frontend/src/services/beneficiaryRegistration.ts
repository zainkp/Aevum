import { TypedDataEncoder, verifyTypedData } from 'ethers';
import { importBeneficiaryPublicKey, publicKeyFingerprint } from '../crypto/index.ts';
import { fields } from '../crypto/validation.ts';
import {
  currentUnixTime, enrollmentDigest, enrollmentDomain, requireCurrentInvitation, sameEnrollmentVault,
  verifyEnrollmentSignature, type EnrollmentInvitation, type EnrollmentSigner, type RegistrationInvitation,
} from './enrollmentInvitation.ts';
import type { BeneficiaryRegistrationProof } from './enrollmentRecoveryKit.ts';

const PURPOSE = 'beneficiary-public-key-registration';
export const MAX_REGISTRATION_BYTES = 8 * 1024;

export interface BeneficiaryRegistration {
  version: 1;
  purpose: typeof PURPOSE;
  invitation: RegistrationInvitation;
  invitationDigest: string;
  publicEncryptionKey: string;
  publicKeyFingerprint: string;
  issuedAt: number;
  expiresAt: number;
  signature: string;
}

const registrationTypes = {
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

function registrationMessage(registration: Omit<BeneficiaryRegistration, 'signature'>) {
  const { version, purpose, invitation, invitationDigest, publicKeyFingerprint, issuedAt, expiresAt } = registration;
  return { version, purpose, vaultId: invitation.vaultId, owner: invitation.owner, beneficiary: invitation.beneficiary,
    invitationNonce: invitation.nonce, invitationExpiresAt: invitation.expiresAt,
    invitationDigest, publicKeyFingerprint, issuedAt, expiresAt };
}

export function registrationDigest(registration: BeneficiaryRegistration) {
  return TypedDataEncoder.hash(enrollmentDomain(registration.invitation), registrationTypes, registrationMessage(registration));
}

async function registrationPublicKey(spki: string) {
  try {
    const key = await importBeneficiaryPublicKey(spki);
    return { key, fingerprint: await publicKeyFingerprint(key) };
  } catch {
    throw new Error('Invalid RSA public encryption key.');
  }
}

export async function createBeneficiaryRegistration(
  invitation: EnrollmentInvitation, verifiedKit: BeneficiaryRegistrationProof, sign: EnrollmentSigner,
  now = currentUnixTime()
): Promise<BeneficiaryRegistration> {
  const verified = verifyEnrollmentSignature(invitation);
  if (verified.version !== 2) throw new Error('Ask the owner for an invitation that supports public key registration.');
  requireCurrentInvitation(verified, now);
  if (!sameEnrollmentVault(verified, verifiedKit.invitation)) throw new Error('The kit belongs to a different vault or wallet.');
  const { fingerprint } = await registrationPublicKey(verifiedKit.publicEncryptionKey);
  if (fingerprint !== verifiedKit.manifest.publicKeyFingerprint) throw new Error('The verified kit fingerprint does not match its public key.');
  const unsigned: Omit<BeneficiaryRegistration, 'signature'> = {
    version: 1, purpose: PURPOSE, invitation: verified, invitationDigest: enrollmentDigest(verified),
    publicEncryptionKey: verifiedKit.publicEncryptionKey, publicKeyFingerprint: fingerprint,
    issuedAt: now, expiresAt: verified.expiresAt,
  };
  const signature = await sign(TypedDataEncoder.getPayload(enrollmentDomain(verified), registrationTypes, registrationMessage(unsigned)));
  return (await verifySignedRegistration({ ...unsigned, signature })).registration;
}

/** Authenticate a stored receipt independently of its current eligibility for initial import. */
export async function verifySignedRegistration(value: unknown) {
  const keys = ['version', 'purpose', 'invitation', 'invitationDigest', 'publicEncryptionKey',
    'publicKeyFingerprint', 'issuedAt', 'expiresAt', 'signature'] as const;
  let record: Record<typeof keys[number], unknown>;
  try {
    record = fields(value, ...keys);
  } catch {
    throw new Error('The registration file has missing or unsupported fields.');
  }
  const { issuedAt, expiresAt, signature, publicEncryptionKey, invitationDigest } = record;
  const invitation = verifyEnrollmentSignature(record.invitation);
  if (record.version !== 1 || record.purpose !== PURPOSE || invitation.version !== 2 ||
    typeof issuedAt !== 'number' || !Number.isSafeInteger(issuedAt) || issuedAt < invitation.issuedAt ||
    typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt) || expiresAt <= issuedAt || expiresAt > invitation.expiresAt ||
    typeof publicEncryptionKey !== 'string' || typeof signature !== 'string' || !/^0x[\da-fA-F]{130}$/.test(signature)) {
    throw new Error('Invalid registration format or validity period.');
  }
  if (typeof invitationDigest !== 'string' || invitationDigest !== enrollmentDigest(invitation)) {
    throw new Error('The registration invitation binding is invalid.');
  }
  const { key, fingerprint } = await registrationPublicKey(publicEncryptionKey);
  if (record.publicKeyFingerprint !== fingerprint) throw new Error('The public key fingerprint does not match.');
  const registration: BeneficiaryRegistration = {
    version: 1, purpose: PURPOSE, invitation, invitationDigest,
    publicEncryptionKey, publicKeyFingerprint: fingerprint, issuedAt, expiresAt, signature,
  };
  try {
    if (verifyTypedData(enrollmentDomain(invitation), registrationTypes, registrationMessage(registration), signature) === invitation.beneficiary) {
      return { registration, publicKey: key };
    }
  } catch {
    // Report a fixed error for structurally invalid signatures.
  }
  throw new Error('The beneficiary registration signature is invalid.');
}

export function requireCurrentRegistration(registration: BeneficiaryRegistration, now = currentUnixTime()) {
  requireCurrentInvitation(registration.invitation, now);
  if (registration.issuedAt > now || now >= registration.expiresAt) {
    throw new Error('The public key registration is expired or dated in the future.');
  }
}

export async function readRegistrationFile(file: File) {
  if (!file.size || file.size > MAX_REGISTRATION_BYTES) throw new Error('Select a registration JSON file up to 8 KiB.');
  let value: unknown;
  try {
    value = JSON.parse(await file.text());
  } catch {
    throw new Error('The registration file is invalid JSON.');
  }
  const { registration } = await verifySignedRegistration(value);
  requireCurrentRegistration(registration);
  return registration;
}
