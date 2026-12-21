import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { Wallet, hexlify, randomBytes } from 'ethers';
import {
  ACCOUNT_LINK_PROOF_TTL_SECONDS,
  BENEFICIARY_ACCOUNT_LINK_PURPOSE,
  beneficiaryAccountLinkPayload,
} from '../../shared/releaseContract.mts';
import { createReleaseHttpHandler } from '../src/httpHandler.ts';
import { generateReleaseKeyFile, loadReleaseKeyFromFile } from '../src/keyStore.ts';
import { createReleaseService } from '../src/releaseService.ts';
import { LocalReleaseStore } from '../src/releaseStore.ts';

const ORIGIN = 'http://127.0.0.1:5173';
let tempDir;
let server;
let baseUrl;
let store;
let nowSeconds = 1_800_000_000;

const signWith = (wallet) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
  wallet.signTypedData(domain, types, message);

before(async () => {
  tempDir = mkdtempSync(path.join(tmpdir(), 'aevum-link-test-'));
  const keyFile = path.join(tempDir, 'release-key.pem');
  const storeFile = path.join(tempDir, 'release-store.json');
  await generateReleaseKeyFile(keyFile, 'local-demo-v1');
  const keyMaterial = await loadReleaseKeyFromFile(keyFile, 'local-demo-v1');
  store = new LocalReleaseStore(storeFile);

  const service = createReleaseService({
    keyMaterial,
    store,
    rpc: { async request() { return null; } },
    chainId: 31337,
    confirmationsRequired: 3,
    now: () => nowSeconds,
  });

  server = createServer(createReleaseHttpHandler(service, [ORIGIN]));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  await new Promise((resolve) => server.close(resolve));
  rmSync(tempDir, { recursive: true, force: true });
});

async function makeProof(wallet, overrides = {}) {
  const unsigned = {
    version: 1,
    purpose: BENEFICIARY_ACCOUNT_LINK_PURPOSE,
    chainId: 31337,
    userId: crypto.randomUUID(),
    beneficiary: wallet.address,
    nonce: hexlify(randomBytes(32)),
    issuedAt: nowSeconds,
    expiresAt: nowSeconds + ACCOUNT_LINK_PROOF_TTL_SECONDS,
    ...overrides,
  };
  const signature = await signWith(wallet)(beneficiaryAccountLinkPayload(unsigned));
  return { ...unsigned, signature };
}

test('verifies valid EIP-712 beneficiary account link proof and rejects mismatched/expired/malformed proofs', async () => {
  const beneficiary = Wallet.createRandom();
  const attacker = Wallet.createRandom();

  const valid = await makeProof(beneficiary);
  const okRes = await fetch(`${baseUrl}/v1/inheritance/verify-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ walletProof: valid }),
  });
  assert.equal(okRes.status, 200);
  const okBody = await okRes.json();
  assert.equal(okBody.verified, true);
  assert.equal(okBody.userId, valid.userId);
  assert.equal(okBody.beneficiary, beneficiary.address);

  // Wrong signer claiming beneficiary address
  const forged = await makeProof(attacker, { beneficiary: beneficiary.address });
  const forgedRes = await fetch(`${baseUrl}/v1/inheritance/verify-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ walletProof: forged }),
  });
  assert.equal(forgedRes.status, 401);

  // Expired proof
  const expired = await makeProof(beneficiary, {
    issuedAt: nowSeconds - 100,
    expiresAt: nowSeconds - 1,
  });
  const expiredRes = await fetch(`${baseUrl}/v1/inheritance/verify-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ walletProof: expired }),
  });
  assert.equal(expiredRes.status, 401);

  // Extra field rejected
  const extraRes = await fetch(`${baseUrl}/v1/inheritance/verify-link`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: ORIGIN },
    body: JSON.stringify({ walletProof: valid, extra: true }),
  });
  assert.equal(extraRes.status, 400);
});

test('retireGeneration handles matching vaultId and generation without ReferenceError', async () => {
  const count = await store.retireGeneration(crypto.randomUUID(), crypto.randomUUID());
  assert.equal(count, 0);
});
