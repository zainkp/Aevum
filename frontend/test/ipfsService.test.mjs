import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';

const input = { vaultId: crypto.randomUUID(), ciphertextSizeBytes: 12345 };
const grant = () => ({
  signedUploadUrl: 'https://uploads.pinata.cloud/v3/files/' + crypto.randomUUID() + '?X-Signature=synthetic',
  uploadFileName: crypto.randomUUID() + '.enc',
  expiresAt: new Date(Date.now() + 55000).toISOString(),
});

// Substitute only the Vite singleton. Exercise functions.invoke over a synthetic transport.
let respond;
const calls = [];
globalThis.testIpfsClient = createClient('https://synthetic.invalid', 'sb_publishable_synthetic', {
  accessToken: async () => 'synthetic-access',
  global: {
    fetch: async (url, options) => {
      calls.push(new Request(url, options));
      return respond();
    },
  },
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=globalThis.testIpfsClient, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    return next(specifier, context);
  },
});
const { requestSignedUploadUrl } = await import('../src/services/ipfsService.ts');
hooks.deregister();
delete globalThis.testIpfsClient;

test('invokes signing with the active bearer and two fields, without storing or reusing the grant', async t => {
  calls.length = 0;
  const storageAccess = [];
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'caches']) {
    const original = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {
      configurable: true,
      get() { storageAccess.push(name); throw new Error('Storage unavailable'); },
    });
    t.after(() => {
      if (original) Object.defineProperty(globalThis, name, original);
      else delete globalThis[name];
    });
  }
  for (let i = 0; i < 2; i++) {
    const expected = grant();
    respond = () => Response.json(expected);
    assert.deepEqual(await requestSignedUploadUrl(input), expected);
  }
  assert.equal(calls.length, 2);
  for (const req of calls) {
    assert.equal(req.url, 'https://synthetic.invalid/functions/v1/pinata-signed-upload');
    assert.equal(req.method, 'POST');
    assert.equal(req.headers.get('authorization'), 'Bearer synthetic-access');
    assert.equal(req.headers.get('content-type'), 'application/json');
    assert.deepEqual(await req.json(), input);
  }
  assert.deepEqual(storageAccess, []);
});

test('invalid request data never leaves the browser', async () => {
  calls.length = 0;
  for (const invalid of [
    null, [], {}, { ...input, vaultId: 'unsaved' }, { ...input, ownerId: crypto.randomUUID() },
    { ...input, originalFilename: 'sensitive.txt' }, { ...input, toJSON: () => 'unexpected' },
    ...[0, 16, -2, 10485777, 17.5, '17'].map(ciphertextSizeBytes => ({ ...input, ciphertextSizeBytes })),
  ]) {
    await assert.rejects(requestSignedUploadUrl(invalid), /Invalid upload authorization request/);
  }
  assert.equal(calls.length, 0);
});

test('rejects malformed responses, extra properties, unsafe destinations and non-opaque names', async () => {
  const valid = grant();
  for (const invalid of [
    null, [], {}, { ...valid, credential: 'synthetic-only' }, { ...valid, signedUploadUrl: 1 },
    { ...valid, uploadFileName: 'original.enc' }, { ...valid, uploadFileName: crypto.randomUUID() + '.txt' },
    ...[
      'not a URL', valid.signedUploadUrl.replace('https:', 'http:'),
      valid.signedUploadUrl.replace('pinata.cloud', 'pinata.cloud.invalid'),
      valid.signedUploadUrl.replace('uploads.', 'user@uploads.'),
      valid.signedUploadUrl.replace('cloud/', 'cloud:8443/'),
      valid.signedUploadUrl.split('?')[0], valid.signedUploadUrl + '&X-Expires=600',
    ].map(signedUploadUrl => ({ ...valid, signedUploadUrl })),
  ]) {
    respond = () => Response.json(invalid);
    await assert.rejects(requestSignedUploadUrl(input), /invalid or expired/);
  }
});

test('rejects missing, invalid, expired and excessive expiration times', async () => {
  for (const expiresAt of [
    undefined, 'invalid', Date.now(), new Date(Date.now() - 1).toISOString(),
    new Date(Date.now() + 120000).toISOString(),
  ]) {
    respond = () => Response.json({ ...grant(), expiresAt });
    await assert.rejects(requestSignedUploadUrl(input), /invalid or expired/);
  }
});

test('uses safe local messages for HTTP, transport and JSON errors', async () => {
  for (const [status, pattern] of [
    [400, /Invalid upload/], [401, /Sign in/], [403, /unavailable/], [404, /unavailable/],
    [409, /encryption/], [429, /Too many/], [502, /Could not authorize/], [504, /timed out/],
  ]) {
    respond = () => Response.json({ message: 'sensitive error', ...grant() }, { status });
    await assert.rejects(requestSignedUploadUrl(input), error => {
      assert.match(error.message, pattern);
      assert.doesNotMatch(error.message, /sensitive|synthetic|pinata/);
      assert.equal(error.cause, undefined);
      return true;
    });
  }
  respond = () => { throw new Error('sensitive transport details'); };
  await assert.rejects(requestSignedUploadUrl(input), /Could not authorize/);
  respond = () => new Response('{bad', { headers: { 'content-type': 'application/json' } });
  await assert.rejects(requestSignedUploadUrl(input), /Could not authorize/);
});
