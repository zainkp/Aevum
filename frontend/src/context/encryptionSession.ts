import { createOwnerKey, unlockOwnerKey, type OwnerKeyRecord } from '../crypto/index.ts';
import { deserializeOwnerKeyRecord, serializeOwnerKeyRecord } from '../persistence/cryptoPersistence.ts';
import type {
  initializeVaultEncryption,
  readVaultEncryption,
  VaultEncryptionRow,
} from '../services/vaultService.ts';

export type EncryptionStatus = 'loading' | 'unconfigured' | 'locked' | 'unlocked' | 'error';
export interface EncryptionSnapshot {
  status: EncryptionStatus;
  busy: boolean;
  message: string | null;
}

interface VaultStore {
  resolve: (ownerId: string) => Promise<string>;
  read: typeof readVaultEncryption;
  initialize: typeof initializeVaultEncryption;
}

export const IDLE_LIMIT = 15 * 60 * 1000;
const READ_ERROR = 'Could not verify the vault encryption settings. Check your connection and try again.';
const INVALID_RECORD = 'The saved encryption settings are incomplete or unsupported. They need attention before you can continue.';
const ALREADY_SET = 'Encryption is already set up. Enter the saved vault passphrase to unlock.';
const VAULT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function validateSetup(phrase: string, confirmation: string, acknowledged: boolean) {
  if (Array.from(phrase).length < 12 || !phrase.trim()) return 'Use at least 12 characters for your vault passphrase.';
  if (confirmation !== phrase) return 'The passphrases do not match.';
  if (!acknowledged) return 'Please acknowledge the risk of losing your vault passphrase.';
  return null;
}

