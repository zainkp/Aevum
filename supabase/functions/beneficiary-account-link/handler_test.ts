import assert from 'node:assert/strict';
import { getAddress, type HDNodeWallet, hexlify, randomBytes, TypedDataEncoder, Wallet } from 'ethers';
import { createHandler } from './handler.ts';

const functionUrl = 'https://synthetic.invalid/functions/v1/beneficiary-account-link';
const origin = 'https://app.example.test';
const nowMs = 1_800_000_000_000;
const nowSec = Math.floor(nowMs / 1000);
const chainId = 31337;
const contractAddress = '0x5FbDB2315678afecb367f032d93F642f64180aa3';
const onChainVaultId = '0x' + 'aa'.repeat(32);

const ownerWallet = Wallet.createRandom();
const beneficiaryWallet = Wallet.createRandom();
const attackerWallet = Wallet.createRandom();

const ownerUserId = crypto.randomUUID();
const beneficiaryUserId = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const vaultBeneficiaryId = crypto.randomUUID();
const enrollmentGeneration = crypto.randomUUID();

const settings = {
  supabaseUrl: 'https://synthetic.invalid',
  anonKey: 'synthetic-anon-key',
  serviceRoleKey: 'synthetic-service-role-key',
  allowedOrigins: 'http://localhost:5173, ' + origin,
};

const REGISTRATION_INVITATION_TYPES = {
  EnrollmentInvitation: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
    { name: 'enrollmentGeneration', type: 'string' },
    { name: 'designationBlock', type: 'uint64' },
    { name: 'designationBlockHash', type: 'bytes32' },
  ],
};

const BENEFICIARY_REGISTRATION_TYPES = {
  BeneficiaryRegistration: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'vaultId', type: 'bytes32' },
    { name: 'owner', type: 'address' },
    { name: 'beneficiary', type: 'address' },
    { name: 'invitationNonce', type: 'bytes32' },
    { name: 'invitationExpiresAt', type: 'uint64' },
    { name: 'invitationDigest', type: 'bytes32' },
    { name: 'publicKeyFingerprint', type: 'string' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

const ACCOUNT_LINK_TYPES = {
  BeneficiaryAccountLink: [
    { name: 'version', type: 'uint8' },
    { name: 'purpose', type: 'string' },
    { name: 'userId', type: 'string' },
    { name: 'beneficiary', type: 'address' },
    { name: 'nonce', type: 'bytes32' },
    { name: 'issuedAt', type: 'uint64' },
    { name: 'expiresAt', type: 'uint64' },
  ],
};

async function createSyntheticRegistrationProof() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSA-OAEP',
      modulusLength: 3072,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['encrypt', 'decrypt'],
  );
  const spki = new Uint8Array(await crypto.subtle.exportKey('spki', pair.publicKey));
  let spkiBin = '';
  for (const byte of spki) spkiBin += String.fromCharCode(byte);
  const publicEncryptionKey = btoa(spkiBin);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', spki));
  let fpBin = '';
  for (const byte of digest) fpBin += String.fromCharCode(byte);
  const publicKeyFingerprint = btoa(fpBin);

  const domain = {
    name: 'Aevum',
    version: '1',
    chainId,
    verifyingContract: contractAddress,
  };
  const invIssuedAt = nowSec - 120;
  const invExpiresAt = invIssuedAt + 7 * 24 * 60 * 60;
  const invitationUnsigned = {
    version: 2 as const,
    purpose: 'beneficiary-enrollment',
    chainId,
    contractAddress,
    vaultId: onChainVaultId,
    owner: getAddress(ownerWallet.address),
    beneficiary: getAddress(beneficiaryWallet.address),
    nonce: hexlify(randomBytes(32)).toLowerCase(),
    issuedAt: invIssuedAt,
    expiresAt: invExpiresAt,
    enrollmentGeneration,
    designationBlock: 12,
    designationBlockHash: '0x' + 'bb'.repeat(32),
  };
  const invSig = await ownerWallet.signTypedData(
    domain,
    REGISTRATION_INVITATION_TYPES,
    invitationUnsigned,
  );
  const invitation = { ...invitationUnsigned, signature: invSig };
  const invitationDigest = TypedDataEncoder.hash(
    domain,
    REGISTRATION_INVITATION_TYPES,
    invitationUnsigned,
  );

  const regIssuedAt = invIssuedAt + 5;
  const regMessage = {
    version: 1,
    purpose: 'beneficiary-public-key-registration',
    vaultId: onChainVaultId,
    owner: invitation.owner,
    beneficiary: invitation.beneficiary,
    invitationNonce: invitation.nonce,
    invitationExpiresAt: invitation.expiresAt,
    invitationDigest,
    publicKeyFingerprint,
    issuedAt: regIssuedAt,
    expiresAt: invExpiresAt,
  };
  const regSig = await beneficiaryWallet.signTypedData(
    domain,
    BENEFICIARY_REGISTRATION_TYPES,
    regMessage,
  );

  return {
    version: 1,
    purpose: 'beneficiary-public-key-registration',
    invitation,
    invitationDigest,
    publicEncryptionKey,
    publicKeyFingerprint,
    issuedAt: regIssuedAt,
    expiresAt: invExpiresAt,
    signature: regSig,
  };
}

