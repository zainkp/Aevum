import { Interface, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI } from '../contracts/aevumVault.ts';
import { fetchOnChainVaultSnapshot } from './contractService.ts';
import { approvedDeployment, enrollmentAddress, type EnrollmentDesignation, type EnrollmentSigner, type EnrollmentVault } from './enrollmentInvitation.ts';
import type { InjectedEthereumProvider } from './injectedWallet.ts';

const vaultInterface = new Interface(AEVUM_VAULT_ABI);

export type EnrollmentVerificationErrorCode =
  | 'rpc-unavailable'
  | 'wallet-mismatch'
  | 'checkpoint-unavailable'
  | 'checkpoint-hash-mismatch'
  | 'invalid-registration-proof'
  | 'designation-changed'
  | 'vault-recovered'
  | 'vault-not-found'
  | 'history-unavailable';

export class EnrollmentVerificationError extends Error {
  readonly code: EnrollmentVerificationErrorCode;
  readonly details?: {
    storedBlock?: number;
    latestBlock?: number;
  };

  constructor(
    code: EnrollmentVerificationErrorCode,
    message: string,
    details?: { storedBlock?: number; latestBlock?: number }
  ) {
    super(message);
    this.name = 'EnrollmentVerificationError';
    this.code = code;
    this.details = details;
  }
}

export function classifyEnrollmentError(err: unknown): {
  code: EnrollmentVerificationErrorCode | 'unknown';
  title: string;
  message: string;
  canRenew: boolean;
} {
  if (err instanceof EnrollmentVerificationError) {
    const titles: Record<EnrollmentVerificationErrorCode, string> = {
      'rpc-unavailable': 'Network or RPC temporarily unavailable',
      'wallet-mismatch': 'Wallet mismatch',
      'checkpoint-unavailable': 'Historical enrollment checkpoint unavailable',
      'checkpoint-hash-mismatch': 'Enrollment checkpoint hash mismatch',
      'invalid-registration-proof': 'Invalid registration proof',
      'designation-changed': 'Beneficiary designation changed',
      'vault-recovered': 'Vault already recovered',
      'vault-not-found': 'Vault not found on this network',
      'history-unavailable': 'On-chain history temporarily unavailable',
    };
    const canRenew =
      err.code === 'checkpoint-unavailable' ||
      err.code === 'checkpoint-hash-mismatch' ||
      err.code === 'designation-changed' ||
      err.code === 'invalid-registration-proof';
    return {
      code: err.code,
      title: titles[err.code],
      message: err.message,
      canRenew,
    };
  }

  const message = err instanceof Error ? err.message : 'Could not verify the registration.';
  if (/signature|receipt|fingerprint|binding|malformed|unsupported fields|invalid rsa|validity period|expired|superseded|does not match its signed/i.test(message)) {
    return {
      code: 'invalid-registration-proof',
      title: 'Invalid registration proof',
      message,
      canRenew: true,
    };
  }
  if (/wallet|signer|switch to|connect your/i.test(message)) {
    return {
      code: 'wallet-mismatch',
      title: 'Wallet mismatch',
      message,
      canRenew: false,
    };
  }
  if (/already been recovered/i.test(message)) {
    return {
      code: 'vault-recovered',
      title: 'Vault already recovered',
      message,
      canRenew: false,
    };
  }
  return {
    code: 'unknown',
    title: 'Registration status needs review',
    message,
    canRenew: false,
  };
}

async function enrollmentBlock(provider: InjectedEthereumProvider, block: string, storedBlock?: number) {
  let raw: unknown;
  try {
    raw = await provider.request({ method: 'eth_getBlockByNumber', params: [block, false] });
  } catch {
    // Wallet RPC errors can contain untrusted data and may be transient network outages.
    throw new EnrollmentVerificationError(
      'rpc-unavailable',
      'The blockchain RPC or network is temporarily unavailable. Check your connection and try again.'
    );
  }
  if (raw === null || raw === undefined) {
    if (block === 'latest') {
      throw new EnrollmentVerificationError(
        'rpc-unavailable',
        'Could not read the latest block from the blockchain network. Try again shortly.'
      );
    }
    throw new EnrollmentVerificationError(
      'checkpoint-unavailable',
      storedBlock !== undefined
        ? `The saved enrollment checkpoint (block ${storedBlock}) is unavailable on the connected chain. If the node was restarted or pruned, start a registration renewal. Your existing registration has not been cleared.`
        : 'The saved enrollment checkpoint is unavailable on the connected chain. If the node was restarted or pruned, start a registration renewal. Your existing registration has not been cleared.',
      storedBlock !== undefined ? { storedBlock } : undefined
    );
  }
  const result = raw as { number?: unknown; hash?: unknown };
  const number = Number(result?.number);
  if (typeof result?.number === 'string' && /^0x[0-9a-f]+$/i.test(result.number) &&
    Number.isSafeInteger(number) && typeof result?.hash === 'string' && /^0x[\da-fA-F]{64}$/.test(result.hash)) {
    return { designationBlock: number, designationBlockHash: result.hash.toLowerCase() };
  }
  throw new EnrollmentVerificationError(
    'rpc-unavailable',
    'Could not read a valid block response from the blockchain network. Try again.'
  );
}

export function enrollmentCheckpoint(provider: InjectedEthereumProvider) {
  return enrollmentBlock(provider, 'latest');
}

