import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Wallet, id, toQuantity } from 'ethers';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createEnrollmentInvitation, currentUnixTime, INVITATION_LIFETIME_SECONDS } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';
import { createBeneficiaryRegistration, readRegistrationFile, requireCurrentRegistration, verifySignedRegistration } from '../src/services/beneficiaryRegistration.ts';
import { deriveOnChainVaultId } from '../src/services/contractService.ts';
import { requireUnchangedDesignation } from '../src/services/enrollmentWallet.ts';
import { persistRegistration, readRegistrationState, requireRegistrationContext, verifyStoredRegistration } from '../src/services/registrationPersistence.ts';

const owner = Wallet.createRandom();
const beneficiary = Wallet.createRandom();
const stranger = Wallet.createRandom();
const scope = {
  ownerId: crypto.randomUUID(), vaultId: crypto.randomUUID(), beneficiaryId: crypto.randomUUID(),
  beneficiaryWallet: beneficiary.address,
};
const vault = {
  chainId: 31337, contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS, vaultId: deriveOnChainVaultId(scope.vaultId),
  owner: owner.address, beneficiary: beneficiary.address,
};
const designation = {
  enrollmentGeneration: crypto.randomUUID(), designationBlock: 17, designationBlockHash: id('synthetic block 17'),
};
const sign = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) => wallet.signTypedData(domain, types, message);
const passphrase = 'synthetic registration passphrase';
const now = currentUnixTime();
let invitation;
let registration;
let conflict;
let verified;
let kit;

before(async () => {
  invitation = await createEnrollmentInvitation(vault, sign(owner), now, designation);
  kit = await createEnrollmentRecoveryKit(invitation, passphrase, sign(beneficiary));
  verified = await verifyEnrollmentRecoveryKit(JSON.stringify(kit), passphrase, invitation);
  registration = await createBeneficiaryRegistration(invitation, verified, sign(beneficiary), now);
  const different = await createEnrollmentRecoveryKit(invitation, passphrase, sign(beneficiary));
  conflict = await createBeneficiaryRegistration(invitation, different.proof, sign(beneficiary), now);
});

test('exports shareable signed JSON after re-importing a verified kit', async () => {
  const text = JSON.stringify(registration);
  assert.deepEqual(await readRegistrationFile(new File([text], 'registration.json')), registration);
  assert.ok(!text.includes(passphrase));
  assert.ok(!text.includes(kit.encryptedKit.encryptedPrivateKey));
  assert.ok(!text.includes(kit.proof.manifest.encryptedKitHash));
  assert.deepEqual(Object.keys(registration).sort(), ['version', 'purpose', 'invitation', 'invitationDigest',
    'publicEncryptionKey', 'publicKeyFingerprint', 'issuedAt', 'expiresAt', 'signature'].sort());
  assert.equal(registration.expiresAt, invitation.expiresAt);
  await assert.rejects(readRegistrationFile(new File([' '.repeat(8193)], 'oversize.json')), /8 KiB/);
});

test('rejects either wrong signature and changes to the invitation binding', async () => {
  await assert.rejects(createBeneficiaryRegistration(invitation, verified, sign(stranger), now), /beneficiary registration signature/);
  const wrongOwner = await createEnrollmentInvitation({ ...vault, owner: stranger.address }, sign(stranger), now, designation);
  await assert.rejects(verifySignedRegistration({ ...registration, invitation: { ...invitation, signature: wrongOwner.signature } }), /owner.*signature/);
  await assert.rejects(verifySignedRegistration({ ...registration, invitationDigest: id('other invitation') }), /binding/);
});

