import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import { createEncryptionSession, IDLE_LIMIT } from '../src/context/encryptionSession.ts';
import { createOwnerKey, encryptAsset, unwrapOwnerDek } from '../src/crypto/index.ts';
import { serializeOwnerKeyRecord } from '../src/persistence/cryptoPersistence.ts';

const owner = crypto.randomUUID();
const vault = crypto.randomUUID();
const phrase = 'synthetic session test 🔒';
const empty = {
  id: vault, owner_id: owner, encryption_version: null, owner_key_record: null, encryption_enabled_at: null,
};
let configured;
let encrypted;
before(async () => {
  const { record, kek } = await createOwnerKey(phrase);
  configured = { ...empty, ...serializeOwnerKeyRecord(record, new Date().toISOString()) };
  encrypted = await encryptAsset(kek, { vaultId: vault, assetId: crypto.randomUUID() }, { metadata: 1 });
});

function fixture(t, row = empty, overrides = {}) {
  const db = { row, reads: 0, resolves: 0, writes: [] };
  const history = [];
  const session = createEncryptionSession({
    resolve: async () => { db.resolves++; return vault; },
    read: async () => { db.reads++; return db.row; },
    initialize: async (user, id, columns) => {
      db.writes.push({ user, id, columns });
      if (db.row.encryption_version !== null) return null;
      db.row = { ...db.row, ...structuredClone(columns) };
      return db.row;
    },
    ...overrides,
  }, state => history.push(state));
  t.after(() => session.dispose());
  return {
    session, db, history, status: () => history.at(-1).status,
    setup: () => session.setupEncryption(phrase, phrase, true),
  };
}

test('no vault or an all-null configuration is unconfigured without implicit creation', async t => {
  const { session, db, status } = fixture(t);
  await session.setIdentity(owner, null);
  assert.equal(status(), 'unconfigured');
  assert.equal(db.reads, 0);
  await session.setIdentity(owner, vault);
  assert.equal(status(), 'unconfigured');
  assert.equal(db.reads, 1);
  assert.equal(db.resolves, 0);
  assert.equal(db.writes.length, 0);
});

test('short, blank, mismatched and unacknowledged setup attempts cannot write', async t => {
  const { session, db, status } = fixture(t);
  await session.setIdentity(owner, null);
  for (const args of [
    ['🔐'.repeat(7), '🔐'.repeat(7), true], [' '.repeat(12), ' '.repeat(12), true],
    [phrase, 'other', true], [phrase, phrase, false],
  ]) await session.setupEncryption(...args);
  assert.equal(status(), 'unconfigured');
  assert.equal(db.resolves, 0);
  assert.equal(db.writes.length, 0);
});

test('lazy setup adopts the real ID once and retains a non-extractable key after confirmation', async t => {
  const { session, db, status, setup, history } = fixture(t);
  await session.setIdentity(owner, null);
  const submit = setup();
  await session.setIdentity(owner, vault);
  await Promise.all([submit, setup()]);
  assert.equal(status(), 'unlocked');
  assert.equal(db.resolves, 1);
  assert.equal(db.writes.length, 1);
  assert.equal(db.writes[0].user, owner);
  assert.equal(db.writes[0].id, vault);
  assert.equal(db.row.encryption_version, 1);
  assert.equal(db.row.owner_key_record.purpose, 'owner-key-check');
  const keyLock = await session.withOwnerKey(owner, vault, async key => {
    assert.equal(key.extractable, false);
    return encryptAsset(key, { vaultId: vault, assetId: crypto.randomUUID() }, { metadata: 1 });
  });
  session.lockVault();
  await session.unlockVault(phrase);
  await session.withOwnerKey(owner, vault, key => unwrapOwnerDek(key, keyLock.envelope));
  assert.equal(status(), 'unlocked');
  for (const snapshot of history) {
    assert.deepEqual(Object.keys(snapshot).sort(), ['busy', 'message', 'status']);
  }
  assert.ok(!JSON.stringify([db, history]).includes(phrase));
});

