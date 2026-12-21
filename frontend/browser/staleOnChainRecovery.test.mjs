import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import hardhatConfig from '../../blockchain/hardhat.config.ts';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createOwnerKey, encryptAsset } from '../src/crypto/index.ts';
import { serializeAssetEncryption, serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';

test('detects stale restarted Hardhat vault, re-registers safely without touching encrypted assets, and verifies beneficiary sync', { timeout: 120_000 }, async (t) => {
  const configDir = path.dirname(fileURLToPath(new URL('../../blockchain/hardhat.config.ts', import.meta.url)));
  const hre = await createHardhatRuntimeEnvironment(hardhatConfig, {
    config: path.join(configDir, 'hardhat.config.ts'),
  });
  const connection = await hre.network.create();
  t.after(() => connection.close());

  const { ethers } = connection;
  const [ownerSigner, beneficiarySigner] = await ethers.getSigners();
  const artifact = JSON.parse(
    readFileSync(path.join(configDir, 'artifacts', 'contracts', 'AevumVault.sol', 'AevumVault.json'), 'utf8')
  );
  const factory = new ethers.ContractFactory(artifact.abi, artifact.bytecode, ownerSigner);
  const contract = await factory.deploy();
  await contract.waitForDeployment();
  const contractAddress = await contract.getAddress();
  assert.equal(contractAddress, AEVUM_VAULT_DEFAULT_ADDRESS);

  const ownerId = crypto.randomUUID();
  const vaultId = crypto.randomUUID();
  const beneficiaryId = crypto.randomUUID();
  const onChainVaultId = ethers.id(vaultId);
  const assetId = crypto.randomUUID();

  const ownerPhrase = 'synthetic stale recovery test phrase';
  const { record: ownerRecord, kek } = await createOwnerKey(ownerPhrase);
  const ownerCols = serializeOwnerKeyRecord(ownerRecord, new Date().toISOString());
  const encrypted = await encryptAsset(kek, { vaultId, assetId }, {
    metadata: { title: 'Preserved Secret Asset', description: 'Must stay intact', note: 'Secret note', file: null },
  });
  const assetRow = {
    id: assetId,
    vault_id: vaultId,
    owner_id: ownerId,
    category: 'Private Files & Instructions',
    is_draft: false,
    recovery_status: 'secured',
    updated_at: new Date().toISOString(),
    ...serializeAssetEncryption(encrypted, { shareWithBeneficiary: true }),
  };

  let vaultRow = {
    id: vaultId,
    owner_id: ownerId,
    owner_wallet_address: ownerSigner.address.toLowerCase(),
    on_chain_vault_id: onChainVaultId,
    chain_id: 31337,
    contract_address: AEVUM_VAULT_DEFAULT_ADDRESS.toLowerCase(),
    status: 'active',
    checkin_interval_days: 180,
    grace_period_days: 30,
    ...ownerCols,
  };
  let beneficiaryRow = {
    id: beneficiaryId,
    owner_id: ownerId,
    vault_id: vaultId,
    name: 'Meera Mehta',
    relationship: 'Sibling',
    email: 'meera@example.invalid',
    wallet_address: beneficiarySigner.address.toLowerCase(),
    is_synced_on_chain: false,
    status: 'Invitation sent',
  };
  const vaultPatches = [];
  const beneficiaryPatches = [];

  const server = await createViteServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-stale-recovery-test',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
      'import.meta.env.VITE_PINATA_GATEWAY': JSON.stringify('https://gateway.synthetic.invalid'),
      'import.meta.env.VITE_RELEASE_SERVICE_URL': JSON.stringify(''),
    },
    server: { host: '127.0.0.1', port: 5279, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());
  const base = 'http://127.0.0.1:5279';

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

  const context = await browser.newContext();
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

    const respond = (data) => route.fulfill({ json: data });
    const single = request.headers().accept?.includes('vnd.pgrst.object+json');
    if (url.pathname === '/auth/v1/token') {
      return respond({
        access_token: 'synthetic-jwt',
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
      const profile = { primary_wallet_address: ownerSigner.address.toLowerCase() };
      return respond(single ? profile : [profile]);
    }
    if (url.pathname.endsWith('/vaults')) {
      if (request.method() === 'PATCH') {
        const patch = request.postDataJSON();
        vaultPatches.push(patch);
        vaultRow = { ...vaultRow, ...patch };
        return respond(single ? vaultRow : [vaultRow]);
      }
      return respond(single ? vaultRow : [vaultRow]);
    }
    if (url.pathname.endsWith('/vault_beneficiaries')) {
      if (request.method() === 'PATCH') {
        const patch = request.postDataJSON();
        beneficiaryPatches.push(patch);
        beneficiaryRow = { ...beneficiaryRow, ...patch };
        return respond(single ? beneficiaryRow : [beneficiaryRow]);
      }
      return respond(single ? beneficiaryRow : [beneficiaryRow]);
    }
    if (url.pathname.endsWith('/assets')) {
      return respond(single ? assetRow : [assetRow]);
    }
    if (url.pathname.endsWith('/activity_events') && request.method() === 'POST') {
      return respond({ ...request.postDataJSON(), id: crypto.randomUUID(), created_at: new Date().toISOString() });
    }
    return respond([]);
  });

  await context.exposeBinding('hardhatRpc', async (_, method, params) => {
    try {
      if (method === 'eth_sendTransaction') {
        const txParams = params[0];
        const tx = await ownerSigner.sendTransaction({
          to: txParams.to,
          data: txParams.data,
          value: txParams.value ?? 0n,
        });
        return { ok: true, result: tx.hash };
      }
      const result = await connection.provider.request({ method, params });
      return { ok: true, result };
    } catch (err) {
      return {
        ok: false,
        message: err?.message ?? 'RPC error',
        data: err?.data ?? err?.error?.data,
        code: err?.code,
      };
    }
  });

  await context.addInitScript(({ ownerAddress }) => {
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_chainId') return '0x7a69';
        if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [ownerAddress];
        const res = await window.hardhatRpc(method, params);
        if (!res.ok) {
          throw Object.assign(new Error(res.message), { data: res.data, code: res.code });
        }
        return res.result;
      },
      on() {},
      removeListener() {},
    };
  }, { ownerAddress: ownerSigner.address });

  const page = await context.newPage();
  await page.goto(`${base}/login`);
  await page.locator('#login-email').fill('owner@example.invalid');
  await page.locator('#login-password').fill('synthetic-only');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(`${base}/`);

  // 1. Recovery Settings detects stale state and surfaces Refresh errors visibly
  await page.getByRole('link', { name: 'Recovery Settings', exact: true }).first().click();
  await page.waitForURL('**/recovery');
  await page.getByText('Stale On-Chain State', { exact: true }).waitFor();
  await page.getByText('Not found on-chain', { exact: true }).waitFor();
  assert.equal(await page.getByText('Protected On-Chain', { exact: true }).count(), 0);

  await page.getByRole('button', { name: 'Refresh On-Chain State', exact: true }).click();
  await page.getByRole('main').getByRole('alert').filter({ hasText: /not found on-chain/i }).waitFor();

  // 2. Beneficiaries page blocks blind sync until owner vault is re-registered
  await page.getByRole('link', { name: 'Beneficiaries', exact: true }).first().click();
  await page.waitForURL('**/beneficiaries');
  await page.getByText('Owner vault was not found on-chain for this network').waitFor();
  await page.getByText('Stale on-chain state').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Sync to Smart Contract', exact: true }).count(), 0);

  // 3. Re-register existing owner vault safely against current Hardhat deployment
  await page.getByRole('link', { name: 'Open Recovery Settings', exact: true }).click();
  await page.waitForURL('**/recovery');
  await page.getByRole('button', { name: 'Re-register Vault On-Chain', exact: true }).click();
  await page.getByText('Protected On-Chain', { exact: true }).waitFor();
  await page.getByText('Vault re-registered and verified on the current local deployment.').waitFor();

  // Refresh On-Chain State now confirms live verification
  await page.getByRole('button', { name: 'Refresh On-Chain State', exact: true }).click();
  await page.getByRole('status').filter({ hasText: 'Live on-chain vault state verified.' }).waitFor();

  // Verify DB updates touched ONLY on-chain metadata & sync flag (encrypted asset & owner_key_record untouched)
  assert.equal(vaultRow.id, vaultId);
  assert.deepEqual(vaultRow.owner_key_record, ownerCols.owner_key_record);
  assert.equal(vaultRow.encryption_version, 1);
  assert.ok(vaultPatches.length >= 1);
  assert.deepEqual(
    Object.keys(vaultPatches.at(-1)).sort(),
    ['chain_id', 'contract_address', 'on_chain_vault_id', 'status', 'updated_at']
  );

  // 4. Verify on-chain state directly and confirm Beneficiaries reflects synced status + retry works
  const onChainVault = await contract.getVault(onChainVaultId);
  assert.equal(onChainVault.owner, ownerSigner.address);
  assert.equal(onChainVault.beneficiary, beneficiarySigner.address);

  // Simulate beneficiary wallet being out of sync in DB to verify preflight + retry sync
  beneficiaryRow = { ...beneficiaryRow, is_synced_on_chain: false };
  await page.reload();
  await page.getByRole('link', { name: 'Beneficiaries', exact: true }).first().click();
  await page.waitForURL('**/beneficiaries');
  await page.getByRole('button', { name: 'Sync to Smart Contract', exact: true }).click();
  await page.getByText('Synced on-chain', { exact: true }).waitFor();
  assert.equal(beneficiaryPatches.at(-1)?.is_synced_on_chain, true);
});
