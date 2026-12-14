import assert from 'node:assert/strict';
import { before, test } from 'node:test';
import {
  createBeneficiaryRecoveryKit,
  createOwnerKey,
  decodeBase64,
  decryptFile,
  decryptMetadata,
  encodeBase64,
  encryptAsset,
  exportBeneficiaryPublicKey,
  publicKeyFingerprint,
  unlockOwnerKey,
  unwrapBeneficiaryDek,
  unwrapOwnerDek,
} from '../src/crypto/index.ts';
import {
  deserializeAssetEncryption,
  deserializeBeneficiaryKey,
  deserializeOwnerKeyRecord,
  serializeAssetEncryption,
  serializeBeneficiaryKey,
  serializeOwnerKeyRecord,
} from '../src/persistence/cryptoPersistence.ts';

const jsonRoundTrip = (value) => JSON.parse(JSON.stringify(value));
const passphrase = 'synthetic persistence test';
const timestamp = '2026-12-14T12:00:00.000Z';
const wallet = '0x' + '1'.repeat(40);
const ids = { vaultId: crypto.randomUUID(), assetId: crypto.randomUUID() };
const metadata = { title: '試験 🗂️', note: 'निर्देश', filename: 'synthetic.bin' };
const file = new Uint8Array([0, 255, 7, 0, 10]);
const shared = { shareWithBeneficiary: true, ipfsCid: 'synthetic-cid' };
const privateOnly = { shareWithBeneficiary: false };
let owner, recipient, instruction, attachment;

before(async () => {
  [owner, recipient] = await Promise.all([
    createOwnerKey(passphrase),
    createBeneficiaryRecoveryKit('synthetic recovery test'),
  ]);
  instruction = await encryptAsset(owner.kek, ids, { metadata });
  attachment = await encryptAsset(owner.kek, ids, { metadata, file }, recipient.publicKey);
});

test('owner JSONB preserves the complete v1 check and unlocks the original asset', async () => {
  const row = jsonRoundTrip(serializeOwnerKeyRecord(owner.record, timestamp));
  assert.deepEqual(row, {
    encryption_version: 1, encryption_enabled_at: timestamp, owner_key_record: owner.record,
  });
  assert.equal(typeof row.owner_key_record, 'object');
  assert.ok(!JSON.stringify(row).includes(passphrase));
  const record = deserializeOwnerKeyRecord(row);
  assert.deepEqual(record, owner.record);
  const kek = await unlockOwnerKey(passphrase, record);
  const dek = await unwrapOwnerDek(kek, attachment.envelope);
  assert.deepEqual(await decryptFile(dek, ids, attachment.file), file);
});

test('owner storage rejects secret-bearing objects, bad KDFs and inconsistent states', () => {
  const row = serializeOwnerKeyRecord(owner.record, timestamp);
  for (const record of [
    owner, { ...owner.record, passphrase }, { ...owner.record, version: 2 },
    { ...owner.record, kdf: { ...owner.record.kdf, iterations: 5 } },
    { ...owner.record, tag: 'AAAA' }, JSON.stringify(owner.record),
  ]) {
    assert.throws(() => serializeOwnerKeyRecord(record, timestamp));
    assert.throws(() => deserializeOwnerKeyRecord({ ...row, owner_key_record: record }));
  }
  for (const patch of [
    { encryption_version: null }, { encryption_version: 2 },
    { encryption_enabled_at: null }, { owner_key_record: null },
  ]) {
    assert.throws(() => deserializeOwnerKeyRecord({ ...row, ...patch }));
  }
});

test('beneficiary storage round trips SPKI Base64 and the SHA-256 fingerprint', async () => {
  const row = jsonRoundTrip(await serializeBeneficiaryKey(recipient.publicKey, wallet, timestamp));
  assert.deepEqual(row, {
    encryption_key_version: 1, encryption_key_registered_at: timestamp, wallet_address: wallet,
    public_encryption_key: await exportBeneficiaryPublicKey(recipient.publicKey),
    public_key_fingerprint: await publicKeyFingerprint(recipient.publicKey),
  });
  assert.match(row.public_key_fingerprint, /^[A-Za-z0-9+/]{43}=$/);
  const publicKey = await deserializeBeneficiaryKey(row);
  const asset = await encryptAsset(owner.kek, ids, { metadata }, publicKey);
  const key = await unwrapBeneficiaryDek(recipient.privateKey, asset.envelope);
  assert.deepEqual(await decryptMetadata(key, ids, asset.metadata), metadata);
});

