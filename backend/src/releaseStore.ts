import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type {
  AssetReleaseDescriptor,
  OwnerReleaseAuthorization,
  SealedEnvelopePayload,
} from '../../shared/releaseContract.mts';
import type { BeneficiaryRegistration } from '../../frontend/src/services/beneficiaryRegistration.ts';
import { ReleaseAuthError } from './chainVerifier.ts';

export interface StoredReleaseRecord {
  id: string;
  status: 'active' | 'retired';
  releaseVersion: 1;
  isShared: true;
  isDraft: false;
  chainId: number;
  contractAddress: string;
  onChainVaultId: string;
  vaultId: string;
  assetId: string;
  owner: string;
  beneficiary: string;
  publicKeyFingerprint: string;
  enrollmentGeneration: string;
  registrationDigest: string;
  releaseKeyId: string;
  releaseKeyFingerprint: string;
  envelopeHash: string;
  sealedEnvelope: SealedEnvelopePayload;
  ownerAuthorization: OwnerReleaseAuthorization;
  registrationProof: BeneficiaryRegistration;
  assetDescriptor?: AssetReleaseDescriptor;
  createdAt: string;
  retiredAt: string | null;
}

export interface ReleaseStore {
  getActiveAssetRecord(vaultId: string, assetId: string): Promise<StoredReleaseRecord | null>;
  listActiveRecordsByOnChainVault(
    chainId: number,
    contractAddress: string,
    onChainVaultId: string,
    beneficiary: string
  ): Promise<StoredReleaseRecord[]>;
  saveReleaseRecord(record: Omit<StoredReleaseRecord, 'id' | 'createdAt' | 'retiredAt'>): Promise<{
    created: boolean;
    record: StoredReleaseRecord;
  }>;
  retireGeneration(vaultId: string, enrollmentGeneration: string): Promise<number>;
  consumeNonce(nonce: string, expiresAt: number, nowSeconds: number): Promise<boolean>;
}

interface SerializedStore {
  records: StoredReleaseRecord[];
  nonces: Record<string, number>;
}

export class LocalReleaseStore implements ReleaseStore {
  private readonly filePath?: string;
  private records: StoredReleaseRecord[] = [];
  private nonces = new Map<string, number>();

  constructor(filePath?: string) {
    this.filePath = filePath ? path.resolve(filePath) : undefined;
    if (this.filePath) {
      try {
        const parsed = JSON.parse(readFileSync(this.filePath, 'utf8')) as SerializedStore;
        this.records = Array.isArray(parsed.records) ? parsed.records : [];
        if (parsed.nonces && typeof parsed.nonces === 'object') {
          for (const [k, v] of Object.entries(parsed.nonces)) {
            if (typeof v === 'number') this.nonces.set(k, v);
          }
        }
      } catch {
        // Fresh store on first launch.
      }
    }
  }

  private flush() {
    if (!this.filePath) return;
    mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tempPath = `${this.filePath}.${process.pid}.tmp`;
    const serialized: SerializedStore = {
      records: this.records,
      nonces: Object.fromEntries(this.nonces.entries()),
    };
    writeFileSync(tempPath, JSON.stringify(serialized, null, 2), 'utf8');
    renameSync(tempPath, this.filePath);
  }

  async getActiveAssetRecord(vaultId: string, assetId: string): Promise<StoredReleaseRecord | null> {
    const v = vaultId.toLowerCase();
    const a = assetId.toLowerCase();
    return (
      this.records.find((r) => r.vaultId === v && r.assetId === a && r.status === 'active') ?? null
    );
  }

  async listActiveRecordsByOnChainVault(
    chainId: number,
    contractAddress: string,
    onChainVaultId: string,
    beneficiary: string
  ): Promise<StoredReleaseRecord[]> {
    const contractLower = contractAddress.toLowerCase();
    const vaultHex = onChainVaultId.toLowerCase();
    const benLower = beneficiary.toLowerCase();
    return this.records.filter(
      (r) =>
        r.status === 'active' &&
        r.isShared &&
        !r.isDraft &&
        r.chainId === chainId &&
        r.contractAddress.toLowerCase() === contractLower &&
        r.onChainVaultId === vaultHex &&
        r.beneficiary.toLowerCase() === benLower
    );
  }

  async saveReleaseRecord(
    input: Omit<StoredReleaseRecord, 'id' | 'createdAt' | 'retiredAt'>
  ): Promise<{ created: boolean; record: StoredReleaseRecord }> {
    const existingActive = await this.getActiveAssetRecord(input.vaultId, input.assetId);
    if (existingActive) {
      if (existingActive.enrollmentGeneration === input.enrollmentGeneration) {
        if (existingActive.envelopeHash === input.envelopeHash) {
          return { created: false, record: existingActive };
        }
        throw new ReleaseAuthError(
          409,
          'conflicting_release_record',
          'A different sealed envelope is already active for this asset and generation.'
        );
      }
      existingActive.status = 'retired';
      existingActive.retiredAt = new Date().toISOString();
    }

    const record: StoredReleaseRecord = {
      ...input,
      id: crypto.randomUUID(),
      status: 'active',
      createdAt: new Date().toISOString(),
      retiredAt: null,
    };
    this.records.push(record);
    this.flush();
    return { created: true, record };
  }

  async retireGeneration(vaultId: string, enrollmentGeneration: string): Promise<number> {
    const v = vaultId.toLowerCase();
    const gen = enrollmentGeneration.toLowerCase();
    let retiredCount = 0;
    const nowIso = new Date().toISOString();
    for (const record of this.records) {
      if (record.vaultId === v && record.enrollmentGeneration === gen && record.status === 'active') {
        record.status = 'retired';
        record.retiredAt = nowIso;
        retiredCount++;
      }
    }
    if (retiredCount > 0) this.flush();
    return retiredCount;
  }

  async consumeNonce(nonce: string, expiresAt: number, nowSeconds: number): Promise<boolean> {
    for (const [key, exp] of this.nonces.entries()) {
      if (exp <= nowSeconds) this.nonces.delete(key);
    }
    if (this.nonces.has(nonce)) {
      return false;
    }
    this.nonces.set(nonce, expiresAt);
    this.flush();
    return true;
  }
}
