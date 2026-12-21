import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createOwnerKey, encryptAsset } from '../src/crypto/index.ts';
import {
  serializeAssetEncryption,
  serializeBeneficiaryKey,
  serializeOwnerKeyRecord,
} from '../src/persistence/cryptoPersistence.ts';
import { createBeneficiaryRegistration } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';
import { createInMemoryReleaseKey } from '../../backend/src/keyStore.ts';

const owner = Wallet.createRandom();
const beneficiary = Wallet.createRandom();
const ownerId = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const beneficiaryId = crypto.randomUUID();
const onChainVaultId = id(vaultId);
const enrollmentGeneration = crypto.randomUUID();
const ownerPhrase = 'synthetic browser key release phrase';
const abi = new Interface(AEVUM_VAULT_ABI);
const sign = (wallet, { domain, types: { EIP712Domain, ...types }, message }) =>
  wallet.signTypedData(domain, types, message);

test('synchronizes existing and new shared assets with idempotent retry and preserves legacy and owner downloads', { timeout: 90_000 }, async (t) => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-key-release-tests',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
      'import.meta.env.VITE_PINATA_GATEWAY': JSON.stringify('https://gateway.synthetic.invalid'),
      'import.meta.env.VITE_RELEASE_SERVICE_URL': JSON.stringify('http://127.0.0.1:8787'),
    },
    server: { host: '127.0.0.1', port: 5276, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());
  const base = new URL(server.resolvedUrls.local[0]).origin;

  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe')
    ? 'chrome'
    : existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe')
    ? 'msedge'
    : undefined;
  const browser = await chromium.launch({
    channel,
    headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
  });
  t.after(() => browser.close());

  const context = await browser.newContext({ baseURL: base, serviceWorkers: 'block', acceptDownloads: true });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const errors = [];
  page.on('pageerror', (err) => errors.push(err.message));

  const now = currentUnixTime();
  const { kek, record: ownerRecord } = await createOwnerKey(ownerPhrase);
  const ownerCols = serializeOwnerKeyRecord(ownerRecord, new Date(now * 1000).toISOString());
  const releaseKey = await createInMemoryReleaseKey('local-demo-v1');
  const vaultSpec = {
    chainId: 31337,
    contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
    vaultId: onChainVaultId,
    owner: owner.address,
    beneficiary: beneficiary.address,
  };
  const invitation = await createEnrollmentInvitation(vaultSpec, (p) => sign(owner, p), now, {
    enrollmentGeneration,
    designationBlock: 17,
    designationBlockHash: id('block 17'),
  });
  const kit = await createEnrollmentRecoveryKit(invitation, 'synthetic beneficiary kit phrase', (p) => sign(beneficiary, p));
  const verifiedKit = await verifyEnrollmentRecoveryKit(JSON.stringify(kit), 'synthetic beneficiary kit phrase', invitation);
  const registration = await createBeneficiaryRegistration(invitation, verifiedKit, (p) => sign(beneficiary, p), now);
  const { importBeneficiaryPublicKey } = await import('../src/crypto/index.ts');
  const benPub = await importBeneficiaryPublicKey(registration.publicEncryptionKey);
  const benKeyCols = await serializeBeneficiaryKey(benPub, beneficiary.address, new Date(now * 1000).toISOString());

  const existingSharedId = crypto.randomUUID();
  const existingLegacyId = crypto.randomUUID();
  const existingSharedEncrypted = await encryptAsset(kek, { vaultId, assetId: existingSharedId }, {
    metadata: { title: 'Existing Shared Asset', description: 'Needs conditional seal', note: 'Shared note', file: null },
  });

  const assetRows = [
    {
      id: existingSharedId,
      vault_id: vaultId,
      owner_id: ownerId,
      category: 'Private Files & Instructions',
      is_draft: false,
      recovery_status: 'secured',
      updated_at: new Date().toISOString(),
      ...serializeAssetEncryption(existingSharedEncrypted, { shareWithBeneficiary: true }),
    },
    {
      id: existingLegacyId,
      vault_id: vaultId,
      owner_id: ownerId,
      title: 'Legacy Unencrypted Asset',
      category: 'Private Files & Instructions',
      description: 'Legacy record preserved',
      note: 'Legacy note',
      share_with_beneficiary: true,
      is_draft: false,
      recovery_status: 'secured',
      encryption_version: null,
      encrypted_metadata: null,
      encrypted_dek_envelope: null,
      encryption_algorithm: null,
      encryption_iv: null,
      storage_status: null,
      ipfs_cid: null,
      file_size_bytes: null,
      file_name: null,
      file_size_label: null,
      file_mime_type: null,
      updated_at: new Date(Date.now() - 60_000).toISOString(),
    },
  ];
  const releaseRows = [];
  const servicePayloads = [];
  let failReleaseSync = true;

  await context.route('**/*', async (route) => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base) return route.continue();
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.abort();

    if (request.method() === 'OPTIONS') {
      return route.fulfill({
        status: 204,
        headers: {
          'access-control-allow-origin': base,
          'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
          'access-control-allow-methods': 'GET, POST, PATCH',
        },
      });
    }

    if (url.origin === 'http://127.0.0.1:8787') {
      if (url.pathname === '/v1/release-key') {
        return route.fulfill({
          json: {
            version: 1,
            releaseKeyId: releaseKey.releaseKeyId,
            releaseKeyFingerprint: releaseKey.releaseKeyFingerprint,
            algorithm: 'RSA-OAEP-3072-SHA256',
            publicKeySpki: releaseKey.publicKeySpki,
            chainId: 31337,
            contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS,
            confirmationsRequired: 3,
          },
        });
      }
      if (url.pathname === '/v1/release-envelopes') {
        const payload = request.postDataJSON();
        servicePayloads.push(payload);
        if (failReleaseSync) {
          return route.fulfill({
            status: 503,
            json: { error: { code: 'unavailable', message: 'Release service offline' } },
          });
        }
        return route.fulfill({
          status: 201,
          json: {
            created: true,
            vaultId,
            assetId: payload.ownerAuthorization.assetId,
            enrollmentGeneration,
            envelopeHash: payload.ownerAuthorization.envelopeHash,
            status: 'active',
          },
        });
      }
    }

    assert.equal(url.hostname, 'synthetic.invalid');
    const single = request.headers().accept?.includes('object');
    const respond = (json) => route.fulfill({ json });

    if (url.pathname === '/auth/v1/token') {
      return respond({
        access_token: 'synthetic-owner',
        refresh_token: 'synthetic-refresh',
        expires_in: 3600,
        token_type: 'bearer',
        user: { id: ownerId, email: 'owner@example.invalid' },
      });
    }
    if (url.pathname === '/auth/v1/user') {
      return respond({ id: ownerId, email: 'owner@example.invalid' });
    }
    if (url.pathname.endsWith('/profiles')) {
      const profile = { primary_wallet_address: owner.address };
      return respond(single ? profile : [profile]);
    }
    if (url.pathname.endsWith('/vaults')) {
      const v = {
        id: vaultId,
        owner_id: ownerId,
        on_chain_vault_id: onChainVaultId,
        chain_id: 31337,
        contract_address: AEVUM_VAULT_DEFAULT_ADDRESS,
        checkin_interval_days: 180,
        grace_period_days: 30,
        ...ownerCols,
      };
      return respond(single ? v : [v]);
    }
    if (url.pathname.endsWith('/vault_beneficiaries')) {
      const ben = {
        id: beneficiaryId,
        owner_id: ownerId,
        vault_id: vaultId,
        name: 'Meera Mehta',
        relationship: 'Sibling',
        email: 'meera@example.invalid',
        wallet_address: beneficiary.address.toLowerCase(),
        is_synced_on_chain: true,
        status: 'Verified',
        enrollment_generation: enrollmentGeneration,
        registration_proof: registration,
        ...benKeyCols,
      };
      return respond(single ? ben : [ben]);
    }
    if (url.pathname.endsWith('/assets')) {
      if (request.method() === 'POST') {
        const saved = { ...request.postDataJSON(), updated_at: new Date().toISOString() };
        assetRows.unshift(saved);
        return respond(saved);
      }
      return respond(single ? assetRows[0] ?? null : assetRows);
    }
    if (url.pathname.endsWith('/asset_release_envelopes')) {
      if (request.method() === 'POST') {
        const saved = request.postDataJSON();
        releaseRows.push(saved);
        return respond(saved);
      }
      return respond(single ? releaseRows[0] ?? null : releaseRows);
    }
    if (url.pathname.endsWith('/activity_events') && request.method() === 'POST') {
      return respond({ ...request.postDataJSON(), id: crypto.randomUUID(), created_at: new Date().toISOString() });
    }
    return respond([]);
  });

  await context.exposeBinding('mockReleaseRpc', async (_, method, params) => {
    if (method === 'eth_getBlockByNumber') {
      const block = params[0] === 'latest' ? 17 : Number(params[0]);
      return { number: toQuantity(block), hash: id(`block ${block}`) };
    }
    if (method === 'eth_getLogs') return [];
    if (method === 'eth_call') {
      const { name } = abi.parseTransaction({ data: params[0].data });
      const result = {
        getVault: [[owner.address, 1, false, beneficiary.address, 1, 180 * 86400, 30 * 86400, 0]],
        getVaultStatus: [0],
        getDeadlines: [180 * 86400 + 1, 210 * 86400 + 1],
      };
      return abi.encodeFunctionResult(name, result[name]);
    }
    if (method === 'eth_signTypedData_v4') {
      const payload = JSON.parse(params[1]);
      return sign(owner, payload);
    }
    throw new Error(`Unexpected RPC ${method}`);
  });

  await context.addInitScript(({ ownerAddress }) => {
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_chainId') return '0x7a69';
        if (method === 'eth_accounts') return [ownerAddress];
        if (method === 'eth_requestAccounts') return [ownerAddress];
        return window.mockReleaseRpc(method, params);
      },
      on() {},
      removeListener() {},
    };
  }, { ownerAddress: owner.address });

  await page.goto('/login');
  await page.locator('#login-email').fill('owner@example.invalid');
  await page.locator('#login-password').fill('synthetic-only');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(base + '/');

  await page.getByRole('link', { name: 'My Vault', exact: true }).first().click();
  await page.waitForURL('**/vault');
  await page.getByText('Key pending').first().waitFor();
  await page.getByText('Legacy Unencrypted Asset').first().waitFor();

  // Unlock vault and attempt sync while release service is offline -> stays Key pending
  await page.getByRole('button', { name: 'Unlock vault', exact: true }).first().click();
  await page.locator('#vault-phrase').fill(ownerPhrase);
  await page.locator('dialog button[type=submit]').click();
  await page.getByText('Existing Shared Asset').first().waitFor();

  await page.getByRole('button', { name: 'Synchronize shared asset keys', exact: true }).click();
  await page.getByRole('alert').filter({ hasText: 'Release service offline' }).waitFor();
  await page.getByText('Key pending').first().waitFor();

  // Recover release service and retry idempotently -> Key pending clears, exact same envelopeHash sent!
  failReleaseSync = false;
  await page.getByRole('button', { name: 'Synchronize shared asset keys', exact: true }).click();
  await page.getByText('Sealed 1 shared asset for conditional release.').waitFor();
  await page.getByText('Key wrapped').first().waitFor();
  assert.equal(servicePayloads.length, 2);
  assert.equal(
    servicePayloads[0].ownerAuthorization.envelopeHash,
    servicePayloads[1].ownerAuthorization.envelopeHash
  );
  assert.equal(releaseRows.length, 1);

  // Create a new shared asset and verify it automatically seals for conditional release
  await page.getByRole('link', { name: 'Add an asset', exact: true }).first().click();
  await page.waitForURL('**/vault/new');
  await page.locator('#asset-title').fill('Newly Created Shared Instruction');
  await page.getByRole('tab', { name: 'Write an instruction' }).click();
  await page.getByLabel('Instruction', { exact: true }).fill('New conditional instruction');
  await page.getByRole('button', { name: 'Save asset', exact: true }).click();
  await page.waitForURL('**/vault');
  await page.getByText('Newly Created Shared Instruction').first().waitFor();
  assert.equal(releaseRows.length, 2);
  assert.equal(await page.getByText('Key pending').count(), 0);
  for (const row of assetRows) {
    assert.equal(row.encrypted_dek_envelope?.beneficiary, undefined);
  }
  assert.equal(errors.length, 0);
});
