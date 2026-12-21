import { hexlify, Interface, toQuantity } from 'ethers';
import {
  DEFAULT_HARDHAT_CONFIRMATIONS,
  KEY_RELEASE_REQUEST_TTL_SECONDS,
  keyReleaseRequestPayload,
  normalizeAddress,
  normalizeBytes32,
  parseSealedEnvelope,
  recoveryManifestRequestPayload,
  RELEASE_ENVELOPE_VERSION,
  RELEASE_KEY_PURPOSE,
  RELEASE_MANIFEST_PURPOSE,
  type AuthorizedRecoveryAsset,
  type KeyReleaseResponse,
  type RecoveryManifestResponse,
  type ReleaseContext,
} from '../../../shared/releaseContract.mts';
import { AEVUM_VAULT_ABI } from '../contracts/aevumVault.ts';
import {
  decryptFile,
  decryptMetadata,
  openReleasedBeneficiaryEnvelope,
  randomBytes,
} from '../crypto/index.ts';
import { TAG_BYTES } from '../persistence/cryptoPersistence.ts';
import type { AssetAttachment, OnChainVaultSnapshot } from '../types/aevum.ts';
import { formatBytes, readAssetMetadata } from './assetContent.ts';
import { downloadFilename, saveBrowserDownload } from './browserDownload.ts';
import { deriveOnChainVaultId, fetchOnChainVaultSnapshot } from './contractService.ts';
import {
  approvedDeployment,
  currentUnixTime,
  enrollmentAddress,
  type EnrollmentSigner,
} from './enrollmentInvitation.ts';
import { requireEnrollmentWallet } from './enrollmentWallet.ts';
import type { InjectedEthereumProvider } from './injectedWallet.ts';
import { retrieveEncryptedFile, RetrievalError } from './ipfsService.ts';

const vaultInterface = new Interface(AEVUM_VAULT_ABI);
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const BYTES32_PATTERN = /^0x[\da-fA-F]{64}$/;

export type RecoveryPortalStage =
  | 'Active'
  | 'GracePeriod'
  | 'RecoveryEligible'
  | 'AwaitingConfirmations'
  | 'Ready';

export interface DiscoveredRecoveryVault {
  onChainVaultId: string;
  snapshot: OnChainVaultSnapshot;
}

export interface RecoveryClaimStatus {
  onChainVaultId: string;
  stage: RecoveryPortalStage;
  snapshot: OnChainVaultSnapshot;
  confirmations: number;
  requiredConfirmations: number;
  claimBlockNumber: number | null;
  claimTxHash: string | null;
}

export interface DecryptedRecoveredAsset {
  vaultId: string;
  assetId: string;
  onChainVaultId: string;
  category: string;
  storageStatus: 'metadata_only' | 'encrypted_ipfs';
  title: string;
  description: string;
  note: string;
  file?: AssetAttachment;
  ipfsCid: string | null;
  encryptionIv: string | null;
  fileSizeBytes: number | null;
  dek: CryptoKey;
}

export function parseVaultLookupInput(raw: string): string {
  const trimmed = raw.trim();
  if (BYTES32_PATTERN.test(trimmed)) {
    return normalizeBytes32(trimmed, 'on-chain vault ID');
  }
  if (UUID_PATTERN.test(trimmed)) {
    return deriveOnChainVaultId(trimmed.toLowerCase()).toLowerCase();
  }
  throw new Error('Enter a valid vault UUID or 0x on-chain vault identifier.');
}

async function readLatestBlockNumber(provider: InjectedEthereumProvider): Promise<number> {
  const latest = (await provider.request({
    method: 'eth_getBlockByNumber',
    params: ['latest', false],
  })) as { number?: unknown } | null;
  if (!latest || typeof latest.number !== 'string' || !/^0x[0-9a-f]+$/i.test(latest.number)) {
    throw new Error('Could not read the latest block number from your wallet.');
  }
  return Number(latest.number);
}

