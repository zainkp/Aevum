import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { getAddress, id, keccak256, toUtf8Bytes } from 'ethers';
import { createHardhatRuntimeEnvironment } from 'hardhat/hre';
import { chromium } from 'playwright';
import { createServer as createViteServer } from 'vite';
import hardhatConfig from '../../blockchain/hardhat.config.ts';
import { createReleaseHttpHandler } from '../../backend/src/httpHandler.ts';
import { generateReleaseKeyFile, loadReleaseKeyFromFile } from '../../backend/src/keyStore.ts';
import { createReleaseService } from '../../backend/src/releaseService.ts';
import { LocalReleaseStore } from '../../backend/src/releaseStore.ts';
import { recoveryManifestRequestPayload } from '../../shared/releaseContract.mts';
import { AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createOwnerKey } from '../src/crypto/index.ts';
import { serializeBeneficiaryKey, serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';
import { createBeneficiaryRegistration } from '../src/services/beneficiaryRegistration.ts';
import { createEnrollmentInvitation, currentUnixTime } from '../src/services/enrollmentInvitation.ts';
import { createEnrollmentRecoveryKit, verifyEnrollmentRecoveryKit } from '../src/services/enrollmentRecoveryKit.ts';

const DAY = 24 * 60 * 60;
const INTERVAL = 180 * DAY;
const GRACE = 30 * DAY;

test('two-profile end-to-end owner sync and offline beneficiary recovery on Hardhat 31337', { timeout: 120_000 }, async (t) => {
  // 1. Start disposable Hardhat 31337 chain & deploy AevumVault
  const configDir = path.dirname(fileURLToPath(new URL('../../blockchain/hardhat.config.ts', import.meta.url)));
  const hre = await createHardhatRuntimeEnvironment(hardhatConfig, {
    config: path.join(configDir, 'hardhat.config.ts'),
  });
  const connection = await hre.network.create();
  t.after(() => connection.close());

  const { ethers } = connection;
  const [ownerSigner, beneficiarySigner, strangerSigner] = await ethers.getSigners();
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
  const enrollmentGeneration = crypto.randomUUID();

  await (
    await contract.connect(ownerSigner).registerVault(onChainVaultId, beneficiarySigner.address, INTERVAL, GRACE)
  ).wait();

  const checkpointBlock = await connection.provider.request({ method: 'eth_getBlockByNumber', params: ['latest', false] });
  const now = currentUnixTime();
  const signWith = (signer) => ({ domain, types: { EIP712Domain, ...types }, message }) =>
    signer.signTypedData(domain, types, message);

  const invitation = await createEnrollmentInvitation(
    {
      chainId: 31337,
      contractAddress,
      vaultId: onChainVaultId,
      owner: getAddress(ownerSigner.address),
      beneficiary: getAddress(beneficiarySigner.address),
    },
    signWith(ownerSigner),
    now,
    {
      enrollmentGeneration,
      designationBlock: Number(checkpointBlock.number),
      designationBlockHash: checkpointBlock.hash.toLowerCase(),
    }
  );
  const kitPassphrase = 'synthetic beneficiary recovery phrase';
  const kitFile = await createEnrollmentRecoveryKit(invitation, kitPassphrase, signWith(beneficiarySigner));
  const verifiedKit = await verifyEnrollmentRecoveryKit(JSON.stringify(kitFile), kitPassphrase, invitation);
  const registration = await createBeneficiaryRegistration(invitation, verifiedKit, signWith(beneficiarySigner), now);
  const { importBeneficiaryPublicKey } = await import('../src/crypto/index.ts');
  const benPub = await importBeneficiaryPublicKey(registration.publicEncryptionKey);
  const benKeyCols = await serializeBeneficiaryKey(benPub, beneficiarySigner.address, new Date(now * 1000).toISOString());

  // 2. Start actual local backend release HTTP server with outside-repo private key
  const tempDir = mkdtempSync(path.join(tmpdir(), 'aevum-61-e2e-'));
  t.after(() => rmSync(tempDir, { recursive: true, force: true }));
  const keyFile = path.join(tempDir, 'release-key.pem');
  const storeFile = path.join(tempDir, 'release-store.json');
  await generateReleaseKeyFile(keyFile, 'local-demo-v1');
  const keyMaterial = await loadReleaseKeyFromFile(keyFile, 'local-demo-v1');
  const store = new LocalReleaseStore(storeFile);
  const releaseService = createReleaseService({
    keyMaterial,
    store,
    rpc: connection.provider,
    chainId: 31337,
    contractAddress,
    confirmationsRequired: 3,
    now: () => Math.floor(Date.now() / 1000),
  });

  const frontendOrigin = 'http://127.0.0.1:5277';
  const releaseServer = createServer(createReleaseHttpHandler(releaseService, [frontendOrigin]));
  await new Promise((resolve) => releaseServer.listen(0, '127.0.0.1', resolve));
  t.after(() => releaseServer.close());
  const releaseUrl = `http://127.0.0.1:${releaseServer.address().port}`;

  // 3. Start Vite dev server pointing to actual local release HTTP service
  const server = await createViteServer({
    root: fileURLToPath(new URL('../', import.meta.url)),
    envFile: false,
    logLevel: 'error',
    cacheDir: 'node_modules/.vite-recovery-e2e',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
      'import.meta.env.VITE_PINATA_GATEWAY': JSON.stringify('https://gateway.synthetic.invalid'),
      'import.meta.env.VITE_RELEASE_SERVICE_URL': JSON.stringify(releaseUrl),
    },
    server: { host: '127.0.0.1', port: 5277, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());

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

  // Mocked storage state (enforcing owner-only RLS; zero beneficiary DB access)
  const ownerPhrase = 'synthetic owner e2e passphrase';
  const { record: ownerRecord } = await createOwnerKey(ownerPhrase);
  const ownerCols = serializeOwnerKeyRecord(ownerRecord, new Date(now * 1000).toISOString());
  const assetRows = [];
  const releaseRows = [];
  const ipfsObjects = new Map();
  let uploadCounter = 0;

  const sharedBytes = Buffer.from('Aevum Phase 6.1 Synthetic Recovery Payload\nLine 2: Exact bytes check!', 'utf8');

  async function installNetworkRoutes(context, { allowOwnerDb }) {
    await context.route('**/*', async (route) => {
      const request = route.request();
      const url = new URL(request.url());
      if (url.origin === frontendOrigin || url.origin === releaseUrl) {
        return route.continue();
      }
      if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') {
        return route.abort();
      }
      if (request.method() === 'OPTIONS') {
        return route.fulfill({
          status: 204,
          headers: {
            'access-control-allow-origin': frontendOrigin,
            'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
            'access-control-allow-methods': 'GET, POST, PATCH',
          },
        });
      }
      if (url.hostname === 'uploads.pinata.cloud' && request.method() === 'POST') {
        assert.equal(allowOwnerDb, true);
        const form = await new Response(request.postDataBuffer(), {
          headers: { 'content-type': request.headers()['content-type'] },
        }).formData();
        const fileBytes = Buffer.from(await form.get('file').arrayBuffer());
        uploadCounter += 1;
        const cid = `bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fr${String.fromCharCode(96 + uploadCounter)}`;
        ipfsObjects.set(cid, fileBytes);
        return route.fulfill({ json: { data: { cid, size: fileBytes.byteLength, network: 'public', number_of_files: 1 } } });
      }
      if (url.hostname === 'gateway.synthetic.invalid' && request.method() === 'GET') {
        const cid = url.pathname.replace('/ipfs/', '');
        const bytes = ipfsObjects.get(cid);
        if (!bytes) return route.fulfill({ status: 404, headers: { 'access-control-allow-origin': frontendOrigin } });
        return route.fulfill({
          status: 200,
          body: bytes,
          headers: { 'access-control-allow-origin': frontendOrigin, 'content-length': String(bytes.byteLength) },
        });
      }
      assert.equal(url.hostname, 'synthetic.invalid');
      // Enforce owner-only RLS: beneficiary profile never touches Supabase owner tables!
      if (!allowOwnerDb) {
        return route.fulfill({ status: 403, json: { message: 'Owner-only RLS denies beneficiary access' } });
      }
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
      if (url.pathname === '/auth/v1/user') return respond({ id: ownerId, email: 'owner@example.invalid' });
      if (url.pathname === '/functions/v1/pinata-signed-upload') {
        return respond({
          signedUploadUrl: 'https://uploads.pinata.cloud/v3/files/' + crypto.randomUUID() + '?X-Signature=synthetic',
          uploadFileName: crypto.randomUUID() + '.enc',
          expiresAt: new Date(Date.now() + 55_000).toISOString(),
        });
      }
      if (url.pathname.endsWith('/profiles')) {
        const profile = { primary_wallet_address: ownerSigner.address };
        return respond(single ? profile : [profile]);
      }
      if (url.pathname.endsWith('/vaults')) {
        const v = {
          id: vaultId,
          owner_id: ownerId,
          on_chain_vault_id: onChainVaultId,
          chain_id: 31337,
          contract_address: contractAddress,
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
          wallet_address: beneficiarySigner.address.toLowerCase(),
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
        const idFilter = url.searchParams.get('id')?.replace('eq.', '');
        const filtered = idFilter ? assetRows.filter((r) => r.id === idFilter) : assetRows;
        return respond(single ? filtered[0] ?? null : filtered);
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
  }

  function installHardhatWallet(context, signer) {
    let activeSigner = signer;
    let activeChainHex = '0x7a69';
    context.exposeBinding('mockHardhatWallet', async (_, method, params) => {
      if (method === 'eth_chainId') return activeChainHex;
      if (method === 'eth_accounts' || method === 'eth_requestAccounts') return [activeSigner.address];
      if (method === 'eth_signTypedData_v4') {
        const payload = JSON.parse(params[1]);
        const { EIP712Domain, ...types } = payload.types;
        return activeSigner.signTypedData(payload.domain, types, payload.message);
      }
      if (method === 'eth_sendTransaction') {
        const txReq = params[0];
        const tx = await activeSigner.sendTransaction({
          to: txReq.to,
          data: txReq.data,
          value: txReq.value ? BigInt(txReq.value) : undefined,
        });
        return tx.hash;
      }
      return connection.provider.request({ method, params });
    });
    context.addInitScript(() => {
      const listeners = new Map();
      window.ethereum = {
        isMetaMask: true,
        request: ({ method, params }) => window.mockHardhatWallet(method, params),
        on(event, fn) {
          if (!listeners.has(event)) listeners.set(event, new Set());
          listeners.get(event).add(fn);
        },
        removeListener(event, fn) {
          listeners.get(event)?.delete(fn);
        },
        _emit(event, payload) {
          for (const fn of listeners.get(event) ?? []) fn(payload);
        },
      };
    });
    return {
      setSigner(next) {
        activeSigner = next;
      },
      setChain(hex) {
        activeChainHex = hex;
      },
    };
  }

  // =========================================================================
  // PROFILE 1: OWNER CREATES SHARED FILE + PRIVATE ASSET & SYNCS TO RELEASE SERVICE
  // =========================================================================
  const ownerContext = await browser.newContext({ baseURL: frontendOrigin, serviceWorkers: 'block' });
  await installNetworkRoutes(ownerContext, { allowOwnerDb: true });
  installHardhatWallet(ownerContext, ownerSigner);
  const ownerPage = await ownerContext.newPage();
  ownerPage.setDefaultTimeout(15_000);
  const ownerErrors = [];
  ownerPage.on('pageerror', (err) => ownerErrors.push(err.message));

  await ownerPage.goto('/login');
  await ownerPage.locator('#login-email').fill('owner@example.invalid');
  await ownerPage.locator('#login-password').fill('synthetic-only');
  await ownerPage.locator('button[type=submit]').click();
  await ownerPage.waitForURL(frontendOrigin + '/');

  // Create shared file asset -> auto-syncs to actual local release HTTP service
  await ownerPage.getByRole('link', { name: 'Add an asset', exact: true }).first().click();
  await ownerPage.getByRole('button', { name: 'Unlock vault', exact: true }).click();
  await ownerPage.locator('#vault-phrase').fill(ownerPhrase);
  await ownerPage.locator('dialog button[type=submit]').click();
  assert.equal(await ownerPage.getByRole('switch').count(), 0);
  assert.equal(await ownerPage.getByText(/enrollment pending/i).count(), 0);
  await ownerPage.locator('#asset-title').fill('Shared Will Document');
  await ownerPage.locator('#asset-desc').fill('Encrypted file for beneficiary');
  await ownerPage.locator('input[type=file]').setInputFiles({
    name: 'shared-continuity.txt',
    mimeType: 'text/plain',
    buffer: sharedBytes,
  });
  await ownerPage.getByRole('button', { name: 'Save asset', exact: true }).click();
  await ownerPage.waitForURL('**/vault');
  await ownerPage.getByText('Shared Will Document').first().waitFor();
  assert.equal(releaseRows.length, 1);
  assert.equal(await ownerPage.getByText('Key pending').count(), 0);

  // Create draft instruction (must stay excluded from conditional release & recovery)
  await ownerPage.getByRole('link', { name: 'Add an asset', exact: true }).first().click();
  await ownerPage.locator('#asset-title').fill('Draft Control Secret');
  await ownerPage.getByRole('tab', { name: 'Write an instruction' }).click();
  await ownerPage.getByLabel('Instruction', { exact: true }).fill('Draft secret excluded from recovery');
  await ownerPage.getByRole('button', { name: 'Save as draft', exact: true }).click();
  await ownerPage.waitForURL('**/vault');
  await ownerPage.getByText('Draft Control Secret').first().waitFor();

  // Existing private legacy asset stays private and excluded from recovery
  assetRows.push({
    id: crypto.randomUUID(),
    vault_id: vaultId,
    owner_id: ownerId,
    title: 'Private Control Secret',
    category: 'Private Files & Instructions',
    description: 'Owner-only secret never shared',
    note: 'Owner-only secret never shared',
    share_with_beneficiary: false,
    is_draft: false,
    recovery_status: 'secured',
    encryption_version: null,
    encrypted_metadata: null,
    updated_at: new Date().toISOString(),
  });
  assert.equal(releaseRows.length, 1);
  assert.equal(assetRows.length, 3);
  assert.equal(ownerErrors.length, 0);

  // Owner goes completely offline!
  await ownerContext.close();

  // =========================================================================
  // PROFILE 2: FRESH BENEFICIARY BROWSER ON /recover (NO OWNER SESSION)
  // =========================================================================
  const benContext = await browser.newContext({
    baseURL: frontendOrigin,
    serviceWorkers: 'block',
    acceptDownloads: true,
  });
  t.after(() => benContext.close());
  await installNetworkRoutes(benContext, { allowOwnerDb: false });
  const benWalletCtl = installHardhatWallet(benContext, beneficiarySigner);
  const benPage = await benContext.newPage();
  benPage.setDefaultTimeout(15_000);
  const benErrors = [];
  benPage.on('pageerror', (err) => benErrors.push(err.message));

  await benPage.goto('/recover');
  await benPage.getByRole('button', { name: 'Connect designated wallet', exact: true }).click();

  // Active stage: initiateRecovery must be disabled
  await benPage.getByText('Vault active').first().waitFor();
  assert.ok(await benPage.getByRole('button', { name: 'Initiate recovery', exact: true }).isDisabled());

  // Grace period stage: initiateRecovery must still be disabled
  await connection.provider.request({ method: 'evm_increaseTime', params: [INTERVAL + 10] });
  await connection.provider.request({ method: 'evm_mine', params: [] });
  await benPage.getByRole('button', { name: 'Refresh status', exact: true }).click();
  await benPage.getByText('Grace period').first().waitFor();
  assert.ok(await benPage.getByRole('button', { name: 'Initiate recovery', exact: true }).isDisabled());

  // Wrong wallet check: switching to stranger wallet triggers wallet change reset and denies vault
  benWalletCtl.setSigner(strangerSigner);
  await benPage.evaluate(() => window.ethereum._emit('accountsChanged', ['0x0000000000000000000000000000000000000001']));
  await benPage.getByText('Wallet or network changed').first().waitFor();
  await benPage.getByRole('button', { name: 'Connect designated wallet', exact: true }).click();
  await benPage.getByText('No vaults designating this wallet').first().waitFor();

  // Switch back to designated beneficiary wallet & advance past grace -> RecoveryEligible
  benWalletCtl.setSigner(beneficiarySigner);
  await benPage.evaluate(() => window.ethereum._emit('accountsChanged', ['0x0000000000000000000000000000000000000002']));
  await connection.provider.request({ method: 'evm_increaseTime', params: [GRACE + 10] });
  await connection.provider.request({ method: 'evm_mine', params: [] });
  await benPage.getByRole('button', { name: 'Connect designated wallet', exact: true }).click();
  await benPage.getByText('Recovery eligible').first().waitFor();
  const initiateBtn = benPage.getByRole('button', { name: 'Initiate recovery', exact: true });
  assert.equal(await initiateBtn.isDisabled(), false);

  // Submit initiateRecovery on Hardhat (1 confirmation -> Awaiting confirmations 1/3)
  await initiateBtn.click();
  await benPage.getByText('Awaiting confirmations (1/3)').first().waitFor();
  assert.ok(await benPage.getByRole('button', { name: 'Claim recorded', exact: true }).isDisabled());

  // Verify actual HTTP release service denies recovery manifest before 3 confirmations
  const issuedAt = Math.floor(Date.now() / 1000);
  const preFinalityReq = {
    version: 1,
    purpose: 'beneficiary-recovery-manifest',
    chainId: 31337,
    contractAddress,
    onChainVaultId,
    beneficiary: getAddress(beneficiarySigner.address),
    nonce: keccak256(toUtf8Bytes('pre-finality-check')),
    issuedAt,
    expiresAt: issuedAt + 120,
  };
  const preFinalitySig = await signWith(beneficiarySigner)(recoveryManifestRequestPayload(preFinalityReq));
  const preFinalityRes = await fetch(`${releaseUrl}/v1/recovery/assets`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', origin: frontendOrigin },
    body: JSON.stringify({ ...preFinalityReq, signature: preFinalitySig }),
  });
  assert.equal(preFinalityRes.status, 409);
  assert.equal((await preFinalityRes.json()).error.code, 'claim_not_finalized');

  // Refresh page -> resumes Awaiting confirmations (1/3) without submitting a second tx!
  await benPage.reload();
  await benPage.getByRole('button', { name: 'Connect designated wallet', exact: true }).click();
  await benPage.getByText('Awaiting confirmations (1/3)').first().waitFor();
  assert.ok(await benPage.getByRole('button', { name: 'Claim recorded', exact: true }).isDisabled());

  // Mine 2 more blocks on Hardhat -> 3/3 confirmations -> Ready!
  await connection.provider.request({ method: 'evm_mine', params: [] });
  await connection.provider.request({ method: 'evm_mine', params: [] });
  await benPage.getByRole('button', { name: 'Refresh status', exact: true }).click();
  await benPage.getByText('Ready (3/3 confirmations)').first().waitFor();

  // Wrong passphrase fails cleanly
  const kitBuffer = Buffer.from(JSON.stringify(kitFile, null, 2), 'utf8');
  await benPage.locator('input[name="kit"]').setInputFiles({
    name: 'aevum-recovery-kit.json',
    mimeType: 'application/json',
    buffer: kitBuffer,
  });
  await benPage.locator('input[name="passphrase"]').fill('wrong passphrase attempt');
  await benPage.getByRole('button', { name: 'Unlock kit and recover shared assets', exact: true }).click();
  await benPage.getByRole('alert').filter({ hasText: 'Could not unlock this recovery kit' }).waitFor();

  // Correct kit + passphrase unlocks locally, calls actual HTTP /v1/recovery/assets + /v1/release,
  // displays ONLY the shared file (private control asset excluded!), and downloads exact bytes!
  await benPage.locator('input[name="kit"]').setInputFiles({
    name: 'aevum-recovery-kit.json',
    mimeType: 'application/json',
    buffer: kitBuffer,
  });
  await benPage.locator('input[name="passphrase"]').fill(kitPassphrase);
  await benPage.getByRole('button', { name: 'Unlock kit and recover shared assets', exact: true }).click();
  await benPage.getByText('Shared Will Document').first().waitFor();
  await benPage.getByText('Encrypted file for beneficiary').first().waitFor();
  assert.equal(await benPage.getByText('Private Control Secret').count(), 0);
  assert.equal(await benPage.getByText('Owner-only secret never shared').count(), 0);
  assert.equal(await benPage.getByText('Draft Control Secret').count(), 0);
  assert.equal(await benPage.getByText('Draft secret excluded from recovery').count(), 0);

  const downloadPromise = benPage.waitForEvent('download');
  await benPage.getByRole('button', { name: 'Download original file', exact: true }).click();
  const download = await downloadPromise;
  assert.equal(download.suggestedFilename(), 'shared-continuity.txt');
  const recoveredBytes = readFileSync(await download.path());
  assert.deepEqual(recoveredBytes, sharedBytes);

  // Verify kit/passphrase/private key were never written to browser storage
  const storage = await benPage.evaluate(async () => ({
    local: { ...localStorage },
    session: { ...sessionStorage },
    idb: await indexedDB.databases(),
  }));
  assert.deepEqual(storage.local, {});
  assert.deepEqual(storage.session, {});
  assert.deepEqual(storage.idb, []);
  assert.equal(benErrors.length, 0);
});