async function createAccountLinkProof(
  signer: HDNodeWallet,
  overrides: Partial<{
    userId: string;
    beneficiary: string;
    issuedAt: number;
    expiresAt: number;
    nonce: string;
  }> = {},
) {
  const issuedAt = overrides.issuedAt ?? nowSec - 10;
  const expiresAt = overrides.expiresAt ?? issuedAt + 900;
  const userId = overrides.userId ?? beneficiaryUserId;
  const beneficiary = getAddress(overrides.beneficiary ?? signer.address);
  const nonce = overrides.nonce ?? hexlify(randomBytes(32)).toLowerCase();
  const message = {
    version: 1,
    purpose: 'beneficiary-account-link',
    userId,
    beneficiary,
    nonce,
    issuedAt,
    expiresAt,
  };
  const signature = await signer.signTypedData(
    { name: 'Aevum', version: '1', chainId },
    ACCOUNT_LINK_TYPES,
    message,
  );
  return {
    version: 1,
    purpose: 'beneficiary-account-link',
    chainId,
    userId,
    beneficiary,
    nonce,
    issuedAt,
    expiresAt,
    signature,
  };
}

function setup(
  registrationProof: unknown,
  options: {
    authResponse?: () => Response;
    profileResponse?: () => Response;
    challengeResponse?: (body: unknown) => Response;
    beneficiaryResponse?: () => Response;
    vaultResponse?: () => Response;
    rpcResponse?: (body: unknown) => Response;
    allowedOrigins?: string;
  } = {},
) {
  const calls: Array<{ url: string; method: string; auth: string | null; body: unknown }> = [];
  const transport: typeof fetch = async (input, init) => {
    const request = new Request(input, init);
    const target = new URL(request.url);
    const rawBody = request.method === 'POST' ? await request.clone().text() : '';
    let parsedBody: unknown = null;
    if (rawBody) {
      try {
        parsedBody = JSON.parse(rawBody);
      } catch {
        parsedBody = rawBody;
      }
    }
    calls.push({
      url: target.pathname,
      method: request.method,
      auth: request.headers.get('authorization'),
      body: parsedBody,
    });

    if (target.pathname === '/auth/v1/user') {
      return options.authResponse?.() ??
        Response.json({ id: beneficiaryUserId, role: 'authenticated', is_anonymous: false });
    }
    if (target.pathname === '/rest/v1/profiles') {
      return options.profileResponse?.() ??
        Response.json({ primary_wallet_address: beneficiaryWallet.address.toLowerCase() });
    }
    if (target.pathname === '/rest/v1/rpc/issue_beneficiary_link_challenge') {
      const req = (parsedBody ?? {}) as Record<string, unknown>;
      return options.challengeResponse?.(parsedBody) ?? Response.json({
        version: 1,
        purpose: 'beneficiary-account-link',
        chainId: req.p_chain_id,
        userId: req.p_beneficiary_user_id,
        beneficiary: req.p_beneficiary_wallet,
        nonce: req.p_nonce,
        issuedAt: nowSec,
        expiresAt: nowSec + Number(req.p_ttl_seconds ?? 300),
      });
    }
    if (target.pathname === '/rest/v1/vault_beneficiaries') {
      return options.beneficiaryResponse?.() ?? Response.json([{
        id: vaultBeneficiaryId,
        vault_id: vaultId,
        owner_id: ownerUserId,
        wallet_address: beneficiaryWallet.address.toLowerCase(),
        enrollment_generation: enrollmentGeneration,
        encryption_key_version: 1,
        encryption_key_registered_at: new Date(nowMs - 30_000).toISOString(),
        public_encryption_key:
          (registrationProof as { publicEncryptionKey?: string } | null)?.publicEncryptionKey ??
            null,
        public_key_fingerprint:
          (registrationProof as { publicKeyFingerprint?: string } | null)?.publicKeyFingerprint ??
            null,
        registration_proof: registrationProof,
      }]);
    }
    if (target.pathname === '/rest/v1/vaults') {
      return options.vaultResponse?.() ?? Response.json([{
        id: vaultId,
        owner_id: ownerUserId,
        owner_wallet_address: ownerWallet.address.toLowerCase(),
        chain_id: chainId,
        contract_address: contractAddress.toLowerCase(),
        on_chain_vault_id: onChainVaultId,
      }]);
    }
    if (target.pathname === '/rest/v1/rpc/link_beneficiary_account_verified') {
      return options.rpcResponse?.(parsedBody) ?? Response.json(1);
    }
    throw new Error(`Unexpected request to ${request.url}`);
  };

  const handlerSettings = options.allowedOrigins === undefined
    ? settings
    : { ...settings, allowedOrigins: options.allowedOrigins };

  return {
    calls,
    handle: createHandler(handlerSettings, transport, () => nowMs),
  };
}

