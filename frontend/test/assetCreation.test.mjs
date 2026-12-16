import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { before, test } from 'node:test';
import { createClient } from '@supabase/supabase-js';
import { createEncryptionSession } from '../src/context/encryptionSession.ts';
import { createOwnerKey, decryptFile, decryptMetadata, unwrapOwnerDek } from '../src/crypto/index.ts';
import { serializeOwnerKeyRecord, deserializeAssetEncryption } from '../src/persistence/cryptoPersistence.ts';
import { fileError, restoreAssetMetadata, sharingPending } from '../src/services/assetContent.ts';

const owner = crypto.randomUUID();
const vault = crypto.randomUUID();
const phrase = 'synthetic vault phrase';
const cid = 'bafybeihgxdzljxb26q6nf3r3eifqeedsvt2eubqtskghpme66cgjyw4fra';
const name = crypto.randomUUID() + '.enc';
const signed = 'https://uploads.pinata.cloud/v3/files/' + crypto.randomUUID() + '?X-Signature=synthetic';
const original = 'Synthetic payload for a round trip';
const input = {
  title: 'Synthetic title', description: 'Synthetic description', note: 'Synthetic instruction',
  category: 'Private Files & Instructions', isDraft: false, shareWithBeneficiary: true, mode: 'upload',
  file: new File([original], 'original-private.txt', { type: 'text/plain' }),
};
const instruction = { ...input, mode: 'instruction', file: undefined, shareWithBeneficiary: false };
let initialized;
before(async () => {
  const { record } = await createOwnerKey(phrase);
  initialized = serializeOwnerKeyRecord(record, new Date().toISOString());
});

// Keep the installed Supabase query builder and functions client. Replace only the transport.
let transport;
globalThis.testCreationClient = createClient('https://synthetic.invalid', 'sb_publishable_synthetic', {
  accessToken: async () => 'synthetic-only',
  global: { fetch: (...args) => transport(...args) },
});
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === '../lib/supabase') {
      const stub = 'export const supabase=globalThis.testCreationClient, SUPABASE_CONFIG_ERROR_MESSAGE="test"';
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true };
    }
    if (context.parentURL?.endsWith('/vaultService.ts') && specifier.startsWith('../') && !specifier.endsWith('.ts')) {
      return next(specifier + '.ts', context);
    }
    return next(specifier, context);
  },
});
const { createAssetWriter } = await import('../src/context/assetCreation.ts');
const { fetchUserVaultBundle } = await import('../src/services/vaultService.ts');
hooks.deregister();
delete globalThis.testCreationClient;

async function fixture(t, locked = false) {
  const db = { signs: [], uploads: [], inserts: [], reads: [], events: [], stages: [], confirmed: [], rows: [] };
  const vaultRow = { id: vault, owner_id: owner, ...initialized };
  const session = createEncryptionSession({ read: async () => vaultRow }, () => {});
  t.after(() => session.dispose());
  await session.setIdentity(owner, vault);
  if (!locked) await session.unlockVault(phrase);
  const writer = createAssetWriter(session, owner, vault, (...args) => db.confirmed.push(args));
  const save = (value = input, progress = step => db.stages.push(step)) => writer.save(value, progress);
  transport = async (url, init) => {
    const { pathname, searchParams } = new URL(url);
    const body = init.body && JSON.parse(init.body);
    if (pathname === '/functions/v1/pinata-signed-upload') {
      db.signs.push(body);
      return db.sign?.() ?? Response.json({
        signedUploadUrl: signed, expiresAt: new Date(Date.now() + 55000).toISOString(), uploadFileName: name,
      });
    }
    if (pathname === '/rest/v1/vaults') return Response.json([vaultRow]);
    if (pathname === '/rest/v1/assets') {
      if (init.method === 'GET') {
        db.reads.push(Object.fromEntries(searchParams));
        return Response.json(db.rows);
      }
      db.inserts.push(body);
      if (db.insert) return db.insert(body);
      db.rows = [body];
      return Response.json(body);
    }
    if (pathname === '/rest/v1/activity_events' && init.method === 'POST') {
      db.events.push(body);
      return db.activity?.() ?? Response.json({ ...body, id: crypto.randomUUID() });
    }
    return Response.json([]);
  };
  const previous = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    db.uploads.push({ url, ...init });
    return db.upload?.(init) ?? Response.json({
      data: { cid, size: init.body.get('file').size, network: 'public', number_of_files: 1 },
    });
  };
  t.after(() => { globalThis.fetch = previous; });
  return { db, session, writer, save };
}

