import { encodeBase64, encodeUtf8, randomBytes } from './encoding.ts';
import type { KdfParams } from './types.ts';
import { check, fields, readBytes } from './validation.ts';

const PROFILE = { version: 1, algorithm: 'PBKDF2', hash: 'SHA-256', iterations: 600000 } as const;

export function newKdfParams(): KdfParams {
  return { ...PROFILE, salt: encodeBase64(randomBytes(16)) };
}

type Purpose = 'owner-kek' | 'owner-key-check' | 'beneficiary-recovery';

export function parseKdfSalt(params: unknown) {
  const kdf = fields(params, 'version', 'algorithm', 'hash', 'iterations', 'salt');
  check(kdf.version === PROFILE.version && kdf.algorithm === PROFILE.algorithm);
  check(kdf.hash === PROFILE.hash && kdf.iterations === PROFILE.iterations);
  return readBytes(kdf.salt, 16);
}

export async function deriveKey(passphrase: string, randomSalt: Uint8Array, purpose: Purpose) {
  check(randomSalt.length === 16);
  check(typeof passphrase === 'string' && passphrase.length > 0);

  // RFC 8018 section 4.1. The v1 domain prefix is fixed locally for each key use.
  const prefix = encodeUtf8(`AEVUM/v1/${purpose}\0`);
  const salt = new Uint8Array(prefix.length + randomSalt.length);
  salt.set(prefix);
  salt.set(randomSalt, prefix.length);

  const password = encodeUtf8(passphrase);
  let baseKey: CryptoKey;
  try {
    baseKey = await crypto.subtle.importKey('raw', password, 'PBKDF2', false, ['deriveKey']);
  } finally {
    password.fill(0);
  }
  return crypto.subtle.deriveKey(
    { name: PROFILE.algorithm, hash: PROFILE.hash, iterations: PROFILE.iterations, salt },
    baseKey,
    { name: purpose === 'owner-kek' ? 'AES-KW' : 'AES-GCM', length: 256 },
    false,
    purpose === 'owner-key-check' ? ['encrypt', 'decrypt'] : ['wrapKey', 'unwrapKey']
  );
}
