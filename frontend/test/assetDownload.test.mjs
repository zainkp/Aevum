import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createEncryptionSession, IDLE_LIMIT } from '../src/context/encryptionSession.ts';
import { createOwnerKey, encodeBase64, encryptAsset, unwrapOwnerDek } from '../src/crypto/index.ts';
import { gcmParams } from '../src/crypto/gcm.ts';
import { serializeAssetEncryption, serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';
import { formatBytes } from '../src/services/assetContent.ts';
import { downloadFilename, saveBrowserDownload } from '../src/services/browserDownload.ts';

const owner = crypto.randomUUID();
const vault = crypto.randomUUID();
const assetId = crypto.randomUUID();
const phrase = 'synthetic owner download phrase';
const cid = 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra';
const gateway = 'https://gateway.synthetic.invalid';
let keys;
let database;
before(async () => { keys = await createOwnerKey(phrase); });

globalThis.testDownloadClient = createClient('https://database.synthetic.invalid', 'synthetic-only', {
  accessToken: async () => 'synthetic-access',
  global: { fetch: (...args) => database(...args) },
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=globalThis.testDownloadClient, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/vaultService.ts') && specifier.startsWith('../') && !specifier.endsWith('.ts')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
  load(url, context, next) {
    const result = next(url, context);
    if (!url.endsWith('/ipfsService.ts')) return result;
    return { ...result, source: 'import.meta.env = ' + JSON.stringify({ VITE_PINATA_GATEWAY: gateway }) +
      ';\n' + Buffer.from(result.source).toString() };
  },
});
const { createAssetDownloader } = await import('../src/context/assetDownload.ts');
const { retrieveEncryptedFile } = await import('../src/services/ipfsService.ts');
hooks.deregister();
delete globalThis.testDownloadClient;

async function encryptedFixture(bytes, name, mimeType, context = { vaultId: vault, assetId }) {
  const metadata = { title: 'Synthetic document', description: '', note: '',
    file: { name, mimeType, size: formatBytes(bytes.length) } };
  const encrypted = await encryptAsset(keys.kek, context, { file: bytes, metadata });
  const row = { id: assetId, owner_id: owner, vault_id: vault,
    ...serializeAssetEncryption(encrypted, { shareWithBeneficiary: true, ipfsCid: cid }) };
  return { row, ciphertext: encrypted.file.ciphertext };
}

function mockDownload(t) {
  const downloads = [];
  const urls = new Map();
  const cleanup = [];
  const anchors = new Set();
  const nativeTimeout = globalThis.setTimeout;
  t.mock.method(globalThis, 'setTimeout', (callback, delay, ...args) => {
    if (delay === 30_000) cleanup.push(callback);
    else return nativeTimeout(callback, delay, ...args);
  });
  t.mock.method(URL, 'createObjectURL', blob => {
    const url = 'blob:synthetic/' + crypto.randomUUID();
    urls.set(url, blob);
    return url;
  });
  t.mock.method(URL, 'revokeObjectURL', url => urls.delete(url));
  const doc = {
    createElement: tag => {
      assert.equal(tag, 'a');
      return {
        click() {
          assert.ok(anchors.has(this));
          downloads.push({ name: this.download, blob: urls.get(this.href) });
        },
        remove() { anchors.delete(this); },
      };
    },
    body: { append: anchor => anchors.add(anchor) },
  };
  Object.defineProperty(globalThis, 'document', { configurable: true, value: doc });
  t.after(() => { delete globalThis.document; });
  return { downloads, urls, cleanup, anchors };
}

async function fixture(t, { locked = false, bytes = Buffer.from('Synthetic text bytes'), name = 'Original.TXT',
  mimeType = 'text/plain' } = {}) {
  const browser = mockDownload(t);
  const data = await encryptedFixture(bytes, name, mimeType);
  const record = { id: vault, owner_id: owner, ...serializeOwnerKeyRecord(keys.record, new Date().toISOString()) };
  const session = createEncryptionSession({ read: async () => record }, () => {});
  t.after(() => session.dispose());
  await session.setIdentity(owner, vault);
  if (!locked) await session.unlockVault(phrase);
  const reads = [];
  const requests = [];
  const stages = [];
  database = async (url, init) => {
    reads.push({ url: new URL(url), init });
    return Response.json(data.row);
  };
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    requests.push({ url, init });
    return data.respond ? data.respond(init.signal) : new Response(data.ciphertext);
  });
  const download = createAssetDownloader(session, owner, vault);
  const start = (signal = new AbortController().signal, progress = stage => stages.push(stage)) =>
    download(assetId, signal, progress);
  return { browser, data, session, reads, requests, stages, start };
}

