import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { Interface, Wallet, id, ZeroAddress } from 'ethers';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import {
  createEnrollmentInvitation, currentUnixTime, enrollmentLink, INVITATION_LIFETIME_SECONDS,
  readEnrollmentLink, requireCurrentInvitation, verifyEnrollmentSignature,
} from '../src/services/enrollmentInvitation.ts';
import { verifyEnrollmentWallet, watchEnrollmentWallet } from '../src/services/enrollmentWallet.ts';
import { createEnrollmentRecoveryKit, recoveryPassphraseError, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';

const owner = Wallet.createRandom();
const beneficiary = Wallet.createRandom();
const other = Wallet.createRandom();
const vault = {
  chainId: 31337, contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS, vaultId: id('synthetic vault'),
  owner: owner.address, beneficiary: beneficiary.address,
};
const signatureFor = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) => wallet.signTypedData(domain, types, message);
const issue = (updates = {}, at = currentUnixTime()) => createEnrollmentInvitation({ ...vault, ...updates }, signatureFor(owner), at);
const phrase = 'long synthetic enrollment phrase';
let invitation;
let kit;
let substitutedPublicKey;
before(async () => {
  invitation = await issue();
  kit = await createEnrollmentRecoveryKit(invitation, phrase, signatureFor(beneficiary));
  substitutedPublicKey = (await createEnrollmentRecoveryKit(invitation, phrase, signatureFor(beneficiary))).proof.publicEncryptionKey;
});

test('creates a signed seven-day invitation with only public protocol fields', async () => {
  const url = new URL(enrollmentLink(invitation, 'https://aevum.example.invalid'));
  assert.equal(url.pathname, '/enroll');
  assert.equal(url.search, '');
  assert.deepEqual(readEnrollmentLink(url.hash), invitation);
  assert.deepEqual(Object.keys(invitation).sort(), [
    'version', 'purpose', 'chainId', 'contractAddress', 'vaultId', 'owner', 'beneficiary', 'nonce', 'issuedAt', 'expiresAt', 'signature',
  ].sort());
  assert.equal(invitation.expiresAt - invitation.issuedAt, INVITATION_LIFETIME_SECONDS);
  assert.notEqual((await issue()).nonce, invitation.nonce);
});

test('rejects altered signed fields, wrong signers, malformed URLs, and unknown fields', async () => {
  assert.throws(() => verifyEnrollmentSignature({ ...invitation, beneficiary: other.address }), /signature/);
  assert.throws(() => verifyEnrollmentSignature({ ...invitation, nonce: id('different nonce') }), /signature/);
  assert.throws(() => verifyEnrollmentSignature({ ...invitation, purpose: 'recovery' }), /format/);
  await assert.rejects(createEnrollmentInvitation(vault, signatureFor(other)), /signature/);
  assert.throws(() => readEnrollmentLink('#invitation=%2'), /malformed/);
  assert.throws(() => verifyEnrollmentSignature({ ...invitation, rpcUrl: 'https://synthetic.invalid' }), /Invalid/);
});

test('rejects expired and future invitations and unapproved deployments', async () => {
  const expired = await issue({}, currentUnixTime() - INVITATION_LIFETIME_SECONDS);
  assert.throws(() => readEnrollmentLink(new URL(enrollmentLink(expired, 'https://aevum.example.invalid')).hash), /expired/);
  assert.throws(() => requireCurrentInvitation(invitation, invitation.issuedAt - 1), /future/);
  assert.throws(() => verifyEnrollmentSignature({ ...invitation, contractAddress: other.address }), /unsupported/);
  await assert.rejects(issue({ chainId: 1 }), /unsupported/);
  await assert.rejects(issue({ beneficiary: ZeroAddress }), /Invalid wallet/);
});

function mockWallet({ active = vault.beneficiary, chainId = '0x7a69', liveOwner = vault.owner,
  liveBeneficiary = vault.beneficiary, recovered = false, missing = false } = {}) {
  const abi = new Interface(AEVUM_VAULT_ABI);
  return { request: async ({ method, params }) => {
    if (method === 'eth_accounts') return [active];
    if (method === 'eth_chainId') return chainId;
    assert.equal(method, 'eth_call');
    assert.equal(params[0].to, vault.contractAddress.toLowerCase());
    const parsed = abi.parseTransaction({ data: params[0].data });
    assert.equal(parsed.args[0], vault.vaultId);
    if (missing) return '0x';
    const results = {
      getVault: [[liveOwner, 1, recovered, liveBeneficiary, 1, 100, 100, 0]],
      getVaultStatus: [recovered ? 3 : 0], getDeadlines: [101, 201],
    };
    return abi.encodeFunctionResult(parsed.name, results[parsed.name]);
  } };
}