test('permanent UUID, awaited stages, owner-only encrypted insert and pending sharing', async t => {
  const { save, db } = await fixture(t);
  await save();
  assert.deepEqual(db.stages, ['Preparing asset', 'Encrypting', 'Uploading encrypted file', 'Saving to vault', 'Completed']);
  const [row] = db.inserts;
  assert.match(row.id, /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/);
  assert.equal(db.confirmed.length, 1);
  assert.deepEqual(db.confirmed[0].slice(0, 2), [owner, vault]);
  assert.equal(db.confirmed[0][2].id, row.id);
  assert.deepEqual(row, {
    id: row.id, vault_id: vault, owner_id: owner, is_draft: false, recovery_status: 'secured', category: input.category,
    share_with_beneficiary: true, title: 'Encrypted asset', description: '', note: '',
    file_mime_type: null, file_name: null, file_size_label: null, file_size_bytes: input.file.size,
    storage_status: 'encrypted_ipfs', ipfs_cid: cid, encryption_version: 1, encryption_algorithm: 'AES-256-GCM',
    encryption_iv: row.encryption_iv, encrypted_metadata: row.encrypted_metadata,
    encrypted_dek_envelope: row.encrypted_dek_envelope,
  });
  assert.notEqual(row.encryption_iv, row.encrypted_metadata.iv);
  assert.equal(row.encrypted_dek_envelope.beneficiary, undefined);
  assert.equal(sharingPending(db.confirmed[0][2]), true);
  assert.equal(db.events[0].title, 'Encrypted asset added');
  for (const value of [input.title, input.description, input.note, input.file.name, original, signed, 'text/plain']) {
    assert.ok(!JSON.stringify([row, db.events]).includes(value));
  }
});

test('only ciphertext and public network enter multipart and captured bytes decrypt only under the saved AAD', async t => {
  const { save, db, session } = await fixture(t);
  await save();
  assert.deepEqual(db.signs, [{ vaultId: vault, ciphertextSizeBytes: input.file.size + 16 }]);
  const [post] = db.uploads;
  assert.equal(post.url, signed);
  assert.equal(post.method, 'POST');
  assert.equal(post.credentials, 'omit');
  assert.equal(post.redirect, 'error');
  assert.equal(post.referrerPolicy, 'no-referrer');
  assert.equal(post.headers, undefined);
  assert.deepEqual([...post.body.keys()], ['file', 'network']);
  assert.equal(post.body.get('network'), 'public');
  const part = post.body.get('file');
  assert.equal(part.name, name);
  assert.equal(part.type, 'application/octet-stream');
  assert.notEqual(part.name, input.file.name);
  const bytes = new Uint8Array(await part.arrayBuffer());
  assert.ok(!new TextDecoder().decode(bytes).includes(original));
  const [row] = db.inserts;
  const encrypted = deserializeAssetEncryption(row, bytes);
  await session.withOwnerKey(owner, vault, async key => {
    const dek = await unwrapOwnerDek(key, encrypted.envelope);
    const context = { vaultId: vault, assetId: row.id };
    assert.equal(new TextDecoder().decode(await decryptFile(dek, context, encrypted.file)), original);
    const metadata = await decryptMetadata(dek, context, encrypted.metadata);
    assert.deepEqual(metadata.file, { name: input.file.name, mimeType: input.file.type, size: input.file.size + ' B' });
    for (const ids of [{ ...context, assetId: crypto.randomUUID() }, { ...context, vaultId: crypto.randomUUID() }]) {
      await assert.rejects(decryptFile(dek, ids, encrypted.file));
      await assert.rejects(decryptMetadata(dek, ids, encrypted.metadata));
    }
  });
});

