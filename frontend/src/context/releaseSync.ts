import type { SupabaseClient } from '@supabase/supabase-js';
import {
  prepareAssetReleaseEnvelope,
  submitPreparedRelease,
  type PreparedAssetRelease,
  type ReleaseSyncScope,
} from '../services/releaseService.ts';
import type { EnrollmentSigner } from '../services/enrollmentInvitation.ts';
import type { InjectedEthereumProvider } from '../services/injectedWallet.ts';
import type { VaultAsset } from '../types/aevum.ts';
import type { createEncryptionSession } from './encryptionSession.ts';

export interface ReleaseSyncCoordinatorOptions {
  session: Pick<ReturnType<typeof createEncryptionSession>, 'withOwnerKey'>;
  client: SupabaseClient | null;
  scope: ReleaseSyncScope;
  releaseBaseUrl: string;
  getProvider: () => InjectedEthereumProvider | null;
  signWithWallet: (provider: InjectedEthereumProvider, address: string) => EnrollmentSigner;
  onAssetSynced: (assetId: string, envelopeHash: string) => void;
  fetcher?: typeof fetch;
}

/**
 * Coordinates idempotent conditional-release sealing for one vault.
 * Keeps prepared envelopes in memory only during retryable attempts within the unlocked session.
 */
export function createReleaseSyncCoordinator(options: ReleaseSyncCoordinatorOptions) {
  const pending = new Map<string, PreparedAssetRelease>();
  let active = false;

  async function syncAssetWithKey(
    asset: VaultAsset,
    kek: CryptoKey,
    signal: AbortSignal,
    checkSession: () => void
  ): Promise<string> {
    if (!options.client) {
      throw new Error('Supabase client is unavailable.');
    }
    const provider = options.getProvider();
    if (!provider) {
      throw new Error('Connect your owner wallet to synchronize beneficiary keys.');
    }
    const cacheKey = asset.id.toLowerCase();
    let prepared = pending.get(cacheKey);
    if (!prepared) {
      prepared = await prepareAssetReleaseEnvelope({
        client: options.client,
        provider,
        signTypedData: options.signWithWallet(provider, options.scope.ownerWallet),
        kek,
        asset,
        scope: options.scope,
        releaseBaseUrl: options.releaseBaseUrl,
        signal,
        checkSession,
        fetcher: options.fetcher,
      });
      pending.set(cacheKey, prepared);
    }

    const result = await submitPreparedRelease({
      prepared,
      releaseBaseUrl: options.releaseBaseUrl,
      client: options.client,
      signal,
      fetcher: options.fetcher,
    });
    pending.delete(cacheKey);
    options.onAssetSynced(asset.id, result.envelopeHash);
    return result.envelopeHash;
  }

  async function syncPendingAssets(assets: VaultAsset[], cancellation: AbortSignal) {
    if (active) throw new Error('Key synchronization is already in progress.');
    active = true;
    const syncedIds: string[] = [];
    const failed: { assetId: string; message: string }[] = [];
    try {
      const eligible = assets.filter(
        (asset) =>
          asset.encryptionVersion === 1 &&
          asset.sharedWithMeera &&
          !asset.isDraft &&
          !asset.releaseSynced
      );
      if (eligible.length === 0) {
        return { syncedIds, failed };
      }
      await options.session.withOwnerKey(
        options.scope.ownerId,
        options.scope.vaultId,
        async (kek, unlocked, checkSession) => {
          const signal = AbortSignal.any([unlocked, cancellation]);
          const check = () => {
            signal.throwIfAborted();
            checkSession();
          };
          for (const asset of eligible) {
            check();
            try {
              await syncAssetWithKey(asset, kek, signal, check);
              syncedIds.push(asset.id);
            } catch (error) {
              check();
              failed.push({
                assetId: asset.id,
                message:
                  error instanceof Error
                    ? error.message
                    : 'Could not synchronize key for this asset.',
              });
            }
          }
        }
      );
      return { syncedIds, failed };
    } finally {
      active = false;
    }
  }

  function clearPending() {
    pending.clear();
  }

  return {
    syncAssetWithKey,
    syncPendingAssets,
    clearPending,
    hasPending: (assetId: string) => pending.has(assetId.toLowerCase()),
  };
}
