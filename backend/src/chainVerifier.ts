import { Interface, getAddress, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI, getAevumVaultAddress } from '../../frontend/src/contracts/aevumVault.ts';
import { DEFAULT_HARDHAT_CONFIRMATIONS } from '../../shared/releaseContract.mts';

export interface RpcCaller {
  request(args: { method: string; params?: unknown[] }): Promise<unknown>;
}

export interface ClaimConfirmationPolicy {
  confirmationsRequired: number;
}

export interface VerifiedClaimResult {
  owner: string;
  beneficiary: string;
  recoveredAt: number;
  claimBlockNumber: number;
  claimBlockHash: string;
  claimTxHash: string;
  latestBlockNumber: number;
  confirmations: number;
  requiredConfirmations: number;
}

export class ReleaseAuthError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const vaultInterface = new Interface(AEVUM_VAULT_ABI);

export function createJsonRpcCaller(rpcUrl: string): RpcCaller {
  return {
    async request({ method, params = [] }) {
      const response = await fetch(rpcUrl, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
        signal: AbortSignal.timeout(5000),
      });
      if (!response.ok) {
        throw new Error(`RPC HTTP ${response.status}`);
      }
      const payload = (await response.json()) as { result?: unknown; error?: { message?: string } };
      if (payload.error) {
        throw new Error(payload.error.message ?? 'RPC error');
      }
      return payload.result;
    },
  };
}

async function rpcCall<T = unknown>(rpc: RpcCaller, method: string, params: unknown[] = []): Promise<T> {
  try {
    return (await rpc.request({ method, params })) as T;
  } catch {
    throw new ReleaseAuthError(503, 'rpc_unavailable', 'Could not verify on-chain state. Try again.');
  }
}

function parseBlockHeader(raw: unknown): { number: number; hash: string } {
  const block = raw as { number?: unknown; hash?: unknown } | null;
  if (
    !block ||
    typeof block.number !== 'string' ||
    !/^0x[0-9a-f]+$/i.test(block.number) ||
    typeof block.hash !== 'string' ||
    !/^0x[\da-fA-F]{64}$/.test(block.hash)
  ) {
    throw new ReleaseAuthError(503, 'rpc_ambiguous', 'Chain block response was invalid.');
  }
  const number = Number(block.number);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new ReleaseAuthError(503, 'rpc_ambiguous', 'Chain block number was invalid.');
  }
  return { number, hash: block.hash.toLowerCase() };
}

async function readContractVault(rpc: RpcCaller, contractAddress: string, onChainVaultId: string) {
  const vaultData = vaultInterface.encodeFunctionData('getVault', [onChainVaultId]);
  const statusData = vaultInterface.encodeFunctionData('getVaultStatus', [onChainVaultId]);
  const [vaultRaw, statusRaw] = await Promise.all([
    rpc.request({ method: 'eth_call', params: [{ to: contractAddress, data: vaultData }, 'latest'] }),
    rpc.request({ method: 'eth_call', params: [{ to: contractAddress, data: statusData }, 'latest'] }),
  ]).catch(() => {
    throw new ReleaseAuthError(404, 'vault_not_found', 'On-chain vault could not be verified.');
  });

  if (typeof vaultRaw !== 'string' || typeof statusRaw !== 'string' || vaultRaw === '0x' || statusRaw === '0x') {
    throw new ReleaseAuthError(404, 'vault_not_found', 'On-chain vault could not be verified.');
  }
  const [vaultTuple] = vaultInterface.decodeFunctionResult('getVault', vaultRaw);
  const [statusIdx] = vaultInterface.decodeFunctionResult('getVaultStatus', statusRaw);

  return {
    owner: getAddress(String(vaultTuple.owner)),
    beneficiary: getAddress(String(vaultTuple.beneficiary)),
    recovered: Boolean(vaultTuple.recovered),
    recoveredAt: Number(vaultTuple.recoveredAt),
    status: Number(statusIdx),
  };
}

export function assertApprovedContract(chainId: number, contractAddress: string): string {
  const approved = getAevumVaultAddress(chainId);
  if (!approved || approved.toLowerCase() !== contractAddress.toLowerCase()) {
    throw new ReleaseAuthError(400, 'unsupported_deployment', 'Chain or contract deployment is not approved.');
  }
  return getAddress(approved);
}

export async function verifyChainNetwork(rpc: RpcCaller, expectedChainId: number) {
  const hexChain = await rpcCall<unknown>(rpc, 'eth_chainId');
  if (typeof hexChain !== 'string' || !/^0x[0-9a-f]+$/i.test(hexChain) || BigInt(hexChain) !== BigInt(expectedChainId)) {
    throw new ReleaseAuthError(503, 'chain_mismatch', 'RPC network does not match the approved chain.');
  }
}

