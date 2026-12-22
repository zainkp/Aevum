import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Interface, Wallet, id, toQuantity } from 'ethers';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { AEVUM_VAULT_ABI, AEVUM_VAULT_DEFAULT_ADDRESS } from '../src/contracts/aevumVault.ts';
import { createEnrollmentInvitation, enrollmentLink, readEnrollmentLink } from '../src/services/enrollmentInvitation.ts';

const owner = Wallet.createRandom();
const beneficiary = Wallet.createRandom();
const stranger = Wallet.createRandom();
const ownerId = crypto.randomUUID();
const vaultId = crypto.randomUUID();
const beneficiaryId = crypto.randomUUID();
const onChainVaultId = id(vaultId);
const passphrase = 'synthetic browser recovery passphrase';
const abi = new Interface(AEVUM_VAULT_ABI);
const sign = (wallet, { domain, types: { EIP712Domain, ...types }, message }) => wallet.signTypedData(domain, types, message);

test('beneficiary enrollment across the owner and public routes', { timeout: 90_000 }, async t => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envFile: false, logLevel: 'error',
    cacheDir: 'node_modules/.vite-enrollment-tests',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
    },
    server: { host: '127.0.0.1', port: 5275, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());
  const base = new URL(server.resolvedUrls.local[0]).origin;
  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined;
  const browser = await chromium.launch({ channel, headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ baseURL: base, serviceWorkers: 'block', acceptDownloads: true });
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: base });
  const page = await context.newPage();
  page.setDefaultTimeout(12_000);
  const remote = [];
  const signed = [];
  const errors = [];
  let signingGate;
  let liveBeneficiary = beneficiary.address;
  let storedWallet = beneficiary.address;
  let recovered = false;
  let changedOnChain = false;
  let registrationSupported = false;
  let registrationFile;
  let receipt;
  let keyRegistration;
  let generation = crypto.randomUUID();
  let registrationWrites = 0;
  let chainLatestBlock = 17;
  let blockHashOverride = null;
  let failRpcTemporarily = false;
  let renewalRow = null;
  let activeReleaseEnvelopes = [];
  let accountLinks = [];
  const activities = [];
  page.on('pageerror', error => errors.push(error.name));

  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base) return route.continue();
    if (url.hostname === 'fonts.googleapis.com' || url.hostname === 'fonts.gstatic.com') return route.abort();
    remote.push([request.method(), url.pathname]);
    assert.equal(url.hostname, 'synthetic.invalid');
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': base, 'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST',
    } });
    const respond = json => route.fulfill({ json });
    if (url.pathname === '/auth/v1/token') return respond({
      access_token: 'synthetic-owner', refresh_token: 'synthetic-refresh', expires_in: 3600, token_type: 'bearer',
      user: { id: ownerId, email: 'owner@example.invalid' },
    });
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204 });
    if (registrationSupported && url.pathname.endsWith('/profiles')) return respond([{ primary_wallet_address: owner.address }]);
    if (registrationSupported && url.pathname.endsWith('/vaults') && request.method() === 'PATCH') {
      assert.equal(request.postDataJSON().owner_wallet_address, owner.address.toLowerCase());
      return route.fulfill({ status: 204 });
    }
    if (registrationSupported && url.pathname.endsWith('/vault_beneficiaries') && request.method() === 'PATCH') {
      assert.equal(url.searchParams.get('owner_id'), 'eq.' + ownerId);
      assert.equal(url.searchParams.get('vault_id'), 'eq.' + vaultId);
      assert.equal(url.searchParams.get('id'), 'eq.' + beneficiaryId);
      assert.equal(url.searchParams.get('enrollment_generation'), 'eq.' + generation);
      assert.equal(url.searchParams.get('registration_proof'), 'is.null');
      assert.equal(url.searchParams.get('wallet_address'), 'ilike.' + beneficiary.address);
      if (keyRegistration) return respond([]);
      keyRegistration = request.postDataJSON();
      keyRegistration.encryption_key_registered_at = new Date().toISOString();
      registrationWrites++;
      return respond([{ id: beneficiaryId, owner_id: ownerId, vault_id: vaultId, wallet_address: storedWallet,
        enrollment_generation: generation, ...keyRegistration }]);
    }
    if (registrationSupported && url.pathname.endsWith('/beneficiary_registration_renewals')) {
      return respond(renewalRow && renewalRow.status === 'pending' ? [renewalRow] : []);
    }
    if (registrationSupported && url.pathname.endsWith('/rpc/start_beneficiary_registration_renewal') && request.method() === 'POST') {
      renewalRow = {
        id: crypto.randomUUID(),
        owner_id: ownerId,
        vault_id: vaultId,
        beneficiary_id: beneficiaryId,
        previous_enrollment_generation: generation,
        pending_enrollment_generation: crypto.randomUUID(),
        beneficiary_wallet: storedWallet.toLowerCase(),
        status: 'pending',
        created_at: new Date().toISOString(),
        expires_at: new Date(Date.now() + 7 * 86400_000).toISOString(),
      };
      return respond(renewalRow);
    }
    if (registrationSupported && url.pathname.endsWith('/rpc/cancel_beneficiary_registration_renewal') && request.method() === 'POST') {
      const body = request.postDataJSON();
      if (renewalRow && renewalRow.id === body.p_renewal_id && renewalRow.status === 'pending') {
        renewalRow = { ...renewalRow, status: 'cancelled' };
        return respond(true);
      }
      return respond(false);
    }
    if (registrationSupported && url.pathname.endsWith('/rpc/confirm_beneficiary_registration_renewal') && request.method() === 'POST') {
      const body = request.postDataJSON();
      const prevGen = generation;
      generation = renewalRow.pending_enrollment_generation;
      keyRegistration = {
        registration_proof: body.p_registration_proof,
        public_encryption_key: body.p_public_encryption_key,
        public_key_fingerprint: body.p_public_key_fingerprint,
        encryption_key_version: 1,
        encryption_key_registered_at: new Date().toISOString(),
      };
      renewalRow = { ...renewalRow, status: 'confirmed' };
      // Simulate Phase 5.5C and Phase 6.2 triggers firing on generation rotation.
      activeReleaseEnvelopes = activeReleaseEnvelopes.map((env) => ({ ...env, status: 'retired' }));
      accountLinks = accountLinks.filter((link) => link.enrollment_generation === generation);
      return respond({
        renewal_id: renewalRow.id,
        previous_enrollment_generation: prevGen,
        id: beneficiaryId,
        owner_id: ownerId,
        vault_id: vaultId,
        wallet_address: storedWallet,
        enrollment_generation: generation,
        ...keyRegistration,
      });
    }
    if (registrationSupported && url.pathname.endsWith('/activity_events') && request.method() === 'POST') {
      const event = request.postDataJSON();
      activities.push(event);
      return respond({ ...event, id: crypto.randomUUID(), created_at: new Date().toISOString() });
    }
    assert.equal(request.method(), 'GET');
    if (url.pathname.endsWith('/vaults')) return respond([{
      id: vaultId, owner_id: ownerId, on_chain_vault_id: onChainVaultId, chain_id: 31337,
      contract_address: AEVUM_VAULT_DEFAULT_ADDRESS, checkin_interval_days: 90, grace_period_days: 14,
    }]);
    if (url.pathname.endsWith('/vault_beneficiaries')) return respond([{
      id: beneficiaryId, owner_id: ownerId, vault_id: vaultId, name: 'Synthetic Beneficiary',
      email: 'beneficiary@example.invalid', wallet_address: storedWallet, is_synced_on_chain: true, status: 'Invitation sent',
      ...(registrationSupported && { enrollment_generation: generation, registration_proof: null,
        public_encryption_key: null, public_key_fingerprint: null, encryption_key_version: null,
        encryption_key_registered_at: null, ...keyRegistration }),
    }]);
    return respond([]);
  });

  await context.exposeBinding('mockEnrollmentRpc', async (_, method, params) => {
    if (failRpcTemporarily && method === 'eth_getBlockByNumber') {
      throw new Error('ECONNREFUSED');
    }
    if (method === 'eth_getBlockByNumber') {
      const block = params[0] === 'latest' ? (changedOnChain ? 19 : chainLatestBlock) : Number(params[0]);
      if (params[0] !== 'latest' && block > chainLatestBlock) return null;
      const hash = blockHashOverride && params[0] !== 'latest' ? blockHashOverride : id(`synthetic browser block ${block}`);
      return { number: toQuantity(block), hash };
    }
    if (method === 'eth_getLogs') {
      assert.equal(params[0].topics[1], onChainVaultId);
      return changedOnChain ? [{}, {}] : [];
    }
    if (method === 'eth_call') {
      assert.equal(params[0].to, AEVUM_VAULT_DEFAULT_ADDRESS.toLowerCase());
      const { name, args } = abi.parseTransaction({ data: params[0].data });
      assert.equal(args[0], onChainVaultId);
      const result = {
        getVault: [[owner.address, 1, recovered, liveBeneficiary, 1, 100, 100, 0]],
        getVaultStatus: [recovered ? 3 : 0], getDeadlines: [101, 201],
      };
      return abi.encodeFunctionResult(name, result[name]);
    }
    assert.equal(method, 'eth_signTypedData_v4');
    const wallet = [owner, beneficiary].find(entry => entry.address === params[0]);
    assert.ok(wallet);
    const payload = JSON.parse(params[1]);
    assert.ok(!params[1].includes(passphrase));
    signed.push(payload.primaryType);
    if (signingGate) {
      signingGate.started.resolve();
      await signingGate.release.promise;
      signingGate = undefined;
    }
    return sign(wallet, payload);
  });
  await context.addInitScript(({ ownerAddress, beneficiaryAddress }) => {
    const events = new Map();
    let address = location.pathname === '/enroll' ? beneficiaryAddress : ownerAddress;
    let chain = '0x7a69';
    let allowed = location.pathname !== '/enroll';
    function emit(event, value) {
      for (const listener of events.get(event) ?? []) listener(value);
    }
    window.ethereum = {
      isMetaMask: true,
      request: async ({ method, params }) => {
        if (method === 'eth_chainId') return chain;
        if (method === 'eth_accounts') return allowed ? [address] : [];
        if (method === 'eth_requestAccounts') {
          if (!allowed) {
            allowed = true;
            emit('accountsChanged', [address]);
          }
          return [address];
        }
        return window.mockEnrollmentRpc(method, params);
      },
      on(event, listener) {
        if (!events.has(event)) events.set(event, new Set());
        events.get(event).add(listener);
      },
      removeListener(event, listener) { events.get(event)?.delete(listener); },
    };
    window.changeEnrollmentWallet = (next) => {
      if (next.address) { address = next.address; emit('accountsChanged', [address]); }
      if (next.chain) { chain = next.chain; emit('chainChanged', chain); }
    };
  }, { ownerAddress: owner.address, beneficiaryAddress: beneficiary.address });

  const button = (name) => page.getByRole('button', { name, exact: true });
  const alert = (text) => page.getByRole('alert').filter({ hasText: text });
  const changeWallet = (next) => page.evaluate(next => window.changeEnrollmentWallet(next), next);
  const enterPhrase = async (text) => page.getByLabel('Recovery passphrase', { exact: true }).fill(text);
  const connect = () => button('Connect beneficiary wallet').click();
  const snapshotStorage = () => page.evaluate(async () => ({
    local: { ...localStorage }, session: { ...sessionStorage }, db: await indexedDB.databases(),
  }));
  const syntheticInvitation = await createEnrollmentInvitation({
    chainId: 31337, contractAddress: AEVUM_VAULT_DEFAULT_ADDRESS, vaultId: onChainVaultId,
    owner: owner.address, beneficiary: beneficiary.address,
  }, payload => sign(owner, payload));
  const syntheticLink = enrollmentLink(syntheticInvitation, base);
  let link;
  let file;

  await t.test('standalone route works signed out and rejects an invalid link', async () => {
    await page.goto('/enroll#invitation=%2');
    await alert(/malformed/).waitFor();
    assert.equal(await button('Connect beneficiary wallet').count(), 0);
    await page.goto(syntheticLink);
    await connect();
    await page.getByRole('heading', { name: 'Create a recovery passphrase' }).waitFor();
    assert.deepEqual(await snapshotStorage(), { local: {}, session: {}, db: [] });
    assert.deepEqual(remote, []);
  });

  await t.test('owner signs and copies a public link only after the stored and live identity checks', async () => {
    await page.goto('/beneficiaries');
    await page.waitForURL('**/login');
    await page.getByLabel('Email address').fill('owner@example.invalid');
    await page.getByLabel('Password', { exact: true }).fill('synthetic owner password');
    await button('Sign in').click();
    await page.getByRole('link', { name: 'Beneficiaries', exact: true }).first().click();
    await page.getByRole('heading', { name: 'Synthetic Beneficiary' }).waitFor();
    const create = button('Create enrollment invitation');
    storedWallet = stranger.address;
    await create.click();
    await alert(/saved beneficiary wallet changed/).waitFor();
    storedWallet = beneficiary.address;
    await changeWallet({ address: stranger.address });
    await create.click();
    await alert(/on-chain vault owner wallet/).waitFor();
    assert.deepEqual(signed, []);
    await changeWallet({ address: owner.address });
    await create.click();
    link = await page.getByLabel('Enrollment link').inputValue();
    assert.equal(readEnrollmentLink(new URL(link).hash).beneficiary, beneficiary.address);
    assert.ok(!decodeURIComponent(link).includes('@example.invalid'));
    await button('Copy link').click();
    await page.getByText('Link copied.').waitFor();
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), link);
    assert.deepEqual(signed, ['EnrollmentInvitation']);
    assert.equal(remote.filter(([method]) => !['GET', 'OPTIONS'].includes(method)).length, 1);
  });

  assert.ok(link, 'Owner invitation is required to continue the browser flow');

  await t.test('rejects wrong networks, wrong accounts, changed beneficiaries and recovered vaults', async () => {
    const requests = remote.length;
    await page.goto(link);
    await changeWallet({ chain: '0x1' });
    await connect();
    await alert(/chain ID 31337/).waitFor();
    await changeWallet({ chain: '0x7a69', address: stranger.address });
    await connect();
    await alert(/wallet designated/).waitFor();
    await changeWallet({ address: beneficiary.address });
    liveBeneficiary = stranger.address;
    await connect();
    await alert(/current on-chain designation/).waitFor();
    liveBeneficiary = beneficiary.address;
    recovered = true;
    await connect();
    await alert(/already been recovered/).waitFor();
    recovered = false;
    assert.equal(remote.length, requests);
  });

  await t.test('account switching cancels a pending signed kit and clears the form', async () => {
    await connect();
    await enterPhrase('short');
    await page.getByLabel('Confirm recovery passphrase').fill('short');
    await page.getByRole('checkbox').check();
    await button('Generate recovery kit').click();
    await alert(/at least 12 characters/).waitFor();
    await enterPhrase(passphrase);
    await page.getByLabel('Confirm recovery passphrase').fill(passphrase);
    await button('Show passphrase').click();
    assert.equal(await page.getByLabel('Recovery passphrase', { exact: true }).getAttribute('type'), 'text');
    signingGate = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    await button('Generate recovery kit').click();
    await signingGate.started.promise;
    await changeWallet({ address: stranger.address });
    signingGate.release.resolve();
    await alert(/Wallet or network changed/).waitFor();
    assert.equal(await button('Download recovery kit').count(), 0);
    await changeWallet({ address: beneficiary.address });
    await connect();
    assert.equal(await page.getByLabel('Recovery passphrase', { exact: true }).inputValue(), '');
  });

  await t.test('downloads encrypted JSON and verifies the selected file without changing owner storage', async () => {
    const storage = await snapshotStorage();
    const requests = remote.length;
    assert.match(JSON.stringify(storage.local), /synthetic-owner/);
    await enterPhrase(passphrase);
    await page.getByLabel('Confirm recovery passphrase').fill(passphrase);
    await page.getByRole('checkbox').check();
    await button('Generate recovery kit').click();
    const downloadEvent = page.waitForEvent('download');
    await button('Download recovery kit').click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), 'aevum-recovery-kit.json');
    file = await readFile(await download.path());
    const kit = JSON.parse(file);
    assert.match(kit.encryptedKit.encryptedPrivateKey, /^[\dA-Za-z+/=]+$/);
    assert.equal(kit.proof.invitation.vaultId, onChainVaultId);
    assert.ok(!file.includes(passphrase));
    const select = () => page.getByLabel('Recovery kit file').setInputFiles({
      name: 'aevum-recovery-kit.json', mimeType: 'application/json', buffer: file,
    });
    await select();
    await enterPhrase('incorrect synthetic passphrase');
    await button('Verify recovery kit').click();
    await alert(/Could not verify/).waitFor();
    const signCount = signed.length;
    await select();
    await enterPhrase(passphrase);
    await button('Verify recovery kit').click();
    await page.getByRole('heading', { name: 'Recovery kit verified' }).waitFor();
    assert.equal(signed.length, signCount);
    assert.deepEqual(await snapshotStorage(), storage);
    assert.equal(remote.length, requests);
  });

  await t.test('imports the same kit after refresh without generating a new keypair or signing', async () => {
    const requests = remote.length;
    const signCount = signed.length;
    await page.reload();
    await connect();
    await button('Verify an existing kit').click();
    await page.getByLabel('Recovery kit file').setInputFiles({
      name: 'aevum-recovery-kit.json', mimeType: 'application/json', buffer: file,
    });
    await enterPhrase(passphrase);
    await button('Verify recovery kit').click();
    await page.getByRole('heading', { name: 'Recovery kit verified' }).waitFor();
    assert.equal(signed.length, signCount);
    assert.equal(remote.length, requests);
    assert.deepEqual(errors, []);
  });

  await t.test('creates a public registration file from the existing kit under a current invitation', async () => {
    registrationSupported = true;
    await page.goto('/beneficiaries');
    await page.getByText('Awaiting beneficiary registration.').waitFor();
    await button('Create enrollment invitation').click();
    const registrationLink = await page.getByLabel('Enrollment link').inputValue();
    assert.equal(readEnrollmentLink(new URL(registrationLink).hash).version, 2);
    const ownerRequests = remote.length;
    await page.goto(registrationLink);
    await connect();
    await button('Verify an existing kit').click();
    await page.getByLabel('Recovery kit file').setInputFiles({
      name: 'aevum-recovery-kit.json', mimeType: 'application/json', buffer: file,
    });
    await enterPhrase(passphrase);
    await button('Verify recovery kit').click();
    await page.getByRole('heading', { name: 'Recovery kit verified' }).waitFor();
    const downloadEvent = page.waitForEvent('download');
    await button('Create registration file').click();
    const download = await downloadEvent;
    assert.equal(download.suggestedFilename(), 'aevum-beneficiary-registration.json');
    registrationFile = await readFile(await download.path());
    receipt = JSON.parse(registrationFile);
    assert.equal(receipt.purpose, 'beneficiary-public-key-registration');
    assert.ok(!registrationFile.includes(passphrase));
    assert.ok(!registrationFile.includes(JSON.parse(file).encryptedKit.encryptedPrivateKey));
    assert.equal(remote.length, ownerRequests);
  });

  assert.ok(registrationFile, 'A signed public registration is required to continue');
  const importRegistration = () => page.getByLabel('Registration JSON file').setInputFiles({
    name: 'aevum-beneficiary-registration.json', mimeType: 'application/json', buffer: registrationFile,
  });
  const ready = page.getByRole('heading', { name: 'Registration ready for confirmation' });

  await t.test('rejects stale generations, restored on-chain designations, and recovered vaults', async () => {
    await page.goto('/beneficiaries');
    await button('Import registration').waitFor();
    const original = generation;
    generation = crypto.randomUUID();
    await importRegistration();
    await alert(/superseded/).waitFor();
    generation = original;
    liveBeneficiary = stranger.address;
    await importRegistration();
    await alert(/current on-chain designation/).waitFor();
    liveBeneficiary = beneficiary.address;
    changedOnChain = true;
    await importRegistration();
    await alert(/on-chain beneficiary designation changed/).waitFor();
    changedOnChain = false;
    recovered = true;
    await importRegistration();
    await alert(/already been recovered/).waitFor();
    recovered = false;
    assert.equal(registrationWrites, 0);
  });

  await t.test('requires confirmation, cancels on wallet changes, and verifies saved proof after reload', async () => {
    await importRegistration();
    await ready.waitFor();
    assert.equal(registrationWrites, 0);
    await changeWallet({ address: stranger.address });
    await ready.waitFor({ state: 'hidden' });
    assert.equal(registrationWrites, 0);
    await changeWallet({ address: owner.address });
    await importRegistration();
    await ready.waitFor();
    await page.getByText(receipt.publicKeyFingerprint, { exact: true }).waitFor();
    await button('Confirm registration').click();
    await page.getByText('Encryption key registered', { exact: true }).waitFor();
    await page.getByText('Shared asset key synchronization pending.').waitFor();
    assert.equal(registrationWrites, 1);
    assert.deepEqual(keyRegistration.registration_proof, receipt);
    await page.reload();
    await page.getByText('Encryption key registered', { exact: true }).waitFor();
    await importRegistration();
    await ready.waitFor();
    await button('Confirm registration').click();
    await page.getByText('Encryption key registered', { exact: true }).waitFor();
    assert.equal(registrationWrites, 1);
    assert.equal(activities.length, 1);
    const activity = JSON.stringify(activities[0]);
    assert.ok(!activity.includes(receipt.publicKeyFingerprint) && !activity.includes(beneficiary.address));
  });

  await t.test('logout discards the pending confirmation without another write', async () => {
    await importRegistration();
    await ready.waitFor();
    await page.getByRole('button', { name: /owner/i }).filter({ hasText: /owner/i }).last().click();
    await page.getByRole('menuitem', { name: 'Log out' }).click();
    await page.waitForURL('**/login');
    assert.equal(await ready.count(), 0);
    assert.equal(registrationWrites, 1);
    assert.deepEqual(errors, []);
  });

  await t.test('classifies Hardhat reset checkpoint failures and completes two-stage renewal keeping the existing kit', async () => {
    activeReleaseEnvelopes = [{ id: crypto.randomUUID(), enrollment_generation: generation, status: 'active' }];
    accountLinks = [{ id: crypto.randomUUID(), enrollment_generation: generation }];
    const oldGeneration = generation;
    const oldReceiptBuffer = registrationFile;

    await page.getByLabel('Email address').fill('owner@example.invalid');
    await page.getByLabel('Password', { exact: true }).fill('synthetic owner password');
    await button('Sign in').click();
    await page.getByRole('link', { name: 'Beneficiaries', exact: true }).first().click();

    // 1. Simulate temporary RPC failure -> must NOT blame Hardhat reset
    failRpcTemporarily = true;
    await page.reload();
    await page.getByText('Network or RPC temporarily unavailable').waitFor();
    assert.equal(await page.getByText(/reset/i).count(), 0);
    failRpcTemporarily = false;

    // 2. Simulate Hardhat reset where stored block (17) > latest block (3)
    chainLatestBlock = 3;
    await button('Retry').click();
    await page.getByText('Historical enrollment checkpoint unavailable').waitFor();
    await page.getByText(/block 17.*block 3/i).waitFor();
    await page.getByText(/not been cleared/i).waitFor();
    assert.equal(generation, oldGeneration);

    // 3. Start renewal -> cancel preserves existing registration, release envelope, and account link
    await button('Start registration renewal').click();
    await page.getByRole('heading', { name: 'Registration renewal pending' }).waitFor();
    await button('Cancel renewal').click();
    await page.getByText(/existing registration was not modified/i).waitFor();
    assert.equal(generation, oldGeneration);
    assert.equal(activeReleaseEnvelopes[0].status, 'active');
    assert.equal(accountLinks.length, 1);

    // 4. Start renewal again -> create renewal invitation -> beneficiary reuses existing recovery kit
    await button('Start registration renewal').click();
    await page.getByRole('heading', { name: 'Registration renewal pending' }).waitFor();
    await button('Create renewal invitation').click();
    const renewalLink = await page.getByLabel('Renewal enrollment link').inputValue();
    assert.equal(readEnrollmentLink(new URL(renewalLink).hash).version, 2);

    // 5. Old registration replay is rejected against the pending renewal generation
    await page.getByLabel('Renewed registration JSON file').setInputFiles({
      name: 'old-registration.json', mimeType: 'application/json', buffer: oldReceiptBuffer,
    });
    await alert(/previous enrollment generation/i).waitFor();

    // 6. Beneficiary opens renewal link and reuses the EXACT existing kit + passphrase
    await page.goto(renewalLink);
    await connect();
    await button('Verify an existing kit').click();
    await page.getByLabel('Recovery kit file').setInputFiles({
      name: 'aevum-recovery-kit.json', mimeType: 'application/json', buffer: file,
    });
    await enterPhrase(passphrase);
    await button('Verify recovery kit').click();
    await page.getByRole('heading', { name: 'Recovery kit verified' }).waitFor();
    const downloadEvent = page.waitForEvent('download');
    await button('Create registration file').click();
    const download = await downloadEvent;
    const renewedFile = await readFile(await download.path());
    const renewedReceipt = JSON.parse(renewedFile);
    assert.equal(renewedReceipt.publicKeyFingerprint, receipt.publicKeyFingerprint);
    assert.notEqual(renewedReceipt.invitation.enrollmentGeneration, oldGeneration);

    // 7. Owner imports renewed registration, reviews matching fingerprint, confirms renewal
    await page.goto('/beneficiaries');
    await page.getByRole('heading', { name: 'Registration renewal pending' }).waitFor();
    await page.getByLabel('Renewed registration JSON file').setInputFiles({
      name: 'renewed-registration.json', mimeType: 'application/json', buffer: renewedFile,
    });
    await page.getByRole('heading', { name: 'Renewal ready for confirmation' }).waitFor();
    await page.getByText(/Matches the existing registered encryption key/).waitFor();
    await button('Confirm renewal').click();
    await page.getByText('Encryption key registered', { exact: true }).waitFor();

    // Verify generation rotated, old release envelope retired, old account link removed, key preserved
    assert.equal(generation, renewedReceipt.invitation.enrollmentGeneration);
    assert.notEqual(generation, oldGeneration);
    assert.equal(keyRegistration.public_key_fingerprint, receipt.publicKeyFingerprint);
    assert.equal(activeReleaseEnvelopes[0].status, 'retired');
    assert.equal(accountLinks.length, 0);
    assert.deepEqual(errors, []);
  });
});
