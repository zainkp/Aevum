import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import {
  createBeneficiaryRecoveryKit,
  createOwnerKey,
  decodeBase64,
  decodeUtf8,
  decryptFile,
  decryptMetadata,
  encodeBase64,
  encodeUtf8,
  encryptAsset,
  encryptMetadata,
  exportBeneficiaryPublicKey,
  importBeneficiaryPublicKey,
  importBeneficiaryRecoveryKit,
  parseDekEnvelope,
  publicKeyFingerprint,
  randomBytes,
  rewrapForBeneficiary,
  toArrayBuffer,
  toUint8Array,
  unlockOwnerKey,
  unwrapBeneficiaryDek,
  unwrapOwnerDek,
} from '../src/crypto/index.ts';

const ownerPhrase = 'synthetic owner 🔑';
const kitPhrase = 'synthetic beneficiary 🧪';
const ids = {
  vaultId: 'c588f541-16f9-4418-935c-fa872ff6f8cb',
  assetId: 'f082690a-4ebe-4962-8904-bc9970392a12',
};
const file = new Uint8Array([0, 255, 1, 12, 127, 128, 0]);
const metadata = { title: '試験 📂', note: 'नमस्ते\nΩ', nested: [null, true, 1.25] };
const jsonCopy = (value) => JSON.parse(JSON.stringify(value));

function tamper(base64) {
  const bytes = decodeBase64(base64);
  bytes[0] ^= 1;
  return encodeBase64(bytes);
}

// Reproduce the v1 profile independently of the module's internal KDF helper.
async function deriveV1(phrase, randomSalt, purpose, algorithm, usages) {
  const material = await crypto.subtle.importKey(
    'raw', encodeUtf8(phrase), 'PBKDF2', false, ['deriveKey']
  );
  const salt = new Uint8Array([
    ...encodeUtf8(`AEVUM/v1/${purpose}\0`), ...decodeBase64(randomSalt),
  ]);
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt },
    material, { name: algorithm, length: 256 }, false, usages
  );
}

let owner, otherOwner, recipient, otherRecipient, asset, shared, dek;
before(async () => {
  [owner, otherOwner, recipient, otherRecipient] = await Promise.all([
    createOwnerKey(ownerPhrase),
    createOwnerKey(ownerPhrase),
    createBeneficiaryRecoveryKit(kitPhrase),
    createBeneficiaryRecoveryKit(kitPhrase),
  ]);
  asset = await encryptAsset(owner.kek, ids, { file, metadata });
  dek = await unwrapOwnerDek(owner.kek, asset.envelope);
  shared = await rewrapForBeneficiary(owner.kek, ids, asset, recipient.publicKey);
});

test('binary conversions respect view boundaries and canonical standard Base64', () => {
  const view = new Uint8Array([0, 251, 255, 1]).subarray(1, 3);
  const copy = toArrayBuffer(view);
  view.fill(0);
  assert.equal(encodeBase64(toUint8Array(copy)), '+/8=');
  assert.deepEqual(decodeBase64('+/8='), new Uint8Array([251, 255]));
  const large = randomBytes(65537);
  assert.deepEqual(decodeBase64(encodeBase64(large)), large);
  assert.throws(() => randomBytes(-1));
  assert.throws(() => randomBytes(1.5));
});

test('malformed, unpadded, URL-safe and noncanonical Base64 are rejected', () => {
  for (const bad of ['!@#$', 'AB==', 'AAB=', 'Zg', 'Zg=', ' Zg==   ', '-_8=', 'a===', null]) {
    assert.throws(() => decodeBase64(bad));
  }
});

test('UTF-8 preserves Unicode and BOM, rejecting malformed input without replacement', () => {
  const value = '\uFEFF🚀 Ελληνικά मराठी';
  assert.equal(decodeUtf8(encodeUtf8(value)), value);
  assert.throws(() => decodeUtf8(new Uint8Array([0xc0, 0xaf])));
  assert.throws(() => encodeUtf8('\uD800'));
});