export async function verifyCheckpointAndUnchangedBeneficiary(
  rpc: RpcCaller,
  contractAddress: string,
  onChainVaultId: string,
  designationBlock: number,
  designationBlockHash: string,
  latestBlockNumber: number
) {
  if (latestBlockNumber < designationBlock) {
    throw new ReleaseAuthError(409, 'registration_retired', 'Chain height is behind the registration checkpoint.');
  }
  const checkpointRaw = await rpcCall(rpc, 'eth_getBlockByNumber', [toQuantity(designationBlock), false]);
  const checkpoint = parseBlockHeader(checkpointRaw);
  if (checkpoint.number !== designationBlock || checkpoint.hash !== designationBlockHash.toLowerCase()) {
    throw new ReleaseAuthError(409, 'registration_retired', 'Registration checkpoint block hash no longer matches.');
  }
  if (latestBlockNumber > designationBlock) {
    const topics = vaultInterface.encodeFilterTopics('BeneficiaryUpdated', [onChainVaultId]);
    const logs = await rpcCall<unknown>(rpc, 'eth_getLogs', [
      {
        address: contractAddress,
        topics,
        fromBlock: toQuantity(designationBlock + 1),
        toBlock: toQuantity(latestBlockNumber),
      },
    ]);
    if (!Array.isArray(logs)) {
      throw new ReleaseAuthError(503, 'rpc_ambiguous', 'Could not verify on-chain beneficiary history.');
    }
    if (logs.length > 0) {
      throw new ReleaseAuthError(
        403,
        'registration_retired',
        'Beneficiary designation changed on-chain after enrollment; a new registration is required.'
      );
    }
  }
}

export async function verifyActiveVaultOwner(
  rpc: RpcCaller,
  input: {
    chainId: number;
    contractAddress: string;
    onChainVaultId: string;
    owner: string;
  }
) {
  const contract = assertApprovedContract(input.chainId, input.contractAddress);
  await verifyChainNetwork(rpc, input.chainId);
  const live = await readContractVault(rpc, contract, input.onChainVaultId);

  if (live.recovered || live.status === 3) {
    throw new ReleaseAuthError(409, 'vault_already_recovered', 'Vault has already been recovered on-chain.');
  }
  if (live.owner !== getAddress(input.owner)) {
    throw new ReleaseAuthError(403, 'not_vault_owner', 'Owner wallet does not match the on-chain vault owner.');
  }
  return live;
}

export async function verifyActiveOwnerDesignation(
  rpc: RpcCaller,
  input: {
    chainId: number;
    contractAddress: string;
    onChainVaultId: string;
    owner: string;
    beneficiary: string;
    designationBlock: number;
    designationBlockHash: string;
  }
) {
  const contract = assertApprovedContract(input.chainId, input.contractAddress);
  await verifyChainNetwork(rpc, input.chainId);
  const latest = parseBlockHeader(await rpcCall(rpc, 'eth_getBlockByNumber', ['latest', false]));
  const live = await readContractVault(rpc, contract, input.onChainVaultId);

  if (live.recovered || live.status === 3) {
    throw new ReleaseAuthError(409, 'vault_already_recovered', 'Vault has already been recovered on-chain.');
  }
  if (live.owner !== getAddress(input.owner)) {
    throw new ReleaseAuthError(403, 'not_vault_owner', 'Owner wallet does not match the on-chain vault owner.');
  }
  if (live.beneficiary !== getAddress(input.beneficiary)) {
    throw new ReleaseAuthError(403, 'beneficiary_mismatch', 'Beneficiary wallet does not match the on-chain vault.');
  }

  await verifyCheckpointAndUnchangedBeneficiary(
    rpc,
    contract,
    input.onChainVaultId,
    input.designationBlock,
    input.designationBlockHash,
    latest.number
  );
  return { live, latestBlockNumber: latest.number };
}