test('metadata-only instructions skip signing and have no file columns', async t => {
  const { save, db } = await fixture(t);
  await save(instruction);
  const [row] = db.inserts;
  assert.equal(db.signs.length + db.uploads.length, 0);
  assert.equal(row.storage_status, 'metadata_only');
  assert.equal(row.recovery_status, 'secured');
  assert.equal(sharingPending(db.confirmed[0][2]), false);
  assert.equal(row.share_with_beneficiary, false);
  assert.equal(db.events[0].title, 'Encrypted instruction saved');
  for (const key of ['file_size_bytes','ipfs_cid','encryption_iv']) assert.equal(row[key], null);
  assert.ok(deserializeAssetEncryption(row).metadata);
});

test('an encrypted draft preserves intent without granting recovery', async t => {
  const { save, db } = await fixture(t);
  await save({ ...input, isDraft: true });
  assert.equal(db.inserts[0].is_draft, true);
  assert.equal(db.inserts[0].recovery_status, 'draft');
  assert.equal(db.inserts[0].encrypted_dek_envelope.beneficiary, undefined);
  assert.equal(db.events[0].title, 'Encrypted draft saved');
});

test('missing, empty, oversized, unsupported or mismatched files fail before signing', async t => {
  const { save, db } = await fixture(t);
  for (const file of [undefined, new File([], 'empty.txt', { type: 'text/plain' }),
    new File([new Uint8Array(10485761)], 'large.pdf', { type: 'application/pdf' }),
    new File(['x'], 'test.zip', { type: 'application/zip' }), new File(['x'], 'test.png', { type: 'image/jpeg' })]) {
    await assert.rejects(save({ ...input, file }));
  }
  for (const [ext, type] of [['JPG','image/jpeg'],['jpeg','image/jpeg'],['png','image/png'],['pdf','application/pdf'],['txt','text/plain']]) {
    assert.equal(fileError(new File(['x'], 'test.' + ext, { type })), null);
  }
  await assert.rejects(save({ ...instruction, note: '' }));
  assert.equal(db.signs.length + db.inserts.length, 0);
});

test('10 MiB plaintext authorizes exactly 10 MiB plus the authentication tag', async t => {
  const { save, db } = await fixture(t);
  await save({ ...input, file: new File([new Uint8Array(10485760)], 'max.png', { type: 'image/png' }) });
  assert.equal(db.inserts[0].file_size_bytes, 10485760);
  assert.equal(db.signs[0].ciphertextSizeBytes, 10485776);
});

test('locked vault rejects new assets and drafts', async t => {
  const { save, db } = await fixture(t, true);
  await assert.rejects(save(), /unlocked/);
  await assert.rejects(save({ ...instruction, isDraft: true }));
  assert.equal(db.signs.length + db.inserts.length, 0);
});

for (const [reason, sign] of [
  ['denied authorization', () => Response.json({ error: 'sensitive' }, { status: 401 })],
  ['expired authorization', () => Response.json({ signedUploadUrl: signed, expiresAt: new Date(0).toISOString(), uploadFileName: name })],
]) {
  test(reason + ' prevents upload and explicit retry requests a fresh grant', async t => {
    const { save, db } = await fixture(t);
    db.sign = sign;
    await assert.rejects(save(), e => !/sensitive|synthetic/.test(e.message));
    assert.equal(db.uploads.length + db.inserts.length, 0);
    db.sign = null;
    await save();
    assert.equal(db.signs.length, 2);
    assert.equal(db.uploads.length, 1);
  });
}

