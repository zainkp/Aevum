import { BrowserProvider, Contract, Interface, ethers } from 'ethers';
import { AEVUM_VAULT_ABI, getAevumVaultAddress } from '../contracts/aevumVault.ts';
import type {
  OnChainVaultInspection,
  OnChainVaultInspectionStatus,
  OnChainVaultSnapshot,
  OnChainVaultStatus,
} from '../types/aevum';
import { getInjectedProvider, type InjectedEthereumProvider } from './injectedWallet.ts';

const SECONDS_PER_DAY = 86_400;
const contractInterface = new Interface(AEVUM_VAULT_ABI);

export interface OnChainTxResult {
  txHash: string;
  contractAddress: `0x${string}`;
  chainId: number;
}

const CUSTOM_ERROR_MESSAGES: Record<string, string> = {
  VaultAlreadyExists: 'This vault is already registered on-chain.',
  VaultNotFound: 'Vault was not found on-chain for this network.',
  NotVaultOwner: 'Only the registered vault owner wallet can perform this action.',
  NotBeneficiary: 'Only the designated on-chain beneficiary wallet can initiate recovery.',
  InvalidBeneficiary: 'Beneficiary wallet address cannot match the vault owner wallet.',
  InvalidSchedule: 'Check-in interval or grace period is outside allowed contract bounds.',
  VaultAlreadyRecovered: 'This vault has already been recovered on-chain.',
  RecoveryNotEligible:
    'Recovery is not eligible yet. The check-in interval and grace period have not fully elapsed.',
};

const STATUS_FROM_INDEX: readonly OnChainVaultStatus[] = [
  'Active',
  'GracePeriod',
  'RecoveryEligible',
  'Recovered',
];

export function deriveOnChainVaultId(supabaseVaultId: string): string {
  return ethers.id(supabaseVaultId);
}

function extractErrorData(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const record = err as {
    data?: unknown;
    error?: { data?: unknown };
    info?: { error?: { data?: unknown } };
  };
  if (typeof record.data === 'string' && record.data.startsWith('0x')) {
    return record.data;
  }
  if (typeof record.error?.data === 'string' && record.error.data.startsWith('0x')) {
    return record.error.data;
  }
  if (typeof record.info?.error?.data === 'string' && record.info.error.data.startsWith('0x')) {
    return record.info.error.data;
  }
  return null;
}

export function decodeContractError(err: unknown): string {
  if (!err || typeof err !== 'object') {
    return 'An unexpected smart contract error occurred.';
  }

  const record = err as {
    code?: unknown;
    reason?: unknown;
    shortMessage?: unknown;
    message?: unknown;
    error?: { message?: unknown };
    info?: { error?: { code?: unknown; message?: unknown } };
  };

  if (
    record.code === 4001 ||
    record.code === 'ACTION_REJECTED' ||
    record.info?.error?.code === 4001
  ) {
    return 'Transaction was cancelled in MetaMask.';
  }

  const rawData = extractErrorData(err);
  if (rawData) {
    try {
      const parsed = contractInterface.parseError(rawData);
      if (parsed && CUSTOM_ERROR_MESSAGES[parsed.name]) {
        return CUSTOM_ERROR_MESSAGES[parsed.name];
      }
    } catch {
      // Fall through to string matching below
    }
  }

  const nestedMessage =
    typeof record.info?.error?.message === 'string' && record.info.error.message.trim()
      ? record.info.error.message.trim()
      : typeof record.error?.message === 'string' && record.error.message.trim()
        ? record.error.message.trim()
        : '';

  const combinedText = [
    typeof record.reason === 'string' ? record.reason : '',
    typeof record.shortMessage === 'string' ? record.shortMessage : '',
    typeof record.message === 'string' ? record.message : '',
    nestedMessage,
  ]
    .filter(Boolean)
    .join(' ');

  for (const [errorName, friendly] of Object.entries(CUSTOM_ERROR_MESSAGES)) {
    if (combinedText.includes(errorName)) {
      return friendly;
    }
  }

  if (
    typeof record.shortMessage === 'string' &&
    record.shortMessage.trim() &&
    (record.shortMessage.trim() !== 'missing revert data' || !nestedMessage)
  ) {
    return record.shortMessage.trim();
  }
  if (nestedMessage) {
    return nestedMessage;
  }
  if (typeof record.message === 'string' && record.message.trim()) {
    return record.message.trim();
  }

  return 'Smart contract transaction failed.';
}