export async function verifyFinalizedClaimOnChain(
  rpc: RpcCaller,
  input: {
    chainId: number;
    contractAddress: string;
    onChainVaultId: string;
    beneficiary: string;
  },
  policy: ClaimConfirmationPolicy = { confirmationsRequired: DEFAULT_HARDHAT_CONFIRMATIONS }
): Promise<VerifiedClaimResult> {
  if (!Number.isSafeInteger(policy.confirmationsRequired) || policy.confirmationsRequired < 2) {
    throw new ReleaseAuthError(503, 'server_misconfigured', 'Confirmation policy must require at least 2 blocks.');
  }

  const contract = assertApprovedContract(input.chainId, input.contractAddress);
  await verifyChainNetwork(rpc, input.chainId);
  const latest = parseBlockHeader(await rpcCall(rpc, 'eth_getBlockByNumber', ['latest', false]));
  const live = await readContractVault(rpc, contract, input.onChainVaultId);

  const expectedBeneficiary = getAddress(input.beneficiary);
  if (live.beneficiary !== expectedBeneficiary) {
    throw new ReleaseAuthError(403, 'not_beneficiary', 'Claimant is not the designated on-chain beneficiary.');
  }
  if (!live.recovered || live.status !== 3) {
    throw new ReleaseAuthError(403, 'vault_not_recovered', 'Vault has not been recovered on-chain yet.');
  }

  const topics = vaultInterface.encodeFilterTopics('RecoveryInitiated', [
    input.onChainVaultId,
    expectedBeneficiary,
  ]);
  const logs = await rpcCall<unknown>(rpc, 'eth_getLogs', [
    {
      address: contract,
      topics,
      fromBlock: '0x0',
      toBlock: toQuantity(latest.number),
    },
  ]);

  if (!Array.isArray(logs) || logs.length !== 1) {
    throw new ReleaseAuthError(403, 'claim_not_found', 'Could not verify a unique RecoveryInitiated event.');
  }

  const log = logs[0] as { blockNumber?: unknown; blockHash?: unknown; transactionHash?: unknown };
  if (
    typeof log.blockNumber !== 'string' ||
    !/^0x[0-9a-f]+$/i.test(log.blockNumber) ||
    typeof log.blockHash !== 'string' ||
    !/^0x[\da-fA-F]{64}$/.test(log.blockHash) ||
    typeof log.transactionHash !== 'string' ||
    !/^0x[\da-fA-F]{64}$/.test(log.transactionHash)
  ) {
    throw new ReleaseAuthError(503, 'rpc_ambiguous', 'Malformed RecoveryInitiated event log.');
  }

  const claimBlockNumber = Number(log.blockNumber);
  const claimBlockHash = log.blockHash.toLowerCase();
  const claimTxHash = log.transactionHash.toLowerCase();
  if (!Number.isSafeInteger(claimBlockNumber) || claimBlockNumber > latest.number) {
    throw new ReleaseAuthError(503, 'rpc_ambiguous', 'Claim block number is inconsistent with latest block.');
  }

  const canonicalClaimBlock = parseBlockHeader(
    await rpcCall(rpc, 'eth_getBlockByNumber', [toQuantity(claimBlockNumber), false])
  );
  if (canonicalClaimBlock.hash !== claimBlockHash) {
    throw new ReleaseAuthError(409, 'claim_reorged', 'Recovery claim block is not on the canonical chain.');
  }

  const receipt = (await rpcCall<unknown>(rpc, 'eth_getTransactionReceipt', [claimTxHash])) as {
    status?: unknown;
    blockHash?: unknown;
    blockNumber?: unknown;
  } | null;
  if (
    !receipt ||
    receipt.status !== '0x1' ||
    typeof receipt.blockHash !== 'string' ||
    receipt.blockHash.toLowerCase() !== claimBlockHash
  ) {
    throw new ReleaseAuthError(403, 'claim_unconfirmed', 'Recovery transaction receipt did not succeed.');
  }

  // Explicit Hardhat confirmation policy: confirmations = latestBlock - claimBlock + 1.
  const confirmations = latest.number - claimBlockNumber + 1;
  if (confirmations < policy.confirmationsRequired) {
    throw new ReleaseAuthError(
      409,
      'claim_not_finalized',
      `Recovery claim has ${confirmations} of ${policy.confirmationsRequired} required confirmations.`,
      {
        confirmations,
        requiredConfirmations: policy.confirmationsRequired,
        claimBlockNumber,
        latestBlockNumber: latest.number,
      }
    );
  }

  return {
    owner: live.owner,
    beneficiary: live.beneficiary,
    recoveredAt: live.recoveredAt,
    claimBlockNumber,
    claimBlockHash,
    claimTxHash,
    latestBlockNumber: latest.number,
    confirmations,
    requiredConfirmations: policy.confirmationsRequired,
  };
}

export async function verifyFinalizedRecoveryClaim(
  rpc: RpcCaller,
  input: {
    chainId: number;
    contractAddress: string;
    onChainVaultId: string;
    owner: string;
    beneficiary: string;
    designationBlock: number;
    designationBlockHash: string;
  },
  policy: ClaimConfirmationPolicy = { confirmationsRequired: DEFAULT_HARDHAT_CONFIRMATIONS }
): Promise<VerifiedClaimResult> {
  const claim = await verifyFinalizedClaimOnChain(rpc, input, policy);
  if (claim.owner !== getAddress(input.owner)) {
    throw new ReleaseAuthError(403, 'owner_mismatch', 'Vault owner does not match the registered vault.');
  }
  const contract = assertApprovedContract(input.chainId, input.contractAddress);
  await verifyCheckpointAndUnchangedBeneficiary(
    rpc,
    contract,
    input.onChainVaultId,
    input.designationBlock,
    input.designationBlockHash,
    claim.latestBlockNumber
  );
  if (claim.claimBlockNumber < input.designationBlock) {
    throw new ReleaseAuthError(403, 'claim_not_found', 'Recovery claim precedes the registration checkpoint.');
  }
  return claim;
}