export async function discoverBeneficiaryVaults(
  provider: InjectedEthereumProvider,
  chainId: number,
  contractAddress: string,
  beneficiaryAddress: string
): Promise<DiscoveredRecoveryVault[]> {
  const deployment = approvedDeployment(chainId, contractAddress);
  const beneficiary = enrollmentAddress(beneficiaryAddress);

  const registeredTopics = vaultInterface.encodeFilterTopics('VaultRegistered', [null, null, beneficiary]);
  const updatedTopics = vaultInterface.encodeFilterTopics('BeneficiaryUpdated', [null, null, beneficiary]);

  const [registeredLogs, updatedLogs] = await Promise.all([
    provider.request({
      method: 'eth_getLogs',
      params: [{ address: deployment.contractAddress, topics: registeredTopics, fromBlock: '0x0', toBlock: 'latest' }],
    }),
    provider.request({
      method: 'eth_getLogs',
      params: [{ address: deployment.contractAddress, topics: updatedTopics, fromBlock: '0x0', toBlock: 'latest' }],
    }),
  ]).catch(() => {
    throw new Error('Could not query on-chain vault events from your wallet.');
  });

  const candidateIds = new Set<string>();
  for (const log of [...(Array.isArray(registeredLogs) ? registeredLogs : []), ...(Array.isArray(updatedLogs) ? updatedLogs : [])]) {
    const topics = (log as { topics?: unknown }).topics;
    if (Array.isArray(topics) && typeof topics[1] === 'string' && BYTES32_PATTERN.test(topics[1])) {
      candidateIds.add(topics[1].toLowerCase());
    }
  }

  const discovered: DiscoveredRecoveryVault[] = [];
  for (const onChainVaultId of candidateIds) {
    const snapshot = await fetchOnChainVaultSnapshot(onChainVaultId, deployment.chainId, provider);
    if (snapshot && snapshot.beneficiary.toLowerCase() === beneficiary.toLowerCase()) {
      discovered.push({ onChainVaultId, snapshot });
    }
  }
  return discovered;
}

export async function fetchRecoveryClaimStatus(
  provider: InjectedEthereumProvider,
  chainId: number,
  contractAddress: string,
  onChainVaultId: string,
  beneficiaryAddress: string,
  requiredConfirmations = DEFAULT_HARDHAT_CONFIRMATIONS
): Promise<RecoveryClaimStatus> {
  const deployment = approvedDeployment(chainId, contractAddress);
  const beneficiary = enrollmentAddress(beneficiaryAddress);
  const vaultHex = normalizeBytes32(onChainVaultId, 'on-chain vault ID');
  await requireEnrollmentWallet(provider, deployment.chainId, beneficiary);

  const snapshot = await fetchOnChainVaultSnapshot(vaultHex, deployment.chainId, provider);
  if (!snapshot) {
    throw new Error('No registered vault found for this vault ID on the selected network.');
  }
  if (snapshot.beneficiary.toLowerCase() !== beneficiary.toLowerCase()) {
    throw new Error('The connected wallet is not the designated beneficiary for this vault.');
  }

  if (!snapshot.recovered && snapshot.status !== 'Recovered') {
    return {
      onChainVaultId: vaultHex,
      stage: snapshot.status,
      snapshot,
      confirmations: 0,
      requiredConfirmations,
      claimBlockNumber: null,
      claimTxHash: null,
    };
  }

  const latestBlock = await readLatestBlockNumber(provider);
  const topics = vaultInterface.encodeFilterTopics('RecoveryInitiated', [vaultHex, beneficiary]);
  const logs = (await provider.request({
    method: 'eth_getLogs',
    params: [{ address: deployment.contractAddress, topics, fromBlock: '0x0', toBlock: toQuantity(latestBlock) }],
  })) as Array<{ blockNumber?: unknown; transactionHash?: unknown }>;

  if (!Array.isArray(logs) || logs.length === 0) {
    return {
      onChainVaultId: vaultHex,
      stage: 'AwaitingConfirmations',
      snapshot,
      confirmations: 0,
      requiredConfirmations,
      claimBlockNumber: null,
      claimTxHash: null,
    };
  }

  const claimLog = logs[logs.length - 1];
  const claimBlockNumber =
    typeof claimLog.blockNumber === 'string' && /^0x[0-9a-f]+$/i.test(claimLog.blockNumber)
      ? Number(claimLog.blockNumber)
      : latestBlock;
  const claimTxHash =
    typeof claimLog.transactionHash === 'string' ? claimLog.transactionHash.toLowerCase() : null;
  const confirmations = Math.max(0, latestBlock - claimBlockNumber + 1);

  return {
    onChainVaultId: vaultHex,
    stage: confirmations >= requiredConfirmations ? 'Ready' : 'AwaitingConfirmations',
    snapshot,
    confirmations,
    requiredConfirmations,
    claimBlockNumber,
    claimTxHash,
  };
}