function isVaultNotFoundError(err: unknown): boolean {
  const rawData = extractErrorData(err);
  if (rawData) {
    try {
      const parsed = contractInterface.parseError(rawData);
      if (parsed?.name === 'VaultNotFound') return true;
    } catch {
      // Fall through to string matching
    }
  }
  if (!err || typeof err !== 'object') return false;
  const record = err as { reason?: unknown; shortMessage?: unknown; message?: unknown };
  const combinedText = [
    typeof record.reason === 'string' ? record.reason : '',
    typeof record.shortMessage === 'string' ? record.shortMessage : '',
    typeof record.message === 'string' ? record.message : '',
  ]
    .filter(Boolean)
    .join(' ');
  return (
    combinedText.includes('VaultNotFound') ||
    combinedText.includes(CUSTOM_ERROR_MESSAGES.VaultNotFound)
  );
}

export function isStaleOnChainStatus(status: OnChainVaultInspectionStatus | null | undefined): boolean {
  return (
    status === 'vault_not_found' ||
    status === 'contract_mismatch' ||
    status === 'no_contract_code'
  );
}

interface RawVaultTuple {
  owner: string;
  createdAt: bigint;
  recovered: boolean;
  beneficiary: string;
  lastCheckIn: bigint;
  checkInInterval: bigint;
  gracePeriod: bigint;
  recoveredAt: bigint;
}

function mapOnChainSnapshot(
  vaultData: RawVaultTuple,
  statusIndex: bigint,
  deadlines: [bigint, bigint]
): OnChainVaultSnapshot {
  const status = STATUS_FROM_INDEX[Number(statusIndex)] ?? 'Active';
  return {
    owner: ethers.getAddress(vaultData.owner),
    beneficiary:
      vaultData.beneficiary === ethers.ZeroAddress
        ? ethers.ZeroAddress
        : ethers.getAddress(vaultData.beneficiary),
    createdAt: Number(vaultData.createdAt),
    lastCheckIn: Number(vaultData.lastCheckIn),
    checkInInterval: Number(vaultData.checkInInterval),
    gracePeriod: Number(vaultData.gracePeriod),
    recovered: Boolean(vaultData.recovered),
    recoveredAt: Number(vaultData.recoveredAt),
    status,
    checkInDeadline: Number(deadlines[0]),
    recoveryEligibleAt: Number(deadlines[1]),
  };
}

async function readContractSnapshot(
  provider: BrowserProvider,
  contractAddress: string,
  onChainVaultId: string
): Promise<OnChainVaultSnapshot> {
  const contract = new Contract(contractAddress, AEVUM_VAULT_ABI, provider);
  const [vaultData, statusIndex, deadlines] = await Promise.all([
    contract.getVault(onChainVaultId) as Promise<RawVaultTuple>,
    contract.getVaultStatus(onChainVaultId) as Promise<bigint>,
    contract.getDeadlines(onChainVaultId) as Promise<[bigint, bigint]>,
  ]);
  return mapOnChainSnapshot(vaultData, statusIndex, deadlines);
}

async function getContractWithSigner() {
  const injected = getInjectedProvider();
  if (!injected) {
    throw new Error(
      'No Ethereum wallet detected. Install MetaMask or another browser wallet extension.'
    );
  }

  const provider = new BrowserProvider(injected);
  const network = await provider.getNetwork();
  const chainId = Number(network.chainId);
  const contractAddress = getAevumVaultAddress(chainId);

  if (!contractAddress) {
    throw new Error(
      `AevumVault contract is not deployed on network chain ID ${chainId}. Switch to a supported network (e.g. Localhost 31337).`
    );
  }

  const signer = await provider.getSigner();
  const contract = new Contract(contractAddress, AEVUM_VAULT_ABI, signer);

  return { contract, contractAddress, chainId };
}

