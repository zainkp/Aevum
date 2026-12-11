import {
  FileText,
  Globe,
  HeartHandshake,
  Landmark,
  Wallet,
  type LucideIcon,
} from 'lucide-react';
import type { AssetCategory } from '../types/aevum';

export interface AssetCategoryDefinition {
  id: AssetCategory;
  icon: LucideIcon;
  examples: string;
  updated: string;
  guidance: string;
}

export const ASSET_CATEGORIES: AssetCategoryDefinition[] = [
  {
    id: 'Financial & Investment Records',
    icon: Landmark,
    examples:
      'Bank account references, investment account references, insurance policy information, and financial continuity instructions.',
    updated: '2 days ago',
    guidance:
      'Record account references, institution details, and continuity steps rather than login passwords.',
  },
  {
    id: 'Digital Accounts & Services',
    icon: Globe,
    examples:
      'Important online accounts, subscription services, cloud storage accounts, and account continuity instructions.',
    updated: '5 days ago',
    guidance:
      'Describe which services matter and how to close or transfer them—never store account passwords here.',
  },
  {
    id: 'Cryptocurrency & Web3',
    icon: Wallet,
    examples:
      'Crypto wallet addresses, exchange account references, Web3 platform references, and wallet recovery instructions.',
    updated: '1 week ago',
    guidance:
      'Record public wallet addresses, exchange references, and recovery instructions only. Never upload seed phrases or private keys.',
  },
  {
    id: 'Personal Memories & Messages',
    icon: HeartHandshake,
    examples:
      'Personal letters, messages for loved ones, photographs, and videos and audio memories.',
    updated: '2 weeks ago',
    guidance:
      'Keep letters, photos, and personal recordings organized for your beneficiary.',
  },
  {
    id: 'Private Files & Instructions',
    icon: FileText,
    examples:
      'Selected private files, personal instructions, important continuity information, and notes for trusted beneficiaries.',
    updated: '3 days ago',
    guidance:
      'Attach selected private files or clear step-by-step instructions intended for your trusted beneficiary.',
  },
];

export const ASSET_CATEGORY_MAP: Record<AssetCategory, AssetCategoryDefinition> =
  ASSET_CATEGORIES.reduce(
    (acc, item) => {
      acc[item.id] = item;
      return acc;
    },
    {} as Record<AssetCategory, AssetCategoryDefinition>
  );