for (const [name, mimeType, bytes] of [
  ['Original.TXT', 'text/plain', Buffer.from('Synthetic text bytes')],
  ['Original.pdf', 'application/pdf', Buffer.from('255044462d310a00250aff', 'hex')],
  ['Original.jpg', 'image/jpeg', Buffer.from('ffd8ffe000014a46494600ffd9', 'hex')],
  ['Original.png', 'image/png', Buffer.from('89504e470d0a1a0a0000000049454e44ae426082', 'hex')],
  ['Max.bin.txt', 'text/plain', Buffer.alloc(10 * 1024 * 1024, Buffer.from([0, 255, 25]))],
]) {
  test('recovers original bytes, MIME and filename for ' + name, async t => {
    const { browser, reads, requests, stages, start } = await fixture(t, { bytes, name, mimeType });
    const storageAccess = [];
    for (const property of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
      const previous = Object.getOwnPropertyDescriptor(globalThis, property);
      Object.defineProperty(globalThis, property, {
        configurable: true,
        get() { storageAccess.push(property); throw new Error('Unexpected storage access'); },
      });
      t.after(() => {
        if (previous) Object.defineProperty(globalThis, property, previous);
        else delete globalThis[property];
      });
    }
    await start();
    assert.deepEqual(stages, ['Retrieving file', 'Decrypting file']);
    assert.equal(browser.downloads.length, 1);
    assert.equal(browser.downloads[0].name, name);
    assert.equal(browser.downloads[0].blob.type, mimeType);
    assert.deepEqual(Buffer.from(await browser.downloads[0].blob.arrayBuffer()), bytes);
    assert.equal(browser.anchors.size, 0);
    assert.equal(browser.urls.size, 1);
    assert.equal(browser.cleanup.length, 1);
    browser.cleanup[0]();
    assert.equal(browser.urls.size, 0);
    assert.deepEqual(storageAccess, []);
    assert.equal(reads.length, 1);
    for (const [key, value] of Object.entries({ owner_id: owner, vault_id: vault, id: assetId })) {
      assert.equal(reads[0].url.searchParams.get(key), 'eq.' + value);
    }
    assert.equal(reads[0].init.method, 'GET');
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, gateway + '/ipfs/' + cid);
    const request = new Request(requests[0].url, requests[0].init);
    assert.deepEqual([...request.headers], []);
    assert.equal(request.body, null);
    assert.equal(request.method, 'GET');
    assert.equal(request.credentials, 'omit');
    assert.equal(request.redirect, 'error');
    assert.equal(request.referrerPolicy, 'no-referrer');
    assert.equal(request.cache, 'no-store');
  });
}

test('blocks non-origin gateways and malformed CIDs before fetch', async t => {
  const fetch = t.mock.method(globalThis, 'fetch', () => assert.fail('unexpected fetch'));
  const { signal } = new AbortController();
  for (const invalid of ['', 'http://gateway.invalid', 'https://user:pass@gateway.invalid', 'https://gateway.invalid/ipfs',
    'https://gateway.invalid/?', 'https://gateway.invalid/#', 'https://gateway.invalid\\evil', 'https://:443']) {
    await assert.rejects(retrieveEncryptedFile(cid, 1, signal, invalid), /gateway configuration/);
  }
  for (const invalid of [cid + '/other', 'https://gateway.invalid/ipfs/' + cid, '../file']) {
    await assert.rejects(retrieveEncryptedFile(invalid, 1, signal), /reference is invalid/);
  }
  assert.equal(fetch.mock.callCount(), 0);
});

