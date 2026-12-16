import { hasFields } from '../_shared/uploadContract.mts';

export interface VaultRow {
  id: string;
  owner_id: string;
  encryption_version: unknown;
  encryption_enabled_at: unknown;
  owner_key_record: unknown;
}

function canonicalBase64(value: unknown, length: number): boolean {
  if (typeof value !== 'string' || value.length !== 4 * Math.ceil(length / 3)) return false;
  try {
    const bytes = atob(value);
    return bytes.length === length && btoa(bytes) === value;
  } catch {
    return false;
  }
}

// Mirror the Phase 5.2 owner record without bundling browser crypto in the Edge Function.
// Only a local unlock can authenticate the verification tag.
export function hasInitializedEncryption(row: VaultRow): boolean {
  if (
    row.encryption_version !== 1 || typeof row.encryption_enabled_at !== 'string' ||
    !Number.isFinite(Date.parse(row.encryption_enabled_at))
  ) return false;
  const record = row.owner_key_record;
  if (!hasFields(record, 'version', 'purpose', 'algorithm', 'kdf', 'iv', 'tag')) return false;
  const kdf = record.kdf;
  return record.version === 1 && record.purpose === 'owner-key-check' &&
    record.algorithm === 'AES-256-GCM' && canonicalBase64(record.iv, 12) &&
    canonicalBase64(record.tag, 16) &&
    hasFields(kdf, 'version', 'algorithm', 'hash', 'iterations', 'salt') &&
    kdf.version === 1 && kdf.algorithm === 'PBKDF2' && kdf.hash === 'SHA-256' &&
    kdf.iterations === 600000 && canonicalBase64(kdf.salt, 16);
}
