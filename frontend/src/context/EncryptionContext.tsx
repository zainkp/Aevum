import {
  createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode,
} from 'react';
import { VaultPassphraseDialog } from '../components/VaultPassphraseDialog';
import { restoreAssetMetadata } from '../services/assetContent';
import type { VaultAsset } from '../types/aevum';
import { createAssetWriter } from './assetCreation';
import { createAssetDownloader } from './assetDownload';
import { createReleaseSyncCoordinator } from './releaseSync';
import { supabase } from '../lib/supabase';
import { enrollmentWalletSigner } from '../services/enrollmentWallet';
import { getInjectedProvider } from '../services/injectedWallet';
import { releaseServiceOrigin } from '../services/releaseService';
import { initializeVaultEncryption, readVaultEncryption } from '../services/vaultService';
import { useAuth } from './AuthContext';
import { createEncryptionSession, type EncryptionSnapshot } from './encryptionSession';
import { useVault } from './VaultContext';
import { useOptionalWallet } from './WalletContext';

interface EncryptionContextValue extends EncryptionSnapshot {
  assetWriter: ReturnType<typeof createAssetWriter> | null;
  downloadAsset: ReturnType<typeof createAssetDownloader> | null;
  syncPendingSharedAssets: ((cancellation: AbortSignal) => Promise<{
    syncedIds: string[];
    failed: { assetId: string; message: string }[];
  }>) | null;
  releaseServiceConfigured: boolean;
  visibleAssets: VaultAsset[];
  requestPassphrase: () => void;
  lockVault: () => void;
  refreshEncryptionStatus: () => void;
}

const EncryptionContext = createContext<EncryptionContextValue | null>(null);

