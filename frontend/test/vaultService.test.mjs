import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createEncryptionSession } from '../src/context/encryptionSession.ts';

// Exercise the installed Supabase query builder with an in-process transport.
// Replace the Vite client module before loading the service. No .env or network.
const owner = crypto.randomUUID();
const vault = crypto.randomUUID();
const empty = {
  owner_id: owner, id: vault, encryption_version: null, owner_key_record: null, encryption_enabled_at: null,
};
let respond;
const requests = [];
globalThis.testVaultClient = createClient('https://synthetic.invalid', 'test-only', {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: {
    fetch: async (url, options) => {
      const { pathname, searchParams } = new URL(url);
      const request = {
        method: options.method, table: pathname.split('/').at(-1),
        filters: Object.fromEntries(searchParams), body: options.body && JSON.parse(options.body),
      };
      requests.push(request);
      return Response.json(await respond(request));
    },
  },
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=globalThis.testVaultClient, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/vaultService.ts') && specifier.startsWith('../')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const service = await import('../src/services/vaultService.ts');
hooks.deregister();
delete globalThis.testVaultClient;

test('initialization makes one owner-scoped conditional update with no persistent secrets', async t => {
  requests.length = 0;
  const storageAccess = [];
  for (const name of ['localStorage', 'sessionStorage', 'indexedDB', 'document', 'location']) {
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
  respond = req => req.method === 'GET' ? empty : [{ ...empty, ...req.body }];
  const states = [];
  const session = createEncryptionSession({
    read: service.readVaultEncryption, resolve: async () => vault, initialize: service.initializeVaultEncryption,
  }, state => states.push(state));
  t.after(() => session.dispose());
  await session.setIdentity(owner, vault);
  const phrase = 'synthetic transport test';
  await session.setupEncryption(phrase, phrase, true);
  assert.equal(states.at(-1).status, 'unlocked');
  assert.deepEqual(requests.map(r => r.method), ['GET', 'GET', 'PATCH']);
  for (const { table, filters } of requests) {
    assert.equal(table, 'vaults');
    assert.equal(filters.id, 'eq.' + vault);
    assert.equal(filters.owner_id, 'eq.' + owner);
  }
  const { filters, body } = requests.at(-1);
  const fields = ['encryption_enabled_at', 'encryption_version', 'owner_key_record'];
  assert.deepEqual(Object.keys(body).sort(), fields);
  for (const field of fields) {
    assert.equal(filters[field], 'is.null');
    assert.ok(filters.select.split(',').includes(field));
  }
  assert.equal(body.encryption_version, 1);
  assert.equal(body.owner_key_record.purpose, 'owner-key-check');
  assert.equal(JSON.stringify(requests).includes(phrase), false);
  assert.deepEqual(storageAccess, []);
});

test('legacy asset loading remains intact and versioned records expose only placeholders', async () => {
  const plain = { id: crypto.randomUUID(), title: 'Synthetic title', description: 'Legacy', note: 'Note',
    file_name: 'file.txt', file_size_label: '4 B', encryption_version: null };
  const versioned = { ...plain, id: crypto.randomUUID(), encryption_version: 1 };
  respond = ({ table }) => {
    if (table === 'vaults') return [empty];
    if (table === 'assets') return [plain, versioned];
    return [];
  };
  requests.length = 0;
  const { assets } = await service.fetchUserVaultBundle(owner);
  assert.equal(assets[0].title, plain.title);
  assert.equal(assets[0].note, plain.note);
  assert.equal(assets[0].file.name, plain.file_name);
  assert.equal(assets[0].encryptionVersion, null);
  assert.equal(assets[1].encryptionVersion, 1);
  assert.equal(assets[1].title, 'Encrypted asset');
  assert.equal(assets[1].note, '');
  assert.equal(assets[1].file, undefined);
  assert.ok(requests.every(req => req.method === 'GET'));
  assert.ok(requests.find(req => req.table === 'assets').filters.select.includes('encryption_version'));
});

test('legacy updates and deletes cannot match a row encrypted by another client', async () => {
  requests.length = 0;
  const id = crypto.randomUUID();
  respond = () => null;
  await assert.rejects(service.updateAssetRecord(id, owner, { note: 'Legacy edit' }));
  await assert.rejects(service.deleteAssetRecord(id, owner));
  assert.deepEqual(requests.map(r => r.method), ['PATCH', 'DELETE']);
  for (const { table, filters } of requests) {
    assert.equal(table, 'assets');
    assert.equal(filters.owner_id, 'eq.' + owner);
    assert.equal(filters.id, 'eq.' + id);
    assert.equal(filters.encryption_version, 'is.null');
    assert.equal(filters.encrypted_metadata, 'is.null');
  }
  assert.deepEqual(Object.keys(requests[0].body).sort(), ['note', 'updated_at']);
});

test('concurrent lazy creation in cooperating tabs resolves the same owner vault', async () => {
  requests.length = 0;
  let exists = false;
  respond = ({ method }) => {
    if (method === 'GET') return exists ? [{ id: vault }] : [];
    exists = true;
    return { id: vault };
  };
  assert.deepEqual(await Promise.all([service.ensureVault(owner), service.ensureVault(owner)]), [vault, vault]);
  assert.equal(requests.filter(r => r.method === 'POST').length, 1);
});
