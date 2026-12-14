export interface KdfParams {
  version: 1;
  algorithm: 'PBKDF2';
  hash: 'SHA-256';
  iterations: 600000;
  salt: string;
}

export interface OwnerKeyRecord {
  version: 1;
  purpose: 'owner-key-check';
  kdf: KdfParams;
  algorithm: 'AES-256-GCM';
  iv: string;
  tag: string;
}

export interface RecoveryKit {
  version: 1;
  purpose: 'beneficiary-recovery';
  kdf: KdfParams;
  algorithm: 'AES-256-GCM';
  keyAlgorithm: 'RSA-OAEP-3072-SHA256';
  publicKeyFingerprint: string;
  iv: string;
  encryptedPrivateKey: string;
}

export interface DekEnvelope {
  version: 1;
  owner: {
    algorithm: 'AES-256-KW';
    wrappedDek: string;
  };
  beneficiary?: {
    algorithm: 'RSA-OAEP-3072-SHA256';
    wrappedDek: string;
    publicKeyFingerprint: string;
  };
}

export interface AssetContext {
  vaultId: string;
  assetId: string;
}

export type JsonValue = null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

export interface AssetContents {
  file?: ArrayBuffer | Uint8Array;
  metadata?: JsonValue;
}

/** Ciphertext includes the trailing 16-byte authentication tag. */
export interface EncryptedPayload<T> {
  version: 1;
  iv: string;
  ciphertext: T;
}

export type EncryptedFile = EncryptedPayload<Uint8Array<ArrayBuffer>>;
export type EncryptedMetadata = EncryptedPayload<string>;

export interface EncryptedAsset {
  envelope: DekEnvelope;
  file?: EncryptedFile;
  metadata?: EncryptedMetadata;
}