test('rejects public key substitutions and invalid RSA parameters before signing', async () => {
  await assert.rejects(verifySignedRegistration({ ...registration, publicEncryptionKey: conflict.publicEncryptionKey }), /fingerprint/);
  await assert.rejects(verifySignedRegistration({ ...registration, publicEncryptionKey: conflict.publicEncryptionKey,
    publicKeyFingerprint: conflict.publicKeyFingerprint }), /beneficiary registration signature/);
  const rsa = await crypto.subtle.generateKey({ name: 'RSA-OAEP', modulusLength: 2048,
    publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['wrapKey', 'unwrapKey']);
  const spki = Buffer.from(await crypto.subtle.exportKey('spki', rsa.publicKey)).toString('base64');
  await assert.rejects(verifySignedRegistration({ ...registration, publicEncryptionKey: spki }), /Invalid RSA/);
  await assert.rejects(createBeneficiaryRegistration(invitation, {
    ...verified, manifest: { ...verified.manifest, publicKeyFingerprint: conflict.publicKeyFingerprint },
  }, () => assert.fail('Unvalidated fingerprint reached signing'), now), /fingerprint/);
});

test('rejects expired registrations and invitations while allowing historical authentication', async () => {
  const old = now - INVITATION_LIFETIME_SECONDS;
  const expired = await createEnrollmentInvitation(vault, sign(owner), old, designation);
  const historical = await createBeneficiaryRegistration(expired, verified, sign(beneficiary), old);
  assert.deepEqual((await verifySignedRegistration(historical)).registration, historical);
  assert.throws(() => requireCurrentRegistration(historical, now), /invitation has expired/);
  await assert.rejects(createBeneficiaryRegistration(expired, verified, sign(beneficiary), now), /invitation has expired/);
  let shortenedSignature;
  await assert.rejects(createBeneficiaryRegistration(invitation, verified, async payload => {
    payload.message.expiresAt = String(now + 5);
    shortenedSignature = await sign(beneficiary)(payload);
    return shortenedSignature;
  }, now), /beneficiary registration signature/);
  const earlyExpiry = (await verifySignedRegistration({ ...registration, expiresAt: now + 5, signature: shortenedSignature })).registration;
  assert.throws(() => requireCurrentRegistration(earlyExpiry, now + 5), /registration is expired/);
  await assert.rejects(verifySignedRegistration({ ...registration, expiresAt: invitation.expiresAt + 1 }), /validity period/);
});

test('requires the current approved vault and generation, rejecting legacy and replayed files', async () => {
  const legacy = await createEnrollmentInvitation(vault, sign(owner), now);
  await assert.rejects(createBeneficiaryRegistration(legacy, verified, sign(beneficiary), now), /supports public key registration/);
  assert.throws(() => requireRegistrationContext(registration, { ...vault, vaultId: id('other vault') }, designation.enrollmentGeneration), /different vault/);
  assert.throws(() => requireRegistrationContext(registration, { ...vault, owner: stranger.address }, designation.enrollmentGeneration), /different vault/);
  assert.throws(() => requireRegistrationContext(registration, vault, crypto.randomUUID()), /superseded/);
  for (const change of [{ chainId: 1 }, { contractAddress: stranger.address }]) {
    await assert.rejects(verifySignedRegistration({ ...registration, invitation: { ...invitation, ...change } }), /unsupported/);
  }
});

test('rejects a designation changed away and back, missing history, or chain reset', async () => {
  const calls = [];
  function provider(logs, hash = designation.designationBlockHash) {
    return { request: async ({ method, params }) => {
      if (method === 'eth_getBlockByNumber') return params[0] === 'latest'
        ? { number: toQuantity(20), hash: id('latest synthetic block') }
        : { number: toQuantity(17), hash };
      assert.equal(method, 'eth_getLogs');
      calls.push(params[0]);
      return logs;
    } };
  }
  await requireUnchangedDesignation(provider([]), invitation);
  assert.equal(calls[0].topics[1], vault.vaultId);
  assert.equal(calls[0].fromBlock, toQuantity(18));
  await assert.rejects(requireUnchangedDesignation(provider([{}, {}]), invitation), /designation changed/);
  await assert.rejects(requireUnchangedDesignation(provider(null), invitation), /history/);
  await assert.rejects(requireUnchangedDesignation(provider([], id('different chain')), invitation), /checkpoint changed/);
});

function database({ actor = scope.ownerId } = {}) {
  let row = {
    id: scope.beneficiaryId, owner_id: scope.ownerId, vault_id: scope.vaultId,
    wallet_address: beneficiary.address.toLowerCase(), enrollment_generation: designation.enrollmentGeneration,
    registration_proof: null, public_encryption_key: null, public_key_fingerprint: null,
    encryption_key_version: null, encryption_key_registered_at: null,
  };
  const patches = [];
  const client = createClient('https://registration.synthetic.invalid', 'synthetic', {
    accessToken: async () => 'synthetic',
    global: { fetch: async (url, options) => {
      const filters = new URL(url).searchParams;
      assert.equal(filters.get('owner_id'), `eq.${scope.ownerId}`);
      assert.equal(filters.get('vault_id'), `eq.${scope.vaultId}`);
      assert.equal(filters.get('id'), `eq.${scope.beneficiaryId}`);
      assert.equal(filters.get('wallet_address'), `ilike.${beneficiary.address}`);
      if (actor !== scope.ownerId) return Response.json([]);
      if (options.method === 'PATCH') {
        assert.equal(filters.get('enrollment_generation'), `eq.${designation.enrollmentGeneration}`);
        for (const field of ['public_encryption_key', 'public_key_fingerprint', 'encryption_key_version',
          'encryption_key_registered_at', 'registration_proof']) assert.equal(filters.get(field), 'is.null');
        patches.push(JSON.parse(options.body));
        if (row.registration_proof !== null || row.enrollment_generation !== designation.enrollmentGeneration) return Response.json([]);
        row = { ...row, ...patches.at(-1) };
      }
      return Response.json([row]);
    } },
  });
  return { client, patches, mutate: (update) => Object.assign(row, update) };
}

const persist = (db, value = registration, signal = new AbortController().signal) => persistRegistration(db.client, scope, vault, value, signal);

test('persists the receipt, verifies it after reload, and treats an identical import as idempotent', async () => {
  const db = database();
  assert.equal((await persist(db)).created, true);
  assert.equal((await persist(db)).created, false);
  assert.equal(db.patches.length, 1);
  const fresh = await readRegistrationState(db.client, scope, new AbortController().signal);
  assert.deepEqual((await verifyStoredRegistration(fresh, vault)).registration, registration);
  await assert.rejects(persist(db, conflict), /different public key registration/);
  db.mutate({ public_encryption_key: conflict.publicEncryptionKey, public_key_fingerprint: conflict.publicKeyFingerprint });
  const substituted = await readRegistrationState(db.client, scope, new AbortController().signal);
  await assert.rejects(verifyStoredRegistration(substituted, vault), /does not match/);
});

test('permits one winner for concurrent conflicting attempts and accepts concurrent identical imports', async () => {
  const different = database();
  const results = await Promise.allSettled([persist(different), persist(different, conflict)]);
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1);
  assert.match(results.find(result => result.status === 'rejected').reason.message, /different public key registration/);
  const same = database();
  const identical = await Promise.all([persist(same), persist(same)]);
  assert.equal(identical.filter(result => result.created).length, 1);
});

test('denies unauthorized, cancelled and superseded writes before modifying anything', async () => {
  const unauthorized = database({ actor: crypto.randomUUID() });
  await assert.rejects(persist(unauthorized), /saved beneficiary wallet/);
  assert.equal(unauthorized.patches.length, 0);
  const db = database();
  await assert.rejects(persist(db, registration, AbortSignal.abort()), { name: 'AbortError' });
  db.mutate({ enrollment_generation: crypto.randomUUID() });
  await assert.rejects(persist(db), /superseded/);
  assert.equal(db.patches.length, 0);
});