test('correct owner passphrase verifies the serialized record and unlocks a restricted KEK', async () => {
  const { record } = owner;
  assert.deepEqual(record.kdf, {
    version: 1, algorithm: 'PBKDF2', hash: 'SHA-256', iterations: 600000, salt: record.kdf.salt,
  });
  assert.equal(decodeBase64(record.kdf.salt).length, 16);
  assert.equal(decodeBase64(record.iv).length, 12);
  assert.equal(decodeBase64(record.tag).length, 16);
  assert.ok(!JSON.stringify(record).includes(ownerPhrase));
  const kek = await unlockOwnerKey(ownerPhrase, jsonCopy(record));
  assert.equal(kek.algorithm.name, 'AES-KW');
  assert.equal(kek.algorithm.length, 256);
  assert.deepEqual(kek.usages, ['wrapKey', 'unwrapKey']);
  assert.equal(kek.extractable, false);
  await assert.rejects(crypto.subtle.exportKey('raw', kek));
  await unwrapOwnerDek(kek, asset.envelope);
});

test('incorrect owner passphrase and tampered check both fail without secret details', async () => {
  const failure = { message: 'Owner key verification failed.' };
  await assert.rejects(unlockOwnerKey('incorrect synthetic input', owner.record), failure);
  for (const key of ['tag', 'iv']) {
    const changed = { ...owner.record, [key]: tamper(owner.record[key]) };
    await assert.rejects(unlockOwnerKey(ownerPhrase, changed), failure);
  }
  await assert.rejects(createOwnerKey(''));
});

test('owner key-check and KEK follow distinct v1 PBKDF2 domains', async () => {
  const { kdf, iv, tag } = owner.record;
  const verification = await deriveV1(
    ownerPhrase, kdf.salt, 'owner-key-check', 'AES-GCM', ['decrypt']
  );
  const params = {
    name: 'AES-GCM', iv: decodeBase64(iv), tagLength: 128,
    additionalData: encodeUtf8(JSON.stringify(['AEVUM', 1, 'owner-key-check'])),
  };
  assert.equal((await crypto.subtle.decrypt(params, verification, decodeBase64(tag))).byteLength, 0);
  const kek = await deriveV1(
    ownerPhrase, kdf.salt, 'owner-kek', 'AES-KW', ['wrapKey', 'unwrapKey']
  );
  const recovered = await unwrapOwnerDek(kek, asset.envelope);
  assert.deepEqual(await decryptFile(recovered, ids, asset.file), file);
});

test('unsupported or malformed owner records fail validation', async () => {
  for (const patch of [
    { version: 0 }, { purpose: 'beneficiary-recovery' }, { algorithm: 'AES-256-KW' },
    { iv: 'AAAA' }, { tag: encodeBase64(randomBytes(15)) }, { unexpected: true },
  ]) {
    await assert.rejects(unlockOwnerKey(ownerPhrase, { ...owner.record, ...patch }), /Invalid/);
  }
});

test('owner and kit reject invalid KDF profiles before authentication', async () => {
  for (const patch of [
    { version: 2 }, { algorithm: 'unknown' }, { hash: 'SHA-512' }, { iterations: 1 },
    { iterations: 600001 }, { iterations: '600000' }, { extra: true },
    { salt: encodeBase64(randomBytes(15)) }, { salt: 'not base64!' },
  ]) {
    const record = { ...owner.record, kdf: { ...owner.record.kdf, ...patch } };
    const kit = { ...recipient.kit, kdf: { ...recipient.kit.kdf, ...patch } };
    const invalid = /Invalid cryptographic input|Invalid Base64/;
    await assert.rejects(unlockOwnerKey(ownerPhrase, record), invalid);
    await assert.rejects(importBeneficiaryRecoveryKit(kitPhrase, kit, recipient.publicKey), invalid);
  }
});

test('different salts produce independent owner KEKs for the same passphrase', async () => {
  assert.notEqual(owner.record.kdf.salt, otherOwner.record.kdf.salt);
  await assert.rejects(unwrapOwnerDek(otherOwner.kek, asset.envelope));
});