export async function requireUnchangedDesignation(provider: InjectedEthereumProvider, invitation: EnrollmentVault & EnrollmentDesignation) {
  const { contractAddress } = approvedDeployment(invitation.chainId, invitation.contractAddress);
  const latest = await enrollmentCheckpoint(provider);
  if (latest.designationBlock < invitation.designationBlock) {
    throw new EnrollmentVerificationError(
      'checkpoint-unavailable',
      `The saved enrollment checkpoint (block ${invitation.designationBlock}) is beyond the current chain height (block ${latest.designationBlock}). If the local chain was reset, start a registration renewal using your existing recovery kit. Your existing registration has not been cleared.`,
      { storedBlock: invitation.designationBlock, latestBlock: latest.designationBlock }
    );
  }
  const anchor = await enrollmentBlock(provider, toQuantity(invitation.designationBlock), invitation.designationBlock);
  if (anchor.designationBlock !== invitation.designationBlock ||
    anchor.designationBlockHash !== invitation.designationBlockHash) {
    throw new EnrollmentVerificationError(
      'checkpoint-hash-mismatch',
      `The enrollment checkpoint changed: block ${invitation.designationBlock} has a different hash than when this registration was created. If the local chain was reset or reorganized, start a registration renewal using your existing recovery kit. Your existing registration has not been cleared.`,
      { storedBlock: invitation.designationBlock, latestBlock: latest.designationBlock }
    );
  }
  if (latest.designationBlock === anchor.designationBlock) return;

  const topics = vaultInterface.encodeFilterTopics('BeneficiaryUpdated', [invitation.vaultId]);
  const logs: unknown = await provider.request({ method: 'eth_getLogs', params: [{
    address: contractAddress, topics, fromBlock: toQuantity(anchor.designationBlock + 1), toBlock: toQuantity(latest.designationBlock),
  }] }).catch(() => null);
  if (!Array.isArray(logs)) {
    throw new EnrollmentVerificationError(
      'history-unavailable',
      'Could not verify the on-chain beneficiary history. The RPC node may be temporarily unavailable.'
    );
  }
  if (logs.length) {
    throw new EnrollmentVerificationError(
      'designation-changed',
      'The on-chain beneficiary designation changed after this registration was created. Start a registration renewal or ask the owner for a new invitation.'
    );
  }
}

export function watchEnrollmentWallet(provider: InjectedEthereumProvider, invalidate: () => void) {
  const events = ['accountsChanged', 'chainChanged', 'disconnect'];
  for (const event of events) provider.on?.(event, invalidate);
  return () => {
    for (const event of events) provider.removeListener?.(event, invalidate);
  };
}

export async function requireEnrollmentWallet(provider: InjectedEthereumProvider, chainId: number, address?: string) {
  const [accounts, network] = await Promise.all([
    provider.request({ method: 'eth_accounts' }),
    provider.request({ method: 'eth_chainId' }),
  ]).catch(() => {
    throw new EnrollmentVerificationError('rpc-unavailable', 'Could not read the connected wallet. Reconnect and try again.');
  });
  if (typeof network !== 'string' || !/^0x[0-9a-f]+$/i.test(network) || BigInt(network) !== BigInt(chainId)) {
    throw new EnrollmentVerificationError('wallet-mismatch', `Switch your wallet to chain ID ${chainId} and try again.`);
  }
  if (!Array.isArray(accounts) || accounts.length === 0) {
    throw new EnrollmentVerificationError('wallet-mismatch', 'Connect your wallet to continue.');
  }
  const account = enrollmentAddress(accounts[0]);
  if (address && account !== address) {
    throw new EnrollmentVerificationError('wallet-mismatch', 'Switch to the wallet designated in the invitation.');
  }
  return account;
}

export async function readEnrollmentVault(
  provider: InjectedEthereumProvider, vault: Pick<EnrollmentVault, 'chainId' | 'contractAddress' | 'vaultId' | 'beneficiary'>
) {
  approvedDeployment(vault.chainId, vault.contractAddress);
  const snapshot = await fetchOnChainVaultSnapshot(vault.vaultId, vault.chainId, provider);
  if (!snapshot) {
    throw new EnrollmentVerificationError('vault-not-found', 'Could not verify a registered vault on this network.');
  }
  if (snapshot.recovered || snapshot.status === 'Recovered') {
    throw new EnrollmentVerificationError('vault-recovered', 'This vault has already been recovered.');
  }
  if (snapshot.beneficiary !== vault.beneficiary) {
    throw new EnrollmentVerificationError('wallet-mismatch', 'The beneficiary wallet does not match the current on-chain designation.');
  }
  return snapshot;
}

export async function verifyEnrollmentWallet(provider: InjectedEthereumProvider, invitation: EnrollmentVault) {
  await requireEnrollmentWallet(provider, invitation.chainId, invitation.beneficiary);
  const live = await readEnrollmentVault(provider, invitation);
  if (live.owner !== invitation.owner) {
    throw new EnrollmentVerificationError('wallet-mismatch', 'The invitation signer does not match the current vault owner.');
  }
  await requireEnrollmentWallet(provider, invitation.chainId, invitation.beneficiary);
}

export async function connectEnrollmentWallet(provider: InjectedEthereumProvider) {
  try {
    await provider.request({ method: 'eth_requestAccounts' });
  } catch {
    throw new Error('Wallet connection did not complete. Check your wallet and try again.');
  }
}

export function enrollmentWalletSigner(provider: InjectedEthereumProvider, address: string): EnrollmentSigner {
  return async (payload) => {
    try {
      const signature = await provider.request({ method: 'eth_signTypedData_v4', params: [address, JSON.stringify(payload)] });
      if (typeof signature === 'string') return signature;
    } catch {
      // Never expose raw provider errors, which can include signing payloads.
    }
    throw new Error('Wallet signature did not complete. Check your wallet and try again.');
  };
}
