import { encryptAsset } from '../crypto/index.ts';
import { serializeAssetEncryption } from '../persistence/cryptoPersistence.ts';
import { assetInputError, assetMetadata, type NewAsset } from '../services/assetContent.ts';
import { uploadEncryptedFile, UploadError } from '../services/ipfsService.ts';
import {
  AssetConflict, createActivityEvent, createEncryptedAsset, type EncryptedInsert,
} from '../services/vaultService.ts';
import type { ActivityEvent, VaultAsset } from '../types/aevum.ts';
import type { createEncryptionSession } from './encryptionSession.ts';

export type SaveStage = 'Preparing asset' | 'Encrypting' | 'Uploading encrypted file' | 'Saving to vault' | 'Completed';
export class AssetSaveError extends Error {}

type Confirm = (owner: string, vault: string, asset: VaultAsset, event: ActivityEvent | null) => void;
type SyncRelease = (
  asset: VaultAsset,
  key: CryptoKey,
  signal: AbortSignal,
  check: () => void
) => Promise<string>;

// One writer per unlocked vault. Only the serialized insert survives a failed database write.
export function createAssetWriter(
  session: Pick<ReturnType<typeof createEncryptionSession>, 'withOwnerKey'>,
  owner: string, vault: string, confirm: Confirm, syncRelease?: SyncRelease
) {
  let active: AbortController | null = null;
  let pending: EncryptedInsert | null = null;
  let lifetime: AbortSignal | undefined;

  function clearPending() {
    pending = null;
    lifetime?.removeEventListener('abort', clearPending);
    lifetime = undefined;
  }

  function cancel() {
    active?.abort();
    clearPending();
  }

  async function save(input: NewAsset | null, progress: (stage: SaveStage) => void) {
    if (active) throw new AssetSaveError('A save is already in progress.');
    if ((input && pending) || (!input && !pending)) {
      throw new AssetSaveError('Retry the pending save or start a new asset.');
    }
    const controller = new AbortController();
    active = controller;
    let stage: SaveStage = 'Preparing asset';
    try {
      progress(stage);
      return await session.withOwnerKey(owner, vault, async (key, unlocked, assertSession) => {
        const signal = AbortSignal.any([controller.signal, unlocked]);
        const check = () => {
          signal.throwIfAborted();
          assertSession();
        };
        const advance = (next: SaveStage) => {
          check();
          stage = next;
          progress(next);
        };
        check();
        if (input) {
          const problem = assetInputError(input);
          if (problem) throw new AssetSaveError(problem);
          const id = crypto.randomUUID();
          const bytes = input.file ? new Uint8Array(await input.file.arrayBuffer()) : undefined;
          let encrypted;
          try {
            if (bytes?.byteLength !== input.file?.size) {
              throw new AssetSaveError('The selected file changed. Choose it again.');
            }
            advance('Encrypting');
            encrypted = await encryptAsset(key, { vaultId: vault, assetId: id }, {
              metadata: assetMetadata(input), file: bytes,
            });
          } finally {
            bytes?.fill(0);
          }
          check();
          let ipfsCid: string | undefined;
          if (encrypted.file) {
            if (!encrypted.metadata || encrypted.metadata.iv === encrypted.file.iv) {
              throw new AssetSaveError('Encryption failed. Try saving again.');
            }
            advance('Uploading encrypted file');
            ipfsCid = await uploadEncryptedFile(vault, encrypted.file, signal, check);
            check();
          }
          const trimmedLabel = input.shareWithBeneficiary ? input.beneficiaryLabel?.trim() ?? '' : '';
          pending = {
            id, owner_id: owner, vault_id: vault, category: input.category, is_draft: input.isDraft,
            recovery_status: input.isDraft ? 'draft' : 'secured',
            ...(trimmedLabel ? { beneficiary_label: trimmedLabel } : {}),
            ...serializeAssetEncryption(encrypted, { shareWithBeneficiary: input.shareWithBeneficiary, ipfsCid }),
          };
          lifetime = unlocked;
          lifetime.addEventListener('abort', clearPending, { once: true });
        }
        advance('Saving to vault');
        if (!pending) throw new AssetSaveError('Save interrupted. Check My Vault.');
        const asset = await createEncryptedAsset(pending, !input, signal, check);
        check();
        let event: ActivityEvent | null = null;
        try {
          event = await createActivityEvent(vault, owner, {
            title: asset.isDraft ? 'Encrypted draft saved' :
              asset.storage === 'metadata_only' ? 'Encrypted instruction saved' : 'Encrypted asset added',
            detail: 'Saved to your vault', category: 'Vault changes', iconName: 'plus', tileTone: 'sunken',
          }, signal);
        } catch {
          // A missing activity entry must never turn a confirmed asset into a second insert.
          check();
        }
        check();
        confirm(owner, vault, asset, event);
        clearPending();
        let releaseSynced: boolean | undefined;
        if (syncRelease && asset.encryptionVersion === 1 && asset.sharedWithMeera && !asset.isDraft) {
          try {
            await syncRelease(asset, key, signal, check);
            releaseSynced = true;
          } catch {
            check();
            // Failed synchronization leaves the owner's asset saved and usable with Key pending.
            releaseSynced = false;
          }
        }
        advance('Completed');
        return releaseSynced === undefined
          ? { activitySaved: !!event }
          : { activitySaved: !!event, releaseSynced };
      });
    } catch (error) {
      if (error instanceof AssetSaveError) throw error;
      if (error instanceof UploadError) throw new AssetSaveError(error.message);
      if (error instanceof AssetConflict) {
        throw new AssetSaveError('A different record exists. Nothing was overwritten. Check My Vault before continuing.');
      }
      if (pending) {
        throw new AssetSaveError(pending.ipfs_cid
          ? 'The file was uploaded. Retry saving without uploading again. Leaving or locking may leave an unlinked pin.'
          : 'Could not confirm the save. Retry to check the existing record first.');
      }
      const messages: Partial<Record<SaveStage, string>> = {
        'Preparing asset': 'Check that the vault is unlocked and the selected file is still available.',
        'Encrypting': 'Encryption failed. Unlock the vault and try again.',
        'Uploading encrypted file': 'Upload interrupted. A pin may exist. Check your connection before retrying.',
        'Saving to vault': 'Save interrupted. Check My Vault before trying again.',
      };
      throw new AssetSaveError(messages[stage] ?? 'Save interrupted. Check My Vault.');
    } finally {
      active = null;
    }
  }

  return { save, cancel, hasPending: () => pending !== null };
}