test('owner recovers a non-extractable AES-256-GCM DEK for decrypting and editing', async () => {
  assert.equal(dek.algorithm.name, 'AES-GCM');
  assert.equal(dek.algorithm.length, 256);
  assert.equal(dek.extractable, false);
  assert.deepEqual(dek.usages, ['encrypt', 'decrypt']);
  assert.equal(decodeBase64(asset.envelope.owner.wrappedDek).length, 40);
  await assert.rejects(crypto.subtle.exportKey('raw', dek));
});

test('wrong owner KEK and corrupted owner wrapping cannot recover or rewrap a DEK', async () => {
  const wrong = await unlockOwnerKey(ownerPhrase, otherOwner.record);
  await assert.rejects(unwrapOwnerDek(wrong, shared));
  await assert.rejects(rewrapForBeneficiary(wrong, ids, asset, recipient.publicKey));
  const corrupt = jsonCopy(shared);
  corrupt.owner.wrappedDek = tamper(corrupt.owner.wrappedDek);
  await assert.rejects(unwrapOwnerDek(owner.kek, corrupt));
});

test('binary files including empty ArrayBuffers round trip with a 128-bit tag', async () => {
  assert.equal(asset.file.ciphertext.length, file.length + 16);
  assert.deepEqual(await decryptFile(dek, ids, asset.file), file);
  const empty = await encryptAsset(owner.kek, ids, { file: new ArrayBuffer(0) });
  const key = await unwrapOwnerDek(owner.kek, empty.envelope);
  assert.equal((await decryptFile(key, ids, empty.file)).length, 0);
});

test('new files use independent DEKs and every file and metadata edit uses a new IV', async () => {
  const second = await encryptAsset(owner.kek, ids, { file, metadata });
  assert.notEqual(second.envelope.owner.wrappedDek, asset.envelope.owner.wrappedDek);
  await assert.rejects(decryptFile(dek, ids, second.file));
  const edit = await encryptMetadata(dek, ids, metadata);
  const next = await encryptMetadata(dek, ids, { note: 'changed' });
  const ivs = [asset.file, asset.metadata, second.file, second.metadata, edit, next].map(p => p.iv);
  assert.equal(new Set(ivs).size, ivs.length);
  for (const iv of ivs) assert.equal(decodeBase64(iv).length, 12);
  assert.deepEqual(await decryptMetadata(dek, ids, next), { note: 'changed' });
});

test('tampering with binary ciphertext, authentication tag or encrypted metadata fails', async () => {
  for (const offset of [0, asset.file.ciphertext.length - 1]) {
    const ciphertext = asset.file.ciphertext.slice();
    ciphertext[offset] ^= 1;
    await assert.rejects(decryptFile(dek, ids, { ...asset.file, ciphertext }), /authentication/);
  }
  const changed = { ...asset.metadata, ciphertext: tamper(asset.metadata.ciphertext) };
  await assert.rejects(decryptMetadata(dek, ids, changed), /authentication/);
});

test('modified IVs and invalid lengths, encodings and versions fail closed', async () => {
  for (const patch of [
    { iv: tamper(asset.file.iv) }, { iv: encodeBase64(randomBytes(11)) }, { version: 2 },
    { ciphertext: randomBytes(15) }, { ciphertext: [] }, { iv: '' },
  ]) {
    await assert.rejects(decryptFile(dek, ids, { ...asset.file, ...patch }));
  }
  for (const patch of [{ ciphertext: '!!!!' }, { ciphertext: '' }, { version: 0 }]) {
    await assert.rejects(decryptMetadata(dek, ids, { ...asset.metadata, ...patch }));
  }
});