export async function inspectOnChainVaultState(params: {
  onChainVaultId: string;
  chainId: number;
  savedContractAddress?: string | null;
  injected?: InjectedEthereumProvider | null;
}): Promise<OnChainVaultInspection> {
  const configuredContractAddress = getAevumVaultAddress(params.chainId);
  const savedContractAddress = params.savedContractAddress?.trim() || null;

  if (!configuredContractAddress) {
    return {
      status: 'unsupported_network',
      snapshot: null,
      activeChainId: null,
      configuredContractAddress: null,
      savedContractAddress,
      message: `AevumVault is not configured for chain ID ${params.chainId}.`,
    };
  }

  const injected = params.injected === undefined ? getInjectedProvider() : params.injected;
  if (!injected) {
    return {
      status: 'no_provider',
      snapshot: null,
      activeChainId: null,
      configuredContractAddress,
      savedContractAddress,
      message: 'Connect an Ethereum browser wallet to verify live on-chain state.',
    };
  }

  let provider: BrowserProvider;
  let activeChainId: number;
  try {
    provider = new BrowserProvider(injected);
    const activeNetwork = await provider.getNetwork();
    activeChainId = Number(activeNetwork.chainId);
  } catch (err) {
    return {
      status: 'error',
      snapshot: null,
      activeChainId: null,
      configuredContractAddress,
      savedContractAddress,
      message: decodeContractError(err),
    };
  }

  if (activeChainId !== params.chainId) {
    return {
      status: 'wrong_network',
      snapshot: null,
      activeChainId,
      configuredContractAddress,
      savedContractAddress,
      message: `Wallet is on chain ID ${activeChainId}; switch to chain ID ${params.chainId} to read live on-chain state.`,
    };
  }

  if (
    savedContractAddress &&
    savedContractAddress.toLowerCase() !== configuredContractAddress.toLowerCase()
  ) {
    return {
      status: 'contract_mismatch',
      snapshot: null,
      activeChainId,
      configuredContractAddress,
      savedContractAddress,
      message: `Saved contract address (${savedContractAddress}) does not match the current deployment (${configuredContractAddress}) on chain ${params.chainId}.`,
    };
  }

  try {
    const snapshot = await readContractSnapshot(
      provider,
      configuredContractAddress,
      params.onChainVaultId
    );
    return {
      status: 'verified',
      snapshot,
      activeChainId,
      configuredContractAddress,
      savedContractAddress,
      message: null,
    };
  } catch (err) {
    if (isVaultNotFoundError(err)) {
      return {
        status: 'vault_not_found',
        snapshot: null,
        activeChainId,
        configuredContractAddress,
        savedContractAddress,
        message:
          params.chainId === 31337
            ? 'Vault was not found on-chain for Hardhat Local (31337). The local node may have been restarted and AevumVault redeployed.'
            : CUSTOM_ERROR_MESSAGES.VaultNotFound,
      };
    }

    try {
      const code = await provider.getCode(configuredContractAddress);
      if (!code || code === '0x') {
        return {
          status: 'no_contract_code',
          snapshot: null,
          activeChainId,
          configuredContractAddress,
          savedContractAddress,
          message: `No AevumVault contract bytecode is deployed at ${configuredContractAddress} on chain ID ${params.chainId}.`,
        };
      }
    } catch {
      // Ignore getCode failures and fall through to decoded contract/RPC error.
    }

    return {
      status: 'error',
      snapshot: null,
      activeChainId,
      configuredContractAddress,
      savedContractAddress,
      message: decodeContractError(err),
    };
  }
}

