import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { createServer } from 'vite';

const owner = crypto.randomUUID();
const user = { id: owner, email: 'owner@example.invalid', user_metadata: { full_name: 'Synthetic Owner' } };
const phrase = 'synthetic vault phrase only';
const cid = 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra';

test('encrypted creation in a browser with isolated network boundaries', { timeout: 90000 }, async t => {
  const server = await createServer({
    root: fileURLToPath(new URL('../', import.meta.url)), envFile: false, logLevel: 'error',
    cacheDir: 'node_modules/.vite-browser-tests',
    define: {
      'import.meta.env.VITE_SUPABASE_URL': JSON.stringify('https://synthetic.invalid'),
      'import.meta.env.VITE_SUPABASE_ANON_KEY': JSON.stringify('sb_publishable_synthetic'),
    },
    server: { host: '127.0.0.1', port: 5273, hmr: false, watch: null },
  });
  await server.listen();
  t.after(() => server.close());
  const base = new URL(server.resolvedUrls.local[0]).origin;
  const channel = existsSync('C:/Program Files/Google/Chrome/Application/chrome.exe') ? 'chrome' :
    existsSync('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe') ? 'msedge' : undefined;
  const browser = await chromium.launch({ channel, headless: true, args: ['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'] });
  t.after(() => browser.close());
  const context = await browser.newContext({ serviceWorkers: 'block', baseURL: base });
  const page = await context.newPage();
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.name));
  const vault = {
    owner_id: owner, id: crypto.randomUUID(), encryption_version: null, owner_key_record: null,
    encryption_enabled_at: null, checkin_interval_days: 90, grace_period_days: 14,
  };
  const rows = [];
  const events = [];
  const uploads = [];
  let rejectInsert = true;
  let grant;
  let fileSize;
  let transfer = Promise.withResolvers();
  let started = Promise.withResolvers();
  const beneficiary = crypto.randomUUID();
  // Every remote request is intercepted. No real session or Pinata endpoint is used.
  await context.route('**/*', async route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === base) return route.continue();
    const respond = (json, status = 200) => route.fulfill({ status, json });
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: {
      'access-control-allow-origin': base, 'access-control-allow-headers': request.headers()['access-control-request-headers'] ?? '*',
      'access-control-allow-methods': 'GET, POST, PATCH, DELETE',
    } });
    if (url.hostname === 'uploads.pinata.cloud') {
      uploads.push({ headers: request.headers(), data: request.postDataBuffer() });
      started.resolve();
      await transfer.promise;
      return respond({ data: { cid, size: fileSize, network: 'public' } });
    }
    if (url.hostname !== 'synthetic.invalid') return route.abort();
    if (url.pathname === '/auth/v1/token') {
      return respond({ access_token: 'synthetic', refresh_token: 'synthetic-refresh', user,
        token_type: 'bearer', expires_in: 3600 });
    }
    if (url.pathname === '/auth/v1/user') return respond(user);
    if (url.pathname === '/functions/v1/pinata-signed-upload') {
      fileSize = request.postDataJSON().ciphertextSizeBytes;
      grant = crypto.randomUUID() + '.enc';
      return respond({
        signedUploadUrl: 'https://uploads.pinata.cloud/v3/files/' + crypto.randomUUID() + '?X-Signature=synthetic',
        uploadFileName: grant, expiresAt: new Date(Date.now() + 55000).toISOString(),
      });
    }
    if (!url.pathname.startsWith('/rest/v1/')) return route.abort();
    const table = url.pathname.split('/').at(-1);
    if (table === 'vaults') {
      if (request.method() === 'PATCH') Object.assign(vault, request.postDataJSON());
      return respond(request.headers().accept?.includes('object') ? vault : [vault]);
    }
    if (table === 'assets') {
      if (request.method() === 'POST') {
        if (rejectInsert) return respond({ message: 'private database failure' }, 400);
        const saved = { ...request.postDataJSON(), updated_at: new Date().toISOString() };
        rows.unshift(saved);
        return respond(saved);
      }
      return respond(rows.filter(row => !url.searchParams.has('id') || 'eq.' + row.id === url.searchParams.get('id')));
    }
    if (table === 'activity_events') {
      if (request.method() === 'POST') {
        const saved = { ...request.postDataJSON(), id: crypto.randomUUID(), created_at: new Date().toISOString() };
        events.push(saved);
        return respond(saved);
      }
      return respond(events);
    }
    if (table === 'vault_beneficiaries' && request.method() === 'POST') {
      return respond({ ...request.postDataJSON(), id: beneficiary });
    }
    return respond([]);
  });

  const click = name => page.getByRole('button', { name, exact: true }).click();
  const see = text => page.getByText(text).first().waitFor();
  const unlock = async () => {
    await click('Unlock vault');
    await page.locator('#vault-phrase').fill(phrase);
    await page.locator('dialog button[type=submit]').click();
  };
  await page.goto('/login');
  await page.locator('#login-email').fill(user.email);
  await page.locator('#login-password').fill('synthetic-only');
  await page.locator('button[type=submit]').click();
  await page.waitForURL(base + '/').catch(async () => {
    t.diagnostic('Login form state: ' + await page.locator('button[type=submit]').count() + ' / ' + errors.join(','));
    throw new Error('Synthetic login failed');
  });
  await page.getByRole('link', { name: 'Add an asset', exact: true }).first().click();
  await click('Set up encryption');
  await page.locator('#vault-phrase').fill(phrase);
  await page.locator('#vault-repeat').fill(phrase);
  await page.locator('dialog input[type=checkbox]').check();
  await page.locator('dialog button[type=submit]').click();
  await page.locator('#asset-title').waitFor();

  await t.test('title, missing file, invalid selection and drag-and-drop', async () => {
    await click('Save asset');
    await see('Please enter a title');
    await page.locator('#asset-title').fill('Synthetic file title');
    await page.locator('#asset-desc').fill('Synthetic private description');
    await click('Save asset');
    await see('Choose a file or switch');
    const chooser = page.locator('input[type=file]');
    await chooser.setInputFiles({ name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) });
    await see('not empty');
    await chooser.setInputFiles({ name: 'wrong.png', mimeType: 'text/plain', buffer: Buffer.from('test') });
    await see('matching file type');
    await chooser.setInputFiles({ name: 'selected.txt', mimeType: 'text/plain', buffer: Buffer.from('test') });
    await see('selected.txt');
    await page.getByText('selected.txt').evaluate(el => {
      const dataTransfer = new DataTransfer();
      dataTransfer.items.add(new File(['Synthetic file contents'], 'dropped.txt', { type: 'text/plain' }));
      el.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    });
    await see('dropped.txt');
    assert.equal(uploads.length, 0);
  });

  await t.test('upload stage, disabled buttons, failed insert and submission retry without another upload', async () => {
    await click('Save asset');
    await see('Uploading encrypted file');
    assert.ok(await page.getByRole('button', { name: 'Save as draft' }).isDisabled());
    await started.promise;
    assert.equal(uploads.length, 1);
    const { data, headers } = uploads[0];
    assert.match(headers['content-type'], /^multipart\/form-data; boundary=/);
    assert.ok(!headers.authorization && !headers.apikey);
    assert.ok(data.includes(grant) && data.includes('application/octet-stream'));
    for (const secret of ['dropped.txt', 'Synthetic file contents', 'Synthetic file title']) assert.ok(!data.includes(secret));
    transfer.resolve();
    await see('Retry saving without uploading');
    await see('dropped.txt');
    assert.equal(rows.length, 0);
    rejectInsert = false;
    await click('Retry saving');
    await page.waitForURL('**/vault');
    await see('Completed · Encrypted asset saved.');
    assert.equal(rows.length, 1);
    assert.equal(rows[0].recovery_status, 'secured');
    assert.equal(uploads.length, 1);
  });

  await t.test('read-only decrypted file details, pending status, lock, reload and unlock', async () => {
    await see('Synthetic file title');
    await see('Synthetic private description');
    await see('dropped.txt');
    await see('Key pending');
    assert.equal(await page.getByRole('button', { name: 'Delete' }).count(), 0);
    await click('Lock vault');
    await see('Unlock your vault to view encrypted details');
    assert.doesNotMatch(await page.locator('body').innerText(), /Synthetic file title|dropped.txt|Synthetic private description/);
    await page.reload();
    await see('Unlock your vault to view encrypted details');
    await unlock();
    await see('Synthetic file title');
  });

  await t.test('mobile instruction draft, no upload and generic activity', async () => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.getByRole('link', { name: 'Add an asset', exact: true }).first().click();
    await page.locator('#asset-title').fill('Draft example');
    await page.getByRole('tab', { name: 'Write an instruction' }).click();
    await page.getByLabel('Instruction', { exact: true }).fill('Synthetic draft instructions');
    await click('Save as draft');
    await page.waitForURL('**/vault');
    await see('Draft example');
    await see('Synthetic draft instructions');
    await see('Draft · Encrypted instruction');
    assert.equal(uploads.length, 1);
    assert.equal(rows[0].storage_status, 'metadata_only');
    assert.ok(rows[0].is_draft);
    assert.equal(rows[0].recovery_status, 'draft');
    assert.deepEqual(events.map(event => event.title), ['Encrypted asset added', 'Encrypted draft saved']);
    assert.doesNotMatch(JSON.stringify(events), /Synthetic|dropped.txt|Draft example/);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  });

  await page.setViewportSize({ width: 1280, height: 850 });
  const visit = name => page.getByRole('link', { name, exact: true }).first().click();
  await t.test('overview shows encrypted types and sharing intent without granting access', async () => {
    await visit('Overview');
    await see('Draft example');
    await see('Beneficiary key pending');
    await see('Encrypted · IPFS file');
  });

  await t.test('beneficiary invitation, resend and removal activity exclude identifying fields', async () => {
    await visit('Beneficiaries');
    await page.locator('#ben-name-inline').fill('Recipient Example');
    await page.locator('#ben-email-inline').fill('recipient@example.invalid');
    await page.locator('#ben-note-inline').fill('Private invitation text');
    await page.locator('main input[type=checkbox]').check();
    for (const action of ['Send invitation', 'Resend invitation', 'Remove']) {
      const saved = page.waitForResponse(r => new URL(r.url()).pathname === '/rest/v1/activity_events' && r.request().method() === 'POST');
      await click(action);
      await saved;
    }
    assert.deepEqual(events.slice(-3).map(e => e.title), [
      'Beneficiary invitation sent', 'Beneficiary invitation resent', 'Beneficiary removed',
    ]);
    assert.doesNotMatch(JSON.stringify(events), /Recipient|@example|Private invitation/);
  });

  await t.test('lock during a pending upload unmounts the form without adding an asset', async () => {
    await visit('My Vault');
    await visit('Add an asset');
    started = Promise.withResolvers();
    transfer = Promise.withResolvers();
    await page.locator('#asset-title').fill('Transient title');
    await page.locator('input[type=file]').setInputFiles({
      name: 'transient.txt', mimeType: 'text/plain', buffer: Buffer.from('test'),
    });
    await click('Save asset');
    await started.promise;
    await click('Vault encryption · Unlocked · Lock vault');
    transfer.resolve();
    await see('Unlock your vault to create');
    assert.equal(await page.locator('#asset-title').count(), 0);
    await unlock();
    await page.locator('#asset-title').waitFor();
    assert.equal(await page.locator('#asset-title').inputValue(), '');
    assert.equal(rows.length, 2);
    assert.equal(events.length, 5);
  });
  assert.deepEqual(errors, []);
});
