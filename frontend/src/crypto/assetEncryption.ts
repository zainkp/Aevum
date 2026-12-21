import {
  decodeBase64,
  decodeUtf8,
  encodeBase64,
  encodeUtf8,
  randomBytes,
  toUint8Array,
} from './encoding.ts';
import {
  addBeneficiaryWrapping,
  createAssetKey,
  parseDekEnvelope,
  unwrapOwnerDek,
} from './envelope.ts';
import { gcmParams } from './gcm.ts';
import type {
  AssetContents,
  AssetContext,
  DekEnvelope,
  EncryptedAsset,
  EncryptedFile,
  EncryptedMetadata,
  JsonValue,
} from './types.ts';
import { check, checkAesKey, fields, readBytes } from './validation.ts';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
type Purpose = 'file' | 'metadata';

function isByteView(value: unknown): value is Uint8Array<ArrayBuffer> {
  return value instanceof Uint8Array && value.buffer instanceof ArrayBuffer;
}

function stableContext({ vaultId, assetId }: AssetContext): AssetContext {
  check(typeof vaultId === 'string' && UUID.test(vaultId));
  check(typeof assetId === 'string' && UUID.test(assetId));
  return { vaultId: vaultId.toLowerCase(), assetId: assetId.toLowerCase() };
}

async function encryptPayload(
  dek: CryptoKey,
  context: AssetContext,
  purpose: Purpose,
  plaintext: BufferSource
): Promise<EncryptedFile> {
  checkAesKey(dek, 'AES-GCM', 'encrypt');
  const iv = randomBytes(12);
  const params = gcmParams(iv, context.vaultId, context.assetId, purpose);
  const ciphertext = await crypto.subtle.encrypt(params, dek, plaintext);
  return { version: 1, iv: encodeBase64(iv), ciphertext: toUint8Array(ciphertext) };
}

async function decryptPayload(
  dek: CryptoKey,
  context: AssetContext,
  purpose: Purpose,
  payload: unknown
) {
  checkAesKey(dek, 'AES-GCM', 'decrypt');
  const { vaultId, assetId } = stableContext(context);
  const data = fields(payload, 'version', 'iv', 'ciphertext');
  check(data.version === 1);
  const iv = readBytes(data.iv, 12);
  let ciphertext: Uint8Array<ArrayBuffer>;
  if (purpose === 'file') {
    check(isByteView(data.ciphertext));
    ciphertext = data.ciphertext;
  } else {
    check(typeof data.ciphertext === 'string');
    ciphertext = decodeBase64(data.ciphertext);
  }
  check(ciphertext.byteLength >= 16);
  const params = gcmParams(iv, vaultId, assetId, purpose);
  try {
    return toUint8Array(await crypto.subtle.decrypt(params, dek, ciphertext));
  } catch {
    throw new Error('Asset authentication failed.');
  }
}

/** Use for each new file or instruction. Omit the public key for private assets. */
export async function encryptAsset(
  kek: CryptoKey,
  context: AssetContext,
  { file, metadata }: AssetContents,
  beneficiaryPublicKey?: CryptoKey
): Promise<EncryptedAsset> {
  const ids = stableContext(context);
  check(file !== undefined || metadata !== undefined);
  const { dek, envelope } = await createAssetKey(kek, beneficiaryPublicKey);
  const asset: EncryptedAsset = { envelope };
  if (file !== undefined) {
    check(isByteView(file) || file instanceof ArrayBuffer);
    asset.file = await encryptPayload(dek, ids, 'file', file);
  }
  if (metadata !== undefined) asset.metadata = await encryptMetadata(dek, ids, metadata);
  return asset;
}

/** Authenticate an owner-held encrypted asset before wrapping or sealing its DEK. */
export async function verifyOwnerAssetAuthentication(
  kek: CryptoKey,
  context: AssetContext,
  { envelope: value, metadata, file }: Pick<EncryptedAsset, 'envelope' | 'metadata' | 'file'>
): Promise<DekEnvelope> {
  const ids = stableContext(context);
  const envelope = parseDekEnvelope(value);
  const dek = await unwrapOwnerDek(kek, envelope);
  // AES-KW has no AAD. A substituted envelope from another asset may unwrap
  // under the same KEK, so verify a GCM tag against the caller's trusted UUIDs.
  const proof = metadata !== undefined
    ? await decryptPayload(dek, ids, 'metadata', metadata)
    : await decryptPayload(dek, ids, 'file', file);
  proof.fill(0);
  return envelope;
}

/** Authenticate the intended asset before granting access to its key. */
export async function rewrapForBeneficiary(
  kek: CryptoKey,
  context: AssetContext,
  asset: EncryptedAsset,
  publicKey: CryptoKey
): Promise<DekEnvelope> {
  const envelope = await verifyOwnerAssetAuthentication(kek, context, asset);
  return addBeneficiaryWrapping(kek, envelope, publicKey);
}

export async function decryptFile(dek: CryptoKey, context: AssetContext, file: EncryptedFile) {
  return decryptPayload(dek, context, 'file', file);
}

/** Metadata edits reuse the asset's DEK and always receive a fresh IV. */
export async function encryptMetadata(
  dek: CryptoKey,
  context: AssetContext,
  metadata: JsonValue
): Promise<EncryptedMetadata> {
  let plaintext: Uint8Array<ArrayBuffer>;
  try {
    plaintext = encodeUtf8(JSON.stringify(metadata, (_key, value) => {
      check(
        typeof value === 'boolean' || typeof value === 'string' ||
        typeof value === 'object' || Number.isFinite(value)
      );
      return value;
    }));
  } catch {
    throw new Error('Invalid JSON metadata.');
  }
  try {
    const payload = await encryptPayload(dek, stableContext(context), 'metadata', plaintext);
    return { ...payload, ciphertext: encodeBase64(payload.ciphertext) };
  } finally {
    plaintext.fill(0);
  }
}

export async function decryptMetadata(
  dek: CryptoKey,
  context: AssetContext,
  metadata: EncryptedMetadata
): Promise<JsonValue> {
  const plaintext = await decryptPayload(dek, context, 'metadata', metadata);
  try {
    return JSON.parse(decodeUtf8(plaintext));
  } catch {
    // JSON.parse errors can include fragments of the decrypted input.
    throw new Error('Invalid JSON metadata.');
  } finally {
    plaintext.fill(0);
  }
}
