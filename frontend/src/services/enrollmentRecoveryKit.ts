import { id, TypedDataEncoder, verifyTypedData } from 'ethers';
import {
  createBeneficiaryRecoveryKit, exportBeneficiaryPublicKey, importBeneficiaryPublicKey,
  importBeneficiaryRecoveryKit, publicKeyFingerprint, type RecoveryKit,
} from '../crypto/index.ts';
import { fields, readBytes } from '../crypto/validation.ts';
import {
  enrollmentDigest, enrollmentDomain, sameEnrollmentVault, verifyEnrollmentSignature,
  type EnrollmentInvitation, type EnrollmentSigner, type EnrollmentVault,
} from './enrollmentInvitation.ts';

const PURPOSE = 'beneficiary-recovery-kit';
export const MAX_ENROLLMENT_KIT_BYTES = 16 * 1024;

export interface RecoveryKitManifest {
  version: 1;
  purpose: typeof PURPOSE;
  vaultId: string;
  beneficiary: string;
  invitationDigest: string;
  publicKeyFingerprint: string;
  encryptedKitHash: string;
}

/** Public proof that can be carried into Phase 5.5B without the encrypted private key. */
export interface BeneficiaryRegistrationProof {
  invitation: EnrollmentInvitation;
  manifest: RecoveryKitManifest;
  publicEncryptionKey: string;
  signature: string;
}

export interface EnrollmentRecoveryKit {
  version: 1;
  proof: BeneficiaryRegistrationProof;
  encryptedKit: RecoveryKit;
}

const manifestTypes = {
  RecoveryKitManifest: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'beneficiary', type: 'address' },
    { name: 'invitationDigest', type: 'bytes32' },
    { name: 'publicKeyFingerprint', type: 'string' },
    { name: 'encryptedKitHash', type: 'bytes32' },
  ],
};

export function recoveryPassphraseError(passphrase: string, confirmation: string): string | null {
  if ([...passphrase].length < 12 || !passphrase.trim()) return 'Use at least 12 characters for your recovery passphrase.';
  if (passphrase !== confirmation) return 'The recovery passphrases do not match.';
  return null;
}

function encryptedKitHash(kit: unknown): string {
  const value = fields(kit, 'version', 'purpose', 'kdf', 'algorithm', 'keyAlgorithm', 'publicKeyFingerprint',
    'iv', 'encryptedPrivateKey');
  const kdf = fields(value.kdf, 'version', 'algorithm', 'hash', 'iterations', 'salt');
  // A fixed field order makes the hash independent of JSON formatting and property order.
  const parts = [value.version, value.purpose, kdf.version, kdf.algorithm, kdf.hash, kdf.iterations,
    kdf.salt, value.algorithm, value.keyAlgorithm, value.publicKeyFingerprint, value.iv, value.encryptedPrivateKey];
  if (parts.some((part) => typeof part !== 'string' && typeof part !== 'number')) {
    throw new Error('Invalid encrypted recovery kit.');
  }
  return id(JSON.stringify(parts));
}

async function verifyRegistrationProof(proof: unknown, expected: EnrollmentVault) {
  const { invitation: rawInvitation, manifest: rawManifest, publicEncryptionKey, signature } =
    fields(proof, 'invitation', 'manifest', 'publicEncryptionKey', 'signature');
  const invitation = verifyEnrollmentSignature(rawInvitation);
  if (!sameEnrollmentVault(invitation, expected)) throw new Error('The recovery kit belongs to a different vault or wallet.');
  const data = fields(rawManifest, 'version', 'purpose', 'vaultId', 'beneficiary', 'invitationDigest',
    'publicKeyFingerprint', 'encryptedKitHash');
  if (data.version !== 1 || data.purpose !== PURPOSE || data.vaultId !== invitation.vaultId ||
    data.beneficiary !== invitation.beneficiary || data.invitationDigest !== enrollmentDigest(invitation) ||
    typeof data.encryptedKitHash !== 'string' || !/^0x[\da-f]{64}$/.test(data.encryptedKitHash) ||
    typeof data.publicKeyFingerprint !== 'string' ||
    typeof publicEncryptionKey !== 'string' || typeof signature !== 'string' || !/^0x[\da-fA-F]{130}$/.test(signature)) {
    throw new Error('Invalid recovery kit manifest.');
  }
  const manifest: RecoveryKitManifest = {
    version: 1, purpose: PURPOSE, vaultId: invitation.vaultId, beneficiary: invitation.beneficiary,
    invitationDigest: data.invitationDigest, publicKeyFingerprint: data.publicKeyFingerprint, encryptedKitHash: data.encryptedKitHash,
  };
  readBytes(manifest.publicKeyFingerprint, 32);
  if (verifyTypedData(enrollmentDomain(invitation), manifestTypes, { ...manifest }, signature) !== invitation.beneficiary) {
    throw new Error('Invalid recovery kit signature.');
  }
  const publicKey = await importBeneficiaryPublicKey(publicEncryptionKey);
  if (await publicKeyFingerprint(publicKey) !== manifest.publicKeyFingerprint) throw new Error('Invalid recovery kit public key.');
  const verifiedProof: BeneficiaryRegistrationProof = { invitation, manifest, publicEncryptionKey, signature };
  return { verifiedProof, publicKey };
}

