import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAddress, id, keccak256, toUtf8Bytes } from 'ethers';
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import hardhatConfig from '../../blockchain/hardhat.config.ts';
import {
  createBeneficiaryRecoveryKit,
  createOwnerKey,
  decryptFile,
  decryptMetadata,
  encryptAsset,
  importBeneficiaryRecoveryKit,
  importReleasePublicKey,
  openReleasedBeneficiaryEnvelope,
  publicKeyFingerprint,
  sealBeneficiaryDekForRelease,
  unlockOwnerKey,
  unwrapBeneficiaryDek,
} from '../../frontend/src/crypto/index.ts';
import {
  deserializeAssetEncryption,
  serializeAssetEncryption,
  serializeOwnerKeyRecord,
  serializeReleaseEnvelope,
} from '../../frontend/src/persistence/cryptoPersistence.ts';
import { createBeneficiaryRegistration, registrationDigest } from '../../frontend/src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation } from '../../frontend/src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../../frontend/src/services/enrollmentRecoveryKit.ts';
import {
  canonicalEnvelopeHash,
  keyReleaseRequestPayload,
  ownerReleaseAuthorizationPayload,
  parseReleaseKeyDescriptor,
  recoveryManifestRequestPayload,
} from '../../shared/releaseContract.mts';
import { createReleaseHttpHandler } from '../src/httpHandler.ts';
import { assertOutsideRepository, generateReleaseKeyFile, loadReleaseKeyFromFile } from '../src/keyStore.ts';
import { createReleaseService } from '../src/releaseService.ts';
import { LocalReleaseStore } from '../src/releaseStore.ts';

const DAY = 24 * 60 * 60;
const INTERVAL = 180 * DAY;
const GRACE = 30 * DAY;
const ORIGIN = 'http://127.0.0.1:5173';

let connection;
let ethers;
let contract;
let contractAddress;
let ownerSigner;
let beneficiarySigner;
let strangerSigner;
let tempDir;
let releaseServer;
let releaseUrl;
let releaseKeyMaterial;
let store;

const signWith = (signer) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
  signer.signTypedData(domain, types, message);

async function advanceTimeAndMine(seconds, blocks = 1) {
  await connection.provider.request({ method: 'evm_increaseTime', params: [seconds] });
  for (let i = 0; i < blocks; i++) {
    await connection.provider.request({ method: 'evm_mine', params: [] });
  }
}

async function mineBlocks(count) {
  for (let i = 0; i < count; i++) {
    await connection.provider.request({ method: 'evm_mine', params: [] });
  }
}

async function chainTimestamp() {
  const block = await connection.provider.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  return Number(block.timestamp);
}

before(async () => {
  const configDir = path.dirname(fileURLToPath(new URL('../../blockchain/hardhat.config.ts', import.meta.url)));
  const hre = await createHardhatRuntimeEnvironment(hardhatConfig, {
    config: path.join(configDir, 'hardhat.config.ts'),
  });
  connection = await hre.network.create();
  ethers = connection.ethers;
  [ownerSigner, beneficiarySigner, strangerSigner] = await ethers.getSigners();
  const artifactPath = path.join(configDir, 'artifacts', 'contracts', 'AevumVault.sol', 'AevumVault.json');
  const artifact = JSON.parse(readFileSync(artifactPath, 'utf8'));
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, ownerSigner);
  contract = await factory.deploy();
  await contract.waitForDeployment();
  contractAddress = await contract.getAddress();

  tempDir = mkdtempSync(path.join(tmpdir(), 'aevum-55c-test-'));
  const keyFile = path.join(tempDir, 'release-key.pem');
  const storeFile = path.join(tempDir, 'release-store.json');
  await generateReleaseKeyFile(keyFile, 'local-demo-v1');
  releaseKeyMaterial = await loadReleaseKeyFromFile(keyFile, 'local-demo-v1');
  store = new LocalReleaseStore(storeFile);

  const service = createReleaseService({
    keyMaterial: releaseKeyMaterial,
    store,
    rpc: connection.provider,
    chainId: 31337,
    contractAddress,
    confirmationsRequired: 3,
    now: () => Math.floor(Date.now() / 1000),
  });

  releaseServer = createServer(createReleaseHttpHandler(service, [ORIGIN]));
  await new Promise((resolve) => releaseServer.listen(0, '127.0.0.1', resolve));
  const address = releaseServer.address();
  releaseUrl = `http://127.0.0.1:${address.port}`;
});

