import { decryptMetadata, unwrapOwnerDek, type JsonValue } from '../crypto/index.ts';
import { fields } from '../crypto/validation.ts';
import { MAX_FILE_BYTES } from '../persistence/cryptoPersistence.ts';
import type { AssetCategory, VaultAsset } from '../types/aevum.ts';

export interface NewAsset {
  title: string;
  description: string;
  note: string;
  category: AssetCategory;
  shareWithBeneficiary: boolean;
  beneficiaryLabel?: string;
  isDraft: boolean;
  mode: 'upload' | 'instruction';
  file?: File;
}

export function formatBytes(bytes: number): string {
  if (bytes < 1024) return bytes + ' B';
  const kb = bytes / 1024;
  if (kb < 1024) return Math.round(kb) + ' KB';
  return (kb / 1024).toFixed(1) + ' MB';
}

const formats = new Map([
  ['pdf', 'application/pdf'], ['jpeg', 'image/jpeg'], ['jpg', 'image/jpeg'],
  ['png', 'image/png'], ['txt', 'text/plain'],
]);

export function fileExtension(name: string, mimeType: string) {
  const extension = /\.([a-z]+)$/i.exec(name)?.[1];
  return extension && formats.get(extension.toLowerCase()) === mimeType ? extension : undefined;
}

export function fileError(file?: File): string | null {
  if (!(file instanceof File)) return 'Choose a file or switch to an instruction.';
  if (!fileExtension(file.name, file.type)) {
    return 'Choose a PDF, JPG, JPEG, PNG or TXT file with a matching file type.';
  }
  if (file.size < 1) return 'Choose a file that is not empty.';
  if (file.size > MAX_FILE_BYTES) return 'Choose a file no larger than 10 MiB.';
  return null;
}

export function assetInputError(input: NewAsset): string | null {
  if (!input.title.trim()) return 'Please enter a title for this asset.';
  if (input.mode === 'upload') return fileError(input.file);
  if (input.mode !== 'instruction' || input.file) return 'Choose one content type.';
  if (!input.isDraft && !input.note.trim()) return 'Enter an instruction or save as a draft.';
  return null;
}

export function assetMetadata({ title, description, note, file }: NewAsset) {
  return {
    title, description, note,
    file: file ? { name: file.name, mimeType: file.type, size: formatBytes(file.size) } : null,
  };
}

export function readAssetMetadata(value: JsonValue, storage: VaultAsset['storage']) {
  const { title, description, note, file } = fields(value, 'title', 'description', 'note', 'file');
  if (typeof title !== 'string' || !title.trim() || typeof description !== 'string' ||
      typeof note !== 'string' || (file === null) !== (storage === 'metadata_only')) {
    throw new Error('Invalid metadata.');
  }
  let attachment;
  if (file !== null) {
    const { name, mimeType, size } = fields(file, 'name', 'mimeType', 'size');
    if (typeof name !== 'string' || typeof mimeType !== 'string' || typeof size !== 'string') {
      throw new Error('Invalid attachment.');
    }
    attachment = { name, mimeType, size };
  }
  return { title, description, note, file: attachment };
}

export async function restoreAssetMetadata(key: CryptoKey, vaultId: string, asset: VaultAsset): Promise<VaultAsset> {
  if (asset.encryptionVersion === null || !asset.encrypted?.metadata) return asset;
  try {
    const dek = await unwrapOwnerDek(key, asset.encrypted.envelope);
    const value = await decryptMetadata(dek, { vaultId, assetId: asset.id }, asset.encrypted.metadata);
    return { ...asset, ...readAssetMetadata(value, asset.storage), metadataState: 'unlocked' };
  } catch {
    return { ...asset, title: 'Encrypted asset', description: '', note: '', file: undefined, metadataState: 'invalid' };
  }
}

export function storageLabel(asset: VaultAsset) {
  if (asset.encryptionVersion === null) return 'Legacy · Unencrypted';
  if (asset.storage === 'encrypted_ipfs') return 'Encrypted · IPFS file';
  if (asset.storage === 'metadata_only') return 'Encrypted instruction';
  return 'Encrypted asset';
}

export function sharingPending(asset: VaultAsset) {
  return asset.encryptionVersion !== null && asset.sharedWithMeera &&
    !asset.encrypted?.envelope.beneficiary && !asset.releaseSynced;
}