test('v1 AAD fixes field order, canonicalizes UUIDs and binds both IDs and purpose', async () => {
  const { iv, ciphertext } = asset.file;
  const aad = encodeUtf8(JSON.stringify(['AEVUM', 1, ids.vaultId, ids.assetId, 'file']));
  const params = { name: 'AES-GCM', iv: decodeBase64(iv), tagLength: 128, additionalData: aad };
  assert.deepEqual(toUint8Array(await crypto.subtle.decrypt(params, dek, ciphertext)), file);
  const upper = { ...ids, assetId: ids.assetId.toUpperCase() };
  assert.deepEqual(await decryptFile(dek, upper, asset.file), file);
  for (const field of ['assetId', 'vaultId']) {
    const changed = { ...ids, [field]: crypto.randomUUID() };
    await assert.rejects(decryptFile(dek, changed, asset.file), /authentication/);
    await assert.rejects(decryptMetadata(dek, changed, asset.metadata), /authentication/);
  }
  const swapped = { ...asset.metadata, ciphertext: decodeBase64(asset.metadata.ciphertext) };
  await assert.rejects(decryptFile(dek, ids, swapped), /authentication/);
});

test('optimistic IDs, missing IDs and missing asset contents are rejected', async () => {
  for (const field of ['vaultId', 'assetId']) {
    for (const invalid of ['temp-asset-12345-abcde', undefined, '', ids.assetId + ' ']) {
      const bad = { ...ids, [field]: invalid };
      await assert.rejects(encryptAsset(owner.kek, bad, { file }));
      await assert.rejects(encryptMetadata(dek, bad, metadata));
    }
  }
  await assert.rejects(encryptAsset(owner.kek, ids, {}));
});

test('Unicode JSON metadata round trips and lossy JSON inputs fail', async () => {
  assert.deepEqual(await decryptMetadata(dek, ids, jsonCopy(asset.metadata)), metadata);
  await assert.rejects(encryptMetadata(dek, ids, { bad: NaN }));
  await assert.rejects(encryptMetadata(dek, ids, { missing: undefined }));
});

test('metadata-only instructions require no attached file', async () => {
  const instruction = { note: 'Synthetic instruction ✉️' };
  const result = await encryptAsset(owner.kek, ids, { metadata: instruction });
  assert.ok(!('file' in result));
  const key = await unwrapOwnerDek(owner.kek, result.envelope);
  assert.deepEqual(await decryptMetadata(key, ids, result.metadata), instruction);
});

test('private assets omit all beneficiary fields even after creating a shared copy', async () => {
  assert.deepEqual(Object.keys(asset.envelope).sort(), ['owner', 'version']);
  assert.deepEqual(Object.keys(asset.envelope.owner).sort(), ['algorithm', 'wrappedDek']);
  assert.deepEqual(parseDekEnvelope(jsonCopy(asset.envelope)), asset.envelope);
  await assert.rejects(unwrapBeneficiaryDek(recipient.privateKey, asset.envelope));
});

test('beneficiary generates RSA-OAEP-3072 SHA-256 keys with exponent 65537 and narrow usages', () => {
  for (const key of [recipient.publicKey, recipient.privateKey]) {
    assert.equal(key.algorithm.name, 'RSA-OAEP');
    assert.equal(key.algorithm.modulusLength, 3072);
    assert.equal(key.algorithm.hash.name, 'SHA-256');
    assert.deepEqual(key.algorithm.publicExponent, new Uint8Array([1, 0, 1]));
  }
  assert.deepEqual(recipient.publicKey.usages, ['wrapKey']);
  assert.deepEqual(recipient.privateKey.usages, ['unwrapKey']);
  assert.equal(recipient.privateKey.extractable, false);
});

test('SPKI export/import preserves the Base64 SHA-256 fingerprint of the DER bytes', async () => {
  const spki = await exportBeneficiaryPublicKey(recipient.publicKey);
  const imported = await importBeneficiaryPublicKey(spki);
  const digest = await crypto.subtle.digest('SHA-256', decodeBase64(spki));
  assert.equal(await exportBeneficiaryPublicKey(imported), spki);
  assert.equal(await publicKeyFingerprint(imported), encodeBase64(toUint8Array(digest)));
  assert.equal(recipient.kit.publicKeyFingerprint, await publicKeyFingerprint(imported));
});

