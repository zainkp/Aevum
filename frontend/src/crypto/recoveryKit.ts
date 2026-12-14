import {
  checkBeneficiaryKey,
  publicKeyFingerprint,
  RSA_ALGORITHM,
  RSA_PARAMS,
} from './beneficiaryKeys.ts';
import { encodeBase64, randomBytes, toUint8Array } from './encoding.ts';
import { gcmParams } from './gcm.ts';
import { deriveKey, newKdfParams, parseKdfSalt } from './kdf.ts';
import type { RecoveryKit } from './types.ts';
import { check, fields, readBytes } from './validation.ts';

const PURPOSE = 'beneficiary-recovery';

async function restorePrivateKey(
  encrypted: BufferSource,
  recoveryKey: CryptoKey,
  params: AesGcmParams
) {
  const key = await crypto.subtle.unwrapKey(
    'pkcs8', encrypted, recoveryKey, params, RSA_PARAMS, false, ['unwrapKey']
  );
  checkBeneficiaryKey(key, 'private');
  return key;
}

/** Run on the beneficiary's device. Only the public key is meant to be shared. */
export async function createBeneficiaryRecoveryKit(passphrase: string) {
  const kdf = newKdfParams();
  const recoveryKey = await deriveKey(passphrase, parseKdfSalt(kdf), PURPOSE);
  const pair = await crypto.subtle.generateKey(
    { ...RSA_PARAMS, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]) },
    true,
    ['wrapKey', 'unwrapKey']
  );
  const fingerprint = await publicKeyFingerprint(pair.publicKey);
  const iv = randomBytes(12);
  const params = gcmParams(iv, PURPOSE, RSA_ALGORITHM, fingerprint);
  // Web Crypto handles the PKCS8 export internally. Never return the extractable key.
  const encrypted = await crypto.subtle.wrapKey('pkcs8', pair.privateKey, recoveryKey, params);
  const kit: RecoveryKit = {
    version: 1,
    purpose: PURPOSE,
    kdf,
    algorithm: 'AES-256-GCM',
    keyAlgorithm: RSA_ALGORITHM,
    publicKeyFingerprint: fingerprint,
    iv: encodeBase64(iv),
    encryptedPrivateKey: encodeBase64(toUint8Array(encrypted)),
  };
  const privateKey = await restorePrivateKey(encrypted, recoveryKey, params);
  return { publicKey: pair.publicKey, privateKey, kit };
}

// Prove possession with a fresh challenge, even if a valid GCM packet was built
// with a different RSA private key and the expected fingerprint in its header.
async function verifyPair(publicKey: CryptoKey, privateKey: CryptoKey) {
  const challenge = await crypto.subtle.generateKey(
    { name: 'AES-GCM', length: 256 }, true, ['encrypt']
  );
  const wrapped = await crypto.subtle.wrapKey('raw', challenge, publicKey, 'RSA-OAEP');
  const recovered = await crypto.subtle.unwrapKey(
    'raw', wrapped, privateKey, 'RSA-OAEP', 'AES-GCM', false, ['decrypt']
  );
  const params = gcmParams(randomBytes(12), 'recovery-key-pair-check');
  const tag = await crypto.subtle.encrypt(params, challenge, new Uint8Array());
  await crypto.subtle.decrypt(params, recovered, tag);
}

/** Supply the trusted beneficiary public key independently of the kit. */
export async function importBeneficiaryRecoveryKit(
  passphrase: string,
  kit: unknown,
  expectedPublicKey: CryptoKey
): Promise<CryptoKey> {
  const data = fields(
    kit, 'version', 'purpose', 'kdf', 'algorithm', 'keyAlgorithm',
    'publicKeyFingerprint', 'iv', 'encryptedPrivateKey'
  );
  check(data.version === 1 && data.purpose === PURPOSE);
  check(data.algorithm === 'AES-256-GCM' && data.keyAlgorithm === RSA_ALGORITHM);
  const salt = parseKdfSalt(data.kdf);
  const iv = readBytes(data.iv, 12);
  const fingerprint = encodeBase64(readBytes(data.publicKeyFingerprint, 32));
  // A v1 RSA-3072 PKCS8 key plus its GCM tag is about 1.8 KiB.
  const encrypted = readBytes(data.encryptedPrivateKey, 1536, 2048);
  check((await publicKeyFingerprint(expectedPublicKey)) === fingerprint);
  const recoveryKey = await deriveKey(passphrase, salt, PURPOSE);
  try {
    const params = gcmParams(iv, PURPOSE, RSA_ALGORITHM, fingerprint);
    const privateKey = await restorePrivateKey(encrypted, recoveryKey, params);
    await verifyPair(expectedPublicKey, privateKey);
    return privateKey;
  } catch {
    throw new Error('Beneficiary recovery failed.');
  }
}
