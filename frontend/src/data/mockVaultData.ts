import { DEFAULT_CHECK_IN_INTERVAL_DAYS } from '../config/recoveryConfig';
import type { ActivityEvent, Beneficiary, CheckInRecord, VaultAsset } from '../types/aevum';
import {
  addDays,
  createOffsetDateIso,
  formatShortDate,
  formatShortTime,
  parseValidDate,
} from '../utils/dateUtils';

export const INITIAL_LAST_CHECK_IN_ISO = createOffsetDateIso(42, 9, 42);

function buildInitialCheckInHistory(lastCheckInIso: string): CheckInRecord[] {
  const baseDate = parseValidDate(lastCheckInIso);
  if (!baseDate) return [];

  const records: CheckInRecord[] = [];
  for (let i = 0; i < 4; i++) {
    const dt = addDays(baseDate, -i * DEFAULT_CHECK_IN_INTERVAL_DAYS);
    records.push({
      date: formatShortDate(dt),
      time: i === 0 ? formatShortTime(dt) : i === 1 ? '9:15 AM' : i === 2 ? '10:04 AM' : '8:50 AM',
      gap: i === 0 ? undefined : `${DEFAULT_CHECK_IN_INTERVAL_DAYS} days`,
    });
  }
  return records;
}

export const INITIAL_CHECKIN_HISTORY: CheckInRecord[] = buildInitialCheckInHistory(
  INITIAL_LAST_CHECK_IN_ISO
);

export const INITIAL_ASSETS: VaultAsset[] = [
  {
    id: 'primary-savings',
    title: 'Primary savings account reference',
    category: 'Financial & Investment Records',
    sharedWithMeera: true,
    updated: '3 Dec',
    description:
      'Account reference and branch contact details for the household savings account at HDFC Bank.',
    file: { name: 'hdfc-savings-reference-nov26.pdf', size: '428 KB' },
    note: 'Contact branch relationship manager at Indiranagar branch and transfer standing household bill mandates.',
  },
  {
    id: 'brokerage',
    title: 'Investment brokerage reference',
    category: 'Financial & Investment Records',
    sharedWithMeera: true,
    updated: '28 Nov',
    description:
      'Account reference for long-term index fund and equity holdings held with Zerodha Demat.',
    file: { name: 'zerodha-account-reference.pdf', size: '612 KB' },
    note: 'Nominee details are on file; share client reference ID when contacting support.',
  },
  {
    id: 'term-life',
    title: 'Term life insurance policy',
    category: 'Financial & Investment Records',
    sharedWithMeera: true,
    updated: '19 Nov',
    description:
      'Policy number, insurer contact information, and nominee summary for HDFC Life term coverage.',
    file: { name: 'term-policy-schedule-2026.pdf', size: '1.2 MB' },
    note: 'Original policy document is kept in the study desk top drawer.',
  },
  {
    id: 'fd-receipts',
    title: 'Fixed deposit reference schedule',
    category: 'Financial & Investment Records',
    sharedWithMeera: false,
    updated: '12 Nov',
    description:
      'Maturity dates and bank reference numbers for three laddered deposits maturing in 2027.',
    file: { name: 'fd-maturity-schedule.pdf', size: '210 KB' },
    note: 'Keep private until maturity unless needed for household liquidity.',
  },
  {
    id: 'primary-email',
    title: 'Primary email account reference',
    category: 'Digital Accounts & Services',
    sharedWithMeera: true,
    updated: '1 Dec',
    description:
      'Service provider reference and account closure or archival instructions for main personal email.',
    file: { name: 'email-continuity-instructions.txt', size: '12 KB' },
    note: 'Use provider legacy contact flow to archive correspondence and close billing subscriptions.',
  },
  {
    id: 'cloud-storage',
    title: 'Cloud storage archive guide',
    category: 'Digital Accounts & Services',
    sharedWithMeera: true,
    updated: '26 Nov',
    description:
      'Folder structure reference and export instructions for shared family documents and tax archives.',
    file: { name: 'cloud-storage-guide.txt', size: '18 KB' },
    note: 'Contains organized folders for tax filings and archived receipts.',
  },
  {
    id: 'subscriptions-list',
    title: 'Recurring subscriptions inventory',
    category: 'Digital Accounts & Services',
    sharedWithMeera: false,
    updated: '20 Nov',
    description:
      'List of active software, utility, and media services with cancellation instructions.',
    file: { name: 'subscriptions-checklist.txt', size: '9 KB' },
    note: 'Cancel non-essential renewals once household accounts are settled.',
  },
  {
    id: 'hardware-wallet-ref',
    title: 'Hardware wallet address reference',
    category: 'Cryptocurrency & Web3',
    sharedWithMeera: true,
    updated: '24 Nov',
    description:
      'Public receiving addresses, network notes, and physical storage location for cold-storage devices (no private keys or seed phrases stored here).',
    file: { name: 'wallet-public-addresses.txt', size: '14 KB' },
    note: 'Device and written recovery instructions are stored separately in the home safe.',
  },
  {
    id: 'exchange-account-ref',
    title: 'Crypto exchange account reference',
    category: 'Cryptocurrency & Web3',
    sharedWithMeera: true,
    updated: '15 Nov',
    description:
      'Platform name, registered email reference, and official support contact process for exchange holdings.',
    file: { name: 'exchange-continuity-note.txt', size: '11 KB' },
    note: 'Follow platform estate-transfer documentation process with official identity verification.',
  },
  {
    id: 'web3-domains',
    title: 'Web3 platform & ENS references',
    category: 'Cryptocurrency & Web3',
    sharedWithMeera: false,
    updated: '9 Nov',
    description:
      'Public ENS names, multisig signer overview, and renewal schedule for Web3 services.',
    note: 'Renew primary ENS name before annual expiry if continuity is desired.',
  },
  {
    id: 'letter-to-meera',
    title: 'Letter to Meera',
    category: 'Personal Memories & Messages',
    sharedWithMeera: true,
    updated: '6 Nov',
    description: 'A personal letter for Meera with family wishes, keepsake notes, and gratitude.',
    file: { name: 'letter-for-meera.pdf', size: '156 KB' },
    note: 'Intended to be read quietly at home.',
  },
  {
    id: 'photo-archive',
    title: 'Family photo & video archive',
    category: 'Personal Memories & Messages',
    sharedWithMeera: true,
    updated: '4 Nov',
    description:
      'Index of family photographs, milestone recordings, and scanned childhood albums.',
    file: { name: 'photo-archive-index.txt', size: '24 KB' },
    note: 'Full-resolution archive sits on the labeled external drive on the study bookshelf.',
  },
  {
    id: 'household-continuity-guide',
    title: 'Household continuity instructions',
    category: 'Private Files & Instructions',
    sharedWithMeera: true,
    updated: '18 Nov',
    description:
      'Practical guide covering utility accounts, local contacts, and key locations around the apartment.',
    file: { name: 'household-continuity-notes.pdf', size: '340 KB' },
    note: 'Updated whenever monthly service providers or building contacts change.',
  },
  {
    id: 'medical-preferences',
    title: 'Personal health & care notes',
    category: 'Private Files & Instructions',
    sharedWithMeera: false,
    updated: '24 Oct',
    description:
      'Personal medical history summary, allergies, blood group, and primary physician contact details.',
    file: { name: 'health-summary-2026.pdf', size: '290 KB' },
    note: 'Dr. Rao at Manipal Hospital has a current summary on file.',
  },
];