test('invalid SPKI, wrong RSA parameters, key types and usages are rejected', async () => {
  const spki = decodeBase64(await exportBeneficiaryPublicKey(recipient.publicKey));
  const rsa = { name: 'RSA-OAEP', hash: 'SHA-256' };
  const wrongUsage = await crypto.subtle.importKey('spki', spki, rsa, true, ['encrypt']);
  const wrongHash = await crypto.subtle.importKey(
    'spki', spki, { ...rsa, hash: 'SHA-384' }, true, ['wrapKey']
  );
  for (const bad of [wrongUsage, wrongHash, recipient.privateKey, owner.kek]) {
    await assert.rejects(encryptAsset(owner.kek, ids, { file }, bad));
  }
  await assert.rejects(unwrapBeneficiaryDek(recipient.publicKey, shared));
  const smaller = await crypto.subtle.generateKey(
    { ...rsa, modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]) },
    true, ['wrapKey', 'unwrapKey']
  );
  await assert.rejects(exportBeneficiaryPublicKey(smaller.publicKey));
  const smallerSpki = await crypto.subtle.exportKey('spki', smaller.publicKey);
  await assert.rejects(importBeneficiaryPublicKey(encodeBase64(toUint8Array(smallerSpki))));
  const wrongExponent = spki.slice();
  wrongExponent[wrongExponent.length - 1] = 3;
  for (const invalid of ['!!!!', encodeBase64(wrongExponent), encodeBase64(randomBytes(422))]) {
    await assert.rejects(importBeneficiaryPublicKey(invalid));
  }
});

test('owner rewraps a DEK for the beneficiary without changing the owner wrapping', async () => {
  assert.deepEqual(shared.owner, asset.envelope.owner);
  assert.equal(decodeBase64(shared.beneficiary.wrappedDek).length, 384);
  assert.equal(shared.beneficiary.publicKeyFingerprint, recipient.kit.publicKeyFingerprint);
  const key = await unwrapBeneficiaryDek(recipient.privateKey, jsonCopy(shared));
  assert.equal(key.extractable, false);
  assert.deepEqual(key.usages, ['decrypt']);
  assert.deepEqual(await decryptFile(key, ids, asset.file), file);
  await assert.rejects(encryptMetadata(key, ids, metadata));
});

test('rewrapping requires a payload that authenticates both the selected DEK and trusted IDs', async () => {
  const otherIds = { ...ids, assetId: crypto.randomUUID() };
  const other = await encryptAsset(owner.kek, otherIds, { file });
  const share = (value) => rewrapForBeneficiary(owner.kek, ids, value, recipient.publicKey);
  await assert.rejects(share({ ...asset, envelope: other.envelope }), /authentication/);
  await assert.rejects(share(other), /authentication/);
  await assert.rejects(share({ envelope: asset.envelope }));
  const fileOnly = await encryptAsset(owner.kek, ids, { file });
  const key = await unwrapBeneficiaryDek(recipient.privateKey, await share(fileOnly));
  assert.deepEqual(await decryptFile(key, ids, fileOnly.file), file);
});

test('wrong beneficiary, changed RSA ciphertext and substituted fingerprint all fail', async () => {
  await assert.rejects(unwrapBeneficiaryDek(otherRecipient.privateKey, shared));
  for (const field of ['wrappedDek', 'publicKeyFingerprint']) {
    const changed = jsonCopy(shared);
    changed.beneficiary[field] = tamper(changed.beneficiary[field]);
    await assert.rejects(unwrapBeneficiaryDek(recipient.privateKey, changed));
  }
});

