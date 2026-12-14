import { BrowserProvider, ethers, type Eip1193Provider } from 'ethers';
import { supabase, SUPABASE_CONFIG_ERROR_MESSAGE } from '../lib/supabase';

export interface InjectedEthereumProvider extends Eip1193Provider {
  isMetaMask?: boolean;
  on?: (event: string, listener: (...args: unknown[]) => void) => void;
  removeListener?: (event: string, listener: (...args: unknown[]) => void) => void;
}

declare global {
  interface Window {
    ethereum?: InjectedEthereumProvider;
  }
}

export interface WalletConnectionResult {
  address: string;
  chainId: number;
}

export interface VerifiedWalletResult extends WalletConnectionResult {
  message: string;
  signature: string;
}

export interface VerificationMessageParams {
  userId: string;
  address: string;
  nonce: string;
  issuedAt: string;
}

function getSupabaseClient() {
  if (!supabase) {
    throw new Error(SUPABASE_CONFIG_ERROR_MESSAGE);
  }
  return supabase;
}

export function getInjectedProvider(): InjectedEthereumProvider | null {
  if (typeof window === 'undefined' || !window.ethereum) {
    return null;
  }
  return window.ethereum;
}

export function isInjectedWalletAvailable(): boolean {
  return getInjectedProvider() !== null;
}

export function formatShortAddress(address: string | null | undefined): string {
  if (!address) return '';
  if (address.length < 10) return address;
  return `${address.slice(0, 6)}...${address.slice(-4)}`;
}

export function getChainLabel(chainId: number | null): string {
  if (chainId === null) return 'Unknown network';
  switch (chainId) {
    case 1:
      return 'Ethereum Mainnet (1)';
    case 11155111:
      return 'Sepolia Testnet (11155111)';
    case 137:
      return 'Polygon Mainnet (137)';
    case 80002:
      return 'Polygon Amoy (80002)';
    case 8453:
      return 'Base Mainnet (8453)';
    case 84532:
      return 'Base Sepolia (84532)';
    case 31337:
      return 'Hardhat Local (31337)';
    default:
      return `Chain ID ${chainId}`;
  }
}

function getNestedErrorCode(err: unknown): unknown {
  if (!err || typeof err !== 'object') return undefined;
  const record = err as {
    code?: unknown;
    data?: { originalError?: { code?: unknown } };
    info?: { error?: { code?: unknown } };
  };
  return record.code ?? record.info?.error?.code ?? record.data?.originalError?.code;
}

function isUserRejectedError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const record = err as { code?: unknown; info?: { error?: { code?: unknown } } };
  return (
    record.code === 4001 ||
    record.code === 'ACTION_REJECTED' ||
    record.info?.error?.code === 4001
  );
}

function isChainNotAddedError(err: unknown): boolean {
  const code = getNestedErrorCode(err);
  return code === 4902;
}

const DUPLICATE_WALLET_ERROR_MESSAGE =
  'This wallet address is already linked to another Aevum account. Please switch to a different account in MetaMask and try again.';

function toWalletPersistenceError(
  err: { code?: string | null; message?: string | null; status?: number | null },
  httpStatus?: number
): Error {
  const message = err.message ?? '';
  const lower = message.toLowerCase();
  const status = httpStatus ?? err.status;
  if (
    err.code === '23505' ||
    status === 409 ||
    lower.includes('duplicate key') ||
    lower.includes('unique')
  ) {
    return new Error(DUPLICATE_WALLET_ERROR_MESSAGE);
  }
  return new Error(message || 'Failed to save wallet address.');
}

