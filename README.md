# Aevum

**Decentralized Digital Continuity Vault**

> *"People should prepare their digital lives before an emergency."*

Aevum is a privacy-first, blockchain-based digital continuity platform that helps individuals and families securely preserve critical digital assets and pass them on to designated beneficiaries under predefined conditions—without relying on a single centralized authority to control ownership or recovery.

---

## The Problem

People manage increasingly vital parts of their lives digitally—financial records, account credentials, Web3 assets, personal messages, and legal instructions. When someone unexpectedly becomes unavailable or passes away, their family often has no verifiable, secure way to identify or recover that information.

Aevum solves this with a **dead-man's-switch recovery model** backed by client-side cryptography, decentralized storage, and smart-contract-enforced authorization—wrapped in a clean, approachable interface built for everyday families, not just crypto natives.

---

## How It Works

1. **Create a Vault:** Set up a personal digital continuity vault and configure a check-in schedule (default: **180-day check-in interval** and **30-day grace period**; configurable to 90/180/365 days and 30/45/60 days).
2. **Organize & Encrypt Assets:** Add records across five categories—*Financial & Investment Records*, *Digital Accounts & Services*, *Cryptocurrency & Web3*, *Personal Memories & Messages*, and *Private Files & Instructions*. Files are encrypted client-side before leaving the device *(planned in Phases 4–5)*.
3. **Designate a Beneficiary:** Assign a trusted beneficiary and choose which vault items are shared upon recovery.
4. **Periodic Check-Ins:** Confirm activity before each check-in deadline.
5. **Grace Period & Recovery:** If a deadline is missed, the grace period begins. If it expires without a check-in, the smart contract marks the vault eligible for recovery, allowing the authorized beneficiary to decrypt and access designated assets.

---

## Hybrid Decentralized Architecture

Aevum uses centralized infrastructure only where it improves usability, while keeping ownership, encryption, authorization, and recovery under user control.

| Layer | Technology | Responsibility | Status |
| :--- | :--- | :--- | :--- |
| **Frontend** | React 19, TypeScript, Vite, Tailwind CSS, React Router | Modern SaaS UI, routing, client-side workflows | Implemented |
| **Authentication** | Supabase Auth | Email/password auth, session management, password recovery | Implemented |
| **Application Database** | Supabase PostgreSQL + RLS | Non-sensitive metadata, vault/asset indexing, activity logs | Implemented |
| **Wallet Integration** | Ethers.js (EIP-1193) | Wallet linking & cryptographic ownership verification | In Progress (Phase 2) |
| **Smart Contracts** | Solidity (EVM-compatible) | Vault ownership, beneficiary authorization, check-ins, recovery eligibility | Planned (Phase 3) |
| **Decentralized Storage** | IPFS / Filecoin | Content-addressed storage for encrypted asset payloads | Planned (Phase 4) |
| **Cryptography** | Client-side AES-256-GCM + Key Wrapping | Per-asset DEKs, KEK wrapping, advance beneficiary key-sharing | Planned (Phase 5) |

### Core Security Principles
- **Zero Plaintext Secrets in the Database:** Original sensitive files and plaintext encryption keys are never stored in Supabase, IPFS, or smart contracts.
- **Strict Tenant Isolation:** All database tables enforce PostgreSQL Row Level Security (RLS) scoped to `auth.uid()`.
- **Smart Contracts as Recovery Authority:** Supabase acts strictly as an indexing and UI layer; on-chain contracts are designed to be the sole source of truth for ownership and recovery eligibility.
- **No Private Data On-Chain:** Blockchain state stores only authorization rules, deadlines, and non-sensitive identifiers.

---

## Project Structure

Aevum is organized as an **npm workspaces** monorepo:

```text
Aevum/
├── frontend/          # React + TypeScript + Vite web application
│   └── src/
│       ├── components/  # AppShell, Sidebar, Topbar, RouteGuards, CheckInTimeline, etc.
│       ├── config/      # Asset categories & default recovery schedule config
│       ├── context/     # AuthContext & VaultContext (Supabase-backed state)
│       ├── contracts/   # Smart contract ABIs & helpers (Phase 3)
│       ├── crypto/      # Client-side encryption & key management (Phase 5)
│       ├── lib/         # Supabase client initialization
│       ├── pages/       # Overview, MyVault, AddAsset, Beneficiaries, RecoverySettings, Activity, Auth
│       ├── services/    # vaultService.ts (Supabase CRUD) & upcoming Web3 services
│       ├── types/       # Shared frontend TypeScript definitions
│       └── utils/       # Date & countdown helpers
├── backend/           # Backend services workspace
├── blockchain/        # Solidity smart contracts workspace (Phase 3)
├── shared/            # Shared types & utilities across workspaces
├── docs/              # Architecture & project documentation
└── package.json       # Root npm workspace configuration