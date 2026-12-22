import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Wallet, id, toQuantity } from 'ethers';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createEnrollmentInvitation, currentUnixTime, INVITATION_LIFETIME_SECONDS } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';
import { createBeneficiaryRegistration, readRegistrationFile, requireCurrentRegistration, verifySignedRegistration } from '../src/services/beneficiaryRegistration.ts';
import { deriveOnChainVaultId } from '../src/services/contractService.ts';
import {
  classifyEnrollmentError, EnrollmentVerificationError, readEnrollmentVault, requireUnchangedDesignation,
} from '../src/services/enrollmentWallet.ts';
import {
  cancelRegistrationRenewal, confirmRegistrationRenewal, persistRegistration, readPendingRenewal,
  readRegistrationState, requireRegistrationContext, requireRenewalRegistrationContext,
  startRegistrationRenewal, verifyStoredRegistration,
} from '../src/services/registrationPersistence.ts';
import { Interface } from 'ethers';
import { AEVUM_VAULT_ABI } from '../src/contracts/aevumVault.ts';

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

test('distinguishes checkpoint beyond chain height, hash mismatch, RPC failure, and recovered vault', async () => {
  const vaultAbi = new Interface(AEVUM_VAULT_ABI);
  const behindChain = {
    request: async ({ method, params }) => {
      if (method === 'eth_getBlockByNumber' && params[0] === 'latest') {
        return { number: toQuantity(3), hash: id('new chain block 3') };
      }
      assert.fail(`Should not query missing future block ${params[0]}`);
    },
  };
  await assert.rejects(
    requireUnchangedDesignation(behindChain, invitation),
    (err) => {
      assert.ok(err instanceof EnrollmentVerificationError);
      assert.equal(err.code, 'checkpoint-unavailable');
      assert.match(err.message, /block 17.*block 3/i);
      assert.match(err.message, /not been cleared/i);
      const classified = classifyEnrollmentError(err);
      assert.equal(classified.title, 'Historical enrollment checkpoint unavailable');
      assert.equal(classified.canRenew, true);
      return true;
    }
  );

  const hashMismatch = {
    request: async ({ method, params }) => {
      if (method === 'eth_getBlockByNumber') {
        return params[0] === 'latest'
          ? { number: toQuantity(20), hash: id('latest') }
          : { number: toQuantity(17), hash: id('reorged block 17') };
      }
      return [];
    },
  };
  await assert.rejects(
    requireUnchangedDesignation(hashMismatch, invitation),
    (err) => {
      assert.ok(err instanceof EnrollmentVerificationError);
      assert.equal(err.code, 'checkpoint-hash-mismatch');
      assert.equal(classifyEnrollmentError(err).canRenew, true);
      return true;
    }
  );

  const rpcDown = {
    request: async () => {
      throw new Error('ECONNREFUSED 127.0.0.1:8545');
    },
  };
  await assert.rejects(
    requireUnchangedDesignation(rpcDown, invitation),
    (err) => {
      assert.ok(err instanceof EnrollmentVerificationError);
      assert.equal(err.code, 'rpc-unavailable');
      assert.doesNotMatch(err.message, /hardhat reset/i);
      const classified = classifyEnrollmentError(err);
      assert.equal(classified.title, 'Network or RPC temporarily unavailable');
      assert.equal(classified.canRenew, false);
      return true;
    }
  );

  const prunedBlock = {
    request: async ({ method, params }) => {
      if (method === 'eth_getBlockByNumber') {
        return params[0] === 'latest'
          ? { number: toQuantity(20), hash: id('latest') }
          : null;
      }
      return [];
    },
  };
  await assert.rejects(
    requireUnchangedDesignation(prunedBlock, invitation),
    (err) => err instanceof EnrollmentVerificationError && err.code === 'checkpoint-unavailable'
  );

  const recoveredProvider = {
    request: async ({ method, params }) => {
      if (method === 'eth_chainId') return toQuantity(31337);
      if (method === 'eth_call') {
        const { name } = vaultAbi.parseTransaction({ data: params[0].data });
        const result = {
          getVault: [[owner.address, 1, true, beneficiary.address, 1, 100, 100, 250]],
          getVaultStatus: [3],
          getDeadlines: [101, 201],
        };
        return vaultAbi.encodeFunctionResult(name, result[name]);
      }
      throw new Error(`Unexpected ${method}`);
    },
  };
  await assert.rejects(
    readEnrollmentVault(recoveredProvider, vault),
    (err) => {
      assert.ok(err instanceof EnrollmentVerificationError);
      assert.equal(err.code, 'vault-recovered');
      assert.equal(classifyEnrollmentError(err).canRenew, false);
      return true;
    }
  );

  assert.equal(classifyEnrollmentError(new Error('The beneficiary registration signature is invalid.')).code, 'invalid-registration-proof');
  assert.equal(classifyEnrollmentError(new Error('Connect your verified owner wallet.')).code, 'wallet-mismatch');
});