test('RSA wrapping of a shorter AES key cannot masquerade as a v1 DEK', async () => {
  const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 128 }, true, ['encrypt']);
  const invalid = jsonCopy(shared);
  const fingerprint = invalid.beneficiary.publicKeyFingerprint;
  const label = encodeUtf8(JSON.stringify(['AEVUM', 1, 'beneficiary-dek', fingerprint]));
  const wrapped = await crypto.subtle.wrapKey('raw', key, recipient.publicKey, {
    name: 'RSA-OAEP', label,
  });
  invalid.beneficiary.wrappedDek = encodeBase64(toUint8Array(wrapped));
  await assert.rejects(unwrapBeneficiaryDek(recipient.privateKey, invalid), /Invalid cryptographic/);
});

test('freshly salted and encrypted JSON recovery kit restores a non-extractable private key', async () => {
  const kit = jsonCopy(recipient.kit);
  assert.equal(kit.kdf.iterations, 600000);
  assert.equal(decodeBase64(kit.kdf.salt).length, 16);
  assert.equal(decodeBase64(kit.iv).length, 12);
  assert.notEqual(kit.kdf.salt, otherRecipient.kit.kdf.salt);
  assert.notEqual(kit.iv, otherRecipient.kit.iv);
  assert.ok(!JSON.stringify(kit).includes(kitPhrase));
  const key = await importBeneficiaryRecoveryKit(kitPhrase, kit, recipient.publicKey);
  assert.equal(key.type, 'private');
  assert.equal(key.extractable, false);
  assert.deepEqual(key.usages, ['unwrapKey']);
  await assert.rejects(crypto.subtle.exportKey('pkcs8', key));
  await unwrapBeneficiaryDek(key, shared);
});

test('recovery rejects an incorrect passphrase and a different trusted public key', async () => {
  const { kit, publicKey } = recipient;
  await assert.rejects(importBeneficiaryRecoveryKit('wrong synthetic input', kit, publicKey), {
    message: 'Beneficiary recovery failed.',
  });
  await assert.rejects(importBeneficiaryRecoveryKit(kitPhrase, kit, otherRecipient.publicKey));
});

test('recovery rejects tampered ciphertext, IV, salt and authenticated fingerprint', async () => {
  const { kit, publicKey } = recipient;
  const tampered = [
    { ...kit, encryptedPrivateKey: tamper(kit.encryptedPrivateKey) },
    { ...kit, iv: tamper(kit.iv) },
    { ...kit, kdf: { ...kit.kdf, salt: tamper(kit.kdf.salt) } },
  ];
  for (const value of tampered) {
    await assert.rejects(importBeneficiaryRecoveryKit(kitPhrase, value, publicKey), /recovery failed/);
  }
  const changed = { ...kit, publicKeyFingerprint: otherRecipient.kit.publicKeyFingerprint };
  await assert.rejects(
    importBeneficiaryRecoveryKit(kitPhrase, changed, otherRecipient.publicKey), /recovery failed/
  );
});

test('malformed, extra, truncated and unsupported recovery-kit fields are rejected', async () => {
  const { kit, publicKey } = recipient;
  for (const patch of [
    { version: 2 }, { purpose: 'owner-key-check' }, { algorithm: 'AES-128-GCM' },
    { keyAlgorithm: 'RSA-OAEP' }, { iv: 'AAAA' }, { publicKeyFingerprint: '////' },
    { encryptedPrivateKey: 'AAAA' }, { encryptedPrivateKey: encodeBase64(randomBytes(2049)) },
    { kdf: null }, { privateKey: 'unexpected' },
  ]) {
    await assert.rejects(importBeneficiaryRecoveryKit(kitPhrase, { ...kit, ...patch }, publicKey));
  }
});

