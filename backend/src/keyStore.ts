import { createHash, generateKeyPairSync, webcrypto } from 'node:crypto';
import { chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { RELEASE_KEY_ALGORITHM } from '../../shared/releaseContract.mts';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const RSA_PARAMS = { name: 'RSA-OAEP', hash: 'SHA-256' } as const;

export interface ReleaseKeyMaterial {
  releaseKeyId: string;
  releaseKeyFingerprint: string;
  publicKeySpki: string;
  publicKey: CryptoKey;
  privateKey: CryptoKey;
}

function isInsideRepo(targetPath: string): boolean {
  const resolved = path.resolve(targetPath);
  const relative = path.relative(REPO_ROOT, resolved);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export function assertOutsideRepository(filePath: string): string {
  const resolved = path.resolve(filePath);
  if (isInsideRepo(resolved)) {
    throw new Error('Release private key file must reside outside the repository.');
  }
  return resolved;
}

async function exportSpkiAndFingerprint(publicKey: CryptoKey) {
  const der = Buffer.from(await webcrypto.subtle.exportKey('spki', publicKey));
  const publicKeySpki = der.toString('base64');
  const releaseKeyFingerprint = createHash('sha256').update(der).digest('base64');
  return { publicKeySpki, releaseKeyFingerprint };
}

function checkRsaParameters(key: CryptoKey) {
  const alg = key.algorithm as RsaHashedKeyAlgorithm;
  if (
    alg.name !== RSA_PARAMS.name ||
    alg.modulusLength !== 3072 ||
    alg.hash.name !== RSA_PARAMS.hash ||
    alg.publicExponent.length !== 3 ||
    alg.publicExponent[0] !== 1 ||
    alg.publicExponent[1] !== 0 ||
    alg.publicExponent[2] !== 1
  ) {
    throw new Error('Release key must be RSA-OAEP-3072-SHA256.');
  }
}

export async function createInMemoryReleaseKey(releaseKeyId = 'local-demo-v1'): Promise<ReleaseKeyMaterial> {
  const { publicKey, privateKey } = await webcrypto.subtle.generateKey(
    { ...RSA_PARAMS, modulusLength: 3072, publicExponent: new Uint8Array([1, 0, 1]) },
    false,
    ['decrypt']
  );
  const { publicKeySpki, releaseKeyFingerprint } = await exportSpkiAndFingerprint(publicKey);
  return {
    releaseKeyId,
    releaseKeyFingerprint,
    publicKeySpki,
    publicKey: publicKey as unknown as CryptoKey,
    privateKey: privateKey as unknown as CryptoKey,
  };
}

function pemToDer(pem: string, label: string): Buffer {
  const match = new RegExp(`-----BEGIN ${label}-----([\\s\\S]+?)-----END ${label}-----`).exec(pem.trim());
  if (!match) {
    throw new Error(`Invalid ${label} PEM.`);
  }
  return Buffer.from(match[1].replace(/\s+/g, ''), 'base64');
}

export async function loadReleaseKeyFromPem(
  privateKeyPem: string,
  releaseKeyId = 'local-demo-v1'
): Promise<ReleaseKeyMaterial> {
  const pkcs8 = pemToDer(privateKeyPem, 'PRIVATE KEY');
  const privateKey = await webcrypto.subtle.importKey('pkcs8', pkcs8, RSA_PARAMS, false, ['decrypt']);
  checkRsaParameters(privateKey as unknown as CryptoKey);

  // Derive SPKI public key from private PEM via node:crypto without exposing private key back out.
  const nodePrivate = await import('node:crypto').then((c) =>
    c.createPrivateKey({ key: privateKeyPem, format: 'pem' })
  );
  const spkiDer = await import('node:crypto').then((c) =>
    c.createPublicKey(nodePrivate).export({ type: 'spki', format: 'der' })
  );
  const publicKey = await webcrypto.subtle.importKey('spki', spkiDer, RSA_PARAMS, true, ['wrapKey']);
  const { publicKeySpki, releaseKeyFingerprint } = await exportSpkiAndFingerprint(publicKey as unknown as CryptoKey);

  return {
    releaseKeyId,
    releaseKeyFingerprint,
    publicKeySpki,
    publicKey: publicKey as unknown as CryptoKey,
    privateKey: privateKey as unknown as CryptoKey,
  };
}

export async function generateReleaseKeyFile(filePath: string, releaseKeyId = 'local-demo-v1') {
  const target = assertOutsideRepository(filePath);
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 3072,
    publicExponent: 0x10001,
    publicKeyEncoding: { type: 'spki', format: 'der' },
    privateKeyEncoding: { type: 'pkcs8', format: 'pem' },
  });
  mkdirSync(path.dirname(target), { recursive: true });
  writeFileSync(target, privateKey, { encoding: 'utf8', mode: 0o600 });
  try {
    chmodSync(target, 0o600);
  } catch {
    // Windows ACLs ignore POSIX mode bits; directory permissions still govern access.
  }
  const publicKeySpki = Buffer.from(publicKey).toString('base64');
  const releaseKeyFingerprint = createHash('sha256').update(publicKey).digest('base64');
  return {
    filePath: target,
    releaseKeyId,
    releaseKeyFingerprint,
    algorithm: RELEASE_KEY_ALGORITHM,
    publicKeySpki,
  };
}

export async function loadReleaseKeyFromFile(filePath: string, releaseKeyId = 'local-demo-v1') {
  const target = assertOutsideRepository(filePath);
  const pem = readFileSync(target, 'utf8');
  return loadReleaseKeyFromPem(pem, releaseKeyId);
}

export async function unwrapOuterKeyWithPrivateKey(
  privateKey: CryptoKey,
  wrappedOuterKeyBase64: string,
  label: Uint8Array<ArrayBuffer>
): Promise<string> {
  const encrypted = Buffer.from(wrappedOuterKeyBase64, 'base64');
  if (encrypted.byteLength !== 384) {
    throw new Error('Invalid wrapped outer key size.');
  }
  const raw = await webcrypto.subtle.decrypt(
    { name: 'RSA-OAEP', label },
    privateKey as unknown as webcrypto.CryptoKey,
    encrypted
  );
  const bytes = new Uint8Array(raw);
  try {
    if (bytes.byteLength !== 32) {
      throw new Error('Invalid unwrapped outer release key size.');
    }
    return Buffer.from(bytes).toString('base64');
  } finally {
    bytes.fill(0);
  }
}
