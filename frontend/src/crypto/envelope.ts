import {
  beneficiaryWrapParams,
  checkBeneficiaryKey,
  publicKeyFingerprint,
  RSA_ALGORITHM,
} from './beneficiaryKeys.ts';
import { decodeBase64, encodeBase64, toUint8Array } from './encoding.ts';
import type { DekEnvelope } from './types.ts';
import { check, checkAesKey, fields, readBytes } from './validation.ts';

const OWNER_ALGORITHM = 'AES-256-KW';

/** Validate a parsed JSON value and return a fresh, complete v1 envelope. */
export function parseDekEnvelope(value: unknown): DekEnvelope {
  check(value !== null && typeof value === 'object');
  const shared = Object.prototype.hasOwnProperty.call(value, 'beneficiary');
  const data = shared
    ? fields(value, 'version', 'owner', 'beneficiary')
    : fields(value, 'version', 'owner');
  check(data.version === 1);
  const owner = fields(data.owner, 'algorithm', 'wrappedDek');
  check(owner.algorithm === OWNER_ALGORITHM);
  const envelope: DekEnvelope = {
    version: 1,
    owner: {
      algorithm: OWNER_ALGORITHM,
      wrappedDek: encodeBase64(readBytes(owner.wrappedDek, 40)),
    },
  };
  if (shared && 'beneficiary' in data) {
    const recipient = fields(data.beneficiary, 'algorithm', 'wrappedDek', 'publicKeyFingerprint');
    check(recipient.algorithm === RSA_ALGORITHM);
    envelope.beneficiary = {
      algorithm: RSA_ALGORITHM,
      wrappedDek: encodeBase64(readBytes(recipient.wrappedDek, 384)),
      publicKeyFingerprint: encodeBase64(readBytes(recipient.publicKeyFingerprint, 32)),
    };
  }
  return envelope;
}

export async function wrapForBeneficiary(dek: CryptoKey, publicKey: CryptoKey) {
  const fingerprint = await publicKeyFingerprint(publicKey);
  const wrapped = await crypto.subtle.wrapKey(
    'raw', dek, publicKey, beneficiaryWrapParams(fingerprint)
  );
  return {
    algorithm: RSA_ALGORITHM,
    wrappedDek: encodeBase64(toUint8Array(wrapped)),
    publicKeyFingerprint: fingerprint,
  } as const;
}

function checkOwnerKey(kek: CryptoKey) {
  checkAesKey(kek, 'AES-KW', 'unwrapKey');
  check(!kek.extractable && kek.usages.includes('wrapKey'));
}

async function recoverOwnerDek(kek: CryptoKey, envelope: DekEnvelope, forWrapping: boolean) {
  checkOwnerKey(kek);
  return crypto.subtle.unwrapKey(
    'raw', decodeBase64(envelope.owner.wrappedDek), kek, 'AES-KW', 'AES-GCM',
    forWrapping, forWrapping ? ['encrypt'] : ['encrypt', 'decrypt']
  );
}

/** Generate one DEK per new asset. Keep extractability local to wrapping. */
export async function createAssetKey(kek: CryptoKey, beneficiaryPublicKey?: CryptoKey) {
  checkOwnerKey(kek);
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt']);
  const wrapped = await crypto.subtle.wrapKey('raw', key, kek, 'AES-KW');
  const envelope: DekEnvelope = {
    version: 1,
    owner: { algorithm: OWNER_ALGORITHM, wrappedDek: encodeBase64(toUint8Array(wrapped)) },
  };
  if (beneficiaryPublicKey !== undefined) {
    envelope.beneficiary = await wrapForBeneficiary(key, beneficiaryPublicKey);
  }
  return { envelope, dek: await recoverOwnerDek(kek, envelope, false) };
}

/** Only called with a local envelope after authenticating its asset payload. */
export async function addBeneficiaryWrapping(
  kek: CryptoKey,
  envelope: DekEnvelope,
  publicKey: CryptoKey
): Promise<DekEnvelope> {
  const dek = await recoverOwnerDek(kek, envelope, true);
  return { ...envelope, beneficiary: await wrapForBeneficiary(dek, publicKey) };
}

export async function unwrapOwnerDek(kek: CryptoKey, value: unknown): Promise<CryptoKey> {
  return recoverOwnerDek(kek, parseDekEnvelope(value), false);
}

export async function unwrapBeneficiaryRecipient(
  privateKey: CryptoKey,
  recipient: { algorithm: string; wrappedDek: string; publicKeyFingerprint: string }
): Promise<CryptoKey> {
  check(recipient.algorithm === RSA_ALGORITHM);
  const wrappedDek = encodeBase64(readBytes(recipient.wrappedDek, 384));
  const fingerprint = encodeBase64(readBytes(recipient.publicKeyFingerprint, 32));
  checkBeneficiaryKey(privateKey, 'private');
  const dek = await crypto.subtle.unwrapKey(
    'raw', decodeBase64(wrappedDek), privateKey,
    beneficiaryWrapParams(fingerprint), 'AES-GCM', false, ['decrypt']
  );
  // RSA ciphertext length alone does not establish the size of the wrapped key.
  checkAesKey(dek, 'AES-GCM', 'decrypt');
  return dek;
}

export async function unwrapBeneficiaryDek(privateKey: CryptoKey, value: unknown): Promise<CryptoKey> {
  const { beneficiary } = parseDekEnvelope(value);
  check(beneficiary);
  return unwrapBeneficiaryRecipient(privateKey, beneficiary);
}