function post(body: unknown, extraHeaders: HeadersInit = {}) {
  const requestHeaders = new Headers({
    origin,
    authorization: 'Bearer synthetic-user-jwt',
    'content-type': 'application/json',
  });
  new Headers(extraHeaders).forEach((v, k) => requestHeaders.set(k, v));
  return new Request(functionUrl, {
    method: 'POST',
    headers: requestHeaders,
    body: JSON.stringify(body),
  });
}

Deno.test('verifies JWT, secp256k1 wallet proof, and registration_proof before persisting via service_role', async () => {
  const regProof = await createSyntheticRegistrationProof();
  const walletProof = await createAccountLinkProof(beneficiaryWallet);
  const { handle, calls } = setup(regProof);

  const response = await handle(post({
    walletProof,
    invitationDigest: regProof.invitationDigest,
  }));
  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.linkedCount, 1);
  assert.equal(payload.beneficiary, beneficiaryWallet.address.toLowerCase());

  const rpcCall = calls.find((call) => call.url === '/rest/v1/rpc/link_beneficiary_account_verified');
  assert.ok(rpcCall, 'Expected service_role RPC invocation');
  assert.equal(rpcCall.auth, `Bearer ${settings.serviceRoleKey}`);
  assert.deepEqual(rpcCall.body, {
    p_beneficiary_user_id: beneficiaryUserId,
    p_wallet_proof: walletProof,
    p_verified_registration_ids: [vaultBeneficiaryId],
    p_invitation_digest: regProof.invitationDigest.toLowerCase(),
  });
});

Deno.test('rejects unauthenticated, anonymous, and disallowed-origin requests fail-closed', async () => {
  const regProof = await createSyntheticRegistrationProof();
  const walletProof = await createAccountLinkProof(beneficiaryWallet);

  {
    const { handle, calls } = setup(regProof);
    const missingAuth = post({ walletProof });
    missingAuth.headers.delete('authorization');
    const res = await handle(missingAuth);
    assert.equal(res.status, 401);
    assert.equal(calls.length, 0);
  }

  {
    const { handle, calls } = setup(regProof, {
      authResponse: () => Response.json({ id: beneficiaryUserId, is_anonymous: true }),
    });
    const res = await handle(post({ walletProof }));
    assert.equal(res.status, 401);
    assert.equal(calls.length, 1);
  }

  {
    const { handle, calls } = setup(regProof);
    const badOrigin = post({ walletProof }, { origin: 'https://evil.invalid' });
    const res = await handle(badOrigin);
    assert.equal(res.status, 403);
    assert.equal(calls.length, 0);
  }
});

