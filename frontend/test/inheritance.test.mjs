import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { Wallet, id } from 'ethers';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createBeneficiaryRegistration } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';
import {
  createBeneficiaryAccountLinkProof,
  fetchMyInheritance,
  linkBeneficiaryAccount,
  verifyBeneficiaryAccountLinkProof,
} from '../src/services/inheritanceService.ts';

const ownerWallet = Wallet.createRandom();
const beneficiaryWallet = Wallet.createRandom();
const attackerWallet = Wallet.createRandom();

const ownerId = crypto.randomUUID();
const beneficiaryUserId = crypto.randomUUID();
const otherUserId = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const beneficiaryId = crypto.randomUUID();
const enrollmentGeneration = crypto.randomUUID();

const signWith = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
  wallet.signTypedData(domain, types, message);

let registration;
let validLinkProof;

before(async () => {
  const now = currentUnixTime();
  const invitation = await createEnrollmentInvitation(
    {
      chainId: 31337,
      contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
      vaultId: id(vaultId),
      owner: ownerWallet.address,
      beneficiary: beneficiaryWallet.address,
    },
    signWith(ownerWallet),
    now,
    { enrollmentGeneration, designationBlock: 5, designationBlockHash: id('block 5') }
  );
  const kit = await createEnrollmentRecoveryKit(invitation, 'synthetic inheritance kit phrase', signWith(beneficiaryWallet));
  const verifiedKit = await verifyEnrollmentRecoveryKit(JSON.stringify(kit), 'synthetic inheritance kit phrase', invitation);
  registration = await createBeneficiaryRegistration(invitation, verifiedKit, signWith(beneficiaryWallet), now);
  validLinkProof = await createBeneficiaryAccountLinkProof({
    userId: beneficiaryUserId,
    beneficiaryWallet: beneficiaryWallet.address,
    chainId: 31337,
    signTypedData: signWith(beneficiaryWallet),
    now,
  });
});

test('createBeneficiaryAccountLinkProof and verifyBeneficiaryAccountLinkProof enforce account, wallet, expiry, and signature', async () => {
  await verifyBeneficiaryAccountLinkProof(validLinkProof, {
    userId: beneficiaryUserId,
    beneficiary: beneficiaryWallet.address,
  });

  await assert.rejects(
    verifyBeneficiaryAccountLinkProof(validLinkProof, {
      userId: otherUserId,
      beneficiary: beneficiaryWallet.address,
    }),
    /different Aevum account/
  );

  await assert.rejects(
    verifyBeneficiaryAccountLinkProof(validLinkProof, {
      userId: beneficiaryUserId,
      beneficiary: attackerWallet.address,
    }),
    /does not match/
  );

  const forgedProof = {
    ...validLinkProof,
    signature: await signWith(attackerWallet)({
      domain: { name: 'Aevum', version: '1', chainId: 31337 },
      types: {
        BeneficiaryAccountLink: [
          { name: 'version', type: 'uint8' },
          { name: 'purpose', type: 'string' },
          { name: 'userId', type: 'string' },
          { name: 'beneficiary', type: 'address' },
          { name: 'nonce', type: 'bytes32' },
          { name: 'issuedAt', type: 'uint64' },
          { name: 'expiresAt', type: 'uint64' },
        ],
      },
      message: {
        version: validLinkProof.version,
        purpose: validLinkProof.purpose,
        userId: validLinkProof.userId,
        beneficiary: validLinkProof.beneficiary,
        nonce: validLinkProof.nonce,
        issuedAt: validLinkProof.issuedAt,
        expiresAt: validLinkProof.expiresAt,
      },
    }),
  };
  await assert.rejects(
    verifyBeneficiaryAccountLinkProof(forgedProof, {
      userId: beneficiaryUserId,
      beneficiary: beneficiaryWallet.address,
    }),
    /signature is invalid/
  );

  await assert.rejects(
    verifyBeneficiaryAccountLinkProof(
      validLinkProof,
      { userId: beneficiaryUserId, beneficiary: beneficiaryWallet.address },
      { checkExpiry: true, now: validLinkProof.expiresAt + 1 }
    ),
    /expired/
  );
});