export function parseChainIdHex(chainIdValue: unknown): number | null {
  if (typeof chainIdValue === 'number' && Number.isFinite(chainIdValue)) {
    return chainIdValue;
  }
  if (typeof chainIdValue === 'string' && chainIdValue.trim()) {
    const parsed = chainIdValue.startsWith('0x')
      ? Number.parseInt(chainIdValue, 16)
      : Number.parseInt(chainIdValue, 10);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export async function getPassiveWalletState(): Promise<{
  address: string | null;
  chainId: number | null;
}> {
  const injected = getInjectedProvider();
  if (!injected) {
    return { address: null, chainId: null };
  }

  try {
    const [accountsRaw, chainIdRaw] = await Promise.all([
      injected.request({ method: 'eth_accounts' }) as Promise<unknown>,
      injected.request({ method: 'eth_chainId' }) as Promise<unknown>,
    ]);

    const accounts = Array.isArray(accountsRaw) ? accountsRaw : [];
    const first = typeof accounts[0] === 'string' ? accounts[0] : null;
    const address = first ? ethers.getAddress(first) : null;
    const chainId = parseChainIdHex(chainIdRaw);
    return { address, chainId };
  } catch {
    return { address: null, chainId: null };
  }
}

export async function connectWallet(): Promise<WalletConnectionResult> {
  const injected = getInjectedProvider();
  if (!injected) {
    throw new Error(
      'No Ethereum wallet detected. Install MetaMask or another browser wallet extension to continue.'
    );
  }

  try {
    try {
      await injected.request({
        method: 'wallet_requestPermissions',
        params: [{ eth_accounts: {} }],
      });
    } catch (permErr) {
      if (isUserRejectedError(permErr)) {
        throw new Error('Wallet connection was cancelled.');
      }
      // Fall back to eth_requestAccounts if wallet_requestPermissions is unsupported (e.g. -32601)
    }

    const provider = new BrowserProvider(injected);
    const accounts = (await provider.send('eth_requestAccounts', [])) as unknown;
    const first = Array.isArray(accounts) && typeof accounts[0] === 'string' ? accounts[0] : null;
    if (!first) {
      throw new Error('No wallet account was returned by your browser wallet.');
    }

    const address = ethers.getAddress(first);
    const network = await provider.getNetwork();
    return {
      address,
      chainId: Number(network.chainId),
    };
  } catch (err) {
    if (isUserRejectedError(err)) {
      throw new Error('Wallet connection was cancelled.');
    }
    throw err instanceof Error ? err : new Error('Failed to connect wallet.');
  }
}

export async function switchNetwork(targetChainId: number): Promise<number> {
  const injected = getInjectedProvider();
  if (!injected) {
    throw new Error(
      'No Ethereum wallet detected. Install MetaMask or another browser wallet extension to continue.'
    );
  }

  const chainIdHex = `0x${targetChainId.toString(16)}`;

  try {
    await injected.request({
      method: 'wallet_switchEthereumChain',
      params: [{ chainId: chainIdHex }],
    });
  } catch (err) {
    if (isUserRejectedError(err)) {
      throw new Error('Network switch was cancelled.');
    }

    if (isChainNotAddedError(err) && targetChainId === 31337) {
      try {
        await injected.request({
          method: 'wallet_addEthereumChain',
          params: [
            {
              chainId: chainIdHex,
              chainName: 'Hardhat Local',
              rpcUrls: ['http://127.0.0.1:8545'],
              nativeCurrency: {
                name: 'Ether',
                symbol: 'ETH',
                decimals: 18,
              },
            },
          ],
        });
      } catch (addErr) {
        if (isUserRejectedError(addErr)) {
          throw new Error('Network switch was cancelled.');
        }
        throw addErr instanceof Error
          ? addErr
          : new Error('Failed to add Hardhat Local (31337) network to your wallet.');
      }
    } else {
      throw err instanceof Error
        ? err
        : new Error(`Failed to switch to ${getChainLabel(targetChainId)}.`);
    }
  }

  try {
    const activeChainHex = await injected.request({ method: 'eth_chainId' });
    return parseChainIdHex(activeChainHex) ?? targetChainId;
  } catch {
    return targetChainId;
  }
}

export function buildVerificationMessage(params: VerificationMessageParams): string {
  return [
    'Aevum Wallet Ownership Verification',
    '',
    'Sign this message to link your Ethereum-compatible wallet to your Aevum account.',
    'This verification is free (no gas fee) and does not initiate any blockchain transaction.',
    '',
    `Account ID: ${params.userId}`,
    `Wallet Address: ${params.address}`,
    `Nonce: ${params.nonce}`,
    `Issued At: ${params.issuedAt}`,
  ].join('\n');
}

export async function signAndVerifyWalletOwnership(
  userId: string
): Promise<VerifiedWalletResult> {
  const { address, chainId } = await connectWallet();
  const injected = getInjectedProvider();
  if (!injected) {
    throw new Error('Browser wallet became unavailable.');
  }

  const nonce = crypto.randomUUID();
  const issuedAt = new Date().toISOString();
  const message = buildVerificationMessage({
    userId,
    address,
    nonce,
    issuedAt,
  });

  let signature: string;
  try {
    const provider = new BrowserProvider(injected);
    const signer = await provider.getSigner(address);
    signature = await signer.signMessage(message);
  } catch (err) {
    if (isUserRejectedError(err)) {
      throw new Error('Signature request was cancelled. Wallet ownership was not verified.');
    }
    throw err instanceof Error ? err : new Error('Failed to sign verification message.');
  }

  let recoveredAddress: string;
  try {
    recoveredAddress = ethers.verifyMessage(message, signature);
  } catch {
    throw new Error('Wallet signature could not be verified.');
  }

  if (recoveredAddress.toLowerCase() !== address.toLowerCase()) {
    throw new Error(
      'Signature verification failed: recovered signer does not match the connected wallet.'
    );
  }

  return {
    address,
    chainId,
    message,
    signature,
  };
}

export async function fetchSavedWalletAddress(userId: string): Promise<string | null> {
  const client = getSupabaseClient();
  const { data, error } = await client
    .from('profiles')
    .select('primary_wallet_address')
    .eq('id', userId)
    .maybeSingle<{ primary_wallet_address: string | null }>();

  if (error) {
    throw new Error(error.message);
  }

  const raw = data?.primary_wallet_address?.trim();
  if (!raw) return null;

  try {
    return ethers.getAddress(raw);
  } catch {
    return raw;
  }
}

export async function saveVerifiedWalletAddress(
  userId: string,
  vaultId: string | null,
  address: string,
  profileMeta?: { email?: string; fullName?: string }
): Promise<string> {
  const client = getSupabaseClient();
  const checksummed = ethers.getAddress(address);
  // Supabase schema enforces lowercase hex regex: ^0x[a-f0-9]{40}$
  const dbAddress = checksummed.toLowerCase();
  const nowIso = new Date().toISOString();

  const {
    data: updatedProfile,
    error: profileUpdateError,
    status: profileUpdateStatus,
  } = await client
    .from('profiles')
    .update({
      primary_wallet_address: dbAddress,
      updated_at: nowIso,
    })
    .eq('id', userId)
    .select('id')
    .maybeSingle<{ id: string }>();

  if (profileUpdateError) {
    throw toWalletPersistenceError(profileUpdateError, profileUpdateStatus);
  }

  if (!updatedProfile) {
    const { error: upsertError, status: upsertStatus } = await client.from('profiles').upsert({
      id: userId,
      email: profileMeta?.email ?? '',
      full_name: profileMeta?.fullName ?? '',
      primary_wallet_address: dbAddress,
      updated_at: nowIso,
    });

    if (upsertError) {
      throw toWalletPersistenceError(upsertError, upsertStatus);
    }
  }

  if (vaultId) {
    const { error: vaultError, status: vaultStatus } = await client
      .from('vaults')
      .update({
        owner_wallet_address: dbAddress,
        updated_at: nowIso,
      })
      .eq('id', vaultId)
      .eq('owner_id', userId);

    if (vaultError) {
      throw toWalletPersistenceError(vaultError, vaultStatus);
    }
  }

  return checksummed;
}

export async function clearSavedWalletAddress(
  userId: string,
  vaultId: string | null
): Promise<void> {
  const client = getSupabaseClient();
  const nowIso = new Date().toISOString();

  const { error: profileError } = await client
    .from('profiles')
    .update({
      primary_wallet_address: null,
      updated_at: nowIso,
    })
    .eq('id', userId);

  if (profileError) {
    throw new Error(profileError.message);
  }

  if (vaultId) {
    const { error: vaultError } = await client
      .from('vaults')
      .update({
        owner_wallet_address: null,
        updated_at: nowIso,
      })
      .eq('id', vaultId)
      .eq('owner_id', userId);

    if (vaultError) {
      throw new Error(vaultError.message);
    }
  }
}
