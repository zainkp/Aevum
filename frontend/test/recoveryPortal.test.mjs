import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createOwnerKey, encryptAsset, importBeneficiaryPublicKey } from '../src/crypto/index.ts';
import { createBeneficiaryRegistration, registrationDigest } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import {
  createEnrollmentRecoveryKit,
  unlockEnrollmentRecoveryKit,
  verifyEnrollmentRecoveryKit,
} from '../src/services/enrollmentRecoveryKit.ts';
import { createInMemoryReleaseKey } from '../../backend/src/keyStore.ts';
import { createReleaseService } from '../../backend/src/releaseService.ts';
import { LocalReleaseStore } from '../../backend/src/releaseStore.ts';
import { canonicalEnvelopeHash, ownerReleaseAuthorizationPayload } from '../../shared/releaseContract.mts';
import { sealBeneficiaryDekForRelease } from '../src/crypto/releaseEnvelope.ts';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=null, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (context.parentURL?.includes('/services/') && specifier.startsWith('../') && !specifier.endsWith('.ts') && !specifier.endsWith('.mts')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const {
  decryptAuthorizedRecoveryAsset,
  discoverBeneficiaryVaults,
  fetchAuthorizedRecoveryAssets,
  fetchRecoveryClaimStatus,
  parseVaultLookupInput,
  requestAssetOuterKeyRelease,
} = await import('../src/services/recoveryPortalService.ts');
hooks.deregister();

const ownerWallet = Wallet.createRandom();
const beneficiaryWallet = Wallet.createRandom();
const strangerWallet = Wallet.createRandom();
const abi = new Interface(AEVUM_VAULT_ABI);
const signWith = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
  wallet.signTypedData(domain, types, message);

const vaultId = crypto.randomUUID();
const onChainVaultId = id(vaultId);
const enrollmentGeneration = crypto.randomUUID();
const kitPassphrase = 'synthetic recovery portal phrase';

let kitJson;
let invitation;
let registration;
let releaseKey;

before(async () => {
  const now = currentUnixTime();
  releaseKey = await createInMemoryReleaseKey('local-demo-v1');
  invitation = await createEnrollmentInvitation(
    {
      chainId: 31337,
      contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
      vaultId: onChainVaultId,
      owner: ownerWallet.address,
      beneficiary: beneficiaryWallet.address,
    },
    signWith(ownerWallet),
    now,
    { enrollmentGeneration, designationBlock: 10, designationBlockHash: id('block 10') }
  );
  const kit = await createEnrollmentRecoveryKit(invitation, kitPassphrase, signWith(beneficiaryWallet));
  kitJson = JSON.stringify(kit);
  const verified = await verifyEnrollmentRecoveryKit(kitJson, kitPassphrase, invitation);
  registration = await createBeneficiaryRegistration(invitation, verified, signWith(beneficiaryWallet), now);
});

test('parseVaultLookupInput accepts UUID and bytes32 and rejects malformed IDs', () => {
  assert.equal(parseVaultLookupInput(vaultId), onChainVaultId.toLowerCase());
  assert.equal(parseVaultLookupInput('0x' + onChainVaultId.slice(2).toUpperCase()), onChainVaultId.toLowerCase());
  assert.throws(() => parseVaultLookupInput('not-a-vault'), /valid vault UUID/);
});

test('unlockEnrollmentRecoveryKit unlocks private key and rejects wrong passphrase or vault', async () => {
  const unlocked = await unlockEnrollmentRecoveryKit(kitJson, kitPassphrase, invitation);
  assert.equal(unlocked.proof.manifest.publicKeyFingerprint, registration.publicKeyFingerprint);
  assert.equal(unlocked.privateKey.extractable, false);

  await assert.rejects(unlockEnrollmentRecoveryKit(kitJson, 'wrong-passphrase', invitation), /unlock/);
  await assert.rejects(
    unlockEnrollmentRecoveryKit(kitJson, kitPassphrase, { ...invitation, beneficiary: strangerWallet.address }),
    /unlock/
  );
});

test('discovers vaults and reports Active, GracePeriod, RecoveryEligible, AwaitingConfirmations, and Ready stages', async () => {
  let vaultStatusIndex = 0n;
  let recovered = false;
  let latestBlock = 15;
  const claimBlock = 15;

  const provider = {
    async request({ method, params }) {
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_accounts') return [beneficiaryWallet.address];
      if (method === 'eth_getBlockByNumber') {
        const num = params[0] === 'latest' ? latestBlock : Number(params[0]);
        return { number: toQuantity(num), hash: id(`block ${num}`) };
      }
      if (method === 'eth_getLogs') {
        const topic0 = params[0].topics[0];
        if (topic0 === abi.getEvent('VaultRegistered').topicHash) {
          return [{ topics: [topic0, onChainVaultId] }];
        }
        if (topic0 === abi.getEvent('BeneficiaryUpdated').topicHash) return [];
        if (topic0 === abi.getEvent('RecoveryInitiated').topicHash) {
          return recovered
            ? [{ blockNumber: toQuantity(claimBlock), blockHash: id(`block ${claimBlock}`), transactionHash: id('tx1') }]
            : [];
        }
      }
      if (method === 'eth_call') {
        const { name } = abi.parseTransaction({ data: params[0].data });
        if (name === 'getVault') {
          return abi.encodeFunctionResult('getVault', [[
            ownerWallet.address, 100n, recovered, beneficiaryWallet.address, 100n, 180n * 86400n, 30n * 86400n, recovered ? 999n : 0n,
          ]]);
        }
        if (name === 'getVaultStatus') {
          return abi.encodeFunctionResult('getVaultStatus', [vaultStatusIndex]);
        }
        if (name === 'getDeadlines') {
          return abi.encodeFunctionResult('getDeadlines', [180n * 86400n + 100n, 210n * 86400n + 100n]);
        }
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const vaults = await discoverBeneficiaryVaults(
    provider,
    31337,
    AEVUM_VAULT_DEFAULT_ADDRESS,
    beneficiaryWallet.address
  );
  assert.equal(vaults.length, 1);
  assert.equal(vaults[0].onChainVaultId, onChainVaultId);

  for (const [idx, expectedStage] of [[0n, 'Active'], [1n, 'GracePeriod'], [2n, 'RecoveryEligible']]) {
    vaultStatusIndex = idx;
    const status = await fetchRecoveryClaimStatus(
      provider, 31337, AEVUM_VAULT_DEFAULT_ADDRESS, onChainVaultId, beneficiaryWallet.address, 3
    );
    assert.equal(status.stage, expectedStage);
  }

  recovered = true;
  vaultStatusIndex = 3n;
  latestBlock = 15; // 1 confirmation
  const awaiting = await fetchRecoveryClaimStatus(
    provider, 31337, AEVUM_VAULT_DEFAULT_ADDRESS, onChainVaultId, beneficiaryWallet.address, 3
  );
  assert.equal(awaiting.stage, 'AwaitingConfirmations');
  assert.equal(awaiting.confirmations, 1);

  latestBlock = 17; // 3 confirmations
  const ready = await fetchRecoveryClaimStatus(
    provider, 31337, AEVUM_VAULT_DEFAULT_ADDRESS, onChainVaultId, beneficiaryWallet.address, 3
  );
  assert.equal(ready.stage, 'Ready');
  assert.equal(ready.confirmations, 3);
});

test('fetches authorized manifest, releases outer key, and decrypts instruction metadata locally', async () => {
  const { kek } = await createOwnerKey('synthetic owner phrase');
  const assetId = crypto.randomUUID();
  const metadata = {
    title: 'Shared Instruction',
    description: 'Accessible after recovery',
    note: 'Safe combination is synthetic-1234',
    file: null,
  };
  const encrypted = await encryptAsset(kek, { vaultId, assetId }, { metadata });
  const benPub = await importBeneficiaryPublicKey(registration.publicEncryptionKey);
  const relPub = await importBeneficiaryPublicKey(releaseKey.publicKeySpki);

  const context = {
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    onChainVaultId,
    vaultId,
    assetId,
    owner: ownerWallet.address,
    beneficiary: beneficiaryWallet.address,
    publicKeyFingerprint: registration.publicKeyFingerprint,
    enrollmentGeneration,
    registrationDigest: registrationDigest(registration),
    releaseKeyId: releaseKey.releaseKeyId,
    releaseKeyFingerprint: releaseKey.releaseKeyFingerprint,
  };
  const { sealedEnvelope, envelopeHash } = await sealBeneficiaryDekForRelease(
    kek, { vaultId, assetId }, encrypted, benPub, relPub, context
  );
  const unsignedAuth = {
    version: 1, purpose: 'beneficiary-release-envelope', ...context, envelopeHash, issuedAt: currentUnixTime(),
  };
  const ownerAuthorization = {
    ...unsignedAuth,
    signature: await signWith(ownerWallet)(ownerReleaseAuthorizationPayload(unsignedAuth)),
  };

  let recovered = false;
  const rpc = {
    async request({ method, params }) {
      if (method === 'eth_chainId') return '0x7a69';
      if (method === 'eth_getBlockByNumber') {
        const num = params[0] === 'latest' ? 17 : Number(params[0]);
        return { number: toQuantity(num), hash: num === 10 ? invitation.designationBlockHash : id(`block ${num}`) };
      }
      if (method === 'eth_getLogs') {
        const topic0 = params[0].topics[0];
        if (topic0 === abi.getEvent('BeneficiaryUpdated').topicHash) return [];
        if (topic0 === abi.getEvent('RecoveryInitiated').topicHash) {
          return [{ blockNumber: toQuantity(15), blockHash: id('block 15'), transactionHash: id('tx15') }];
        }
      }
      if (method === 'eth_getTransactionReceipt') {
        return { status: '0x1', blockHash: id('block 15'), blockNumber: toQuantity(15) };
      }
      if (method === 'eth_call') {
        const { name } = abi.parseTransaction({ data: params[0].data });
        if (name === 'getVault') {
          return abi.encodeFunctionResult('getVault', [[
            ownerWallet.address, 100n, recovered, beneficiaryWallet.address, 100n, 180n * 86400n, 30n * 86400n, recovered ? 999n : 0n,
          ]]);
        }
        if (name === 'getVaultStatus') return abi.encodeFunctionResult('getVaultStatus', [recovered ? 3n : 0n]);
      }
      throw new Error(`Unexpected RPC ${method}`);
    },
  };

  const store = new LocalReleaseStore();
  const service = createReleaseService({
    keyMaterial: releaseKey,
    store,
    rpc,
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    confirmationsRequired: 3,
  });

  await service.registerReleaseEnvelope({
    sealedEnvelope,
    ownerAuthorization,
    registrationProof: registration,
    isShared: true,
    isDraft: false,
    assetDescriptor: {
      category: 'Private Files & Instructions',
      storageStatus: 'metadata_only',
      encryptedMetadata: encrypted.metadata,
      ipfsCid: null,
      encryptionIv: null,
      fileSizeBytes: null,
    },
  });

  recovered = true;

  const serviceFetcher = async (url, init) => {
    const body = JSON.parse(init.body);
    if (url.endsWith('/v1/recovery/assets')) {
      return Response.json(await service.listAuthorizedRecoveryAssets(body));
    }
    if (url.endsWith('/v1/release')) {
      return Response.json(await service.requestKeyRelease(body));
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const signBeneficiary = (payload) => signWith(beneficiaryWallet)(payload);
  const manifest = await fetchAuthorizedRecoveryAssets({
    releaseBaseUrl: 'http://127.0.0.1:8787',
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    onChainVaultId,
    beneficiary: beneficiaryWallet.address,
    signTypedData: signBeneficiary,
    signal: new AbortController().signal,
    fetcher: serviceFetcher,
  });
  assert.equal(manifest.assets.length, 1);

  const released = await requestAssetOuterKeyRelease({
    releaseBaseUrl: 'http://127.0.0.1:8787',
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    asset: manifest.assets[0],
    signTypedData: signBeneficiary,
    signal: new AbortController().signal,
    fetcher: serviceFetcher,
  });
  assert.equal(released.envelopeHash, canonicalEnvelopeHash(sealedEnvelope, context));

  const unlocked = await unlockEnrollmentRecoveryKit(kitJson, kitPassphrase, invitation);
  const decrypted = await decryptAuthorizedRecoveryAsset({
    beneficiaryPrivateKey: unlocked.privateKey,
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    asset: manifest.assets[0],
    released,
  });
  assert.equal(decrypted.title, metadata.title);
  assert.equal(decrypted.note, metadata.note);
});