export const INITIAL_BENEFICIARY: Beneficiary = {
  id: 'meera-mehta',
  initials: 'MM',
  name: 'Meera Mehta',
  relationship: 'Mother',
  email: 'meera.mehta@gmail.com',
  invitedDate: '29 Nov',
  status: 'Invitation sent',
};

const lastCheckInDate = parseValidDate(INITIAL_LAST_CHECK_IN_ISO);

export const INITIAL_EVENTS: ActivityEvent[] = [
  {
    id: 'e1',
    date: '3 Dec',
    title: 'Asset updated',
    detail: 'Primary savings account reference',
    time: '4:15 PM',
    category: 'Vault changes',
    daysAgo: 8,
    iconName: 'pencil',
    tileTone: 'sunken',
  },
  {
    id: 'e2',
    date: '1 Dec',
    title: 'Asset added',
    detail: 'Primary email account reference',
    time: '11:20 AM',
    category: 'Vault changes',
    daysAgo: 10,
    iconName: 'plus',
    tileTone: 'sunken',
  },
  {
    id: 'e3',
    date: '29 Nov',
    title: 'Invitation sent to Meera',
    detail: 'Email sent to meera.mehta@gmail.com',
    time: '3:08 PM',
    category: 'Vault changes',
    daysAgo: 12,
    iconName: 'mail',
    tileTone: 'amber',
    pill: { tone: 'amber', label: 'Invitation sent', iconName: 'clock' },
  },
  {
    id: 'e4',
    date: formatShortDate(lastCheckInDate),
    title: 'Check-in recorded',
    detail: `Confirmed ${DEFAULT_CHECK_IN_INTERVAL_DAYS}-day continuity schedule`,
    time: formatShortTime(lastCheckInDate),
    category: 'Check-ins',
    daysAgo: 42,
    iconName: 'check',
    tileTone: 'sage',
    pill: { tone: 'sage', label: 'Check-in recorded', iconName: 'check' },
  },
  {
    id: 'e5',
    date: '12 Nov',
    title: 'Letter shared with Meera',
    detail: "Added to Meera's recovery access",
    time: '6:30 PM',
    category: 'Vault changes',
    daysAgo: 29,
    iconName: 'users',
    tileTone: 'sunken',
  },
  {
    id: 'e6',
    date: formatShortDate(lastCheckInDate ? addDays(lastCheckInDate, -DEFAULT_CHECK_IN_INTERVAL_DAYS) : null),
    title: 'Check-in recorded',
    detail: `Confirmed ${DEFAULT_CHECK_IN_INTERVAL_DAYS}-day continuity schedule`,
    time: '9:15 AM',
    category: 'Check-ins',
    daysAgo: 222,
    iconName: 'check',
    tileTone: 'sage',
  },
  {
    id: 'e7',
    date: formatShortDate(lastCheckInDate ? addDays(lastCheckInDate, -DEFAULT_CHECK_IN_INTERVAL_DAYS * 2) : null),
    title: 'Check-in recorded',
    detail: `Confirmed ${DEFAULT_CHECK_IN_INTERVAL_DAYS}-day continuity schedule`,
    time: '10:04 AM',
    category: 'Check-ins',
    daysAgo: 402,
    iconName: 'check',
    tileTone: 'sage',
  },
  {
    id: 'e8',
    date: formatShortDate(lastCheckInDate ? addDays(lastCheckInDate, -DEFAULT_CHECK_IN_INTERVAL_DAYS * 3) : null),
    title: 'Check-in recorded',
    detail: 'First continuity check-in completed',
    time: '8:50 AM',
    category: 'Check-ins',
    daysAgo: 582,
    iconName: 'check',
    tileTone: 'sage',
  },
  {
    id: 'e9',
    date: '18 Aug',
    title: 'Vault created',
    detail: 'Aarav Mehta initialized Aevum vault',
    time: '2:10 PM',
    category: 'Vault changes',
    daysAgo: 115,
    iconName: 'archive',
    tileTone: 'sunken',
  },
];