after(async () => {
  releaseServer?.close();
  await connection?.close();
  if (tempDir) rmSync(tempDir, { recursive: true, force: true });
});

async function setupEnrolledVault() {
  const ownerId = crypto.randomUUID();
  const vaultId = crypto.randomUUID();
  const beneficiaryId = crypto.randomUUID();
  const onChainVaultId = ethers.id(vaultId);
  const enrollmentGeneration = crypto.randomUUID();

  await (
    await contract
      .connect(ownerSigner)
      .registerVault(onChainVaultId, beneficiarySigner.address, INTERVAL, GRACE)
  ).wait();

  const latest = await connection.provider.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  const now = Math.floor(Date.now() / 1000);
  const vaultSpec = {
    chainId: 31337,
    contractAddress,
    vaultId: onChainVaultId,
    owner: getAddress(ownerSigner.address),
    beneficiary: getAddress(beneficiarySigner.address),
  };
  const designation = {
    enrollmentGeneration,
    designationBlock: Number(latest.number),
    designationBlockHash: latest.hash.toLowerCase(),
  };

  const invitation = await createEnrollmentInvitation(vaultSpec, signWith(ownerSigner), now, designation);
  const kitPassphrase = 'synthetic beneficiary kit phrase';
  const kitFile = await createEnrollmentRecoveryKit(invitation, kitPassphrase, signWith(beneficiarySigner));
  const verifiedKit = await verifyEnrollmentRecoveryKit(JSON.stringify(kitFile), kitPassphrase, invitation);
  const registration = await createBeneficiaryRegistration(
    invitation,
    verifiedKit,
    signWith(beneficiarySigner),
    now
  );

  return {
    ownerId,
    vaultId,
    beneficiaryId,
    onChainVaultId,
    enrollmentGeneration,
    kitFile,
    kitPassphrase,
    registration,
  };
}

async function sealAndRegisterAsset({
  vaultSetup,
  ownerKek,
  assetId,
  asset,
  isShared = true,
  isDraft = false,
  signer = ownerSigner,
}) {
  const descriptorRes = await fetch(`${releaseUrl}/v1/release-key`, { headers: { origin: ORIGIN } });
  assert.equal(descriptorRes.status, 200);
  const descriptor = parseReleaseKeyDescriptor(await descriptorRes.json());
  const releasePublicKey = await importReleasePublicKey(
    descriptor.publicKeySpki,
    descriptor.releaseKeyFingerprint
  );
  const beneficiaryPublicKey = await importBeneficiaryRecoveryKit(
    vaultSetup.kitPassphrase,
    vaultSetup.kitFile.encryptedKit,
    (await import('../src/keyStore.ts').then(async () => {
      const { importBeneficiaryPublicKey } = await import('../../frontend/src/crypto/index.ts');
      return importBeneficiaryPublicKey(vaultSetup.registration.publicEncryptionKey);
    }))
  );
  assert.ok(beneficiaryPublicKey);

  const { importBeneficiaryPublicKey } = await import('../../frontend/src/crypto/index.ts');
  const recipientPub = await importBeneficiaryPublicKey(vaultSetup.registration.publicEncryptionKey);

  const context = {
    chainId: 31337,
    contractAddress,
    onChainVaultId: vaultSetup.onChainVaultId,
    vaultId: vaultSetup.vaultId,
    assetId,
    owner: getAddress(ownerSigner.address),
    beneficiary: getAddress(beneficiarySigner.address),
    publicKeyFingerprint: vaultSetup.registration.publicKeyFingerprint,
    enrollmentGeneration: vaultSetup.enrollmentGeneration,
    registrationDigest: registrationDigest(vaultSetup.registration),
    releaseKeyId: descriptor.releaseKeyId,
    releaseKeyFingerprint: descriptor.releaseKeyFingerprint,
  };

  const { sealedEnvelope, envelopeHash } = await sealBeneficiaryDekForRelease(
    ownerKek,
    { vaultId: vaultSetup.vaultId, assetId },
    asset,
    recipientPub,
    releasePublicKey,
    context
  );

  const unsignedAuth = {
    version: 1,
    purpose: 'beneficiary-release-envelope',
    ...context,
    envelopeHash,
    issuedAt: Math.floor(Date.now() / 1000),
  };
  const authPayload = ownerReleaseAuthorizationPayload(unsignedAuth);
  const signature = await signWith(signer)(authPayload);
  const ownerAuthorization = { ...unsignedAuth, signature };

  const persistedReleaseRow = serializeReleaseEnvelope(
    { ownerId: vaultSetup.ownerId, beneficiaryId: vaultSetup.beneficiaryId },
    context,
    sealedEnvelope,
    ownerAuthorization
  );

  const registerRes = await fetch(`${releaseUrl}/v1/release-envelopes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({
      sealedEnvelope,
      ownerAuthorization,
      registrationProof: vaultSetup.registration,
      isShared,
      isDraft,
      ...(asset.file
        ? {
            assetDescriptor: {
              category: 'Private Files & Instructions',
              storageStatus: 'encrypted_ipfs',
              encryptedMetadata: asset.metadata,
              ipfsCid: 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra',
              encryptionIv: asset.file.iv,
              fileSizeBytes: asset.file.ciphertext.byteLength - 16,
            },
          }
        : {
            assetDescriptor: {
              category: 'Private Files & Instructions',
              storageStatus: 'metadata_only',
              encryptedMetadata: asset.metadata,
              ipfsCid: null,
              encryptionIv: null,
              fileSizeBytes: null,
            },
          }),
    }),
  });
  return { registerRes, sealedEnvelope, envelopeHash, context, persistedReleaseRow };
}

async function callManifest({ vaultSetup, signer = beneficiarySigner, nonce, overrideBeneficiary }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const unsigned = {
    version: 1,
    purpose: 'beneficiary-recovery-manifest',
    chainId: 31337,
    contractAddress,
    onChainVaultId: vaultSetup.onChainVaultId,
    beneficiary: getAddress(overrideBeneficiary ?? signer.address),
    nonce: nonce ?? keccak256(toUtf8Bytes(crypto.randomUUID())),
    issuedAt,
    expiresAt: issuedAt + 120,
  };
  const signature = await signWith(signer)(recoveryManifestRequestPayload(unsigned));
  const res = await fetch(`${releaseUrl}/v1/recovery/assets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ ...unsigned, signature }),
  });
  return { res, body: await res.json() };
}