export async function createEnrollmentRecoveryKit(
  invitation: EnrollmentInvitation, passphrase: string, sign: EnrollmentSigner
): Promise<EnrollmentRecoveryKit> {
  const passphraseError = recoveryPassphraseError(passphrase, passphrase);
  if (passphraseError) throw new Error(passphraseError);
  const { kit, publicKey } = await createBeneficiaryRecoveryKit(passphrase);
  const publicEncryptionKey = await exportBeneficiaryPublicKey(publicKey);
  const manifest: RecoveryKitManifest = {
    version: 1, purpose: PURPOSE, vaultId: invitation.vaultId, beneficiary: invitation.beneficiary,
    invitationDigest: enrollmentDigest(invitation), publicKeyFingerprint: kit.publicKeyFingerprint,
    encryptedKitHash: encryptedKitHash(kit),
  };
  const signature = await sign(TypedDataEncoder.getPayload(enrollmentDomain(invitation), manifestTypes, { ...manifest }));
  const proof = { invitation, manifest, publicEncryptionKey, signature };
  await verifyRegistrationProof(proof, invitation);
  return { version: 1, proof, encryptedKit: kit };
}

export async function unlockEnrollmentRecoveryKit(
  json: string,
  passphrase: string,
  expected: EnrollmentVault
): Promise<{ proof: BeneficiaryRegistrationProof; publicKey: CryptoKey; privateKey: CryptoKey }> {
  try {
    if (!passphrase || json.length > MAX_ENROLLMENT_KIT_BYTES) throw new Error('Invalid recovery kit.');
    const { version, proof, encryptedKit } = fields(JSON.parse(json), 'version', 'proof', 'encryptedKit');
    if (version !== 1) throw new Error('Unsupported recovery kit.');
    const { verifiedProof, publicKey } = await verifyRegistrationProof(proof, expected);
    if (verifiedProof.manifest.encryptedKitHash !== encryptedKitHash(encryptedKit)) {
      throw new Error('Invalid encrypted recovery kit.');
    }
    const privateKey = await importBeneficiaryRecoveryKit(passphrase, encryptedKit, publicKey);
    return { proof: verifiedProof, publicKey, privateKey };
  } catch {
    throw new Error('Could not unlock this recovery kit. Check the file, passphrase, and designated vault.');
  }
}

export async function verifyEnrollmentRecoveryKit(
  json: string, passphrase: string, expected: EnrollmentInvitation, generated?: RecoveryKitManifest
): Promise<BeneficiaryRegistrationProof> {
  try {
    if (!passphrase || json.length > MAX_ENROLLMENT_KIT_BYTES) throw new Error('Invalid recovery kit.');
    const { version, proof, encryptedKit } = fields(JSON.parse(json), 'version', 'proof', 'encryptedKit');
    if (version !== 1) throw new Error('Unsupported recovery kit.');
    const { verifiedProof, publicKey } = await verifyRegistrationProof(proof, expected);
    const { manifest } = verifiedProof;
    if (generated && (generated.invitationDigest !== manifest.invitationDigest ||
      generated.encryptedKitHash !== manifest.encryptedKitHash)) throw new Error('Select the kit you just downloaded.');
    if (manifest.encryptedKitHash !== encryptedKitHash(encryptedKit)) throw new Error('Invalid encrypted recovery kit.');
    // Import authenticates the encrypted PKCS#8 and performs a fresh RSA/AES key-pair challenge.
    await importBeneficiaryRecoveryKit(passphrase, encryptedKit, publicKey);
    return verifiedProof;
  } catch {
    throw new Error('Could not verify this recovery kit. Check the file, passphrase, and invitation.');
  }
}
