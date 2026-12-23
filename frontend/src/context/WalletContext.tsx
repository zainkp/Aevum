import { ethers } from 'ethers';
import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { isSupabaseConfigured, supabase } from '../lib/supabase';
import {
  clearSavedWalletAddress,
  fetchSavedWalletAddress,
  getInjectedProvider,
  getPassiveWalletState,
  isInjectedWalletAvailable,
  parseChainIdHex,
  saveVerifiedWalletAddress,
  signAndVerifyWalletOwnership,
  switchNetwork,
} from '../services/walletService';
import { useAuth } from './AuthContext';
import { useVault } from './VaultContext';

interface WalletContextValue {
  address: string | null;
  savedAddress: string | null;
  chainId: number | null;
  isMetaMaskInstalled: boolean;
  isConnected: boolean;
  isVerified: boolean;
  isConnecting: boolean;
  error: string | null;
  connectAndVerify: () => Promise<void>;
  disconnectWallet: () => Promise<{ error: string | null }>;
  switchToLocalhost: () => Promise<void>;
  clearError: () => void;
}

const WalletContext = createContext<WalletContextValue | null>(null);

function getErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message) return err.message;
  return fallback;
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { user, profile } = useAuth();
  const { vaultId } = useVault();
  const userId = user?.id ?? null;

  const [address, setAddress] = useState<string | null>(null);
  const [savedAddress, setSavedAddress] = useState<string | null>(null);
  const [chainId, setChainId] = useState<number | null>(null);
  const [isMetaMaskInstalled, setIsMetaMaskInstalled] = useState<boolean>(() =>
    isInjectedWalletAvailable()
  );
  const [isConnecting, setIsConnecting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const userIdRef = useRef<string | null>(userId);
  userIdRef.current = userId;

  const vaultIdRef = useRef<string | null>(vaultId);
  vaultIdRef.current = vaultId;

  // Reset and load wallet state whenever the authenticated user changes
  useEffect(() => {
    setAddress(null);
    setSavedAddress(null);
    setChainId(null);
    setError(null);
    setIsConnecting(false);
    setIsMetaMaskInstalled(isInjectedWalletAvailable());

    if (!userId) {
      return;
    }

    let cancelled = false;

    const loadInitialWallet = async () => {
      const [passive, persisted] = await Promise.all([
        getPassiveWalletState(),
        isSupabaseConfigured
          ? fetchSavedWalletAddress(userId).catch((err) => {
              if (!cancelled) {
                setError(getErrorMessage(err, 'Unable to load saved wallet address.'));
              }
              return null;
            })
          : Promise.resolve(null),
      ]);

      if (cancelled) return;
      setAddress(passive.address);
      setChainId(passive.chainId);
      setSavedAddress(persisted);
    };

    void loadInitialWallet();

    return () => {
      cancelled = true;
    };
  }, [userId]);

  // Keep vaults.owner_wallet_address synced if a vault is created after wallet verification
  useEffect(() => {
    if (!userId || !vaultId || !savedAddress || !supabase) return;
    const dbAddress = savedAddress.toLowerCase();
    void supabase
      .from('vaults')
      .update({
        owner_wallet_address: dbAddress,
        updated_at: new Date().toISOString(),
      })
      .eq('id', vaultId)
      .eq('owner_id', userId)
      .is('owner_wallet_address', null);
  }, [userId, vaultId, savedAddress]);

  // Listen to EIP-1193 accountsChanged and chainChanged events
  useEffect(() => {
    const injected = getInjectedProvider();
    setIsMetaMaskInstalled(injected !== null);
    if (!injected?.on || !injected?.removeListener) {
      return;
    }

    const handleAccountsChanged = (accountsArg: unknown) => {
      const list = Array.isArray(accountsArg) ? accountsArg : [];
      const first = typeof list[0] === 'string' ? list[0] : null;
      if (!first) {
        setAddress(null);
        return;
      }
      try {
        setAddress(ethers.getAddress(first));
        setError(null);
      } catch {
        setAddress(null);
      }
    };

    const handleChainChanged = (chainIdArg: unknown) => {
      setChainId(parseChainIdHex(chainIdArg));
    };

    injected.on('accountsChanged', handleAccountsChanged);
    injected.on('chainChanged', handleChainChanged);

    return () => {
      injected.removeListener?.('accountsChanged', handleAccountsChanged);
      injected.removeListener?.('chainChanged', handleChainChanged);
    };
  }, [userId]);

  const connectAndVerify = async () => {
    const activeUserId = userIdRef.current;
    if (!activeUserId) {
      setError('You must be signed in to verify wallet ownership.');
      return;
    }

    setError(null);
    setIsConnecting(true);

    try {
      const verified = await signAndVerifyWalletOwnership(activeUserId);
      const persistedAddress = isSupabaseConfigured
        ? await saveVerifiedWalletAddress(activeUserId, vaultIdRef.current, verified.address, {
            email: profile?.email,
            fullName: profile?.fullName,
          })
        : verified.address;

      if (userIdRef.current === activeUserId) {
        setAddress(verified.address);
        setChainId(verified.chainId);
        setSavedAddress(persistedAddress);
        setIsMetaMaskInstalled(true);
      }
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(getErrorMessage(err, 'Failed to connect and verify wallet.'));
      }
    } finally {
      if (userIdRef.current === activeUserId) {
        setIsConnecting(false);
      }
    }
  };

  const disconnectWallet = async (): Promise<{ error: string | null }> => {
    const activeUserId = userIdRef.current;
    if (!activeUserId) {
      return { error: 'You must be signed in to disconnect a wallet.' };
    }

    setError(null);
    setIsConnecting(true);

    try {
      if (isSupabaseConfigured) {
        await clearSavedWalletAddress(activeUserId, vaultIdRef.current);
      }
      if (userIdRef.current === activeUserId) {
        setSavedAddress(null);
        setAddress(null);
      }
      return { error: null };
    } catch (err) {
      const message = getErrorMessage(err, 'Unable to disconnect wallet.');
      if (userIdRef.current === activeUserId) {
        setError(message);
      }
      return { error: message };
    } finally {
      if (userIdRef.current === activeUserId) {
        setIsConnecting(false);
      }
    }
  };

  const switchToLocalhost = async () => {
    const activeUserId = userIdRef.current;
    setError(null);

    try {
      const nextChainId = await switchNetwork(31337);
      if (userIdRef.current === activeUserId) {
        setChainId(nextChainId);
      }
    } catch (err) {
      if (userIdRef.current === activeUserId) {
        setError(getErrorMessage(err, 'Unable to switch to Hardhat Local (31337).'));
      }
    }
  };

  const clearError = () => setError(null);

  const isConnected = Boolean(address);
  const isVerified =
    Boolean(savedAddress) &&
    (!address || address.toLowerCase() === savedAddress!.toLowerCase());

  return (
    <WalletContext.Provider
      value={{
        address,
        savedAddress,
        chainId,
        isMetaMaskInstalled,
        isConnected,
        isVerified,
        isConnecting,
        error,
        connectAndVerify,
        disconnectWallet,
        switchToLocalhost,
        clearError,
      }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useOptionalWallet(): WalletContextValue | null {
  return useContext(WalletContext);
}

export function useWallet(): WalletContextValue {
  const ctx = useContext(WalletContext);
  if (!ctx) {
    throw new Error('useWallet must be used within a WalletProvider');
  }
  return ctx;
}