for (const [reason, upload] of [
  ['network failure', () => { throw new Error('sensitive ' + signed); }],
  ['invalid CID', () => Response.json({ data: { cid: 'bafy' + 'x'.repeat(55), size: input.file.size + 16 } })],
  ['malformed JSON', () => new Response('sensitive')],
  ['missing data', () => Response.json({ cid })],
  ['private network', () => Response.json({ data: { cid, network: 'private', size: input.file.size + 16 } })],
  ['size mismatch', () => Response.json({ data: { cid, size: 1 } })],
  ['expired grant on POST', () => new Response('sensitive', { status: 403 })],
]) {
  test(reason + ' is sanitized without automatic reupload or database write', async t => {
    const { save, db } = await fixture(t);
    db.upload = upload;
    await assert.rejects(save(), e => !/sensitive|synthetic/.test(e.message));
    assert.equal(db.uploads.length, 1);
    assert.equal(db.inserts.length + db.confirmed.length + db.events.length, 0);
  });
}

const failed = () => Response.json({ message: 'sensitive database error' }, { status: 400 });
test('failed persistence retains encrypted insert and CID for an explicit idempotent save retry', async t => {
  const { db, writer, save } = await fixture(t);
  db.insert = failed;
  await assert.rejects(save(), /without uploading/);
  assert.ok(writer.hasPending());
  assert.equal(db.confirmed.length + db.events.length, 0);
  await assert.rejects(save(input), /pending save/);
  db.insert = null;
  await save(null);
  assert.equal(db.signs.length, 1);
  assert.equal(db.uploads.length, 1);
  assert.deepEqual(db.inserts[0], db.inserts[1]);
  assert.equal(db.confirmed.length, 1);
  assert.equal(writer.hasPending(), false);
  for (const read of db.reads) {
    assert.equal(read.id, 'eq.' + db.inserts[0].id);
    assert.equal(read.owner_id, 'eq.' + owner);
    assert.equal(read.vault_id, 'eq.' + vault);
  }
});

test('ambiguous committed insert reconciles by UUID despite JSONB order changes', async t => {
  const { db, save } = await fixture(t);
  db.insert = row => {
    db.rows = [{ ...row, encrypted_metadata: Object.fromEntries(Object.entries(row.encrypted_metadata).reverse()) }];
    return failed();
  };
  await save();
  assert.equal(db.inserts.length, 1);
  assert.equal(db.confirmed.length, 1);
  assert.equal(db.reads.length, 1);
});

test('different existing or returned records are never overwritten or accepted', async t => {
  const { db, save } = await fixture(t);
  db.insert = row => {
    db.rows = [{ ...row, owner_id: crypto.randomUUID() }];
    return Response.json({ ...row, encrypted_metadata: { ...row.encrypted_metadata, iv: btoa('x'.repeat(12)) } });
  };
  await assert.rejects(save(), /Nothing was overwritten/);
  await assert.rejects(save(null), /Nothing was overwritten/);
  assert.equal(db.inserts.length, 1);
  assert.equal(db.confirmed.length + db.events.length, 0);
});

test('activity failure cannot cause duplicate creation', async t => {
  const { db, save, writer } = await fixture(t);
  db.activity = failed;
  assert.deepEqual(await save(), { activitySaved: false });
  assert.equal(db.confirmed.length, 1);
  assert.equal(writer.hasPending(), false);
});

test('an unexpected recovery transition in an insert response fails confirmation', async t => {
  const { db, save } = await fixture(t);
  db.insert = row => Response.json({ ...row, recovery_status: 'recoverable' });
  await assert.rejects(save({ ...instruction, isDraft: true }), /Nothing was overwritten/);
  assert.equal(db.events.length + db.confirmed.length, 0);
});