test('incorrect passphrase stays locked and correct passphrase unlocks the original DEK', async t => {
  const { session, history, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  assert.equal(status(), 'locked');
  const wrong = 'synthetic wrong secret';
  await session.unlockVault(wrong);
  assert.equal(status(), 'locked');
  assert.match(history.at(-1).message, /passphrase/);
  assert.ok(!history.at(-1).message.includes(wrong));
  await session.unlockVault(phrase);
  assert.equal(status(), 'unlocked');
  await session.withOwnerKey(owner, vault, key => unwrapOwnerDek(key, encrypted.envelope));
  session.lockVault();
  assert.equal(status(), 'locked');
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
});

test('normal token refresh preserves access while new tabs and logout require unlock', async t => {
  const { session, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  await session.unlockVault(phrase);
  await session.setIdentity(owner, vault);
  assert.equal(status(), 'unlocked');
  const tab = fixture(t, configured);
  await tab.session.setIdentity(owner, vault);
  assert.equal(tab.status(), 'locked');
  await session.setIdentity(null, null);
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
  await session.setIdentity(owner, vault);
  assert.equal(status(), 'locked');
});

test('the timer locks at 15 minutes of inactivity and resets on activity', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: Date.now() });
  const { session, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  await session.unlockVault(phrase);
  assert.equal(IDLE_LIMIT, 900000);
  t.mock.timers.tick(600000);
  session.activity();
  t.mock.timers.tick(IDLE_LIMIT - 1);
  assert.equal(status(), 'unlocked');
  t.mock.timers.tick(1);
  assert.equal(status(), 'locked');
});

test('suspended tabs cannot revive an expired key on activity or protected use', async t => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { session, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  for (const trigger of ['activity', 'checkExpiry', 'protected']) {
    await session.unlockVault(phrase);
    t.mock.timers.setTime(Date.now() + IDLE_LIMIT + 1);
    if (trigger === 'protected') await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
    else session[trigger]();
    assert.equal(status(), 'locked');
  }
});

