import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';
import { createOwnerKey } from '../src/crypto/index.ts';
import { serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';
import { DEFAULT_CHECK_IN_INTERVAL_DAYS, DEFAULT_GRACE_PERIOD_DAYS } from '../src/config/recoveryConfig.ts';

const phrase = 'synthetic isolation passphrase';
const A = account('First', 90, 45, '1');
const B = account('Second', 365, 60, '2');

function account(name, interval, grace, digit) {
  return {
    name, id: crypto.randomUUID(), vault: crypto.randomUUID(),
    email: name.toLowerCase() + '@example.invalid', interval, grace,
    contract: '0x' + digit.repeat(40), date: '2025-01-0' + digit + 'T12:00:00.000Z',
  };
}

function assertScope(render) {
  const owner = [A, B].find(account => account.id === render.owner);
  assert.ok(!render.owner || owner);
  if (!render.ready) {
    assert.equal(render.vaultId, null);
    assert.equal(render.hasVault, false);
    assert.equal(render.beneficiary, null);
    assert.deepEqual(render.assets, []);
    assert.deepEqual(render.visibleAssets, []);
    assert.deepEqual(render.activity, []);
    assert.equal(render.checkIns, 0);
    assert.equal(render.lastCheckIn, null);
    assert.deepEqual(render.schedule, [DEFAULT_CHECK_IN_INTERVAL_DAYS, DEFAULT_GRACE_PERIOD_DAYS]);
    assert.equal(render.dismissed, false);
    assert.equal(render.contract, null);
    assert.notEqual(render.encryption, 'unlocked');
    return;
  }
  assert.ok(owner);
  assert.equal(render.hasVault, true);
  assert.equal(render.vaultId, owner.vault);
  assert.deepEqual(render.assets, [owner.name + ' asset']);
  assert.deepEqual(render.visibleAssets, render.assets);
  assert.equal(render.beneficiary, owner.name + ' beneficiary');
  assert.deepEqual(render.activity, [owner.name + ' activity']);
  assert.equal(render.checkIns, 1);
  assert.equal(render.lastCheckIn, owner.date);
  assert.deepEqual(render.schedule, [owner.interval, owner.grace]);
  assert.equal(render.dismissed, true);
  assert.equal(render.contract, owner.contract);
}

test('vault state is scoped to the authenticated account on every render', { timeout: 90_000 }, async t => {
  const { record } = await createOwnerKey(phrase);
  const ownerColumns = serializeOwnerKeyRecord(record, A.date);
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envFile: false, logLevel: 'error',
    cacheDir: 'node_modules/.vite-isolation-tests',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
    },
    server: { host: '127.0.0.1', port: 5274, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());
  const base = new URL(server.resolvedUrls.local[0]).origin;
  assert.equal(new URL(base).port, '5274');
  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined;
  const browser = await chromium.launch({ channel, headless: true,
    args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', baseURL: base });
  const page = await context.newPage();
  page.setDefaultTimeout(15_000);
  let delayedAssets;
  let vaultReads = 0;

  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base) {
      if (url.pathname !== '/account-isolation-fixture') return route.continue();
      const body = await server.transformIndexHtml(url.pathname,
        '<div id="root"></div><script type="module" src="/browser/accountIsolation.fixture.tsx"></script>');
      return route.fulfill({ contentType: 'text/html', body });
    }
    if (url.hostname !== 'synthetic.invalid') return route.abort();
    const respond = json => route.fulfill({ json });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': base, 'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST',
    } });
    if (url.pathname === '/auth/v1/logout') return route.fulfill({ status: 204 });
    if (url.pathname === '/auth/v1/token') {
      const refresh = url.searchParams.get('grant_type') === 'refresh_token';
      const identity = [A, B].find(owner => refresh ? request.postDataJSON().refresh_token === owner.id
        : request.postDataJSON().email === owner.email);
      assert.ok(identity);
      return respond({
        access_token: refresh ? 'synthetic-refreshed' : 'synthetic-' + identity.name,
        refresh_token: identity.id, token_type: 'bearer', expires_in: 3600,
        user: { id: identity.id, email: identity.email },
      });
    }
    assert.equal(request.method(), 'GET');
    const owner = [A, B].find(account => url.searchParams.get('owner_id') === 'eq.' + account.id);
    assert.ok(owner);
    switch (url.pathname) {
      case '/rest/v1/vaults': {
        const vault = {
          ...ownerColumns, owner_id: owner.id, id: owner.vault,
          contract_address: owner.contract, checkin_interval_days: owner.interval,
          grace_period_days: owner.grace, checklist_dismissed: true, last_checkin_at: owner.date,
        };
        if (request.headers().accept?.includes('object')) return respond(vault);
        vaultReads++;
        return respond([vault]);
      }
      case '/rest/v1/assets': {
        let title = owner.name + ' asset';
        if (owner === A && delayedAssets) {
          const pending = delayedAssets;
          delayedAssets = undefined;
          pending.started.resolve();
          await pending.release.promise;
          title = 'Stale asset from previous lookup';
        }
        return respond([{ id: owner.id, title, encryption_version: null, encrypted_metadata: null }]);
      }
      case '/rest/v1/vault_beneficiaries':
        return respond([{ name: owner.name + ' beneficiary' }]);
      case '/rest/v1/vault_check_ins':
        return respond([{ checked_in_at: owner.date }]);
      case '/rest/v1/activity_events':
        return respond([{ id: owner.id, title: owner.name + ' activity', created_at: owner.date }]);
      default:
        return route.abort();
    }
  });

  const signIn = async owner => {
    const result = await page.evaluate(email => window.isolationProbe.signIn(email), owner.email);
    assert.equal(result.error, null);
  };
  const current = () => page.evaluate(() => window.isolationProbe.renders.at(-1));
  const history = () => page.evaluate(() => window.isolationProbe.renders);
  const waitForOwner = (owner, ready = true) => page.waitForFunction(({ id, ready }) => {
    const state = window.isolationProbe?.renders.at(-1);
    return state?.owner === id && !state.authLoading && state.ready === ready;
  }, { id: owner?.id ?? null, ready });
  const flush = () => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));

  await page.goto('/account-isolation-fixture', { waitUntil: 'domcontentloaded', timeout: 30_000 });
  await waitForOwner(null, false);
  await signIn(A);
  await waitForOwner(A);

  await t.test('direct switch exposes empty state before the new owner resolves', async () => {
    const start = (await history()).length;
    await signIn(B);
    await waitForOwner(B);
    const render = (await history()).slice(start).find(state => state.owner === B.id);
    assert.equal(render.loading, true);
    assert.equal(render.ready, false);
    assertScope(render);
    assertScope(await current());
  });

  await t.test('logout clears all owner data before a subsequent login', async () => {
    const start = (await history()).length;
    assert.equal((await page.evaluate(() => window.isolationProbe.signOut())).error, null);
    await waitForOwner(null, false);
    assertScope((await history()).slice(start).find(state => state.owner === null));
    await signIn(A);
    await waitForOwner(A);
    assertScope(await current());
  });

  await t.test('late previous-owner data is discarded even after switching back', async () => {
    const pending = { started: Promise.withResolvers(), release: Promise.withResolvers() };
    delayedAssets = pending;
    await page.evaluate(() => window.isolationProbe.retry());
    await pending.started.promise;
    let previousResponse;
    try {
      await signIn(B);
      await waitForOwner(B);
      await signIn(A);
      await waitForOwner(A);
      previousResponse = page.waitForResponse(response => new URL(response.url()).pathname === '/rest/v1/assets');
    } finally {
      pending.release.resolve();
    }
    assert.equal(await (await previousResponse).finished(), null);
    await flush();
    assertScope(await current());
  });

  await t.test('same-user token refresh keeps loaded vault data and unlock state', async () => {
    await page.getByRole('button', { name: 'Open vault passphrase' }).click();
    await page.locator('#vault-phrase').fill(phrase);
    await page.locator('dialog button[type=submit]').click();
    await page.waitForFunction(() => window.isolationProbe.renders.at(-1).encryption === 'unlocked');
    const before = vaultReads;
    const start = (await history()).length;
    assert.equal(await page.evaluate(() => window.isolationProbe.refresh()), true);
    await page.waitForFunction(() => window.isolationProbe.renders.at(-1).refreshed);
    await flush();
    assert.equal(vaultReads, before);
    for (const render of (await history()).slice(start)) {
      assert.equal(render.owner, A.id);
      assert.equal(render.ready, true);
      assert.equal(render.encryption, 'unlocked');
    }
  });

  for (const render of await history()) assertScope(render);
});