test('logout while an insert is in flight suppresses confirmation, retries and events', async t => {
  const { db, session, save, writer } = await fixture(t);
  db.insert = row => {
    void session.setIdentity(null, null);
    return Response.json(row);
  };
  await assert.rejects(save());
  assert.equal(db.inserts.length, 1);
  assert.equal(writer.hasPending(), false);
  assert.equal(db.events.length + db.confirmed.length, 0);
});

test('later retry recognizes a delayed commit without another write or upload', async t => {
  const { db, save } = await fixture(t);
  db.insert = failed;
  await assert.rejects(save(), /without uploading/);
  db.rows.push(db.inserts[0]);
  await save(null);
  assert.equal(db.confirmed.length, 1);
  assert.equal(db.inserts.length, 1);
  assert.equal(db.signs.length, 1);
  assert.equal(db.uploads.length, 1);
});

test('double submission cannot create two assets', async t => {
  const { db, save } = await fixture(t);
  const first = save();
  await assert.rejects(save(), /already in progress/);
  await first;
  assert.equal(db.inserts.length, 1);
  assert.equal(db.uploads.length, 1);
});

for (const trigger of ['lock', 'logout', 'leave']) {
  test(trigger + ' during upload aborts the transfer and suppresses stale updates', async t => {
    const { db, session, save, writer } = await fixture(t);
    db.upload = ({ signal }) => {
      if (trigger === 'lock') session.lockVault();
      if (trigger === 'logout') void session.setIdentity(null, null);
      if (trigger === 'leave') writer.cancel();
      return Response.json({ data: { cid, size: input.file.size + 16 } });
    };
    await assert.rejects(save());
    assert.equal(db.uploads[0].signal.aborted, true);
    assert.equal(db.inserts.length + db.confirmed.length, 0);
    assert.equal(writer.hasPending(), false);
  });
}

test('account switch during real encryption stops signing', async t => {
  const { session, db, save } = await fixture(t);
  await assert.rejects(save(input, stage => {
    if (stage === 'Encrypting') queueMicrotask(() => session.setIdentity(crypto.randomUUID(), null));
  }));
  assert.equal(db.signs.length + db.inserts.length, 0);
});

test('locking discards persistence retries and blocks access until unlocked', async t => {
  const { session, db, save, writer } = await fixture(t);
  db.insert = failed;
  await assert.rejects(save());
  session.lockVault();
  assert.equal(writer.hasPending(), false);
  await assert.rejects(save(null));
  assert.equal(db.inserts.length, 1);
});

test('refresh preserves legacy rows, authenticates details and redacts damaged encrypted records', async t => {
  const { session, db, save } = await fixture(t);
  await save();
  const [row] = db.rows;
  db.rows.push({ ...row, id: crypto.randomUUID() }, { ...row, title: 'injected title', encrypted_metadata: {} },
    { id: crypto.randomUUID(), encryption_version: null, encrypted_metadata: null, encrypted_dek_envelope: {},
      title: 'Legacy title', note: 'legacy note' },
    { ...row, encryption_version: null, title: 'invalid fallback' });
  const { assets } = await fetchUserVaultBundle(owner);
  assert.equal(assets[0].title, 'Encrypted asset');
  assert.equal(assets[3].title, 'Legacy title');
  assert.equal(assets[4].title, 'Encrypted asset');
  assert.equal(assets[4].metadataState, 'invalid');
  const visible = await session.withOwnerKey(owner, vault, key =>
    Promise.all(assets.map(asset => restoreAssetMetadata(key, vault, asset))));
  assert.equal(visible[0].title, input.title);
  assert.equal(visible[0].file.name, input.file.name);
  assert.equal(visible[0].note, input.note);
  assert.equal(visible[0].description, input.description);
  for (const item of visible.slice(1, 3)) {
    assert.equal(item.title, 'Encrypted asset');
    assert.equal(item.metadataState, 'invalid');
  }
  session.lockVault();
  assert.equal(assets[0].title, 'Encrypted asset');
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
});