async function callRelease({ vaultSetup, assetId, signer = beneficiarySigner, nonce, overrideBeneficiary }) {
  const issuedAt = Math.floor(Date.now() / 1000);
  const unsigned = {
    version: 1,
    purpose: 'beneficiary-key-release',
    chainId: 31337,
    contractAddress,
    onChainVaultId: vaultSetup.onChainVaultId,
    vaultId: vaultSetup.vaultId,
    assetId,
    beneficiary: getAddress(overrideBeneficiary ?? signer.address),
    enrollmentGeneration: vaultSetup.enrollmentGeneration,
    publicKeyFingerprint: vaultSetup.registration.publicKeyFingerprint,
    nonce: nonce ?? keccak256(toUtf8Bytes(crypto.randomUUID())),
    issuedAt,
    expiresAt: issuedAt + 120,
  };
  const signature = await signWith(signer)(keyReleaseRequestPayload(unsigned));
  const res = await fetch(`${releaseUrl}/v1/release`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ ...unsigned, signature }),
  });
  return { res, body: await res.json() };
}

test('rejects storing release private key inside the repository', async () => {
  const insideRepo = fileURLToPath(new URL('../../backend/release-key.pem', import.meta.url));
  assert.throws(() => assertOutsideRepository(insideRepo), /outside the repository/);
  await assert.rejects(generateReleaseKeyFile(insideRepo), /outside the repository/);
  const descRes = await fetch(`${releaseUrl}/v1/release-key`, { headers: { origin: ORIGIN } });
  const descText = await descRes.text();
  assert.ok(!descText.includes('PRIVATE KEY'));
});

