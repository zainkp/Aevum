import { encodeUtf8 } from './encoding.ts';

// V1 AAD is the UTF-8 encoding of a compact JSON array with a fixed field order.
export function gcmParams(iv: Uint8Array<ArrayBuffer>, ...context: string[]): AesGcmParams {
  return {
    name: 'AES-GCM',
    iv,
    tagLength: 128,
    additionalData: encodeUtf8(JSON.stringify(['AEVUM', 1, ...context])),
  };
}