Deno.test('rejects forged or mismatched EIP-712 wallet-link proofs before touching database', async () => {
  const regProof = await createSyntheticRegistrationProof();

  // Signed by attacker claiming to be beneficiaryWallet
  const forged = await createAccountLinkProof(attackerWallet, {
    beneficiary: beneficiaryWallet.address,
  });
  {
    const { handle, calls } = setup(regProof);
    const res = await handle(post({ walletProof: forged }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'wallet_proof_verification_failed' } });
    assert.equal(calls.length, 1, 'Only auth/v1/user should be called');
  }

  // Signed for another Supabase user UUID
  const wrongUser = await createAccountLinkProof(beneficiaryWallet, {
    userId: attackerWallet.address && crypto.randomUUID(),
  });
  {
    const { handle, calls } = setup(regProof);
    const res = await handle(post({ walletProof: wrongUser }));
    assert.equal(res.status, 403);
    assert.equal(calls.length, 1);
  }

  // Expired window
  const expired = await createAccountLinkProof(beneficiaryWallet, {
    issuedAt: nowSec - 1000,
    expiresAt: nowSec - 100,
  });
  {
    const { handle, calls } = setup(regProof);
    const res = await handle(post({ walletProof: expired }));
    assert.equal(res.status, 403);
    assert.equal(calls.length, 1);
  }
});

Deno.test('rejects profile wallet mismatch and tampered registration_proof records', async () => {
  const regProof = await createSyntheticRegistrationProof();
  const walletProof = await createAccountLinkProof(beneficiaryWallet);

  // Profile primary_wallet_address does not match signed beneficiary wallet
  {
    const { handle, calls } = setup(regProof, {
      profileResponse: () => Response.json({ primary_wallet_address: attackerWallet.address }),
    });
    const res = await handle(post({ walletProof }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'wallet_mismatch' } });
    assert.equal(calls.some((c) => c.url.includes('/rpc/')), false);
  }

  // Tampered owner signature on registration_proof
  const tamperedReg = {
    ...regProof,
    invitation: {
      ...regProof.invitation,
      signature: walletProof.signature,
    },
  };
  {
    const { handle, calls } = setup(tamperedReg);
    const res = await handle(post({ walletProof }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'invalid_registration_proof' } });
    assert.equal(calls.some((c) => c.url.includes('/rpc/')), false);
  }
});

Deno.test('surfaces 409 nonce_reused when DB rejects replayed proof nonce and 200 zero count when none match', async () => {
  const regProof = await createSyntheticRegistrationProof();
  const walletProof = await createAccountLinkProof(beneficiaryWallet);

  {
    const { handle } = setup(regProof, {
      rpcResponse: () =>
        Response.json({ message: 'Wallet ownership proof nonce has already been used' }, {
          status: 400,
        }),
    });
    const res = await handle(post({ walletProof }));
    assert.equal(res.status, 409);
    assert.deepEqual(await res.json(), { error: { code: 'nonce_reused' } });
  }

  {
    const { handle, calls } = setup(regProof, {
      beneficiaryResponse: () => Response.json([]),
      rpcResponse: () => Response.json(0),
    });
    const res = await handle(post({ walletProof }));
    assert.equal(res.status, 200);
    assert.equal((await res.json()).linkedCount, 0);
    const rpcCall = calls.find((c) => c.url === '/rest/v1/rpc/link_beneficiary_account_verified');
    assert.deepEqual((rpcCall?.body as Record<string, unknown>).p_verified_registration_ids, []);
  }
});

