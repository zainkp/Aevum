import { getAddress, id as keccakId, verifyTypedData } from 'ethers';
import {
  BENEFICIARY_ACCOUNT_LINK_TYPES,
  DEFAULT_HARDHAT_CONFIRMATIONS,
  KEY_RELEASE_REQUEST_TYPES,
  RECOVERY_MANIFEST_REQUEST_TYPES,
  RELEASE_ENVELOPE_AUTH_TYPES,
  RELEASE_ENVELOPE_VERSION,
  accountLinkDomain,
  canonicalEnvelopeHash,
  hasExactFields,
  normalizeAddress,
  normalizeBytes32,
  normalizeUuid,
  outerKeyWrapLabel,
  parseAssetReleaseDescriptor,
  parseBeneficiaryAccountLinkProof,
  parseKeyReleaseRequest,
  parseOwnerReleaseAuthorization,
  parseRecoveryManifestRequest,
  parseReleaseKeyDescriptor,
  parseSealedEnvelope,
  releaseDomain,
  type AuthorizedRecoveryAsset,
  type KeyReleaseResponse,
  type RecoveryManifestResponse,
  type ReleaseContext,
  type ReleaseKeyDescriptor,
} from '../../shared/releaseContract.mts';
import { AEVUM_VAULT_DEFAULT_ADDRESS, AEVUM_VAULT_DEFAULT_CHAIN_ID } from '../../frontend/src/contracts/aevumVault.ts';
import {
  registrationDigest,
  verifySignedRegistration,
  type BeneficiaryRegistration,
} from '../../frontend/src/services/beneficiaryRegistration.ts';
import {
  ReleaseAuthError,
  assertApprovedContract,
  verifyActiveOwnerDesignation,
  verifyActiveVaultOwner,
  verifyCheckpointAndUnchangedBeneficiary,
  verifyFinalizedClaimOnChain,
  verifyFinalizedRecoveryClaim,
  type RpcCaller,
} from './chainVerifier.ts';
import { unwrapOuterKeyWithPrivateKey, type ReleaseKeyMaterial } from './keyStore.ts';
import type { ReleaseStore, StoredReleaseRecord } from './releaseStore.ts';

export interface ReleaseServiceConfig {
  keyMaterial: ReleaseKeyMaterial;
  store: ReleaseStore;
  rpc: RpcCaller;
  chainId?: number;
  contractAddress?: string;
  confirmationsRequired?: number;
  now?: () => number;
}

function registrationMatchesContext(
  registration: BeneficiaryRegistration,
  context: ReleaseContext
) {
  if (
    registration.invitation.chainId !== context.chainId ||
    registration.invitation.contractAddress.toLowerCase() !== context.contractAddress.toLowerCase() ||
    registration.invitation.vaultId.toLowerCase() !== context.onChainVaultId.toLowerCase() ||
    getAddress(registration.invitation.owner) !== context.owner ||
    getAddress(registration.invitation.beneficiary) !== context.beneficiary ||
    registration.invitation.enrollmentGeneration.toLowerCase() !== context.enrollmentGeneration ||
    registration.publicKeyFingerprint !== context.publicKeyFingerprint ||
    registrationDigest(registration).toLowerCase() !== context.registrationDigest
  ) {
    throw new ReleaseAuthError(
      403,
      'registration_mismatch',
      'Beneficiary registration does not match the release binding.'
    );
  }
}