export function EncryptionProvider({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const {
    vaultId, vaultIdentityReady, resolveOrCreateVaultId, retryVaultLookup, loading, error, assets, confirmAsset,
    beneficiary, onChainVaultId, onChainChainId, contractAddress, markAssetReleaseSynced,
  } = useVault();
  const wallet = useOptionalWallet();
  const connectedAddress = wallet?.address ?? null;
  const savedAddress = wallet?.savedAddress ?? null;
  const activeChainId = wallet?.chainId ?? null;
  const owner = vaultIdentityReady ? user?.id ?? null : null;
  const [open, setOpen] = useState(false);
  const [visible, setVisible] = useState<{
    owner: string; vaultId: string; source: VaultAsset[]; assets: VaultAsset[];
  } | null>(null);
  const [snapshot, setSnapshot] = useState<EncryptionSnapshot>({
    status: 'loading', busy: false, message: null,
  });
  const sessionRef = useRef<ReturnType<typeof createEncryptionSession> | null>(null);
  if (!sessionRef.current) {
    sessionRef.current = createEncryptionSession({
      resolve: resolveOrCreateVaultId, read: readVaultEncryption, initialize: initializeVaultEncryption,
    }, (next) => {
      if (next.status !== 'unlocked') setVisible(null);
      if (next.status !== 'unconfigured' && next.status !== 'locked') setOpen(false);
      setSnapshot(next);
    });
  }
  const session = sessionRef.current;
  const unlocked = snapshot.status === 'unlocked';
  const releaseBaseUrl = releaseServiceOrigin();
  const ownerWallet = savedAddress && connectedAddress &&
    savedAddress.toLowerCase() === connectedAddress.toLowerCase() ? savedAddress : null;
  const releaseSync = useMemo(() => {
    if (
      !unlocked || !owner || !vaultId || !releaseBaseUrl || !ownerWallet ||
      !onChainVaultId || !onChainChainId || !contractAddress ||
      activeChainId !== onChainChainId || !beneficiary?.id || !beneficiary?.walletAddress
    ) {
      return null;
    }
    return createReleaseSyncCoordinator({
      session,
      client: supabase,
      releaseBaseUrl,
      scope: {
        ownerId: owner,
        vaultId,
        onChainVaultId,
        chainId: onChainChainId,
        contractAddress,
        beneficiaryId: beneficiary.id,
        beneficiaryWallet: beneficiary.walletAddress,
        ownerWallet,
      },
      getProvider: getInjectedProvider,
      signWithWallet: enrollmentWalletSigner,
      onAssetSynced: (assetId, envelopeHash) => markAssetReleaseSynced(owner, vaultId, assetId, envelopeHash),
    });
  }, [
    unlocked, owner, vaultId, releaseBaseUrl, ownerWallet, onChainVaultId, onChainChainId,
    contractAddress, activeChainId, beneficiary?.id, beneficiary?.walletAddress, session, markAssetReleaseSynced,
  ]);
  useEffect(() => () => releaseSync?.clearPending(), [releaseSync]);

  const assetWriter = useMemo(() => unlocked && owner && vaultId
    ? createAssetWriter(session, owner, vaultId, confirmAsset, releaseSync?.syncAssetWithKey)
    : null, [session, owner, vaultId, unlocked, confirmAsset, releaseSync]);
  const downloadAsset = useMemo(() => owner && vaultId
    ? createAssetDownloader(session, owner, vaultId)
    : null, [session, owner, vaultId]);
  const syncPendingSharedAssets = useMemo(
    () => releaseSync ? (cancellation: AbortSignal) => releaseSync.syncPendingAssets(assets, cancellation) : null,
    [releaseSync, assets]
  );

  useEffect(() => {
    if (!unlocked || !owner || !vaultId) return;
    let cancelled = false;
    void session.withOwnerKey(owner, vaultId, async (key, signal, check) => {
      const restored: VaultAsset[] = [];
      for (const asset of assets) {
        if (cancelled || signal.aborted) return;
        check();
        restored.push(await restoreAssetMetadata(key, vaultId, asset));
      }
      return restored;
    }).then((restored) => {
      if (restored && !cancelled) setVisible({ owner, vaultId, source: assets, assets: restored });
    }).catch(() => {
      if (!cancelled) setVisible(null);
    });
    return () => { cancelled = true; };
  }, [session, owner, vaultId, assets, unlocked]);

  useLayoutEffect(() => () => session.dispose(), [session]);
  useLayoutEffect(() => {
    void session.setIdentity(owner, owner ? vaultId : null);
  }, [session, owner, vaultId]);
  useLayoutEffect(() => {
    if (!owner || !supabase) return;
    // Invalidate on auth notification before React commits the new identity.
    const { data: { subscription } } = supabase.auth.onAuthStateChange((_event, auth) => {
      if (auth?.user.id !== owner) session.lockVault();
    });
    return () => subscription.unsubscribe();
  }, [session, owner]);

  useEffect(() => {
    const pageHide = () => {
      setOpen(false);
      session.lockVault();
    };
    window.addEventListener('pagehide', pageHide);
    return () => window.removeEventListener('pagehide', pageHide);
  }, [session]);

  useEffect(() => {
    if (snapshot.status !== 'unlocked') return;
    const events = ['keydown', 'pointerdown', 'pointermove', 'touchstart', 'wheel', 'scroll'];
    const activity = (event: Event) => {
      if (event.isTrusted && !document.hidden) session.activity();
    };
    for (const event of events) {
      window.addEventListener(event, activity, { capture: true, passive: true });
    }
    window.addEventListener('focus', session.checkExpiry);
    document.addEventListener('visibilitychange', session.checkExpiry);
    return () => {
      for (const event of events) window.removeEventListener(event, activity, true);
      window.removeEventListener('focus', session.checkExpiry);
      document.removeEventListener('visibilitychange', session.checkExpiry);
    };
  }, [session, snapshot.status]);

  const lookupFailed = !vaultIdentityReady && !loading && !!error;
  const { status, busy, message } = snapshot;
  return (
    <EncryptionContext.Provider value={{
      assetWriter,
      downloadAsset,
      syncPendingSharedAssets,
      releaseServiceConfigured: !!releaseBaseUrl,
      visibleAssets: !owner ? [] : unlocked && visible?.owner === owner &&
        visible.vaultId === vaultId && visible.source === assets ? visible.assets : assets,
      status: lookupFailed ? 'error' : status,
      message: lookupFailed ? 'Could not load your vault. Check your connection and try again.' : message,
      busy,
      requestPassphrase: () => setOpen(true),
      lockVault: session.lockVault,
      refreshEncryptionStatus: lookupFailed || !vaultId ? retryVaultLookup : session.refreshEncryptionStatus,
    }}>
      {children}
      {open && owner && (status === 'unconfigured' || status === 'locked') && (
        <VaultPassphraseDialog
          key={status}
          setup={status === 'unconfigured'}
          busy={busy}
          message={message}
          onSubmit={status === 'unconfigured' ? session.setupEncryption : session.unlockVault}
          onClose={() => { session.dismissMessage(); setOpen(false); }}
        />
      )}
    </EncryptionContext.Provider>
  );
}

export function useEncryption() {
  const context = useContext(EncryptionContext);
  if (!context) throw new Error('useEncryption must be used within an EncryptionProvider');
  return context;
}