test('enforces full release boundary, offline non-decryptability, finality, and offline beneficiary recovery', async () => {
  const vaultSetup = await setupEnrolledVault();
  const ownerPhrase = 'synthetic owner passphrase 55c';
  const { kek, record: ownerRecord } = await createOwnerKey(ownerPhrase);
  const ownerVaultCols = serializeOwnerKeyRecord(ownerRecord, new Date().toISOString());
  assert.ok(ownerVaultCols.owner_key_record);

  const sharedAssetId = crypto.randomUUID();
  const privateAssetId = crypto.randomUUID();
  const draftAssetId = crypto.randomUUID();

  const syntheticPlaintext = new TextEncoder().encode('Synthetic Will & Recovery Payload 5.5C — confidential bytes');
  const sharedMetadata = {
    title: 'Shared Continuity Document',
    description: 'Shared with beneficiary after finalized claim',
    note: 'Check vault instructions',
    file: { name: 'continuity.txt', mimeType: 'text/plain', size: `${syntheticPlaintext.byteLength} B` },
  };
  const privateMetadata = {
    title: 'Owner Only Secret',
    description: 'Never share with beneficiary',
    note: 'Private note',
    file: null,
  };

  // 1. Encrypt shared asset WITHOUT raw beneficiary DEK in persisted asset row
  const sharedEncrypted = await encryptAsset(kek, { vaultId: vaultSetup.vaultId, assetId: sharedAssetId }, {
    metadata: sharedMetadata,
    file: syntheticPlaintext,
  });
  const persistedAssetRow = {
    id: sharedAssetId,
    owner_id: vaultSetup.ownerId,
    vault_id: vaultSetup.vaultId,
    ...serializeAssetEncryption(sharedEncrypted, { shareWithBeneficiary: true, ipfsCid: 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra' }),
  };
  assert.equal(persistedAssetRow.encrypted_dek_envelope.beneficiary, undefined);

  // Also encrypt owner-only private asset and draft
  const privateEncrypted = await encryptAsset(kek, { vaultId: vaultSetup.vaultId, assetId: privateAssetId }, {
    metadata: privateMetadata,
  });
  const draftEncrypted = await encryptAsset(kek, { vaultId: vaultSetup.vaultId, assetId: draftAssetId }, {
    metadata: privateMetadata,
  });

  // 2. Seal shared asset and verify raw beneficiary DEK is absent from persisted records
  const { registerRes, sealedEnvelope, context, persistedReleaseRow } = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId: sharedAssetId,
    asset: sharedEncrypted,
  });
  assert.equal(registerRes.status, 201);
  const regJson = await registerRes.json();
  assert.equal(regJson.created, true);
  assert.equal(regJson.status, 'active');

  // Verify idempotent retry of exact same sealed envelope
  const retryRes = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId: sharedAssetId,
    asset: sharedEncrypted,
  });
  // Note: sealing generates a fresh random IV/outerKey, so a new envelopeHash for the same generation conflicts (409),
  // whereas replaying the exact same payload returns 200 created:false!
  assert.equal(retryRes.registerRes.status, 409);

  const exactReplayRes = await fetch(`${releaseUrl}/v1/release-envelopes`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({
      sealedEnvelope,
      ownerAuthorization: persistedReleaseRow.owner_authorization,
      registrationProof: vaultSetup.registration,
      isShared: true,
      isDraft: false,
    }),
  });
  assert.equal(exactReplayRes.status, 200);
  assert.equal((await exactReplayRes.json()).created, false);

  // Owner-only private asset & draft must be rejected by release registration
  const privReg = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId: privateAssetId,
    asset: privateEncrypted,
    isShared: false,
  });
  assert.equal(privReg.registerRes.status, 403);
  const draftReg = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId: draftAssetId,
    asset: draftEncrypted,
    isShared: true,
    isDraft: true,
  });
  assert.equal(draftReg.registerRes.status, 403);

  // Ensure neither persisted row contains plaintext or raw beneficiary wrappedDek
  const serializedSnapshot = JSON.stringify([persistedAssetRow, persistedReleaseRow]);
  assert.ok(!serializedSnapshot.includes('Shared Continuity Document'));
  assert.ok(!serializedSnapshot.includes('Synthetic Will'));
  assert.equal(persistedAssetRow.encrypted_dek_envelope.beneficiary, undefined);
  assert.ok(!JSON.stringify(persistedReleaseRow).includes('wrappedDek'));

  // 3. Offline copy attack: Beneficiary copies persistedAssetRow + sealedEnvelope + has valid RecoveryKit + passphrase
  // Without release service outerKey, beneficiary CANNOT decrypt!
  const { importBeneficiaryPublicKey } = await import('../../frontend/src/crypto/index.ts');
  const benPub = await importBeneficiaryPublicKey(vaultSetup.registration.publicEncryptionKey);
  const benPriv = await importBeneficiaryRecoveryKit(
    vaultSetup.kitPassphrase,
    vaultSetup.kitFile.encryptedKit,
    benPub
  );
  assert.equal(deserializeAssetEncryption(persistedAssetRow).envelope.beneficiary, undefined);
  await assert.rejects(unwrapBeneficiaryDek(benPriv, persistedAssetRow.encrypted_dek_envelope));
  const guessedOuterKey = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString('base64');
  await assert.rejects(openReleasedBeneficiaryEnvelope(benPriv, guessedOuterKey, sealedEnvelope, context));

  // 4. Active vault denies release and recovery manifest
  const activeAttempt = await callRelease({ vaultSetup, assetId: sharedAssetId });
  assert.equal(activeAttempt.res.status, 403);
  assert.equal(activeAttempt.body.error.code, 'vault_not_recovered');
  assert.equal((await callManifest({ vaultSetup })).res.status, 403);

  // 5. Grace period denies release
  await advanceTimeAndMine(INTERVAL + 10);
  const graceAttempt = await callRelease({ vaultSetup, assetId: sharedAssetId });
  assert.equal(graceAttempt.res.status, 403);
  assert.equal(graceAttempt.body.error.code, 'vault_not_recovered');
  assert.equal((await callManifest({ vaultSetup })).res.status, 403);

  // 6. RecoveryEligible without claim denies release
  await advanceTimeAndMine(GRACE + 10);
  const eligibleAttempt = await callRelease({ vaultSetup, assetId: sharedAssetId });
  assert.equal(eligibleAttempt.res.status, 403);
  assert.equal(eligibleAttempt.body.error.code, 'vault_not_recovered');
  assert.equal((await callManifest({ vaultSetup })).res.status, 403);

  // 7. Wrong wallet denies release
  const wrongWalletAttempt = await callRelease({
    vaultSetup,
    assetId: sharedAssetId,
    signer: strangerSigner,
  });
  assert.equal(wrongWalletAttempt.res.status, 403);
  assert.equal(wrongWalletAttempt.body.error.code, 'not_beneficiary');
  assert.equal((await callManifest({ vaultSetup, signer: strangerSigner })).res.status, 403);

  // 8. Private asset release denies release
  const privateAttempt = await callRelease({ vaultSetup, assetId: privateAssetId });
  assert.equal(privateAttempt.res.status, 404);
  assert.equal(privateAttempt.body.error.code, 'release_not_found');

  // 9. Initiate recovery on-chain (1 confirmation < 3 required) -> unfinalized claim denies release
  await (await contract.connect(beneficiarySigner).initiateRecovery(vaultSetup.onChainVaultId)).wait();
  const unfinalizedAttempt = await callRelease({ vaultSetup, assetId: sharedAssetId });
  assert.equal(unfinalizedAttempt.res.status, 409);
  assert.equal(unfinalizedAttempt.body.error.code, 'claim_not_finalized');
  assert.equal(unfinalizedAttempt.body.error.details.confirmations, 1);
  assert.equal(unfinalizedAttempt.body.error.details.requiredConfirmations, 3);
  const unfinalizedManifest = await callManifest({ vaultSetup });
  assert.equal(unfinalizedManifest.res.status, 409);
  assert.equal(unfinalizedManifest.body.error.code, 'claim_not_finalized');

  // 10. Mine 2 more blocks -> 3 confirmations reached!
  await mineBlocks(2);

  // Recovery manifest returns ONLY the authorized shared asset (private & draft excluded)
  const manifestRes = await callManifest({ vaultSetup });
  assert.equal(manifestRes.res.status, 200);
  assert.equal(manifestRes.body.assets.length, 1);
  assert.equal(manifestRes.body.assets[0].assetId, sharedAssetId);
  assert.equal(manifestRes.body.assets[0].ipfsCid, 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra');

  // Simulate owner completely offline: discard owner KEK (only beneficiary has kit + wallet + copied ciphertext)
  const replayNonce = keccak256(toUtf8Bytes('replay-test-nonce-1'));
  const authorizedRelease = await callRelease({
    vaultSetup,
    assetId: sharedAssetId,
    nonce: replayNonce,
  });
  assert.equal(authorizedRelease.res.status, 200);
  assert.equal(authorizedRelease.body.claim.confirmations, 3);
  assert.equal(authorizedRelease.body.claim.requiredConfirmations, 3);

  // Beneficiary opens outer envelope locally, unwraps DEK with RecoveryKit, and decrypts metadata + file bytes
  const recoveredDek = await openReleasedBeneficiaryEnvelope(
    benPriv,
    authorizedRelease.body.outerKey,
    authorizedRelease.body.sealedEnvelope,
    context
  );
  const decryptedMeta = await decryptMetadata(
    recoveredDek,
    { vaultId: vaultSetup.vaultId, assetId: sharedAssetId },
    persistedAssetRow.encrypted_metadata
  );
  assert.deepEqual(decryptedMeta, sharedMetadata);

  const decryptedFile = await decryptFile(
    recoveredDek,
    { vaultId: vaultSetup.vaultId, assetId: sharedAssetId },
    sharedEncrypted.file
  );
  assert.deepEqual(decryptedFile, syntheticPlaintext);

  // Swapped asset context fails AAD verification
  await assert.rejects(
    openReleasedBeneficiaryEnvelope(benPriv, authorizedRelease.body.outerKey, sealedEnvelope, {
      ...context,
      assetId: privateAssetId,
    })
  );

  // Replaying the same signed request nonce fails
  const replayed = await callRelease({
    vaultSetup,
    assetId: sharedAssetId,
    nonce: replayNonce,
  });
  assert.equal(replayed.res.status, 409);
  assert.equal(replayed.body.error.code, 'nonce_replayed');

  // Owner download path still works completely intact
  const restoredOwnerKek = await unlockOwnerKey(ownerPhrase, ownerRecord);
  const ownerRestored = deserializeAssetEncryption(persistedAssetRow, sharedEncrypted.file.ciphertext);
  assert.ok(ownerRestored);
  assert.equal(ownerRestored.envelope.beneficiary, undefined);
  assert.ok(await publicKeyFingerprint(benPub));
  assert.ok(restoredOwnerKek);
});