test('an account or vault switch cancels in-flight unlock even after switching back', async t => {
  const { session, db, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  for (const [user, id] of [[crypto.randomUUID(), vault], [owner, crypto.randomUUID()], [null, null]]) {
    const pending = session.unlockVault(phrase);
    db.row = { ...empty, owner_id: user, id };
    await session.setIdentity(user, id);
    db.row = configured;
    await session.setIdentity(owner, vault);
    await pending;
    assert.equal(status(), 'locked');
    await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
  }
});

test('manual lock invalidates in-flight results and restricts key use to the current identity', async t => {
  const { session } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  await session.unlockVault(phrase);
  await assert.rejects(session.withOwnerKey(crypto.randomUUID(), vault, assert.fail));
  await assert.rejects(session.withOwnerKey(owner, crypto.randomUUID(), assert.fail));
  const pending = session.withOwnerKey(owner, vault, async () => true);
  session.lockVault();
  await assert.rejects(pending, /locked/);
});

test('switching away from an unlocked vault drops the key even for the same owner', async t => {
  const { session, db, status } = fixture(t, configured);
  await session.setIdentity(owner, vault);
  await session.unlockVault(phrase);
  const next = crypto.randomUUID();
  db.row = { ...configured, id: next };
  await session.setIdentity(owner, next);
  assert.equal(status(), 'locked');
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
  await assert.rejects(session.withOwnerKey(owner, next, assert.fail));
});

test('a stale read cannot replace the next account’s settings', async t => {
  const old = Promise.withResolvers();
  const current = crypto.randomUUID();
  const { session, status } = fixture(t, empty, {
    read: async user => user === owner ? old.promise : { ...configured, owner_id: current },
  });
  const pending = session.setIdentity(owner, vault);
  await session.setIdentity(current, vault);
  old.resolve(empty);
  await pending;
  assert.equal(status(), 'locked');
});

test('setup refuses a temporary ID or a different vault supplied by the resolver', async t => {
  for (const id of ['temp-vault-1', crypto.randomUUID()]) {
    const { session, setup, db, status } = fixture(t, empty, { resolve: async () => id });
    await session.setIdentity(owner, vault);
    await setup();
    assert.equal(status(), 'error');
    assert.equal(db.writes.length, 0);
  }
});

test('a late write response after logout cannot retain the newly generated key', async t => {
  const started = Promise.withResolvers();
  const finish = Promise.withResolvers();
  const { session, setup, status } = fixture(t, empty, {
    initialize: async (_owner, _vault, columns) => {
      started.resolve();
      await finish.promise;
      return { ...empty, ...columns };
    },
  });
  await session.setIdentity(owner, vault);
  const pending = setup();
  await started.promise;
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
  await session.setIdentity(null, null);
  finish.resolve();
  await pending;
  assert.notEqual(status(), 'unlocked');
  await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
});

test('an existing record discovered during setup preflight is never replaced', async t => {
  const { session, db, status, setup } = fixture(t);
  await session.setIdentity(owner, null);
  db.row = configured;
  await setup();
  assert.equal(status(), 'locked');
  assert.equal(db.writes.length, 0);
});

test('a racing conditional update loads the winning record and requires normal unlock', async t => {
  const { session, db, status, setup } = fixture(t, empty, {
    initialize: async () => { db.row = configured; return null; },
  });
  await session.setIdentity(owner, vault);
  await setup();
  assert.equal(status(), 'locked');
  assert.equal(db.reads, 3);
  await session.unlockVault(phrase);
  await session.withOwnerKey(owner, vault, key => unwrapOwnerDek(key, encrypted.envelope));
});

test('ambiguous committed writes reload and never unlock from an unconfirmed response', async t => {
  for (const response of ['timeout', 'wrong owner', 'wrong vault', 'wrong record', 'incomplete']) {
    const { session, db, setup, status } = fixture(t, empty, {
      initialize: async (_owner, _vault, columns) => {
        db.row = { ...empty, ...columns };
        if (response === 'timeout') throw new Error('timeout');
        if (response === 'wrong owner') return { ...db.row, owner_id: crypto.randomUUID() };
        if (response === 'wrong vault') return { ...db.row, id: crypto.randomUUID() };
        if (response === 'incomplete') return { ...db.row, owner_key_record: null };
        return configured;
      },
    });
    await session.setIdentity(owner, vault);
    await setup();
    assert.equal(status(), 'locked');
    assert.equal(db.reads, 3);
    await assert.rejects(session.withOwnerKey(owner, vault, assert.fail));
  }
});

test('failed persistence must reread before retry and a failed reread blocks setup', async t => {
  let reads = 0;
  let writes = 0;
  const { session, setup, status } = fixture(t, empty, {
    read: async () => { if (++reads === 5) throw new Error(); return empty; },
    initialize: async () => { writes++; throw new Error(); },
  });
  await session.setIdentity(owner, vault);
  await setup();
  assert.equal(reads, 3);
  assert.equal(status(), 'unconfigured');
  await setup();
  assert.equal(status(), 'error');
  await setup();
  assert.equal(writes, 2);
  await session.refreshEncryptionStatus();
  assert.equal(status(), 'unconfigured');
});

test('read failures and malformed, unsupported or foreign records fail closed', async t => {
  for (const row of [
    null, { ...empty, encryption_version: 1 }, { ...configured, encryption_version: 2 },
    { ...configured, owner_key_record: {} }, { ...configured, owner_id: crypto.randomUUID() },
    { ...configured, encryption_enabled_at: null }, { ...configured, id: crypto.randomUUID() },
  ]) {
    const { session, status, db, setup } = fixture(t, row);
    await session.setIdentity(owner, vault);
    await setup();
    assert.equal(status(), 'error');
    assert.equal(db.writes.length, 0);
  }
  const { session, status, history } = fixture(t, empty, {
    read: async () => { throw new Error(phrase); },
  });
  await session.setIdentity(owner, vault);
  assert.equal(status(), 'error');
  assert.ok(!history.at(-1).message.includes(phrase));
});