test('beneficiary storage rejects a private key, absent wallet or mismatched fingerprint', async () => {
  const row = await serializeBeneficiaryKey(recipient.publicKey, wallet, timestamp);
  const changed = decodeBase64(row.public_key_fingerprint);
  changed[0] ^= 1;
  await assert.rejects(serializeBeneficiaryKey(recipient.privateKey, wallet, timestamp));
  await assert.rejects(serializeBeneficiaryKey(recipient.publicKey, null, timestamp));
  for (const patch of [
    { public_key_fingerprint: encodeBase64(changed) }, { public_encryption_key: '!!!!' },
    { encryption_key_version: 2 }, { encryption_key_version: null },
    { encryption_key_registered_at: null }, { wallet_address: null },
  ]) {
    await assert.rejects(deserializeBeneficiaryKey({ ...row, ...patch }));
  }
});

test('metadata-only instructions keep the exact owner envelope with all file columns null', async () => {
  const row = jsonRoundTrip(serializeAssetEncryption(instruction, privateOnly));
  assert.deepEqual(row, {
    encryption_version: 1, encryption_algorithm: 'AES-256-GCM',
    encrypted_metadata: instruction.metadata, encrypted_dek_envelope: instruction.envelope,
    share_with_beneficiary: false, storage_status: 'metadata_only',
    ipfs_cid: null, file_size_bytes: null, encryption_iv: null,
    title: 'Encrypted asset', description: '', note: '',
    file_mime_type: null, file_name: null, file_size_label: null,
  });
  assert.ok(!('beneficiary' in row.encrypted_dek_envelope));
  assert.ok(!JSON.stringify(row).includes(metadata.filename));
  const restored = deserializeAssetEncryption(row);
  assert.deepEqual(restored, instruction);
  const key = await unwrapOwnerDek(owner.kek, restored.envelope);
  assert.deepEqual(await decryptMetadata(key, ids, restored.metadata), metadata);
});

test('real v1 outputs satisfy the migration Base64 shapes and literal identifiers', () => {
  // Mirror the SQL checks locally without connecting to PostgreSQL.
  const row = jsonRoundTrip(serializeAssetEncryption(attachment, shared));
  const envelope = row.encrypted_dek_envelope;
  assert.equal(envelope.version, 1);
  assert.equal(envelope.owner.algorithm, 'AES-256-KW');
  assert.match(envelope.owner.wrappedDek, /^[A-Za-z0-9+/]{54}==$/);
  assert.equal(row.share_with_beneficiary, true);
  assert.equal(envelope.beneficiary.algorithm, 'RSA-OAEP-3072-SHA256');
  assert.match(envelope.beneficiary.wrappedDek, /^([A-Za-z0-9+/]{128}){4}$/);
  assert.match(envelope.beneficiary.publicKeyFingerprint, /^[A-Za-z0-9+/]{43}=$/);
  assert.match(row.encrypted_metadata.iv, /^[A-Za-z0-9+/]{16}$/);
  assert.ok(row.encrypted_metadata.ciphertext.length >= 24);
  assert.match(row.encryption_iv, /^[A-Za-z0-9+/]{16}$/);
  assert.notEqual(row.encryption_iv, row.encrypted_metadata.iv);
});

test('shared file and metadata survive a JSON round trip with separate binary ciphertext', async () => {
  const row = jsonRoundTrip(serializeAssetEncryption(attachment, shared));
  assert.equal(row.storage_status, 'encrypted_ipfs');
  assert.equal(row.ipfs_cid, shared.ipfsCid);
  assert.equal(row.file_size_bytes, file.length);
  assert.equal(row.encryption_iv, attachment.file.iv);
  assert.ok(!('file' in row));
  assert.deepEqual(row.encrypted_metadata, attachment.metadata);
  assert.deepEqual(row.encrypted_dek_envelope, attachment.envelope);
  const preview = deserializeAssetEncryption(row);
  assert.equal(preview.file, undefined);
  const key = await unwrapBeneficiaryDek(recipient.privateKey, preview.envelope);
  assert.deepEqual(await decryptMetadata(key, ids, preview.metadata), metadata);
  const restored = deserializeAssetEncryption(row, attachment.file.ciphertext.slice());
  assert.deepEqual(restored, attachment);
  assert.deepEqual(await decryptFile(key, ids, restored.file), file);
});

test('a valid storage shape still requires Phase 5.1 authentication before use', async () => {
  const row = jsonRoundTrip(serializeAssetEncryption(attachment, shared));
  const metadataBytes = decodeBase64(row.encrypted_metadata.ciphertext);
  metadataBytes[0] ^= 1;
  row.encrypted_metadata.ciphertext = encodeBase64(metadataBytes);
  const fileBytes = attachment.file.ciphertext.slice();
  fileBytes[0] ^= 1;
  const restored = deserializeAssetEncryption(row, fileBytes);
  const key = await unwrapOwnerDek(owner.kek, restored.envelope);
  await assert.rejects(decryptMetadata(key, ids, restored.metadata), /authentication/);
  await assert.rejects(decryptFile(key, ids, restored.file), /authentication/);
});

