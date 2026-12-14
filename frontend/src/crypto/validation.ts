import { decodeBase64 } from './encoding.ts';

export function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid cryptographic input.');
}

/** Reject unknown fields as well as partial or inherited records at JSON boundaries. */
export function fields<K extends string>(value: unknown, ...keys: K[]): Record<K, unknown> {
  check(value !== null && typeof value === 'object' && !Array.isArray(value));
  check(Object.keys(value).length === keys.length);
  check(keys.every((key) => Object.prototype.hasOwnProperty.call(value, key)));
  return value as Record<K, unknown>;
}

export function readBytes(value: unknown, min: number, max = min): Uint8Array<ArrayBuffer> {
  check(typeof value === 'string' && value.length <= 4 * Math.ceil(max / 3));
  const bytes = decodeBase64(value);
  check(bytes.length >= min && bytes.length <= max);
  return bytes;
}

export function checkAesKey(key: CryptoKey, algorithm: 'AES-KW' | 'AES-GCM', usage: KeyUsage) {
  check(key.type === 'secret' && key.algorithm.name === algorithm);
  check((key.algorithm as AesKeyAlgorithm).length === 256 && key.usages.includes(usage));
}
