import { encodeBase64, encodeUtf8, toUint8Array } from './encoding.ts';
import { check, readBytes } from './validation.ts';

export const RSA_ALGORITHM = 'RSA-OAEP-3072-SHA256';
export const RSA_PARAMS = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;

export function checkBeneficiaryKey(key: CryptoKey, type: 'public' | 'private') {
  const algorithm = key.algorithm as RsaHashedKeyAlgorithm;
  check(key.type === type && algorithm.name === RSA_PARAMS.name);
  check(algorithm.modulusLength === 3072 && algorithm.hash.name === RSA_PARAMS.hash);
  const exponent = algorithm.publicExponent;
  check(exponent.length === 3 && exponent[0] === 1 && exponent[1] === 0 && exponent[2] === 1);
  check(key.usages.length === 1 && key.usages[0] === (type === 'public' ? 'wrapKey' : 'unwrapKey'));
}

async function publicKeyDer(publicKey: CryptoKey) {
  checkBeneficiaryKey(publicKey, 'public');
  return crypto.subtle.exportKey('spki', publicKey);
}

export async function exportBeneficiaryPublicKey(publicKey: CryptoKey): Promise<string> {
  return encodeBase64(toUint8Array(await publicKeyDer(publicKey)));
}

export async function importBeneficiaryPublicKey(spki: string): Promise<CryptoKey> {
  // Bound the input before invoking the platform DER parser.
  const der = readBytes(spki, 384, 512);
  const key = await crypto.subtle.importKey('spki', der, RSA_PARAMS, true, ['wrapKey']);
  // Also reject trailing bytes and noncanonical encodings accepted by some platforms.
  check((await exportBeneficiaryPublicKey(key)) === spki);
  return key;
}

/** Standard Base64 of SHA-256 over the DER SubjectPublicKeyInfo bytes. */
export async function publicKeyFingerprint(publicKey: CryptoKey): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await publicKeyDer(publicKey));
  return encodeBase64(toUint8Array(digest));
}

export function beneficiaryWrapParams(fingerprint: string): RsaOaepParams {
  return {
    name: 'RSA-OAEP',
    label: encodeUtf8(JSON.stringify(['AEVUM', 1, 'beneficiary-dek', fingerprint])),
  };
}
