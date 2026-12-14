/** A view over the given buffer. */
export function toUint8Array(buffer: ArrayBuffer): Uint8Array<ArrayBuffer> {
  return new Uint8Array(buffer);
}

/** Copy only the visible bytes, including for an offset subarray. */
export function toArrayBuffer(bytes: Uint8Array): ArrayBuffer {
  return new Uint8Array(bytes).buffer;
}

export function encodeBase64(bytes: Uint8Array): string {
  let binary = '';
  // Keep spread arguments bounded even for large metadata.
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}

export function decodeBase64(value: string): Uint8Array<ArrayBuffer> {
  try {
    if (typeof value !== 'string' || value.length % 4 !== 0) throw new Error();
    const binary = atob(value);
    // atob alone permits whitespace, omitted padding and non-zero padding bits.
    if (btoa(binary) !== value) throw new Error();
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
    return bytes;
  } catch {
    throw new Error('Invalid Base64.');
  }
}

export function encodeUtf8(value: string): Uint8Array<ArrayBuffer> {
  // TextEncoder would silently map distinct unpaired surrogates to U+FFFD.
  if (typeof value !== 'string' || /[\uD800-\uDFFF]/u.test(value)) {
    throw new Error('Invalid Unicode string.');
  }
  return new TextEncoder().encode(value);
}

export function decodeUtf8(bytes: Uint8Array): string {
  return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
}

export function randomBytes(length: number): Uint8Array<ArrayBuffer> {
  if (!Number.isSafeInteger(length) || length < 1) throw new Error('Invalid byte count.');
  const bytes = new Uint8Array(length);
  for (let offset = 0; offset < length; offset += 65536) {
    crypto.getRandomValues(bytes.subarray(offset, offset + 65536));
  }
  return bytes;
}