function verifyOwnerSignature(authorization: ReturnType<typeof parseOwnerReleaseAuthorization>) {
  const message = {
    version: authorization.version,
    purpose: authorization.purpose,
    vaultId: authorization.vaultId,
    assetId: authorization.assetId,
    onChainVaultId: authorization.onChainVaultId,
    owner: authorization.owner,
    beneficiary: authorization.beneficiary,
    publicKeyFingerprint: authorization.publicKeyFingerprint,
    enrollmentGeneration: authorization.enrollmentGeneration,
    registrationDigest: authorization.registrationDigest,
    releaseKeyId: authorization.releaseKeyId,
    releaseKeyFingerprint: authorization.releaseKeyFingerprint,
    envelopeHash: authorization.envelopeHash,
    issuedAt: authorization.issuedAt,
  };
  try {
    const signer = verifyTypedData(
      releaseDomain(authorization.chainId, authorization.contractAddress),
      RELEASE_ENVELOPE_AUTH_TYPES,
      message,
      authorization.signature
    );
    if (getAddress(signer) === authorization.owner) return;
  } catch {
    // Fall through to uniform signature error.
  }
  throw new ReleaseAuthError(401, 'invalid_owner_signature', 'Owner release authorization signature is invalid.');
}

function verifyClaimantSignature(request: ReturnType<typeof parseKeyReleaseRequest>) {
  const message = {
    version: request.version,
    purpose: request.purpose,
    vaultId: request.vaultId,
    assetId: request.assetId,
    onChainVaultId: request.onChainVaultId,
    beneficiary: request.beneficiary,
    enrollmentGeneration: request.enrollmentGeneration,
    publicKeyFingerprint: request.publicKeyFingerprint,
    nonce: request.nonce,
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  };
  try {
    const signer = verifyTypedData(
      releaseDomain(request.chainId, request.contractAddress),
      KEY_RELEASE_REQUEST_TYPES,
      message,
      request.signature
    );
    if (getAddress(signer) === request.beneficiary) return;
  } catch {
    // Fall through to uniform signature error.
  }
  throw new ReleaseAuthError(401, 'invalid_claimant_signature', 'Beneficiary release signature is invalid.');
}

function verifyManifestSignature(request: ReturnType<typeof parseRecoveryManifestRequest>) {
  const message = {
    version: request.version,
    purpose: request.purpose,
    onChainVaultId: request.onChainVaultId,
    beneficiary: request.beneficiary,
    nonce: request.nonce,
    issuedAt: request.issuedAt,
    expiresAt: request.expiresAt,
  };
  try {
    const signer = verifyTypedData(
      releaseDomain(request.chainId, request.contractAddress),
      RECOVERY_MANIFEST_REQUEST_TYPES,
      message,
      request.signature
    );
    if (getAddress(signer) === request.beneficiary) return;
  } catch {
    // Fall through to uniform signature error.
  }
  throw new ReleaseAuthError(401, 'invalid_claimant_signature', 'Beneficiary recovery manifest signature is invalid.');
}

function recordContext(record: StoredReleaseRecord): ReleaseContext {
  return {
    chainId: record.chainId,
    contractAddress: record.contractAddress,
    onChainVaultId: record.onChainVaultId,
    vaultId: record.vaultId,
    assetId: record.assetId,
    owner: record.owner,
    beneficiary: record.beneficiary,
    publicKeyFingerprint: record.publicKeyFingerprint,
    enrollmentGeneration: record.enrollmentGeneration,
    registrationDigest: record.registrationDigest,
    releaseKeyId: record.releaseKeyId,
    releaseKeyFingerprint: record.releaseKeyFingerprint,
  };
}