test('bounds actual body length and cancels invalid streams even without Content-Length', async t => {
  let response;
  const { signal } = new AbortController();
  t.mock.method(globalThis, 'fetch', async () => response);
  for (const size of [16, 18, (10 * 1024 * 1024) + 17]) {
    response = new Response(new Uint8Array(size));
    await assert.rejects(retrieveEncryptedFile(cid, size > 18 ? 10 * 1024 * 1024 : 1, signal), /size/);
  }
  let cancelled = false;
  response = new Response(new ReadableStream({ start: c => c.enqueue(new Uint8Array(18)),
    cancel: () => { cancelled = true; } }));
  await assert.rejects(retrieveEncryptedFile(cid, 1, signal), /size/);
  assert.ok(cancelled);
  response = new Response(new Uint8Array(17), { headers: { 'content-length': '18' } });
  await assert.rejects(retrieveEncryptedFile(cid, 1, signal), /size/);
});

test('handles unavailable, redirected, partial and failed gateway responses safely', async t => {
  const { signal } = new AbortController();
  let response;
  t.mock.method(globalThis, 'fetch', async () => response());
  for (const status of [206, 302, 404, 503]) {
    response = () => new Response(null, { status });
    await assert.rejects(retrieveEncryptedFile(cid, 1, signal), /unavailable/);
  }
  response = () => { throw new TypeError('private transport details'); };
  await assert.rejects(retrieveEncryptedFile(cid, 1, signal), /Check your connection/);
});

test('timeout aborts a stalled body, and cancellation releases the stream', async t => {
  const timeout = new AbortController();
  t.mock.method(AbortSignal, 'timeout', delay => {
    assert.equal(delay, 30_000);
    return timeout.signal;
  });
  const { signal } = new AbortController();
  let cancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    cancel: () => { cancelled = true; },
  })));
  const failed = assert.rejects(retrieveEncryptedFile(cid, 1, signal), /timed out/);
  await new Promise(resolve => setImmediate(resolve));
  timeout.abort();
  await failed;
  assert.ok(cancelled);
});

test('rejects corrupted ciphertext and retries from scratch', async t => {
  const { data, start, browser } = await fixture(t);
  const corrupted = data.ciphertext.slice();
  corrupted[0] ^= 1;
  data.respond = () => new Response(corrupted);
  await assert.rejects(start(), /Could not verify/);
  assert.equal(browser.downloads.length, 0);
  delete data.respond;
  await start();
  assert.equal(browser.downloads.length, 1);
});

test('rejects a different DEK, substituted metadata and mismatched file AAD', async t => {
  const { data, start, browser, requests } = await fixture(t);
  const original = data.row;
  const bytes = Buffer.from('Synthetic text bytes');
  const otherKey = await encryptedFixture(bytes, 'Original.TXT', 'text/plain');
  const otherAsset = await encryptedFixture(bytes, 'Original.TXT', 'text/plain', { vaultId: vault, assetId: crypto.randomUUID() });
  for (const candidate of [
    { ...original, encrypted_dek_envelope: otherKey.row.encrypted_dek_envelope },
    otherAsset.row,
  ]) {
    data.row = candidate;
    await assert.rejects(start(), /Could not verify/);
  }
  const dek = await unwrapOwnerDek(keys.kek, original.encrypted_dek_envelope);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const wrongAad = gcmParams(iv, vault, crypto.randomUUID(), 'file');
  data.row = { ...original, encryption_iv: encodeBase64(iv) };
  data.ciphertext = new Uint8Array(await crypto.subtle.encrypt(wrongAad, dek, bytes));
  await assert.rejects(start(), /Could not verify/);
  assert.equal(requests.length, 1);
  assert.equal(browser.downloads.length, 0);
});

