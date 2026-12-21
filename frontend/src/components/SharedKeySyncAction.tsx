import { RefreshCw, ShieldCheck } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useEncryption } from '../context/EncryptionContext';
import { useVault } from '../context/VaultContext';
import { useWallet } from '../context/WalletContext';
import { sharingPending } from '../services/assetContent';

export function SharedKeySyncAction() {
  const { assets, beneficiary, onChainVaultId, onChainChainId, contractAddress } = useVault();
  const { status, syncPendingSharedAssets, releaseServiceConfigured, requestPassphrase } = useEncryption();
  const { address: connectedAddress, savedAddress, chainId: activeChainId } = useWallet();

  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const controllerRef = useRef<AbortController | null>(null);

  useEffect(() => () => controllerRef.current?.abort(), []);

  const pendingAssets = assets.filter(
    (asset) => asset.encryptionVersion === 1 && !asset.isDraft && sharingPending(asset)
  );

  if (pendingAssets.length === 0 && !message && !error) return null;

  const hasWalletAndVault = Boolean(
    beneficiary?.walletAddress && onChainVaultId && onChainChainId && contractAddress
  );
  if (!hasWalletAndVault || !releaseServiceConfigured) {
    return null;
  }

  const walletReady = Boolean(
    savedAddress &&
      connectedAddress &&
      savedAddress.toLowerCase() === connectedAddress.toLowerCase() &&
      activeChainId === onChainChainId
  );

  async function handleSync() {
    if (!syncPendingSharedAssets || busy) return;
    setError('');
    setMessage('');
    setBusy(true);
    const controller = new AbortController();
    controllerRef.current = controller;
    try {
      const result = await syncPendingSharedAssets(controller.signal);
      if (result.failed.length > 0) {
        setError(result.failed[0].message);
      }
      if (result.syncedIds.length > 0) {
        setMessage(
          `Sealed ${result.syncedIds.length} shared ${result.syncedIds.length === 1 ? 'asset' : 'assets'} for conditional release.`
        );
      }
    } catch (err) {
      if (!controller.signal.aborted) {
        setError(err instanceof Error ? err.message : 'Could not synchronize beneficiary keys.');
      }
    } finally {
      if (controllerRef.current === controller) {
        controllerRef.current = null;
      }
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Conditional key release synchronization"
      className="bg-surface border border-border rounded-card p-5 shadow-card flex flex-wrap items-center justify-between gap-4"
    >
      <div className="flex items-start gap-3 min-w-0">
        <ShieldCheck className="w-5 h-5 text-sage-deep shrink-0 mt-0.5" strokeWidth={1.75} />
        <div className="min-w-0">
          <p className="font-body text-body-medium text-ink">
            {pendingAssets.length === 0
              ? 'Shared asset keys synchronized'
              : `${pendingAssets.length} shared ${pendingAssets.length === 1 ? 'asset has' : 'assets have'} Key pending`}
          </p>
          <p className="font-body text-label text-ink-secondary mt-0.5">
            {pendingAssets.length === 0
              ? 'All shared encrypted assets are sealed for conditional recovery.'
              : status !== 'unlocked'
              ? 'Unlock your vault to seal beneficiary recovery keys for conditional release.'
              : !walletReady
              ? `Connect your verified owner wallet on chain ${onChainChainId} to authorize conditional release.`
              : 'Seal the beneficiary key envelopes so recovery can proceed only after a finalized claim.'}
          </p>
          {message && (
            <p role="status" className="font-label text-label text-sage-deep mt-2">
              {message}
            </p>
          )}
          {error && (
            <p role="alert" className="font-label text-label text-clay mt-2">
              {error}
            </p>
          )}
        </div>
      </div>

      {pendingAssets.length > 0 && (status !== 'unlocked' ? (
        <button
          type="button"
          onClick={requestPassphrase}
          className="min-h-[44px] px-4 py-2 rounded-control border border-ink text-ink font-label text-label hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage shrink-0"
        >
          Unlock vault
        </button>
      ) : (
        <button
          type="button"
          disabled={busy || !syncPendingSharedAssets || !walletReady}
          onClick={() => void handleSync()}
          className="min-h-[44px] px-4 py-2 rounded-control bg-ink text-surface font-label text-label inline-flex items-center gap-2 hover:bg-ink/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sage disabled:opacity-60 shrink-0"
        >
          <RefreshCw className={`w-4 h-4 ${busy ? 'animate-spin' : ''}`} strokeWidth={1.75} />
          <span>{busy ? 'Synchronizing keys…' : 'Synchronize shared asset keys'}</span>
        </button>
      ))}
    </section>
  );
}