export function createReleaseService(config: ReleaseServiceConfig) {
  const chainId = config.chainId ?? AEVUM_VAULT_DEFAULT_CHAIN_ID;
  const contractAddress = assertApprovedContract(
    chainId,
    config.contractAddress ?? AEVUM_VAULT_DEFAULT_ADDRESS
  );
  const confirmationsRequired = config.confirmationsRequired ?? DEFAULT_HARDHAT_CONFIRMATIONS;
  const now = config.now ?? (() => Math.floor(Date.now() / 1000));

  if (!Number.isSafeInteger(confirmationsRequired) || confirmationsRequired < 2) {
    throw new Error('confirmationsRequired must be an integer >= 2.');
  }

  function getPublicDescriptor(): ReleaseKeyDescriptor {
    return parseReleaseKeyDescriptor({
      version: RELEASE_ENVELOPE_VERSION,
      releaseKeyId: config.keyMaterial.releaseKeyId,
      releaseKeyFingerprint: config.keyMaterial.releaseKeyFingerprint,
      algorithm: 'RSA-OAEP-3072-SHA256',
      publicKeySpki: config.keyMaterial.publicKeySpki,
      chainId,
      contractAddress,
      confirmationsRequired,
    });
  }

  async function registerReleaseEnvelope(rawBody: unknown) {
    const hasDescriptor =
      rawBody !== null &&
      typeof rawBody === 'object' &&
      !Array.isArray(rawBody) &&
      Object.prototype.hasOwnProperty.call(rawBody, 'assetDescriptor');
    const validFields = hasDescriptor
      ? hasExactFields(
          rawBody,
          'sealedEnvelope',
          'ownerAuthorization',
          'registrationProof',
          'isShared',
          'isDraft',
          'assetDescriptor'
        )
      : hasExactFields(
          rawBody,
          'sealedEnvelope',
          'ownerAuthorization',
          'registrationProof',
          'isShared',
          'isDraft'
        );
    if (!validFields) {
      throw new ReleaseAuthError(400, 'invalid_request', 'Invalid release registration payload.');
    }
    if (rawBody.isShared !== true || rawBody.isDraft !== false) {
      throw new ReleaseAuthError(
        403,
        'asset_not_shared',
        'Only shared, non-draft encrypted assets can be sealed for beneficiary release.'
      );
    }

    let sealedEnvelope;
    let ownerAuthorization;
    let assetDescriptor;
    try {
      sealedEnvelope = parseSealedEnvelope(rawBody.sealedEnvelope);
      ownerAuthorization = parseOwnerReleaseAuthorization(rawBody.ownerAuthorization);
      if (hasDescriptor) {
        assetDescriptor = parseAssetReleaseDescriptor((rawBody as { assetDescriptor?: unknown }).assetDescriptor);
      }
    } catch (error) {
      throw new ReleaseAuthError(
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'Invalid release envelope.'
      );
    }

    if (
      ownerAuthorization.chainId !== chainId ||
      ownerAuthorization.contractAddress.toLowerCase() !== contractAddress.toLowerCase()
    ) {
      throw new ReleaseAuthError(400, 'unsupported_deployment', 'Release deployment does not match this service.');
    }
    if (
      ownerAuthorization.releaseKeyId !== config.keyMaterial.releaseKeyId ||
      ownerAuthorization.releaseKeyFingerprint !== config.keyMaterial.releaseKeyFingerprint
    ) {
      throw new ReleaseAuthError(400, 'release_key_mismatch', 'Sealed envelope does not target the active release key.');
    }

    const expectedHash = canonicalEnvelopeHash(sealedEnvelope, ownerAuthorization);
    if (ownerAuthorization.envelopeHash !== expectedHash) {
      throw new ReleaseAuthError(400, 'envelope_hash_mismatch', 'Sealed envelope hash mismatch.');
    }

    verifyOwnerSignature(ownerAuthorization);

    let verifiedRegistration;
    try {
      verifiedRegistration = await verifySignedRegistration(rawBody.registrationProof);
    } catch (error) {
      throw new ReleaseAuthError(
        403,
        'invalid_registration',
        error instanceof Error ? error.message : 'Invalid beneficiary registration proof.'
      );
    }
    registrationMatchesContext(verifiedRegistration.registration, ownerAuthorization);

    await verifyActiveOwnerDesignation(config.rpc, {
      chainId,
      contractAddress,
      onChainVaultId: ownerAuthorization.onChainVaultId,
      owner: ownerAuthorization.owner,
      beneficiary: ownerAuthorization.beneficiary,
      designationBlock: verifiedRegistration.registration.invitation.designationBlock,
      designationBlockHash: verifiedRegistration.registration.invitation.designationBlockHash,
    });

    const saved = await config.store.saveReleaseRecord({
      status: 'active',
      releaseVersion: 1,
      isShared: true,
      isDraft: false,
      chainId: ownerAuthorization.chainId,
      contractAddress: ownerAuthorization.contractAddress,
      onChainVaultId: ownerAuthorization.onChainVaultId,
      vaultId: ownerAuthorization.vaultId,
      assetId: ownerAuthorization.assetId,
      owner: ownerAuthorization.owner,
      beneficiary: ownerAuthorization.beneficiary,
      publicKeyFingerprint: ownerAuthorization.publicKeyFingerprint,
      enrollmentGeneration: ownerAuthorization.enrollmentGeneration,
      registrationDigest: ownerAuthorization.registrationDigest,
      releaseKeyId: ownerAuthorization.releaseKeyId,
      releaseKeyFingerprint: ownerAuthorization.releaseKeyFingerprint,
      envelopeHash: expectedHash,
      sealedEnvelope,
      ownerAuthorization,
      registrationProof: verifiedRegistration.registration,
      ...(assetDescriptor ? { assetDescriptor } : {}),
    });

    return {
      created: saved.created,
      vaultId: saved.record.vaultId,
      assetId: saved.record.assetId,
      enrollmentGeneration: saved.record.enrollmentGeneration,
      envelopeHash: saved.record.envelopeHash,
      status: saved.record.status,
    };
  }

  async function retireGeneration(rawBody: unknown) {
    if (!hasExactFields(rawBody, 'vaultId', 'enrollmentGeneration', 'owner', 'onChainVaultId', 'signature', 'issuedAt')) {
      throw new ReleaseAuthError(400, 'invalid_request', 'Invalid generation retirement request.');
    }
    const vaultId = normalizeUuid(rawBody.vaultId, 'vault ID');
    const enrollmentGeneration = normalizeUuid(rawBody.enrollmentGeneration, 'enrollment generation');
    const owner = normalizeAddress(rawBody.owner, 'owner wallet');
    const onChainVaultId = normalizeBytes32(rawBody.onChainVaultId, 'on-chain vault ID');
    if (typeof rawBody.issuedAt !== 'number' || !Number.isSafeInteger(rawBody.issuedAt)) {
      throw new ReleaseAuthError(400, 'invalid_request', 'Invalid retirement timestamp.');
    }
    const currentTime = now();
    if (rawBody.issuedAt > currentTime + 30 || currentTime - rawBody.issuedAt > 300) {
      throw new ReleaseAuthError(401, 'request_expired', 'Generation retirement request is expired or dated in the future.');
    }
    if (onChainVaultId !== keccakId(vaultId).toLowerCase()) {
      throw new ReleaseAuthError(400, 'vault_mismatch', 'On-chain vault identifier does not match vault ID.');
    }
    if (typeof rawBody.signature !== 'string' || !/^0x[\da-fA-F]{130}$/.test(rawBody.signature)) {
      throw new ReleaseAuthError(401, 'invalid_owner_signature', 'Invalid owner signature.');
    }
    const types = {
      RetireEnrollmentGeneration: [
        { name: 'vaultId', type: 'string' },
        { name: 'onChainVaultId', type: 'bytes32' },
        { name: 'owner', type: 'address' },
        { name: 'enrollmentGeneration', type: 'string' },
        { name: 'issuedAt', type: 'uint64' },
      ],
    };
    let signer: string;
    try {
      signer = verifyTypedData(
        releaseDomain(chainId, contractAddress),
        types,
        { vaultId, onChainVaultId, owner, enrollmentGeneration, issuedAt: rawBody.issuedAt },
        rawBody.signature
      );
    } catch {
      throw new ReleaseAuthError(401, 'invalid_owner_signature', 'Invalid owner signature.');
    }
    if (getAddress(signer) !== owner) {
      throw new ReleaseAuthError(401, 'invalid_owner_signature', 'Invalid owner signature.');
    }
    await verifyActiveVaultOwner(config.rpc, {
      chainId,
      contractAddress,
      onChainVaultId,
      owner,
    });
    const retired = await config.store.retireGeneration(vaultId, enrollmentGeneration);
    return { retired };
  }

  async function requestKeyRelease(rawBody: unknown): Promise<KeyReleaseResponse> {
    let request;
    try {
      request = parseKeyReleaseRequest(rawBody);
    } catch (error) {
      throw new ReleaseAuthError(
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'Invalid key release request.'
      );
    }

    const currentTime = now();
    if (request.issuedAt > currentTime + 30 || currentTime >= request.expiresAt) {
      throw new ReleaseAuthError(401, 'request_expired', 'Key release request is expired or dated in the future.');
    }
    if (
      request.chainId !== chainId ||
      request.contractAddress.toLowerCase() !== contractAddress.toLowerCase()
    ) {
      throw new ReleaseAuthError(400, 'unsupported_deployment', 'Release deployment is not approved.');
    }

    verifyClaimantSignature(request);

    const freshNonce = await config.store.consumeNonce(request.nonce, request.expiresAt, currentTime);
    if (!freshNonce) {
      throw new ReleaseAuthError(409, 'nonce_replayed', 'Release request nonce was already used.');
    }

    const record = await config.store.getActiveAssetRecord(request.vaultId, request.assetId);
    if (!record || record.status !== 'active') {
      throw new ReleaseAuthError(404, 'release_not_found', 'No active conditional release record exists for this asset.');
    }
    if (!record.isShared || record.isDraft) {
      throw new ReleaseAuthError(403, 'asset_not_shared', 'This asset is not authorized for beneficiary release.');
    }
    if (
      record.chainId !== request.chainId ||
      record.contractAddress.toLowerCase() !== request.contractAddress.toLowerCase() ||
      record.onChainVaultId !== request.onChainVaultId
    ) {
      throw new ReleaseAuthError(403, 'vault_mismatch', 'Release record does not match the requested vault deployment.');
    }
    if (record.beneficiary !== request.beneficiary) {
      throw new ReleaseAuthError(403, 'not_beneficiary', 'Claimant does not match the authorized beneficiary wallet.');
    }
    if (
      record.enrollmentGeneration !== request.enrollmentGeneration ||
      record.publicKeyFingerprint !== request.publicKeyFingerprint
    ) {
      throw new ReleaseAuthError(
        403,
        'registration_retired',
        'Beneficiary registration generation or key fingerprint does not match the active record.'
      );
    }
    if (
      record.releaseKeyId !== config.keyMaterial.releaseKeyId ||
      record.releaseKeyFingerprint !== config.keyMaterial.releaseKeyFingerprint
    ) {
      throw new ReleaseAuthError(409, 'release_key_mismatch', 'Stored envelope uses a retired release key.');
    }

    let verifiedRegistration;
    try {
      verifiedRegistration = await verifySignedRegistration(record.registrationProof);
    } catch {
      throw new ReleaseAuthError(403, 'registration_retired', 'Stored beneficiary registration proof is invalid.');
    }
    const ctx = recordContext(record);
    registrationMatchesContext(verifiedRegistration.registration, ctx);
    verifyOwnerSignature(record.ownerAuthorization);

    const expectedHash = canonicalEnvelopeHash(record.sealedEnvelope, ctx);
    if (record.envelopeHash !== expectedHash) {
      throw new ReleaseAuthError(500, 'integrity_error', 'Stored release envelope failed integrity verification.');
    }

    const claim = await verifyFinalizedRecoveryClaim(
      config.rpc,
      {
        chainId: record.chainId,
        contractAddress: record.contractAddress,
        onChainVaultId: record.onChainVaultId,
        owner: record.owner,
        beneficiary: record.beneficiary,
        designationBlock: verifiedRegistration.registration.invitation.designationBlock,
        designationBlockHash: verifiedRegistration.registration.invitation.designationBlockHash,
      },
      { confirmationsRequired }
    );

    const outerKey = await unwrapOuterKeyWithPrivateKey(
      config.keyMaterial.privateKey,
      record.sealedEnvelope.wrappedOuterKey,
      outerKeyWrapLabel(ctx)
    );

    return {
      version: RELEASE_ENVELOPE_VERSION,
      vaultId: record.vaultId,
      assetId: record.assetId,
      enrollmentGeneration: record.enrollmentGeneration,
      publicKeyFingerprint: record.publicKeyFingerprint,
      releaseKeyId: record.releaseKeyId,
      releaseKeyFingerprint: record.releaseKeyFingerprint,
      envelopeHash: record.envelopeHash,
      outerKey,
      sealedEnvelope: record.sealedEnvelope,
      claim: {
        blockNumber: claim.claimBlockNumber,
        blockHash: claim.claimBlockHash,
        txHash: claim.claimTxHash,
        confirmations: claim.confirmations,
        requiredConfirmations: claim.requiredConfirmations,
      },
    };
  }

  async function listAuthorizedRecoveryAssets(rawBody: unknown): Promise<RecoveryManifestResponse> {
    let request;
    try {
      request = parseRecoveryManifestRequest(rawBody);
    } catch (error) {
      throw new ReleaseAuthError(
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'Invalid recovery manifest request.'
      );
    }

    const currentTime = now();
    if (request.issuedAt > currentTime + 30 || currentTime >= request.expiresAt) {
      throw new ReleaseAuthError(401, 'request_expired', 'Recovery manifest request is expired or dated in the future.');
    }
    if (
      request.chainId !== chainId ||
      request.contractAddress.toLowerCase() !== contractAddress.toLowerCase()
    ) {
      throw new ReleaseAuthError(400, 'unsupported_deployment', 'Release deployment is not approved.');
    }

    verifyManifestSignature(request);

    const freshNonce = await config.store.consumeNonce(request.nonce, request.expiresAt, currentTime);
    if (!freshNonce) {
      throw new ReleaseAuthError(409, 'nonce_replayed', 'Recovery manifest request nonce was already used.');
    }

    const claim = await verifyFinalizedClaimOnChain(
      config.rpc,
      {
        chainId,
        contractAddress,
        onChainVaultId: request.onChainVaultId,
        beneficiary: request.beneficiary,
      },
      { confirmationsRequired }
    );

    const candidates = await config.store.listActiveRecordsByOnChainVault(
      chainId,
      contractAddress,
      request.onChainVaultId,
      request.beneficiary
    );

    const assets: AuthorizedRecoveryAsset[] = [];
    let retiredRejected = false;
    let resolvedVaultId: string | null = null;

    for (const record of candidates) {
      if (!record.isShared || record.isDraft || record.status !== 'active' || !record.assetDescriptor) {
        continue;
      }
      if (
        record.owner !== claim.owner ||
        record.releaseKeyId !== config.keyMaterial.releaseKeyId ||
        record.releaseKeyFingerprint !== config.keyMaterial.releaseKeyFingerprint
      ) {
        retiredRejected = true;
        continue;
      }
      const ctx = recordContext(record);
      let verifiedRegistration;
      try {
        verifiedRegistration = await verifySignedRegistration(record.registrationProof);
        registrationMatchesContext(verifiedRegistration.registration, ctx);
        verifyOwnerSignature(record.ownerAuthorization);
        if (record.envelopeHash !== canonicalEnvelopeHash(record.sealedEnvelope, ctx)) {
          continue;
        }
        await verifyCheckpointAndUnchangedBeneficiary(
          config.rpc,
          contractAddress,
          record.onChainVaultId,
          verifiedRegistration.registration.invitation.designationBlock,
          verifiedRegistration.registration.invitation.designationBlockHash,
          claim.latestBlockNumber
        );
      } catch (err) {
        if (err instanceof ReleaseAuthError && err.code === 'registration_retired') {
          retiredRejected = true;
        }
        continue;
      }
      resolvedVaultId ??= record.vaultId;
      assets.push({
        vaultId: record.vaultId,
        assetId: record.assetId,
        onChainVaultId: record.onChainVaultId,
        owner: record.owner,
        beneficiary: record.beneficiary,
        enrollmentGeneration: record.enrollmentGeneration,
        publicKeyFingerprint: record.publicKeyFingerprint,
        registrationDigest: record.registrationDigest,
        releaseKeyId: record.releaseKeyId,
        releaseKeyFingerprint: record.releaseKeyFingerprint,
        envelopeHash: record.envelopeHash,
        sealedEnvelope: record.sealedEnvelope,
        category: record.assetDescriptor.category,
        storageStatus: record.assetDescriptor.storageStatus,
        encryptedMetadata: record.assetDescriptor.encryptedMetadata,
        ipfsCid: record.assetDescriptor.ipfsCid,
        encryptionIv: record.assetDescriptor.encryptionIv,
        fileSizeBytes: record.assetDescriptor.fileSizeBytes,
      });
    }

    if (candidates.length > 0 && assets.length === 0 && retiredRejected) {
      throw new ReleaseAuthError(
        403,
        'registration_retired',
        'No active beneficiary registration matches the current on-chain designation.'
      );
    }

    return {
      version: RELEASE_ENVELOPE_VERSION,
      chainId,
      contractAddress,
      onChainVaultId: request.onChainVaultId,
      vaultId: resolvedVaultId,
      beneficiary: claim.beneficiary,
      claim: {
        blockNumber: claim.claimBlockNumber,
        blockHash: claim.claimBlockHash,
        txHash: claim.claimTxHash,
        confirmations: claim.confirmations,
        requiredConfirmations: claim.requiredConfirmations,
      },
      assets,
    };
  }

  async function verifyBeneficiaryAccountLink(rawBody: unknown) {
    if (!hasExactFields(rawBody, 'walletProof')) {
      throw new ReleaseAuthError(400, 'invalid_request', 'Invalid account link verification payload.');
    }
    let proof;
    try {
      proof = parseBeneficiaryAccountLinkProof(rawBody.walletProof);
    } catch (error) {
      throw new ReleaseAuthError(
        400,
        'invalid_request',
        error instanceof Error ? error.message : 'Invalid wallet ownership proof.'
      );
    }

    const currentTime = now();
    if (proof.issuedAt > currentTime + 30 || currentTime >= proof.expiresAt) {
      throw new ReleaseAuthError(401, 'request_expired', 'Wallet ownership proof is expired or dated in the future.');
    }

    const message = {
      version: proof.version,
      purpose: proof.purpose,
      userId: proof.userId,
      beneficiary: proof.beneficiary,
      nonce: proof.nonce,
      issuedAt: proof.issuedAt,
      expiresAt: proof.expiresAt,
    };

    try {
      const signer = verifyTypedData(
        accountLinkDomain(proof.chainId),
        BENEFICIARY_ACCOUNT_LINK_TYPES,
        message,
        proof.signature
      );
      if (getAddress(signer) === proof.beneficiary) {
        return {
          verified: true,
          userId: proof.userId,
          beneficiary: proof.beneficiary,
        };
      }
    } catch {
      // Fall through to uniform signature error.
    }

    throw new ReleaseAuthError(401, 'invalid_link_signature', 'Beneficiary wallet ownership signature is invalid.');
  }

  return {
    getPublicDescriptor,
    registerReleaseEnvelope,
    retireGeneration,
    requestKeyRelease,
    listAuthorizedRecoveryAssets,
    verifyBeneficiaryAccountLink,
  };
}