// One instance per mounted provider. Only the public snapshot enters React state.
export function createEncryptionSession(store: VaultStore, notify: (state: EncryptionSnapshot) => void) {
  let ownerId: string | null = null;
  let vaultId: string | null = null;
  let record: OwnerKeyRecord | null = null;
  let kek: CryptoKey | null = null;
  let lifetime = new AbortController();
  let generation = 0;
  let lastActivity = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let state: EncryptionSnapshot = { status: 'loading', busy: false, message: null };

  function publish(status: EncryptionStatus, message: string | null = null, busy = false) {
    state = { status, message, busy };
    notify(state);
  }

  function invalidate() {
    generation++;
    kek = null;
    lifetime.abort();
    lifetime = new AbortController();
    lastActivity = 0;
    clearTimeout(timer);
    timer = undefined;
  }

  function lockVault() {
    invalidate();
    if (record) publish('locked');
    else if (state.busy || state.status === 'loading') publish('error', READ_ERROR);
  }

  function dismissMessage() {
    if (!state.busy && (state.status === 'locked' || state.status === 'unconfigured')) {
      publish(state.status);
    }
  }

  function checkExpiry() {
    if (!kek) return false;
    const elapsed = Date.now() - lastActivity;
    if (elapsed < 0 || elapsed >= IDLE_LIMIT) {
      lockVault();
      return false;
    }
    return true;
  }

  function activity() {
    // A delayed event after suspension must never revive an expired key.
    if (checkExpiry()) lastActivity = Date.now();
  }

  function scheduleExpiry() {
    if (checkExpiry()) {
      timer = setTimeout(scheduleExpiry, IDLE_LIMIT - (Date.now() - lastActivity));
    }
  }

  function retain(key: CryptoKey) {
    kek = key;
    lastActivity = Date.now();
    publish('unlocked');
    scheduleExpiry();
  }

  function validated(row: VaultEncryptionRow) {
    if (row.owner_id !== ownerId || row.id !== vaultId) throw new Error('Vault identity changed.');
    return deserializeOwnerKeyRecord(row);
  }

  async function loadRecord(epoch: number): Promise<boolean> {
    if (!ownerId || !vaultId || generation !== epoch) return false;
    let row: VaultEncryptionRow;
    try {
      row = await store.read(ownerId, vaultId);
    } catch {
      if (generation === epoch) publish('error', READ_ERROR);
      return false;
    }
    if (generation !== epoch) return false;
    try {
      record = validated(row);
      return true;
    } catch {
      publish('error', INVALID_RECORD);
      return false;
    }
  }

  async function refreshEncryptionStatus() {
    if (state.busy || !ownerId) return;
    invalidate();
    record = null;
    const epoch = generation;
    if (vaultId === null) {
      publish('unconfigured');
      return;
    }
    if (!VAULT_UUID.test(vaultId)) return publish('error', READ_ERROR);
    publish('loading');
    if (await loadRecord(epoch) && generation === epoch) {
      publish(record ? 'locked' : 'unconfigured');
    }
  }

  async function setIdentity(owner: string | null, vault: string | null) {
    if (ownerId === owner && vaultId === vault) return;
    // The shared lazy resolver may publish the UUID before its promise settles.
    // Setup independently checks the resolved ID before doing any key work.
    if (owner && ownerId === owner && !vaultId && vault && state.busy && state.status === 'unconfigured') {
      vaultId = vault;
      return;
    }
    invalidate();
    ownerId = owner;
    vaultId = owner ? vault : null;
    record = null;
    publish('loading');
    await refreshEncryptionStatus();
  }

  async function initialize(owner: string, id: string, phrase: string, epoch: number) {
    const generated = await createOwnerKey(phrase);
    if (epoch !== generation) return false;
    const columns = serializeOwnerKeyRecord(generated.record, new Date().toISOString());
    let row: VaultEncryptionRow | null;
    try {
      row = await store.initialize(owner, id, columns);
    } catch {
      // A timeout can occur after the write commits. Drop the candidate key
      // before looking up the actual configuration.
      return false;
    }
    if (epoch !== generation || !row || !row.encryption_enabled_at) return false;
    let saved: OwnerKeyRecord | null;
    try {
      saved = validated(row);
    } catch {
      return false;
    }
    // The adapter checks all fixed v1 fields. JSONB order and timestamp
    // formatting may differ, so compare the variable values individually.
    if (!saved || saved.kdf.salt !== generated.record.kdf.salt ||
        saved.iv !== generated.record.iv || saved.tag !== generated.record.tag ||
        Date.parse(row.encryption_enabled_at) !== Date.parse(columns.encryption_enabled_at)) {
      return false;
    }
    record = saved;
    retain(generated.kek);
    return true;
  }

  async function setupEncryption(phrase: string, confirmation: string, acknowledged: boolean) {
    if (!ownerId || state.status !== 'unconfigured' || state.busy) return;
    const validation = validateSetup(phrase, confirmation, acknowledged);
    if (validation) return publish('unconfigured', validation);
    const epoch = ++generation;
    const owner = ownerId;
    publish('unconfigured', null, true);
    try {
      const id = await store.resolve(owner);
      if (epoch !== generation) return;
      if (!VAULT_UUID.test(id) || (vaultId !== null && vaultId !== id)) return publish('error', READ_ERROR);
      vaultId = id;
      if (!(await loadRecord(epoch)) || epoch !== generation) return;
      if (record) return publish('locked', ALREADY_SET);

      if (await initialize(owner, id, phrase, epoch)) return;
      if (!(await loadRecord(epoch)) || epoch !== generation) return;
      if (record) publish('locked', ALREADY_SET);
      else publish('unconfigured', 'Encryption setup could not be confirmed. Please try again.');
    } catch {
      if (epoch === generation) publish('error', 'Could not prepare vault encryption. Check your connection and try again.');
    }
  }

  async function unlockVault(phrase: string) {
    if (!ownerId || !vaultId || !record || state.status !== 'locked' || state.busy) return;
    if (!phrase) return publish('locked', 'Enter your vault passphrase.');
    const epoch = ++generation;
    publish('locked', null, true);
    try {
      const key = await unlockOwnerKey(phrase, record);
      if (generation === epoch) retain(key);
    } catch {
      if (generation === epoch) publish('locked', 'Could not unlock your vault. Check your vault passphrase and try again.');
    }
  }

  // Internal only. An operation must target this exact session, including when
  // returning async results. Consumers of the React context never receive a key.
  async function withOwnerKey<T>(
    owner: string, vault: string,
    operation: (key: CryptoKey, signal: AbortSignal, check: () => void) => Promise<T>
  ) {
    if (!checkExpiry() || !kek || ownerId !== owner || vaultId !== vault) throw new Error('Vault locked.');
    const epoch = generation;
    const check = () => {
      if (generation !== epoch || !checkExpiry()) throw new Error('Vault locked.');
    };
    const result = await operation(kek, lifetime.signal, check);
    check();
    return result;
  }

  function dispose() {
    invalidate();
    ownerId = vaultId = record = null;
    state = { status: 'loading', busy: false, message: null };
  }

  return {
    setIdentity, refreshEncryptionStatus, setupEncryption, unlockVault, lockVault,
    checkExpiry, activity, dismissMessage, withOwnerKey, dispose,
  };
}