Deno.test('issues short-lived server challenge bound to authenticated user and verified profile wallet', async () => {
  const regProof = await createSyntheticRegistrationProof();

  {
    const { handle, calls } = setup(regProof);
    const res = await handle(post({
      action: 'challenge',
      beneficiaryWallet: beneficiaryWallet.address,
      chainId,
    }));
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.version, 1);
    assert.equal(body.purpose, 'beneficiary-account-link');
    assert.equal(body.chainId, chainId);
    assert.equal(body.userId, beneficiaryUserId);
    assert.equal(body.beneficiary, beneficiaryWallet.address.toLowerCase());
    assert.match(body.nonce, /^0x[0-9a-f]{64}$/);
    assert.equal(body.expiresAt - body.issuedAt, 300);

    const rpcCall = calls.find((c) => c.url === '/rest/v1/rpc/issue_beneficiary_link_challenge');
    assert.ok(rpcCall, 'Expected service_role challenge RPC invocation');
    assert.equal(rpcCall.auth, `Bearer ${settings.serviceRoleKey}`);
  }

  // Missing saved profile wallet fails closed
  {
    const { handle, calls } = setup(regProof, {
      profileResponse: () => Response.json({ primary_wallet_address: null }),
    });
    const res = await handle(post({
      action: 'challenge',
      beneficiaryWallet: beneficiaryWallet.address,
      chainId,
    }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'wallet_not_verified' } });
    assert.equal(calls.some((c) => c.url.includes('/rpc/')), false);
  }

  // Missing saved profile wallet also blocks verify
  {
    const walletProof = await createAccountLinkProof(beneficiaryWallet);
    const { handle, calls } = setup(regProof, {
      profileResponse: () => Response.json({ primary_wallet_address: null }),
    });
    const res = await handle(post({ action: 'verify', walletProof }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'wallet_not_verified' } });
    assert.equal(calls.some((c) => c.url.includes('/rpc/')), false);
  }
});

Deno.test('rejects missing ALLOWED_ORIGINS, invalid content-type, oversized payloads, invalid challenges, and mismatched vault/key columns', async () => {
  const regProof = await createSyntheticRegistrationProof();
  const walletProof = await createAccountLinkProof(beneficiaryWallet);

  // Missing ALLOWED_ORIGINS fails closed
  {
    const { handle } = setup(regProof, { allowedOrigins: '' });
    const res = await handle(post({ action: 'verify', walletProof }));
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: { code: 'server_misconfigured' } });
  }

  // Wrong content-type rejected
  {
    const { handle } = setup(regProof);
    const res = await handle(post({ action: 'verify', walletProof }, { 'content-type': 'text/plain' }));
    assert.equal(res.status, 415);
    assert.deepEqual(await res.json(), { error: { code: 'unsupported_media_type' } });
  }

  // Oversized request rejected
  {
    const { handle } = setup(regProof);
    const bigReq = new Request(functionUrl, {
      method: 'POST',
      headers: {
        origin,
        authorization: 'Bearer synthetic-user-jwt',
        'content-type': 'application/json',
      },
      body: JSON.stringify({ pad: 'a'.repeat(17 * 1024) }),
    });
    const res = await handle(bigReq);
    assert.equal(res.status, 413);
    assert.deepEqual(await res.json(), { error: { code: 'payload_too_large' } });
  }

  // Non-server-issued or tampered challenge rejected by DB
  {
    const { handle } = setup(regProof, {
      rpcResponse: () =>
        Response.json({ message: 'Wallet ownership challenge is invalid or expired' }, {
          status: 400,
        }),
    });
    const res = await handle(post({ action: 'verify', walletProof }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'challenge_invalid_or_expired' } });
  }

  // Mismatched vault owner_wallet_address rejects candidate registration
  {
    const { handle, calls } = setup(regProof, {
      vaultResponse: () =>
        Response.json([{
          id: vaultId,
          owner_id: ownerUserId,
          owner_wallet_address: attackerWallet.address.toLowerCase(),
          chain_id: chainId,
          contract_address: contractAddress.toLowerCase(),
          on_chain_vault_id: onChainVaultId,
        }]),
    });
    const res = await handle(post({ action: 'verify', walletProof }));
    assert.equal(res.status, 403);
    assert.deepEqual(await res.json(), { error: { code: 'invalid_registration_proof' } });
    assert.equal(calls.some((c) => c.url.includes('/rpc/')), false);
  }
});