function releaseApiErrorMessage(status: number, body: unknown, fallback: string): string {
  const err = (body as { error?: { code?: string; message?: string } } | null)?.error;
  if (err?.code === 'claim_not_finalized' && err.message) return err.message;
  if (err?.code === 'registration_retired') {
    return 'This beneficiary registration was retired after an on-chain designation change.';
  }
  if (err?.code === 'vault_not_recovered') {
    return 'Recovery has not been recorded on-chain yet.';
  }
  if (err?.code === 'not_beneficiary') {
    return 'Your connected wallet does not match the authorized beneficiary.';
  }
  if (status === 401) return 'Wallet signature check failed. Reconnect your wallet and retry.';
  return err?.message || fallback;
}

export async function fetchAuthorizedRecoveryAssets(params: {
  releaseBaseUrl: string;
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  beneficiary: string;
  signTypedData: EnrollmentSigner;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<RecoveryManifestResponse> {
  const {
    releaseBaseUrl,
    chainId,
    contractAddress,
    onChainVaultId,
    beneficiary,
    signTypedData,
    signal,
    fetcher = fetch,
  } = params;
  const deployment = approvedDeployment(chainId, contractAddress);
  const issuedAt = currentUnixTime();
  const unsigned = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_MANIFEST_PURPOSE,
    chainId: deployment.chainId,
    contractAddress: deployment.contractAddress,
    onChainVaultId: normalizeBytes32(onChainVaultId, 'on-chain vault ID'),
    beneficiary: normalizeAddress(beneficiary, 'beneficiary wallet'),
    nonce: hexlify(randomBytes(32)),
    issuedAt,
    expiresAt: issuedAt + KEY_RELEASE_REQUEST_TTL_SECONDS,
  };
  const signature = await signTypedData(recoveryManifestRequestPayload(unsigned));
  signal.throwIfAborted();

  const response = await fetcher(`${releaseBaseUrl}/v1/recovery/assets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify({ ...unsigned, signature }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      releaseApiErrorMessage(response.status, body, 'Could not authorize recovery assets from release service.')
    );
  }
  return body as RecoveryManifestResponse;
}

export async function requestAssetOuterKeyRelease(params: {
  releaseBaseUrl: string;
  chainId: number;
  contractAddress: string;
  asset: AuthorizedRecoveryAsset;
  signTypedData: EnrollmentSigner;
  signal: AbortSignal;
  fetcher?: typeof fetch;
}): Promise<KeyReleaseResponse> {
  const { releaseBaseUrl, chainId, contractAddress, asset, signTypedData, signal, fetcher = fetch } = params;
  const deployment = approvedDeployment(chainId, contractAddress);
  const issuedAt = currentUnixTime();
  const unsigned = {
    version: RELEASE_ENVELOPE_VERSION,
    purpose: RELEASE_KEY_PURPOSE,
    chainId: deployment.chainId,
    contractAddress: deployment.contractAddress,
    onChainVaultId: asset.onChainVaultId,
    vaultId: asset.vaultId,
    assetId: asset.assetId,
    beneficiary: asset.beneficiary,
    enrollmentGeneration: asset.enrollmentGeneration,
    publicKeyFingerprint: asset.publicKeyFingerprint,
    nonce: hexlify(randomBytes(32)),
    issuedAt,
    expiresAt: issuedAt + KEY_RELEASE_REQUEST_TTL_SECONDS,
  };
  const signature = await signTypedData(keyReleaseRequestPayload(unsigned));
  signal.throwIfAborted();

  const response = await fetcher(`${releaseBaseUrl}/v1/release`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    credentials: 'omit',
    cache: 'no-store',
    body: JSON.stringify({ ...unsigned, signature }),
    signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]),
  });
  const body = await response.json().catch(() => null);
  if (!response.ok) {
    throw new Error(
      releaseApiErrorMessage(response.status, body, 'Release service denied key release for this asset.')
    );
  }
  const released = body as KeyReleaseResponse;
  if (
    released.assetId !== asset.assetId ||
    released.vaultId !== asset.vaultId ||
    released.envelopeHash !== asset.envelopeHash
  ) {
    throw new Error('Release service response did not match the requested asset.');
  }
  return released;
}

export async function decryptAuthorizedRecoveryAsset(params: {
  beneficiaryPrivateKey: CryptoKey;
  chainId: number;
  contractAddress: string;
  asset: AuthorizedRecoveryAsset;
  released: KeyReleaseResponse;
}): Promise<DecryptedRecoveredAsset> {
  const { beneficiaryPrivateKey, chainId, contractAddress, asset, released } = params;
  const deployment = approvedDeployment(chainId, contractAddress);
  const context: ReleaseContext = {
    chainId: deployment.chainId,
    contractAddress: deployment.contractAddress,
    onChainVaultId: asset.onChainVaultId,
    vaultId: asset.vaultId,
    assetId: asset.assetId,
    owner: asset.owner,
    beneficiary: asset.beneficiary,
    publicKeyFingerprint: asset.publicKeyFingerprint,
    enrollmentGeneration: asset.enrollmentGeneration,
    registrationDigest: asset.registrationDigest,
    releaseKeyId: asset.releaseKeyId,
    releaseKeyFingerprint: asset.releaseKeyFingerprint,
  };
  const sealedEnvelope = parseSealedEnvelope(released.sealedEnvelope);
  const dek = await openReleasedBeneficiaryEnvelope(
    beneficiaryPrivateKey,
    released.outerKey,
    sealedEnvelope,
    context
  );
  const metadataValue = await decryptMetadata(
    dek,
    { vaultId: asset.vaultId, assetId: asset.assetId },
    asset.encryptedMetadata
  );
  const metadata = readAssetMetadata(metadataValue, asset.storageStatus);
  if (
    asset.storageStatus === 'encrypted_ipfs' &&
    (!metadata.file || asset.fileSizeBytes === null || metadata.file.size !== formatBytes(asset.fileSizeBytes))
  ) {
    throw new Error('Recovered file metadata does not match the authorized file size.');
  }

  return {
    vaultId: asset.vaultId,
    assetId: asset.assetId,
    onChainVaultId: asset.onChainVaultId,
    category: asset.category,
    storageStatus: asset.storageStatus,
    title: metadata.title,
    description: metadata.description,
    note: metadata.note,
    file: metadata.file,
    ipfsCid: asset.ipfsCid,
    encryptionIv: asset.encryptionIv,
    fileSizeBytes: asset.fileSizeBytes,
    dek,
  };
}

export async function downloadRecoveredAssetFile(
  item: DecryptedRecoveredAsset,
  signal: AbortSignal,
  checkSession: () => void,
  gateway?: string
): Promise<void> {
  if (
    item.storageStatus !== 'encrypted_ipfs' ||
    !item.ipfsCid ||
    !item.encryptionIv ||
    item.fileSizeBytes === null ||
    !item.file
  ) {
    throw new Error('This recovered asset has no encrypted file attachment.');
  }
  checkSession();
  const ciphertext = await retrieveEncryptedFile(item.ipfsCid, item.fileSizeBytes, signal, gateway);
  checkSession();
  if (ciphertext.byteLength !== item.fileSizeBytes + TAG_BYTES) {
    throw new RetrievalError('Encrypted file ciphertext size does not match.');
  }
  const plaintext = await decryptFile(
    item.dek,
    { vaultId: item.vaultId, assetId: item.assetId },
    { version: 1, iv: item.encryptionIv, ciphertext }
  );
  try {
    checkSession();
    const safeName = downloadFilename(item.file.name, item.file.mimeType ?? 'application/octet-stream');
    saveBrowserDownload(
      new Blob([plaintext], { type: item.file.mimeType ?? 'application/octet-stream' }),
      safeName,
      checkSession
    );
  } finally {
    plaintext.fill(0);
  }
}
