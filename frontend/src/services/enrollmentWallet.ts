import { Interface, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI } from '../contracts/aevumVault.ts';
import { fetchOnChainVaultSnapshot } from './contractService.ts';
import { approvedDeployment, enrollmentAddress, type EnrollmentDesignation, type EnrollmentSigner, type EnrollmentVault } from './enrollmentInvitation.ts';
import type { InjectedEthereumProvider } from './injectedWallet.ts';

const vaultInterface = new Interface(AEVUM_VAULT_ABI);

async function enrollmentBlock(provider: InjectedEthereumProvider, block: string) {
  try {
    const result = await provider.request({ method: 'eth_getBlockByNumber', params: [block, false] }) as {
      number?: unknown; hash?: unknown;
    } | null;
    const number = Number(result?.number);
    if (typeof result?.number === 'string' && /^0x[0-9a-f]+$/i.test(result.number) &&
      Number.isSafeInteger(number) && typeof result?.hash === 'string' && /^0x[\da-fA-F]{64}$/.test(result.hash)) {
      return { designationBlock: number, designationBlockHash: result.hash.toLowerCase() };
    }
  } catch {
    // Wallet RPC errors can contain untrusted data.
  }
  throw new Error('Could not verify the on-chain enrollment checkpoint.');
}

export function enrollmentCheckpoint(provider: InjectedEthereumProvider) {
  return enrollmentBlock(provider, 'latest');
}

export async function requireUnchangedDesignation(provider: InjectedEthereumProvider, invitation: EnrollmentVault & EnrollmentDesignation) {
  const { contractAddress } = approvedDeployment(invitation.chainId, invitation.contractAddress);
  const latest = await enrollmentCheckpoint(provider);
  const anchor = await enrollmentBlock(provider, toQuantity(invitation.designationBlock));
  if (latest.designationBlock < invitation.designationBlock || anchor.designationBlock !== invitation.designationBlock ||
    anchor.designationBlockHash !== invitation.designationBlockHash) {
    throw new Error('The enrollment checkpoint changed. Ask the owner for a new invitation.');
  }
  if (latest.designationBlock === anchor.designationBlock) return;

  const topics = vaultInterface.encodeFilterTopics('BeneficiaryUpdated', [invitation.vaultId]);
  const logs: unknown = await provider.request({ method: 'eth_getLogs', params: [{
    address: contractAddress, topics, fromBlock: toQuantity(anchor.designationBlock + 1), toBlock: toQuantity(latest.designationBlock),
  }] }).catch(() => null);
  if (!Array.isArray(logs)) throw new Error('Could not verify the on-chain beneficiary history.');
  if (logs.length) throw new Error('The on-chain beneficiary designation changed. Ask the owner for a new invitation.');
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
  ]).catch(() => { throw new Error('Could not read the connected wallet. Reconnect and try again.'); });
  if (typeof network !== 'string' || !/^0x[0-9a-f]+$/i.test(network) || BigInt(network) !== BigInt(chainId)) {
    throw new Error(`Switch your wallet to chain ID ${chainId} and try again.`);
  }
  if (!Array.isArray(accounts) || accounts.length === 0) throw new Error('Connect your wallet to continue.');
  const account = enrollmentAddress(accounts[0]);
  if (address && account !== address) throw new Error('Switch to the wallet designated in the invitation.');
  return account;
}

export async function readEnrollmentVault(
  provider: InjectedEthereumProvider, vault: Pick<EnrollmentVault, 'chainId' | 'contractAddress' | 'vaultId' | 'beneficiary'>
) {
  approvedDeployment(vault.chainId, vault.contractAddress);
  const snapshot = await fetchOnChainVaultSnapshot(vault.vaultId, vault.chainId, provider);
  if (!snapshot) throw new Error('Could not verify a registered vault on this network.');
  if (snapshot.recovered || snapshot.status === 'Recovered') throw new Error('This vault has already been recovered.');
  if (snapshot.beneficiary !== vault.beneficiary) throw new Error('The beneficiary wallet does not match the current on-chain designation.');
  return snapshot;
}

export async function verifyEnrollmentWallet(provider: InjectedEthereumProvider, invitation: EnrollmentVault) {
  await requireEnrollmentWallet(provider, invitation.chainId, invitation.beneficiary);
  const live = await readEnrollmentVault(provider, invitation);
  if (live.owner !== invitation.owner) throw new Error('The invitation signer does not match the current vault owner.');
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
