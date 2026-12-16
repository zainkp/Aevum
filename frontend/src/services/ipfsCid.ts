import { CID } from 'multiformats/cid';

// Pinata's public file profile uses raw or DAG-PB blocks with SHA-256.
export function isFileCid(value: unknown): value is string {
  if (typeof value !== 'string' || value.length > 100) return false;
  try {
    const cid = CID.parse(value);
    return cid.toString() === value && (cid.code === 0x55 || cid.code === 0x70) &&
      cid.multihash.code === 0x12 && cid.multihash.size === 32;
  } catch {
    return false;
  }
}
