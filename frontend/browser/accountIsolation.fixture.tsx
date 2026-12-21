import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '../src/context/AuthContext';
import { EncryptionProvider, useEncryption } from '../src/context/EncryptionContext';
import { VaultProvider, useVault } from '../src/context/VaultContext';
import { supabase } from '../src/lib/supabase';

const renders: unknown[] = [];

function Probe() {
  const { user, session, loading: authLoading, signIn, signOut } = useAuth();
  const vault = useVault();
  const encryption = useEncryption();
  // Record every render so a stale value visible before an effect runs fails the test.
  renders.push({
    owner: user?.id ?? null,
    authLoading,
    refreshed: session?.access_token === 'synthetic-refreshed',
    vaultId: vault.vaultId,
    ready: vault.vaultIdentityReady,
    hasVault: vault.hasVault,
    loading: vault.loading,
    assets: vault.assets.map(asset => asset.title),
    visibleAssets: encryption.visibleAssets.map(asset => asset.title),
    beneficiary: vault.beneficiary?.name ?? null,
    activity: vault.events.map(event => event.title),
    checkIns: vault.checkInHistory.length,
    lastCheckIn: vault.lastCheckInAt,
    schedule: [vault.intervalDays, vault.graceDays],
    dismissed: vault.checklistDismissed,
    contract: vault.contractAddress,
    encryption: encryption.status,
  });
  Object.assign(window, {
    isolationProbe: {
      renders,
      signIn: (email: string) => signIn(email, 'synthetic-only'),
      signOut,
      refresh: () => supabase!.auth.refreshSession().then(({ error }) => !error),
      retry: vault.retryVaultLookup,
    },
  });
  return <button onClick={encryption.requestPassphrase}>Open vault passphrase</button>;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <AuthProvider>
      <VaultProvider>
        <EncryptionProvider>
          <Probe />
        </EncryptionProvider>
      </VaultProvider>
    </AuthProvider>
  </StrictMode>,
);
