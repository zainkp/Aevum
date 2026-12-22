import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createEncryptionSession } from '../src/context/encryptionSession.ts';
import { createOwnerKey, encryptAsset } from '../src/crypto/index.ts';
import { serializeAssetEncryption, serializeBeneficiaryKey, serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';
import { sharingPending } from '../src/services/assetContent.ts';
import { createBeneficiaryRegistration } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';
import { createInMemoryReleaseKey } from '../../backend/src/keyStore.ts';

const ownerWallet = Wallet.createRandom();
const beneficiaryWallet = Wallet.createRandom();
const ownerId = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const beneficiaryId = crypto.randomUUID();
const onChainVaultId = id(vaultId);
const enrollmentGeneration = crypto.randomUUID();
const ownerPhrase = 'synthetic release sync phrase';
const abi = new Interface(AEVUM_VAULT_ABI);
const signWith = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
  wallet.signTypedData(domain, types, message);

let transport;
const testClient = createClient('https://synthetic.invalid', 'sb_publishable_synthetic', {
  accessToken: async () => 'synthetic-only',
  global: { fetch: (...args) => transport(...args) },
});
globalThis.testReleaseSyncClient = testClient;
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=globalThis.testReleaseSyncClient, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/vaultService.ts') && specifier.startsWith('../') && !specifier.endsWith('.ts')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const { createAssetWriter } = await import('../src/context/assetCreation.ts');
const { createReleaseSyncCoordinator } = await import('../src/context/releaseSync.ts');
const { fetchUserVaultBundle } = await import('../src/services/vaultService.ts');
hooks.deregister();
delete globalThis.testReleaseSyncClient;

let initializedOwner;
let releaseKey;
let invitation;
let registration;
let beneficiaryKeyCols;

before(async () => {
  const { record } = await createOwnerKey(ownerPhrase);
  initializedOwner = serializeOwnerKeyRecord(record, new Date().toISOString());
  releaseKey = await createInMemoryReleaseKey('local-demo-v1');
  const now = currentUnixTime();
  const vaultSpec = {
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    vaultId: onChainVaultId,
    owner: ownerWallet.address,
    beneficiary: beneficiaryWallet.address,
  };
  invitation = await createEnrollmentInvitation(vaultSpec, signWith(ownerWallet), now, {
    enrollmentGeneration,
    designationBlock: 10,
    designationBlockHash: id('block 10'),
  });
  const kit = await createEnrollmentRecoveryKit(invitation, 'synthetic recovery kit phrase', signWith(beneficiaryWallet));
  const verified = await verifyEnrollmentRecoveryKit(JSON.stringify(kit), 'synthetic recovery kit phrase', invitation);
  registration = await createBeneficiaryRegistration(invitation, verified, signWith(beneficiaryWallet), now);
  const { importBeneficiaryPublicKey } = await import('../src/crypto/index.ts');
  const pub = await importBeneficiaryPublicKey(registration.publicEncryptionKey);
  beneficiaryKeyCols = await serializeBeneficiaryKey(
    pub,
    beneficiaryWallet.address,
    new Date(now * 1000).toISOString()
  );
});

function createMockProvider() {
  return {
    async request({ method, params }) {
      if (method === 'eth_accounts') return [ownerWallet.address];
      if (method === 'eth_chainId') return toQuantity(31337);
      if (method === 'eth_getBlockByNumber') {
        const num = params[0] === 'latest' ? 12 : Number(params[0]);
        return {
          number: toQuantity(num),
          hash: num === 10 ? invitation.designationBlockHash : id(`block ${num}`),
        };
      }
      if (method === 'eth_getLogs') return [];
      if (method === 'eth_call') {
        const data = params[0].data;
        if (data.startsWith(abi.getFunction('getVault').selector)) {
          return abi.encodeFunctionResult('getVault', [{
            owner: ownerWallet.address,
            createdAt: 1000n,
            recovered: false,
            beneficiary: beneficiaryWallet.address,
            lastCheckIn: 1000n,
            checkInInterval: 180n * 86400n,
            gracePeriod: 30n * 86400n,
            recoveredAt: 0n,
          }]);
        }
        if (data.startsWith(abi.getFunction('getVaultStatus').selector)) {
          return abi.encodeFunctionResult('getVaultStatus', [0n]);
        }
        if (data.startsWith(abi.getFunction('getDeadlines').selector)) {
          return abi.encodeFunctionResult('getDeadlines', [180n * 86400n + 1000n, 210n * 86400n + 1000n]);
        }
      }
      throw new Error(`Unexpected RPC method ${method}`);
    },
  };
}

test('seals existing shared assets with idempotent retry, excludes private/draft, and clears Key pending', async (t) => {
  const vaultRow = {
    id: vaultId,
    owner_id: ownerId,
    on_chain_vault_id: onChainVaultId,
    chain_id: 31337,
    contract_address: AEVUM_VAULT_DEFAULT_ADDRESS,
    ...initializedOwner,
  };
  const benRow = {
    id: beneficiaryId,
    owner_id: ownerId,
    vault_id: vaultId,
    name: 'Meera',
    relationship: 'Sibling',
    email: 'meera@example.invalid',
    status: 'Verified',
    wallet_address: beneficiaryWallet.address.toLowerCase(),
    is_synced_on_chain: true,
    enrollment_generation: enrollmentGeneration,
    registration_proof: registration,
    ...beneficiaryKeyCols,
  };

  const session = createEncryptionSession({ read: async () => vaultRow }, () => {});
  t.after(() => session.dispose());
  await session.setIdentity(ownerId, vaultId);
  await session.unlockVault(ownerPhrase);

  const sharedAssetId = crypto.randomUUID();
  const privateAssetId = crypto.randomUUID();
  const draftAssetId = crypto.randomUUID();
  let sharedEncrypted;
  let privateEncrypted;
  let draftEncrypted;

  await session.withOwnerKey(ownerId, vaultId, async (kek) => {
    sharedEncrypted = await encryptAsset(kek, { vaultId, assetId: sharedAssetId }, {
      metadata: { title: 'Existing shared', description: 'Shared', note: 'Shared note', file: null },
    });
    privateEncrypted = await encryptAsset(kek, { vaultId, assetId: privateAssetId }, {
      metadata: { title: 'Existing private', description: 'Private', note: 'Private note', file: null },
    });
    draftEncrypted = await encryptAsset(kek, { vaultId, assetId: draftAssetId }, {
      metadata: { title: 'Existing draft', description: 'Draft', note: 'Draft note', file: null },
    });
  });

  const dbAssets = [
    { id: sharedAssetId, vault_id: vaultId, owner_id: ownerId, category: 'Private Files & Instructions', is_draft: false, recovery_status: 'secured', ...serializeAssetEncryption(sharedEncrypted, { shareWithBeneficiary: true }) },
    { id: privateAssetId, vault_id: vaultId, owner_id: ownerId, category: 'Private Files & Instructions', is_draft: false, recovery_status: 'secured', ...serializeAssetEncryption(privateEncrypted, { shareWithBeneficiary: false }) },
    { id: draftAssetId, vault_id: vaultId, owner_id: ownerId, category: 'Private Files & Instructions', is_draft: true, recovery_status: 'draft', ...serializeAssetEncryption(draftEncrypted, { shareWithBeneficiary: true }) },
  ];
  const dbReleases = [];
  const servicePosts = [];
  let failServicePost = true;
  let simulateDuplicateDbInsert = true;

  transport = async (url, init) => {
    const { pathname } = new URL(url);
    const body = init.body && JSON.parse(init.body);
    if (pathname.endsWith('/vaults')) return Response.json([vaultRow]);
    if (pathname.endsWith('/assets')) return Response.json(dbAssets);
    if (pathname.endsWith('/vault_beneficiaries')) return Response.json([benRow]);
    if (pathname.endsWith('/asset_release_envelopes')) {
      if (init.method === 'GET') return Response.json(dbReleases);
      if (init.method === 'POST') {
        if (simulateDuplicateDbInsert) {
          simulateDuplicateDbInsert = false;
          dbReleases.push(body);
          return Response.json({ code: '23505', message: 'duplicate key value' }, { status: 409 });
        }
        dbReleases.push(body);
        return Response.json(body);
      }
    }
    return Response.json([]);
  };

  const bundleBefore = await fetchUserVaultBundle(ownerId);
  assert.equal(sharingPending(bundleBefore.assets[0]), true);
  assert.equal(sharingPending(bundleBefore.assets[1]), false);

  const syncedMap = new Map();
  const coordinator = createReleaseSyncCoordinator({
    session,
    client: testClient,
    releaseBaseUrl: 'http://127.0.0.1:8787',
    scope: {
      ownerId,
      vaultId,
      onChainVaultId,
      chainId: 31337,
      contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
      beneficiaryId,
      beneficiaryWallet: beneficiaryWallet.address,
      ownerWallet: ownerWallet.address,
    },
    getProvider: () => createMockProvider(),
    signWithWallet: (provider, addr) => (payload) =>
      signWith(ownerWallet)({ domain: payload.domain, types: payload.types, message: payload.message }),
    onAssetSynced: (id, hash) => syncedMap.set(id, hash),
    fetcher: async (url, init) => {
      if (url.endsWith('/v1/release-key')) {
        return Response.json({
          version: 1,
          releaseKeyId: releaseKey.releaseKeyId,
          releaseKeyFingerprint: releaseKey.releaseKeyFingerprint,
          algorithm: 'RSA-OAEP-3072-SHA256',
          publicKeySpki: releaseKey.publicKeySpki,
          chainId: 31337,
          contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
          confirmationsRequired: 3,
        });
      }
      if (url.endsWith('/v1/release-envelopes')) {
        const payload = JSON.parse(init.body);
        servicePosts.push(payload);
        if (failServicePost) {
          return Response.json({ error: { code: 'unavailable', message: 'Release service offline' } }, { status: 503 });
        }
        return Response.json({
          created: servicePosts.length === 2,
          vaultId,
          assetId: payload.ownerAuthorization.assetId,
          enrollmentGeneration,
          envelopeHash: payload.ownerAuthorization.envelopeHash,
          status: 'active',
        }, { status: 201 });
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  // First attempt fails at release service -> stays pending in memory for idempotent retry
  const firstAttempt = await coordinator.syncPendingAssets(bundleBefore.assets, new AbortController().signal);
  assert.equal(firstAttempt.syncedIds.length, 0);
  assert.equal(firstAttempt.failed.length, 1);
  assert.equal(coordinator.hasPending(sharedAssetId), true);
  assert.equal(syncedMap.size, 0);

  // Retry succeeds with exact same envelopeHash and reconciles 23505 DB conflict idempotently
  failServicePost = false;
  const retryAttempt = await coordinator.syncPendingAssets(bundleBefore.assets, new AbortController().signal);
  assert.deepEqual(retryAttempt.syncedIds, [sharedAssetId]);
  assert.equal(retryAttempt.failed.length, 0);
  assert.equal(servicePosts.length, 2);
  assert.equal(
    servicePosts[0].ownerAuthorization.envelopeHash,
    servicePosts[1].ownerAuthorization.envelopeHash
  );
  assert.equal(dbReleases.length, 1);
  assert.ok(!JSON.stringify(dbReleases[0]).includes('wrappedDek'));

  // Reloading bundle now marks ONLY the shared non-draft asset as releaseSynced
  const bundleAfter = await fetchUserVaultBundle(ownerId);
  const reloadedShared = bundleAfter.assets.find((a) => a.id === sharedAssetId);
  const reloadedPrivate = bundleAfter.assets.find((a) => a.id === privateAssetId);
  const reloadedDraft = bundleAfter.assets.find((a) => a.id === draftAssetId);
  assert.equal(reloadedShared.releaseSynced, true);
  assert.equal(sharingPending(reloadedShared), false);
  assert.equal(reloadedPrivate.releaseSynced, undefined);
  assert.equal(reloadedDraft.releaseSynced, undefined);

  // Re-running sync on already-synced bundle makes zero release calls
  const noop = await coordinator.syncPendingAssets(bundleAfter.assets, new AbortController().signal);
  assert.equal(noop.syncedIds.length, 0);
  assert.equal(servicePosts.length, 2);

  // New shared asset created via createAssetWriter also seals automatically while preserving owner-only assets row
  const confirmedAssets = [];
  const writer = createAssetWriter(session, ownerId, vaultId, (_o, _v, asset) => confirmedAssets.push(asset), coordinator.syncAssetWithKey);
  transport = async (url, init) => {
    const { pathname } = new URL(url);
    const body = init.body && JSON.parse(init.body);
    if (pathname.endsWith('/vault_beneficiaries')) return Response.json([benRow]);
    if (pathname.endsWith('/assets') && init.method === 'POST') return Response.json(body);
    if (pathname.endsWith('/asset_release_envelopes') && init.method === 'POST') {
      dbReleases.push(body);
      return Response.json(body);
    }
    if (pathname.endsWith('/activity_events')) return Response.json({ ...body, id: crypto.randomUUID() });
    return Response.json([]);
  };

  const result = await writer.save({
    title: 'New shared instruction',
    description: 'Desc',
    note: 'Important note',
    category: 'Private Files & Instructions',
    isDraft: false,
    shareWithBeneficiary: true,
    mode: 'instruction',
  }, () => {});
  assert.equal(result.releaseSynced, true);
  assert.equal(confirmedAssets.length, 1);
  assert.equal(confirmedAssets[0].encrypted.envelope.beneficiary, undefined);
  assert.ok(syncedMap.has(confirmedAssets[0].id));
});

test('gracefully preserves legacy and encrypted vaults when Phase 5.5C table is absent', async () => {
  const plain = {
    id: crypto.randomUUID(), title: 'Legacy item', description: 'Plain', note: 'Note',
    file_name: null, file_size_label: null, encryption_version: null, share_with_beneficiary: true, is_draft: false,
  };
  const vaultRow = { id: vaultId, owner_id: ownerId, ...initializedOwner };
  const benRow = {
    id: beneficiaryId, owner_id: ownerId, vault_id: vaultId, name: 'Meera', relationship: 'Sibling',
    email: 'meera@example.invalid', status: 'Verified', wallet_address: beneficiaryWallet.address.toLowerCase(),
    is_synced_on_chain: true, enrollment_generation: enrollmentGeneration, registration_proof: registration,
    ...beneficiaryKeyCols,
  };
  transport = async (url) => {
    const { pathname } = new URL(url);
    if (pathname.endsWith('/vaults')) return Response.json([vaultRow]);
    if (pathname.endsWith('/assets')) return Response.json([plain]);
    if (pathname.endsWith('/vault_beneficiaries')) return Response.json([benRow]);
    if (pathname.endsWith('/asset_release_envelopes')) {
      return Response.json({ code: '42P01', message: 'relation "public.asset_release_envelopes" does not exist' }, { status: 404 });
    }
    return Response.json([]);
  };

  const bundle = await fetchUserVaultBundle(ownerId);
  assert.equal(bundle.assets.length, 1);
  assert.equal(bundle.assets[0].title, 'Legacy item');
  assert.equal(bundle.assets[0].encryptionVersion, null);
});

test('retireReleaseGeneration sends an owner-signed EIP-712 retirement request', async () => {
  const { retireReleaseGeneration } = await import('../src/services/releaseService.ts');
  const received = [];
  const res = await retireReleaseGeneration({
    releaseBaseUrl: 'http://127.0.0.1:8787',
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    vaultId,
    onChainVaultId,
    ownerWallet: ownerWallet.address,
    enrollmentGeneration,
    signTypedData: (payload) =>
      signWith(ownerWallet)({ domain: payload.domain, types: payload.types, message: payload.message }),
    signal: new AbortController().signal,
    fetcher: async (url, init) => {
      assert.equal(url, 'http://127.0.0.1:8787/v1/retire-generation');
      received.push(JSON.parse(init.body));
      return Response.json({ retired: 2 });
    },
  });
  assert.equal(res.retired, 2);
  assert.equal(received.length, 1);
  assert.equal(received[0].vaultId, vaultId.toLowerCase());
  assert.equal(received[0].enrollmentGeneration, enrollmentGeneration.toLowerCase());
  assert.match(received[0].signature, /^0x[\da-fA-F]{130}$/);
});
