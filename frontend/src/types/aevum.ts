import type { EncryptedAsset } from '../crypto/types';

export type AssetCategory =
  | 'Financial & Investment Records'
  | 'Digital Accounts & Services'
  | 'Cryptocurrency & Web3'
  | 'Personal Memories & Messages'
  | 'Private Files & Instructions';

export interface AssetAttachment {
  name: string;
  size: string;
  mimeType?: string;
}

export interface VaultAsset {
  id: string;
  encryptionVersion?: number | null;
  storage?: 'encrypted_ipfs' | 'metadata_only';
  encrypted?: Pick<EncryptedAsset, 'metadata' | 'envelope'>;
  metadataState?: 'unlocked' | 'invalid';
  title: string;
  category: AssetCategory;
  sharedWithMeera: boolean;
  updated: string;
  description: string;
  file?: AssetAttachment;
  note: string;
  isDraft?: boolean;
}

export type BeneficiaryStatus = 'Invitation sent' | 'Verified';

export interface Beneficiary {
  id: string;
  initials: string;
  name: string;
  relationship: string;
  email: string;
  personalNote?: string;
  invitedDate: string;
  status: BeneficiaryStatus;
  walletAddress?: string | null;
  isSyncedOnChain?: boolean;
}

export type OnChainVaultStatus = 'Active' | 'GracePeriod' | 'RecoveryEligible' | 'Recovered';

export interface OnChainVaultSnapshot {
  owner: string;
  beneficiary: string;
  createdAt: number;
  lastCheckIn: number;
  checkInInterval: number;
  gracePeriod: number;
  recovered: boolean;
  recoveredAt: number;
  status: OnChainVaultStatus;
  checkInDeadline: number;
  recoveryEligibleAt: number;
}

export type ActivityCategory = 'Check-ins' | 'Vault changes' | 'Recovery';

export interface ActivityEvent {
  id: string;
  date: string;
  title: string;
  detail: string;
  time: string;
  category: ActivityCategory;
  daysAgo: number;
  iconName: 'pencil' | 'plus' | 'mail' | 'check' | 'users' | 'archive';
  tileTone: 'sunken' | 'amber' | 'sage';
  pill?: {
    tone: 'sage' | 'amber' | 'sunken';
    label: string;
    iconName: 'clock' | 'check';
  };
}

export interface CheckInRecord {
  date: string;
  time: string;
  gap?: string;
}