test('v1 storage rejects file-only assets, empty files, missing CIDs and unexpected file data', async () => {
  const fileOnly = await encryptAsset(owner.kek, ids, { file });
  const empty = await encryptAsset(owner.kek, ids, { file: new Uint8Array(), metadata });
  assert.throws(() => serializeAssetEncryption(fileOnly, shared), /requires encrypted metadata/);
  assert.throws(() => serializeAssetEncryption(empty, shared), /file size/);
  assert.throws(() => serializeAssetEncryption(attachment, { shareWithBeneficiary: true }));
  assert.throws(() => serializeAssetEncryption(instruction, shared));
  const row = serializeAssetEncryption(instruction, privateOnly);
  assert.throws(() => deserializeAssetEncryption(row, file));
  assert.throws(() => deserializeAssetEncryption({ ...row, encryption_iv: attachment.file.iv }));
});

test('file size counts original bytes and excludes the GCM tag at the 10 MiB boundary', async () => {
  const limit = 10 * 1024 * 1024;
  const large = new Uint8Array(limit + 1);
  const valid = await encryptAsset(owner.kek, ids, { metadata, file: large.subarray(0, limit) });
  const options = { ...privateOnly, ipfsCid: 'synthetic-large-cid' };
  const row = serializeAssetEncryption(valid, options);
  assert.equal(row.file_size_bytes, limit);
  assert.equal(valid.file.ciphertext.byteLength, limit + 16);
  const oversized = await encryptAsset(owner.kek, ids, { metadata, file: large });
  assert.throws(() => serializeAssetEncryption(oversized, options), /file size/);
});

test('partial or malformed metadata, envelope and file fields never fall back to legacy', () => {
  const row = serializeAssetEncryption(attachment, shared);
  const data = row.encrypted_metadata;
  const envelope = row.encrypted_dek_envelope;
  for (const patch of [
    { encryption_version: null }, { encryption_version: 2 }, { encryption_algorithm: 'AES-GCM' },
    { title: 'unredacted' }, { note: 'leak' }, { file_name: metadata.filename },
    { encrypted_metadata: null }, { encrypted_metadata: JSON.stringify(data) },
    { encrypted_metadata: { ...data, ciphertext: '!!!!' } },
    { encrypted_metadata: { ...data, ciphertext: encodeBase64(new Uint8Array(16)) } },
    { encrypted_metadata: { ...data, version: 2 } }, { encrypted_metadata: { ...data, iv: 'AAAA' } },
    { encrypted_dek_envelope: { ...envelope, version: 2 } }, { encrypted_dek_envelope: null },
    { encryption_iv: data.iv }, { encryption_iv: 'AAAA' }, { file_size_bytes: 0 },
    { storage_status: 'metadata_only' }, { storage_status: 'unknown' }, { ipfs_cid: '  ' },
  ]) {
    assert.throws(() => deserializeAssetEncryption({ ...row, ...patch }));
  }
  assert.throws(() => deserializeAssetEncryption(row, attachment.file.ciphertext.subarray(1)));
});

test('beneficiary wrapping requires sharing, while a sharing flag alone grants no key', () => {
  assert.throws(() => serializeAssetEncryption(attachment, { ...shared, ...privateOnly }));
  const row = serializeAssetEncryption(attachment, shared);
  assert.throws(() => deserializeAssetEncryption({ ...row, share_with_beneficiary: false }));
  const flagged = serializeAssetEncryption(instruction, { shareWithBeneficiary: true });
  assert.ok(!('beneficiary' in deserializeAssetEncryption(flagged).envelope));
});

test('null-version legacy rows remain unencrypted regardless of pre-existing columns', async () => {
  assert.equal(deserializeOwnerKeyRecord({
    encryption_version: null, encryption_enabled_at: null, owner_key_record: null,
  }), null);
  assert.equal(await deserializeBeneficiaryKey({
    encryption_key_version: null, encryption_key_registered_at: null, wallet_address: null,
    public_encryption_key: 'legacy value', public_key_fingerprint: null,
  }), null);
  const legacy = {
    ...serializeAssetEncryption(attachment, shared),
    encryption_version: null, encrypted_metadata: null, title: 'Legacy',
  };
  assert.equal(deserializeAssetEncryption(legacy), null);
  assert.equal(deserializeAssetEncryption({
    ...legacy, encryption_algorithm: null, encryption_iv: null, encrypted_dek_envelope: null,
  }), null);
  assert.throws(() => deserializeAssetEncryption({ ...legacy, encryption_version: undefined }));
});
