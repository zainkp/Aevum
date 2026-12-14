import { encodeBase64, randomBytes, toUint8Array } from './encoding.ts';
import { gcmParams } from './gcm.ts';
import { deriveKey, newKdfParams, parseKdfSalt } from './kdf.ts';
import type { OwnerKeyRecord } from './types.ts';
import { check, fields, readBytes } from './validation.ts';

const PURPOSE = 'owner-key-check';

/** Only record is serializable. Keep the returned KEK in memory. */
export async function createOwnerKey(passphrase: string) {
  const kdf = newKdfParams();
  const salt = parseKdfSalt(kdf);
  const verificationKey = await deriveKey(passphrase, salt, PURPOSE);
  const iv = randomBytes(12);
  // Authenticate the context with an empty message, so there is no verification secret.
  const tag = await crypto.subtle.encrypt(gcmParams(iv, PURPOSE), verificationKey, new Uint8Array());
  const record: OwnerKeyRecord = {
    version: 1,
    purpose: PURPOSE,
    kdf,
    algorithm: 'AES-256-GCM',
    iv: encodeBase64(iv),
    tag: encodeBase64(toUint8Array(tag)),
  };
  return { record, kek: await deriveKey(passphrase, salt, 'owner-kek') };
}

/** A wrong passphrase and a modified tag have the same failure mode. */
export async function unlockOwnerKey(passphrase: string, record: unknown): Promise<CryptoKey> {
  const data = fields(record, 'version', 'purpose', 'kdf', 'algorithm', 'iv', 'tag');
  check(data.version === 1 && data.purpose === PURPOSE && data.algorithm === 'AES-256-GCM');
  const iv = readBytes(data.iv, 12);
  const tag = readBytes(data.tag, 16);
  const salt = parseKdfSalt(data.kdf);
  const verificationKey = await deriveKey(passphrase, salt, PURPOSE);
  try {
    await crypto.subtle.decrypt(gcmParams(iv, PURPOSE), verificationKey, tag);
  } catch {
    throw new Error('Owner key verification failed.');
  }
  return deriveKey(passphrase, salt, 'owner-kek');
}