export async function fetchOnChainVaultSnapshot(
  onChainVaultId: string,
  chainId: number,
  injected = getInjectedProvider()
): Promise<OnChainVaultSnapshot | null> {
  const contractAddress = getAevumVaultAddress(chainId);
  if (!contractAddress || !injected) {
    return null;
  }

  try {
    const provider = new BrowserProvider(injected);
    const activeNetwork = await provider.getNetwork();
    if (Number(activeNetwork.chainId) !== chainId) {
      return null;
    }

    return await readContractSnapshot(provider, contractAddress, onChainVaultId);
  } catch {
    return null;
  }
}

export async function registerVaultOnChain(params: {
  onChainVaultId: string;
  beneficiaryAddress?: string | null;
  checkInIntervalDays: number;
  gracePeriodDays: number;
}): Promise<OnChainTxResult> {
  const { contract, contractAddress, chainId } = await getContractWithSigner();

  const normalizedBeneficiary =
    params.beneficiaryAddress && params.beneficiaryAddress.trim()
      ? ethers.getAddress(params.beneficiaryAddress.trim())
      : ethers.ZeroAddress;

  const intervalSeconds = Math.round(params.checkInIntervalDays * SECONDS_PER_DAY);
  const graceSeconds = Math.round(params.gracePeriodDays * SECONDS_PER_DAY);

  try {
    const tx = await contract.registerVault(
      params.onChainVaultId,
      normalizedBeneficiary,
      intervalSeconds,
      graceSeconds
    );
    const receipt = await tx.wait();
    return {
      txHash: receipt?.hash ?? tx.hash,
      contractAddress,
      chainId,
    };
  } catch (err) {
    throw new Error(decodeContractError(err));
  }
}

export async function checkInOnChain(onChainVaultId: string): Promise<OnChainTxResult> {
  const { contract, contractAddress, chainId } = await getContractWithSigner();

  try {
    const tx = await contract.checkIn(onChainVaultId);
    const receipt = await tx.wait();
    return {
      txHash: receipt?.hash ?? tx.hash,
      contractAddress,
      chainId,
    };
  } catch (err) {
    throw new Error(decodeContractError(err));
  }
}

export async function updateBeneficiaryOnChain(
  onChainVaultId: string,
  beneficiaryAddress: string | null
): Promise<OnChainTxResult> {
  const { contract, contractAddress, chainId } = await getContractWithSigner();

  const normalizedBeneficiary =
    beneficiaryAddress && beneficiaryAddress.trim()
      ? ethers.getAddress(beneficiaryAddress.trim())
      : ethers.ZeroAddress;

  try {
    const tx = await contract.updateBeneficiary(onChainVaultId, normalizedBeneficiary);
    const receipt = await tx.wait();
    return {
      txHash: receipt?.hash ?? tx.hash,
      contractAddress,
      chainId,
    };
  } catch (err) {
    throw new Error(decodeContractError(err));
  }
}

export async function updateScheduleOnChain(
  onChainVaultId: string,
  checkInIntervalDays: number,
  gracePeriodDays: number
): Promise<OnChainTxResult> {
  const { contract, contractAddress, chainId } = await getContractWithSigner();

  const intervalSeconds = Math.round(checkInIntervalDays * SECONDS_PER_DAY);
  const graceSeconds = Math.round(gracePeriodDays * SECONDS_PER_DAY);

  try {
    const tx = await contract.updateSchedule(onChainVaultId, intervalSeconds, graceSeconds);
    const receipt = await tx.wait();
    return {
      txHash: receipt?.hash ?? tx.hash,
      contractAddress,
      chainId,
    };
  } catch (err) {
    throw new Error(decodeContractError(err));
  }
}

export async function initiateRecoveryOnChain(onChainVaultId: string): Promise<OnChainTxResult> {
  const { contract, contractAddress, chainId } = await getContractWithSigner();

  try {
    const tx = await contract.initiateRecovery(onChainVaultId);
    const receipt = await tx.wait();
    return {
      txHash: receipt?.hash ?? tx.hash,
      contractAddress,
      chainId,
    };
  } catch (err) {
    throw new Error(decodeContractError(err));
  }
}