test('rejects locked or unauthorized owners, wrong vault, legacy rows and instructions', async t => {
  const { data, session, reads, requests, start } = await fixture(t, { locked: true });
  await assert.rejects(start(), /Vault locked/);
  await assert.rejects(createAssetDownloader(session, crypto.randomUUID(), vault)(
    assetId, new AbortController().signal, () => {}), /Vault locked/);
  assert.equal(reads.length, 0);
  await session.unlockVault(phrase);
  const original = data.row;
  for (const changes of [{ owner_id: crypto.randomUUID() }, { vault_id: crypto.randomUUID() },
    { id: crypto.randomUUID() }, { encryption_version: null }, { storage_status: 'metadata_only' },
    { file_size_bytes: 0 }, { encryption_algorithm: 'invalid' }]) {
    data.row = { ...original, ...changes };
    await assert.rejects(start(), /Could not verify/);
  }
  assert.equal(requests.length, 0);
});

test('rejects unsupported authenticated metadata and sanitizes path, control and device names', async t => {
  const { data, start, browser, requests } = await fixture(t);
  Object.assign(data, await encryptedFixture(Buffer.from('a'), 'example.html', 'text/html'));
  await assert.rejects(start(), /Could not verify/);
  assert.equal(requests.length, 0);
  Object.assign(data, await encryptedFixture(Buffer.from('a'), '../folder\\name\u202e.txt', 'text/plain'));
  await start();
  assert.equal(browser.downloads[0].name, '_folder_name_.txt');
  assert.equal(downloadFilename('CON.TXT', 'text/plain'), '_CON.TXT');
  assert.throws(() => downloadFilename('sample.png', 'image/jpeg'), /Unsupported/);
});

for (const [name, invalidate] of [
  ['locking', session => session.lockVault()],
  ['logout', session => session.setIdentity(null, null)],
  ['account change', session => session.setIdentity(crypto.randomUUID(), vault)],
  ['vault change', session => session.setIdentity(owner, crypto.randomUUID())],
  ['expiry', (session, t) => {
    const expired = Date.now() + IDLE_LIMIT;
    t.mock.method(Date, 'now', () => expired);
    session.checkExpiry();
  }],
]) {
  test(name + ' aborts active retrieval without offering a download', async t => {
    const { data, session, start, browser } = await fixture(t);
    const started = Promise.withResolvers();
    const streamed = Promise.withResolvers();
    data.respond = signal => {
      started.resolve(signal);
      return new Response(new ReadableStream({ cancel: () => streamed.resolve() }));
    };
    const failed = assert.rejects(start());
    const signal = await started.promise;
    await invalidate(session, t);
    assert.equal(signal.aborted, true);
    await failed;
    await streamed.promise;
    assert.equal(browser.downloads.length, 0);
  });
}

test('prevents duplicates and suppresses output if locking during file decryption', async t => {
  const { start, session, browser, reads } = await fixture(t);
  const original = crypto.subtle.decrypt.bind(crypto.subtle);
  const started = Promise.withResolvers();
  const release = Promise.withResolvers();
  const failed = assert.rejects(start(undefined, stage => {
    if (stage !== 'Decrypting file') return;
    t.mock.method(crypto.subtle, 'decrypt', async (...args) => {
      const plaintext = await original(...args);
      started.resolve();
      await release.promise;
      return plaintext;
    });
  }));
  await started.promise;
  await assert.rejects(start(), /already in progress/);
  assert.equal(reads.length, 1);
  session.lockVault();
  release.resolve();
  await failed;
  assert.equal(browser.downloads.length, 0);
  assert.equal(browser.urls.size, 0);
});

test('revokes the URL immediately if validity is lost before dispatch', t => {
  const browser = mockDownload(t);
  let checks = 0;
  assert.throws(() => saveBrowserDownload(new Blob(['a']), 'original.txt', () => {
    if (++checks === 2) throw new Error('Invalidated');
  }), /Invalidated/);
  assert.equal(browser.downloads.length, 0);
  assert.equal(browser.anchors.size, 0);
  assert.equal(browser.urls.size, 0);
});