test('matches the designated wallet, active network, and live vault', async () => {
  await verifyEnrollmentWallet(mockWallet(), invitation);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ active: other.address }), invitation), /designated/);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ chainId: '0x1' }), invitation), /chain ID 31337/);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ missing: true }), invitation), /registered/);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ liveOwner: other.address }), invitation), /current vault owner/);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ liveBeneficiary: other.address }), invitation), /on-chain designation/);
  await assert.rejects(verifyEnrollmentWallet(mockWallet({ recovered: true }), invitation), /recovered/);
});

test('watches account and chain switches and disconnects until dismounted', () => {
  const handlers = new Map();
  const observed = [];
  const provider = {
    on: (event, handler) => handlers.set(event, handler),
    removeListener: (event, handler) => { assert.equal(handlers.get(event), handler); handlers.delete(event); },
  };
  const stop = watchEnrollmentWallet(provider, () => observed.push('invalidated'));
  for (const event of ['accountsChanged', 'chainChanged', 'disconnect']) handlers.get(event)();
  assert.equal(observed.length, 3);
  stop();
  assert.equal(handlers.size, 0);
});

test('requires a confirmed recovery passphrase of at least 12 characters', () => {
  assert.match(recoveryPassphraseError('short', 'short'), /12/);
  assert.match(recoveryPassphraseError(' '.repeat(20), ' '.repeat(20)), /12/);
  assert.match(recoveryPassphraseError('🔐'.repeat(11), '🔐'.repeat(11)), /12/);
  assert.match(recoveryPassphraseError(phrase, phrase + ' '), /do not match/);
  assert.equal(recoveryPassphraseError(phrase, phrase), null);
});

test('verifies a saved kit and returns public proof, including under a renewed invitation', async () => {
  const json = JSON.stringify(kit);
  assert.ok(!json.includes(phrase));
  assert.ok(!json.includes('PRIVATE KEY'));
  assert.equal(kit.encryptedKit.keyAlgorithm, 'RSA-OAEP-3072-SHA256');
  assert.deepEqual(await verifyEnrollmentRecoveryKit(json, phrase, invitation, kit.proof.manifest), kit.proof);
  assert.deepEqual(await verifyEnrollmentRecoveryKit(json, phrase, await issue()), kit.proof);
  await assert.rejects(verifyEnrollmentRecoveryKit(json, phrase, invitation, {
    ...kit.proof.manifest, encryptedKitHash: id('different kit'),
  }), /Could not verify/);
});

test('rejects bad passphrases, formats, encrypted payloads and public key substitution', async () => {
  const json = JSON.stringify(kit);
  const fails = (value) => assert.rejects(verifyEnrollmentRecoveryKit(JSON.stringify(value), phrase, invitation), /Could not verify/);
  await assert.rejects(verifyEnrollmentRecoveryKit(json, 'incorrect synthetic phrase', invitation), /Could not verify/);
  await assert.rejects(verifyEnrollmentRecoveryKit('{', phrase, invitation), /Could not verify/);
  await fails({ ...kit, version: 2 });
  await fails({ ...kit, encryptedKit: { ...kit.encryptedKit, iv: kit.encryptedKit.iv.replace(/^./, c => c === 'A' ? 'B' : 'A') } });
  await fails({ ...kit, proof: { ...kit.proof, publicEncryptionKey: substitutedPublicKey } });
  await fails({ ...kit, proof: { ...kit.proof, manifest: { ...kit.proof.manifest, invitationDigest: id('other invitation') } } });
});

test('rejects a recovery kit under a different beneficiary or vault', async () => {
  const json = JSON.stringify(kit);
  for (const updates of [{ beneficiary: other.address }, { vaultId: id('other vault') }]) {
    await assert.rejects(verifyEnrollmentRecoveryKit(json, phrase, await issue(updates)), /Could not verify/);
  }
});