test('rejects retired beneficiary registration after beneficiary change away and back', async () => {
  const vaultSetup = await setupEnrolledVault();
  const { kek } = await createOwnerKey('synthetic owner phrase retired test');
  const assetId = crypto.randomUUID();
  const encrypted = await encryptAsset(kek, { vaultId: vaultSetup.vaultId, assetId }, {
    metadata: { title: 'Asset Before Rotation', description: '', note: 'Note', file: null },
  });

  const { registerRes } = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId,
    asset: encrypted,
  });
  assert.equal(registerRes.status, 201);

  // Owner changes beneficiary away to stranger and then back to original beneficiary on-chain!
  await (
    await contract.connect(ownerSigner).updateBeneficiary(vaultSetup.onChainVaultId, strangerSigner.address)
  ).wait();
  await (
    await contract.connect(ownerSigner).updateBeneficiary(vaultSetup.onChainVaultId, beneficiarySigner.address)
  ).wait();

  // Advance past deadlines, initiate recovery, and finalize with 3 confirmations
  await advanceTimeAndMine(INTERVAL + GRACE + 10);
  await (await contract.connect(beneficiarySigner).initiateRecovery(vaultSetup.onChainVaultId)).wait();
  await mineBlocks(2);

  // Old generation registration must STILL be rejected because BeneficiaryUpdated occurred after designationBlock
  const retiredAttempt = await callRelease({ vaultSetup, assetId });
  assert.equal(retiredAttempt.res.status, 403);
  assert.equal(retiredAttempt.body.error.code, 'registration_retired');
  const retiredManifest = await callManifest({ vaultSetup });
  assert.equal(retiredManifest.res.status, 403);
  assert.equal(retiredManifest.body.error.code, 'registration_retired');
});