test('supports two-stage renewal reusing the same recovery kit and blocks replay, wrong wallet, and conflicts', async () => {
  const newGen = crypto.randomUUID();
  const renewalId = crypto.randomUUID();
  const renewalNow = currentUnixTime();
  const freshInvitation = await createEnrollmentInvitation(
    vault,
    sign(owner),
    renewalNow,
    { enrollmentGeneration: newGen, designationBlock: 3, designationBlockHash: id('new chain block 3') }
  );
  // Reuse the EXACT existing verified recovery kit without generating a new keypair.
  const reusedKitVerified = await verifyEnrollmentRecoveryKit(JSON.stringify(kit), passphrase, freshInvitation);
  assert.equal(reusedKitVerified.manifest.publicKeyFingerprint, registration.publicKeyFingerprint);
  const renewedRegistration = await createBeneficiaryRegistration(
    freshInvitation,
    reusedKitVerified,
    sign(beneficiary),
    renewalNow
  );
  assert.equal(renewedRegistration.publicKeyFingerprint, registration.publicKeyFingerprint);
  assert.notEqual(renewedRegistration.invitation.enrollmentGeneration, registration.invitation.enrollmentGeneration);

  let benRow = {
    id: scope.beneficiaryId,
    owner_id: scope.ownerId,
    vault_id: scope.vaultId,
    wallet_address: beneficiary.address.toLowerCase(),
    enrollment_generation: designation.enrollmentGeneration,
    registration_proof: registration,
    public_encryption_key: registration.publicEncryptionKey,
    public_key_fingerprint: registration.publicKeyFingerprint,
    encryption_key_version: 1,
    encryption_key_registered_at: new Date(now * 1000).toISOString(),
  };
  let renewalRow = null;
  let forceConflict = false;
  let failConfirm = false;

  const client = createClient('https://renewal.synthetic.invalid', 'synthetic', {
    accessToken: async () => 'synthetic',
    global: {
      fetch: async (url, options) => {
        const { pathname } = new URL(url);
        const body = options.body ? JSON.parse(options.body) : null;
        if (pathname.endsWith('/beneficiary_registration_renewals')) {
          return Response.json(renewalRow && renewalRow.status === 'pending' ? [renewalRow] : []);
        }
        if (pathname.endsWith('/vault_beneficiaries')) {
          return Response.json([benRow]);
        }
        if (pathname.endsWith('/rpc/start_beneficiary_registration_renewal')) {
          if (renewalRow && renewalRow.status === 'pending') {
            return Response.json({ message: 'A registration renewal is already pending for this beneficiary' }, { status: 400 });
          }
          renewalRow = {
            id: renewalId,
            owner_id: scope.ownerId,
            vault_id: scope.vaultId,
            beneficiary_id: scope.beneficiaryId,
            previous_enrollment_generation: benRow.enrollment_generation,
            pending_enrollment_generation: newGen,
            beneficiary_wallet: beneficiary.address.toLowerCase(),
            status: 'pending',
            created_at: new Date().toISOString(),
            expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
          };
          return Response.json(renewalRow);
        }
        if (pathname.endsWith('/rpc/cancel_beneficiary_registration_renewal')) {
          if (renewalRow && renewalRow.id === body.p_renewal_id && renewalRow.status === 'pending') {
            renewalRow = { ...renewalRow, status: 'cancelled' };
            return Response.json(true);
          }
          return Response.json(false);
        }
        if (pathname.endsWith('/rpc/confirm_beneficiary_registration_renewal')) {
          if (failConfirm) {
            return Response.json({ message: 'Simulated database error' }, { status: 500 });
          }
          if (forceConflict || !renewalRow || renewalRow.status !== 'pending') {
            return Response.json({ message: 'The beneficiary registration changed while renewal was pending.' }, { status: 409 });
          }
          const prevGen = benRow.enrollment_generation;
          benRow = {
            ...benRow,
            enrollment_generation: renewalRow.pending_enrollment_generation,
            registration_proof: body.p_registration_proof,
            public_encryption_key: body.p_public_encryption_key,
            public_key_fingerprint: body.p_public_key_fingerprint,
            encryption_key_registered_at: new Date().toISOString(),
          };
          renewalRow = { ...renewalRow, status: 'confirmed' };
          return Response.json({
            renewal_id: renewalRow.id,
            previous_enrollment_generation: prevGen,
            ...benRow,
          });
        }
        return Response.json([]);
      },
    },
  });

  // Start renewal -> existing registration remains intact
  const started = await startRegistrationRenewal(client, scope, new AbortController().signal);
  assert.equal(started.pending_enrollment_generation, newGen);
  assert.equal(benRow.enrollment_generation, designation.enrollmentGeneration);

  // Concurrent start is rejected
  await assert.rejects(startRegistrationRenewal(client, scope, new AbortController().signal), /already pending/);

  // Replaying the old registration against the pending renewal is rejected
  assert.throws(
    () => requireRenewalRegistrationContext(registration, vault, started),
    /previous enrollment generation/i
  );

  // Wrong owner or beneficiary wallet is rejected
  assert.throws(
    () => requireRenewalRegistrationContext(renewedRegistration, { ...vault, owner: stranger.address }, started),
    /different vault or wallet/i
  );
  assert.throws(
    () => requireRenewalRegistrationContext(renewedRegistration, { ...vault, beneficiary: stranger.address }, started),
    /different vault or wallet/i
  );

  // Cancelled renewal leaves existing registration untouched
  assert.equal(await cancelRegistrationRenewal(client, started.id, new AbortController().signal), true);
  assert.equal(benRow.enrollment_generation, designation.enrollmentGeneration);
  assert.equal(benRow.registration_proof, registration);
  assert.equal((await readPendingRenewal(client, scope, new AbortController().signal)).renewal, null);

  // Restart renewal; failed confirm preserves existing registration
  const restarted = await startRegistrationRenewal(client, scope, new AbortController().signal);
  failConfirm = true;
  await assert.rejects(
    confirmRegistrationRenewal(client, scope, vault, restarted, renewedRegistration, new AbortController().signal),
    /Simulated database error/
  );
  assert.equal(benRow.enrollment_generation, designation.enrollmentGeneration);
  failConfirm = false;

  // Conflicting renewal is rejected
  forceConflict = true;
  await assert.rejects(
    confirmRegistrationRenewal(client, scope, vault, restarted, renewedRegistration, new AbortController().signal),
    /changed while renewal was pending/
  );
  forceConflict = false;

  // Valid confirmation atomically rotates generation and retains public key fingerprint
  const confirmed = await confirmRegistrationRenewal(
    client, scope, vault, restarted, renewedRegistration, new AbortController().signal
  );
  assert.equal(confirmed.previousEnrollmentGeneration, designation.enrollmentGeneration);
  assert.equal(confirmed.newEnrollmentGeneration, newGen);
  assert.equal(confirmed.registration.publicKeyFingerprint, registration.publicKeyFingerprint);
  assert.equal(benRow.enrollment_generation, newGen);
  assert.equal((await readPendingRenewal(client, scope, new AbortController().signal)).renewal, null);
});
