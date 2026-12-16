// Wire format shared by the Edge Function and the browser. Keep this module runtime-neutral.
export interface SignedUploadRequest {
  vaultId: string;
  ciphertextSizeBytes: number;
}

export interface SignedUpload {
  signedUploadUrl: string;
  expiresAt: string;
  uploadFileName: string;
}

export const UPLOAD_TTL_SECONDS = 60;
const VAULT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const UPLOAD_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\.enc$/;

export function hasFields<K extends string>(value: unknown, ...keys: K[]): value is Record<K, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length &&
    keys.every((key) => Object.prototype.hasOwnProperty.call(value, key));
}

export function parseUploadRequest(input: unknown): SignedUploadRequest | null {
  if (!hasFields(input, 'vaultId', 'ciphertextSizeBytes')) return null;
  const { vaultId, ciphertextSizeBytes } = input;
  if (typeof vaultId !== 'string' || !VAULT_UUID.test(vaultId)) return null;
  if (
    typeof ciphertextSizeBytes !== 'number' || !Number.isInteger(ciphertextSizeBytes) ||
    ciphertextSizeBytes < 17 || ciphertextSizeBytes > 10 * 1024 * 1024 + 16
  ) return null;
  return { vaultId: vaultId.toLowerCase(), ciphertextSizeBytes };
}

export function parseSignedUpload(input: unknown, now: number): SignedUpload | null {
  if (!hasFields(input, 'signedUploadUrl', 'expiresAt', 'uploadFileName')) return null;
  const { signedUploadUrl, expiresAt, uploadFileName } = input;
  if (typeof uploadFileName !== 'string' || !UPLOAD_NAME.test(uploadFileName)) return null;
  if (typeof expiresAt !== 'string' || typeof signedUploadUrl !== 'string') return null;
  const expiry = Date.parse(expiresAt);
  if (
    !Number.isFinite(expiry) || new Date(expiry).toISOString() !== expiresAt ||
    expiry <= now || expiry > now + UPLOAD_TTL_SECONDS * 1000
  ) return null;

  try {
    const url = new URL(signedUploadUrl);
    if (
      url.protocol !== 'https:' || url.host !== 'uploads.pinata.cloud' ||
      url.username || url.password || url.hash || /[\s\\]/.test(signedUploadUrl) ||
      !/^\/v3\/files\/[\w-]+$/.test(url.pathname) || !url.searchParams.get('X-Signature')
    ) return null;
    // Pinata's query is opaque. Check timing fields when supplied without rewriting the URL.
    const date = url.searchParams.get('X-Date');
    const ttl = url.searchParams.get('X-Expires');
    if (date !== null && date !== String(expiry / 1000 - UPLOAD_TTL_SECONDS)) return null;
    if (ttl !== null && ttl !== String(UPLOAD_TTL_SECONDS)) return null;
  } catch {
    return null;
  }
  return { signedUploadUrl, expiresAt, uploadFileName };
}
