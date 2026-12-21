import { decryptFile, decryptMetadata, unwrapOwnerDek } from '../crypto/index.ts';
import { deserializeAssetEncryption } from '../persistence/cryptoPersistence.ts';
import { formatBytes, readAssetMetadata } from '../services/assetContent.ts';
import { downloadFilename, saveBrowserDownload } from '../services/browserDownload.ts';
import { retrieveEncryptedFile, RetrievalError } from '../services/ipfsService.ts';
import { readOwnerFileAsset } from '../services/vaultService.ts';
import type { createEncryptionSession } from './encryptionSession.ts';

export type DownloadStage = 'Retrieving file' | 'Decrypting file';

export function createAssetDownloader(
  session: Pick<ReturnType<typeof createEncryptionSession>, 'withOwnerKey'>, owner: string, vault: string,
) {
  let active = false;
  return async (assetId: string, cancellation: AbortSignal, progress: (stage: DownloadStage) => void) => {
    if (active) throw new Error('A download is already in progress.');
    active = true;
    try {
      await session.withOwnerKey(owner, vault, async (key, lifetime, checkSession) => {
        const signal = AbortSignal.any([lifetime, cancellation]);
        const check = () => {
          signal.throwIfAborted();
          checkSession();
        };
        try {
          check();
          progress('Retrieving file');
          const row = await readOwnerFileAsset(owner, vault, assetId, signal);
          check();
          const encrypted = deserializeAssetEncryption(row);
          if (!encrypted?.metadata || !row.ipfs_cid || row.file_size_bytes === null) {
            throw new Error('Invalid encrypted file.');
          }
          const context = { vaultId: vault, assetId };
          const dek = await unwrapOwnerDek(key, encrypted.envelope);
          check();
          const value = await decryptMetadata(dek, context, encrypted.metadata);
          check();
          const { file } = readAssetMetadata(value, 'encrypted_ipfs');
          if (!file || file.size !== formatBytes(row.file_size_bytes)) throw new Error('Invalid file metadata.');
          const name = downloadFilename(file.name, file.mimeType);
          const ciphertext = await retrieveEncryptedFile(row.ipfs_cid, row.file_size_bytes, signal);
          check();
          const payload = deserializeAssetEncryption(row, ciphertext)?.file;
          if (!payload) throw new Error('Invalid encrypted file.');
          progress('Decrypting file');
          const plaintext = await decryptFile(dek, context, payload);
          try {
            check();
            saveBrowserDownload(new Blob([plaintext], { type: file.mimeType }), name, check);
          } finally {
            plaintext.fill(0);
          }
        } catch (error) {
          check();
          if (error instanceof RetrievalError) throw error;
          throw new Error('Could not verify or download this file. Try again.');
        }
      });
    } finally {
      active = false;
    }
  };
}