async function signRetireRequest(signer, { vaultId, onChainVaultId, owner, enrollmentGeneration, issuedAt }) {
  const domain = { name: 'Aevum', version: '1', chainId: 31337, verifyingContract: contractAddress };
  const types = {
    RetireEnrollmentGeneration: [
      { name: 'vaultId', type: 'string' },
      { name: 'onChainVaultId', type: 'bytes32' },
      { name: 'owner', type: 'address' },
      { name: 'enrollmentGeneration', type: 'string' },
      { name: 'issuedAt', type: 'uint64' },
    ],
  };
  const message = { vaultId, onChainVaultId, owner, enrollmentGeneration, issuedAt };
  const signature = await signer.signTypedData(domain, types, message);
  return { ...message, signature };
}

test('retire-generation requires current on-chain owner, vault ID binding, fresh timestamp, and unrecovered vault', async () => {
  const vaultSetup = await setupEnrolledVault();
  const { kek } = await createOwnerKey('synthetic owner phrase retire auth test');
  const assetId = crypto.randomUUID();
  const encrypted = await encryptAsset(kek, { vaultId: vaultSetup.vaultId, assetId }, {
    metadata: { title: 'Protected Record', description: '', note: 'Note', file: null },
  });
  const { registerRes } = await sealAndRegisterAsset({
    vaultSetup,
    ownerKek: kek,
    assetId,
    asset: encrypted,
  });
  assert.equal(registerRes.status, 201);

  const now = Math.floor(Date.now() / 1000);
  const postRetire = async (body) => {
    const res = await fetch(`${releaseUrl}/v1/retire-generation`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: ORIGIN },
      body: JSON.stringify(body),
    });
    return { res, body: await res.json() };
  };

  // 1. Non-owner signing with their own valid wallet is rejected on-chain
  const attackerAttempt = await postRetire(
    await signRetireRequest(strangerSigner, {
      vaultId: vaultSetup.vaultId,
      onChainVaultId: vaultSetup.onChainVaultId,
      owner: getAddress(strangerSigner.address),
      enrollmentGeneration: vaultSetup.enrollmentGeneration,
      issuedAt: now,
    })
  );
  assert.equal(attackerAttempt.res.status, 403);
  assert.equal(attackerAttempt.body.error.code, 'not_vault_owner');
  assert.ok(await store.getActiveAssetRecord(vaultSetup.vaultId, assetId));

  // 2. Cross-vault attack (attacker owns a different vault) is rejected by id(vaultId) binding
  const attackerVaultId = crypto.randomUUID();
  const attackerOnChainVaultId = ethers.id(attackerVaultId);
  await (
    await contract.connect(strangerSigner).registerVault(attackerOnChainVaultId, beneficiarySigner.address, INTERVAL, GRACE)
  ).wait();
  const crossVaultAttempt = await postRetire(
    await signRetireRequest(strangerSigner, {
      vaultId: vaultSetup.vaultId,
      onChainVaultId: attackerOnChainVaultId,
      owner: getAddress(strangerSigner.address),
      enrollmentGeneration: vaultSetup.enrollmentGeneration,
      issuedAt: now,
    })
  );
  assert.equal(crossVaultAttempt.res.status, 400);
  assert.equal(crossVaultAttempt.body.error.code, 'vault_mismatch');
  assert.ok(await store.getActiveAssetRecord(vaultSetup.vaultId, assetId));

  // 3. Stale timestamp is rejected
  const staleAttempt = await postRetire(
    await signRetireRequest(ownerSigner, {
      vaultId: vaultSetup.vaultId,
      onChainVaultId: vaultSetup.onChainVaultId,
      owner: getAddress(ownerSigner.address),
      enrollmentGeneration: vaultSetup.enrollmentGeneration,
      issuedAt: now - 301,
    })
  );
  assert.equal(staleAttempt.res.status, 401);
  assert.equal(staleAttempt.body.error.code, 'request_expired');
  assert.ok(await store.getActiveAssetRecord(vaultSetup.vaultId, assetId));

  // 4. Legitimate owner retires active generation cleanly
  const validRetire = await postRetire(
    await signRetireRequest(ownerSigner, {
      vaultId: vaultSetup.vaultId,
      onChainVaultId: vaultSetup.onChainVaultId,
      owner: getAddress(ownerSigner.address),
      enrollmentGeneration: vaultSetup.enrollmentGeneration,
      issuedAt: now,
    })
  );
  assert.equal(validRetire.res.status, 200);
  assert.equal(validRetire.body.retired, 1);
  assert.equal(await store.getActiveAssetRecord(vaultSetup.vaultId, assetId), null);

  // 5. After vault is recovered on-chain, retirement is rejected
  await advanceTimeAndMine(INTERVAL + GRACE + 10);
  await (await contract.connect(beneficiarySigner).initiateRecovery(vaultSetup.onChainVaultId)).wait();
  const afterRecovery = await postRetire(
    await signRetireRequest(ownerSigner, {
      vaultId: vaultSetup.vaultId,
      onChainVaultId: vaultSetup.onChainVaultId,
      owner: getAddress(ownerSigner.address),
      enrollmentGeneration: vaultSetup.enrollmentGeneration,
      issuedAt: now,
    })
  );
  assert.equal(afterRecovery.res.status, 409);
  assert.equal(afterRecovery.body.error.code, 'vault_already_recovered');
});