test('linkBeneficiaryAccount requests a server challenge, signs it, invokes verify on the Edge Function, and fails closed', async () => {
  let rpcCalls = 0;
  let edgeCalls = 0;
  let issuedNonces = [];
  let verifiedPayloads = [];
  let mode = 'missing';
  const client = createClient('https://synthetic.invalid', 'test-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async (url, init) => {
        const pathname = new URL(url).pathname;
        if (pathname.includes('/rpc/link_beneficiary_account')) {
          rpcCalls++;
          return Response.json(1);
        }
        if (pathname.endsWith('/functions/v1/beneficiary-account-link')) {
          edgeCalls++;
          const reqBody = init?.body ? JSON.parse(init.body) : {};
          if (mode === 'missing') {
            return Response.json({ error: { code: 'not_found' } }, { status: 404 });
          }
          if (mode === 'network-error') {
            throw new Error('network down');
          }
          if (reqBody.action === 'challenge') {
            if (mode === 'wallet-unverified') {
              return Response.json({ error: { code: 'wallet_not_verified' } }, { status: 403 });
            }
            const issuedAt = currentUnixTime();
            const nonce = '0x' + (issuedNonces.length + 1).toString(16).padStart(64, '0');
            issuedNonces.push(nonce);
            return Response.json({
              version: 1,
              purpose: 'beneficiary-account-link',
              chainId: reqBody.chainId,
              userId: beneficiaryUserId,
              beneficiary: reqBody.beneficiaryWallet.toLowerCase(),
              nonce,
              issuedAt,
              expiresAt: issuedAt + 300,
            });
          }
          verifiedPayloads.push(reqBody);
          if (mode === 'rejected') {
            return Response.json({ error: { code: 'wallet_proof_verification_failed' } }, { status: 403 });
          }
          if (mode === 'challenge-invalid') {
            return Response.json({ error: { code: 'challenge_invalid_or_expired' } }, { status: 403 });
          }
          if (mode === 'nonce-reused') {
            return Response.json({ error: { code: 'nonce_reused' } }, { status: 409 });
          }
          return Response.json({
            linkedCount: 1,
            verifiedAt: new Date().toISOString(),
            beneficiary: beneficiaryWallet.address.toLowerCase(),
          });
        }
        return Response.json([]);
      },
    },
  });

  // Fail closed when Edge Function is not deployed (404)
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /verification service is unavailable/
  );
  assert.equal(edgeCalls, 1);
  assert.equal(rpcCalls, 0);

  // Fail closed when profile wallet is not verified
  mode = 'wallet-unverified';
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /Verify and save your beneficiary wallet/
  );
  assert.equal(edgeCalls, 2);
  assert.equal(rpcCalls, 0);

  // Fail closed when Edge Function rejects forged/mismatched signature (403)
  mode = 'rejected';
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /rejected the beneficiary wallet ownership signature/
  );
  assert.equal(edgeCalls, 4);
  assert.equal(rpcCalls, 0);

  // Fail closed when challenge is invalid/expired
  mode = 'challenge-invalid';
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /challenge is invalid or expired/
  );
  assert.equal(edgeCalls, 6);
  assert.equal(rpcCalls, 0);

  // Fail closed when challenge nonce is replayed
  mode = 'nonce-reused';
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /was already used/
  );
  assert.equal(edgeCalls, 8);
  assert.equal(rpcCalls, 0);

  // Fail closed on transport failure
  mode = 'network-error';
  await assert.rejects(
    linkBeneficiaryAccount({
      client,
      userId: beneficiaryUserId,
      beneficiaryWallet: beneficiaryWallet.address,
      chainId: 31337,
      signTypedData: signWith(beneficiaryWallet),
      signal: AbortSignal.timeout(5000),
    }),
    /verification service is unavailable/
  );
  assert.equal(edgeCalls, 9);
  assert.equal(rpcCalls, 0);

  // Succeeds when Edge Function issues challenge, verifies signed challenge, and returns linkedCount
  mode = 'ok';
  const ok = await linkBeneficiaryAccount({
    client,
    userId: beneficiaryUserId,
    beneficiaryWallet: beneficiaryWallet.address,
    chainId: 31337,
    signTypedData: signWith(beneficiaryWallet),
    signal: AbortSignal.timeout(5000),
  });
  assert.equal(ok.linkedCount, 1);
  assert.equal(edgeCalls, 11);
  assert.equal(rpcCalls, 0);
  const lastVerified = verifiedPayloads.at(-1);
  assert.equal(lastVerified.action, 'verify');
  assert.equal(lastVerified.walletProof.nonce, issuedNonces.at(-1));
});

test('fetchMyInheritance verifies registration and wallet signatures and rejects tampered or self-owned groups', async () => {
  const validGroup = {
    linkId: crypto.randomUUID(),
    linkedAt: new Date().toISOString(),
    ownerId,
    ownerDisplayName: 'Owner One',
    ownerWallet: ownerWallet.address,
    vaultId,
    onChainVaultId: id(vaultId),
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    beneficiaryId,
    beneficiaryWallet: beneficiaryWallet.address,
    enrollmentGeneration,
    publicKeyFingerprint: registration.publicKeyFingerprint,
    registrationProof: registration,
    walletProof: validLinkProof,
    assets: [
      {
        assetId: crypto.randomUUID(),
        displayLabel: 'Approved Letter',
        category: 'Private Files & Instructions',
        storageStatus: 'encrypted_ipfs',
        encryptionVersion: 1,
        releaseSynced: true,
        updatedAt: new Date().toISOString(),
      },
    ],
  };

  let rpcPayload = [
    validGroup,
    { ...validGroup, linkId: crypto.randomUUID(), ownerId: beneficiaryUserId }, // self-owned rejected
    { ...validGroup, linkId: crypto.randomUUID(), registrationProof: { ...registration, signature: '0x' + '11'.repeat(65) } }, // tampered registration
    { ...validGroup, linkId: crypto.randomUUID(), walletProof: { ...validLinkProof, userId: otherUserId } }, // wrong user link proof
  ];

  const client = createClient('https://synthetic.invalid', 'test-only', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      fetch: async () => Response.json(rpcPayload),
    },
  });

  const groups = await fetchMyInheritance({
    client,
    userId: beneficiaryUserId,
    signal: AbortSignal.timeout(5000),
  });

  assert.equal(groups.length, 1);
  assert.equal(groups[0].ownerDisplayName, 'Owner One');
  assert.equal(groups[0].assets.length, 1);
  assert.equal(groups[0].assets[0].displayLabel, 'Approved Letter');
});