test('a correctly authenticated kit containing a mismatched private key fails the RSA challenge', async () => {
  const kit = jsonCopy(otherRecipient.kit);
  const recoveryKey = await deriveV1(
    kitPhrase, kit.kdf.salt, 'beneficiary-recovery', 'AES-GCM', ['wrapKey', 'unwrapKey']
  );
  const params = () => ({
    name: 'AES-GCM', iv: decodeBase64(kit.iv), tagLength: 128,
    additionalData: encodeUtf8(JSON.stringify([
      'AEVUM', 1, 'beneficiary-recovery', 'RSA-OAEP-3072-SHA256', kit.publicKeyFingerprint,
    ])),
  });
  const wrongPrivateKey = await crypto.subtle.unwrapKey(
    'pkcs8', decodeBase64(kit.encryptedPrivateKey), recoveryKey, params(),
    { name: 'RSA-OAEP', hash: 'SHA-256' }, true, ['unwrapKey']
  );
  kit.publicKeyFingerprint = recipient.kit.publicKeyFingerprint;
  kit.iv = encodeBase64(randomBytes(12));
  const wrapped = await crypto.subtle.wrapKey('pkcs8', wrongPrivateKey, recoveryKey, params());
  kit.encryptedPrivateKey = encodeBase64(toUint8Array(wrapped));
  await assert.rejects(
    importBeneficiaryRecoveryKit(kitPhrase, kit, recipient.publicKey), /recovery failed/
  );
});

test('envelope deserialization rejects invalid versions, algorithms, lengths and partial recipients', async () => {
  assert.deepEqual(parseDekEnvelope(jsonCopy(shared)), shared);
  const { owner: wrap, beneficiary } = shared;
  for (const bad of [
    null, [], {}, { ...shared, version: 2 }, { ...shared, owner: undefined },
    { ...shared, owner: { ...wrap, algorithm: 'AES-KW' } },
    { ...shared, owner: { ...wrap, wrappedDek: '!!!!' } },
    { ...shared, owner: { ...wrap, wrappedDek: encodeBase64(randomBytes(39)) } },
    { ...shared, beneficiary: null }, { ...shared, beneficiary: undefined },
    { ...shared, beneficiary: { wrappedDek: beneficiary.wrappedDek } },
    { ...shared, beneficiary: { ...beneficiary, algorithm: 'RSA-OAEP' } },
    { ...shared, beneficiary: { ...beneficiary, wrappedDek: wrap.wrappedDek } },
    { ...shared, beneficiary: { ...beneficiary, publicKeyFingerprint: 'AAAA' } },
    { ...asset.envelope, beneficiaryWrappedDek: beneficiary.wrappedDek },
  ]) {
    assert.throws(() => parseDekEnvelope(bad));
    await assert.rejects(unwrapOwnerDek(owner.kek, bad));
    await assert.rejects(unwrapBeneficiaryDek(recipient.privateKey, bad));
  }
});

test('owner-to-beneficiary lifecycle works with SPKI, serialized records and a metadata edit', async () => {
  const spki = await exportBeneficiaryPublicKey(recipient.publicKey);
  const publicKey = await importBeneficiaryPublicKey(spki);
  const kek = await unlockOwnerKey(ownerPhrase, jsonCopy(owner.record));
  const result = await encryptAsset(kek, ids, { file, metadata }, publicKey);
  const envelope = jsonCopy(result.envelope);
  const ownerDek = await unwrapOwnerDek(kek, envelope);
  const update = { ...metadata, note: 'Updated synthetic note' };
  const edited = await encryptMetadata(ownerDek, ids, update);
  const restored = await importBeneficiaryRecoveryKit(kitPhrase, jsonCopy(recipient.kit), publicKey);
  const beneficiaryDek = await unwrapBeneficiaryDek(restored, envelope);
  assert.deepEqual(await decryptFile(beneficiaryDek, ids, result.file), file);
  assert.deepEqual(await decryptMetadata(beneficiaryDek, ids, result.metadata), metadata);
  assert.deepEqual(await decryptMetadata(beneficiaryDek, ids, jsonCopy(edited)), update);
});

test('10 MiB binary file round trip', async () => {
  const large = randomBytes(10 * 1024 * 1024);
  const result = await encryptAsset(owner.kek, ids, { file: large });
  assert.equal(result.file.ciphertext.length, large.length + 16);
  const key = await unwrapOwnerDek(owner.kek, result.envelope);
  assert.deepEqual(await decryptFile(key, ids, result.file), large);
});
