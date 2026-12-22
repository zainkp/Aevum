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
2. **Organize & Encrypt Assets:** Add records across five categories—*Financial & Investment Records*, *Digital Accounts & Services*, *Cryptocurrency & Web3*, *Personal Memories & Messages*, and *Private Files & Instructions*. Files and metadata are encrypted client-side before leaving the device. Finalized assets are automatically intended for beneficiary inheritance; drafts remain excluded from recovery.
3. **Designate & Enroll a Beneficiary:** Assign a trusted beneficiary wallet, issue a signed enrollment invitation, verify a client-side encrypted recovery kit, and register the beneficiary's public encryption key.
4. **Periodic Check-Ins:** Confirm activity before each check-in deadline.
5. **Grace Period, Conditional Key Release & Recovery:** If a deadline and grace period expire without a check-in, the smart contract marks the vault eligible for recovery. After a finalized on-chain recovery claim, the release service unwraps the outer release layer and the beneficiary decrypts and downloads authorized assets locally using their recovery kit.

---

## Hybrid Decentralized Architecture

Aevum uses centralized infrastructure only where it improves usability, while keeping ownership, encryption, authorization, and recovery under user control.

| Layer | Technology | Responsibility | Status |
| :--- | :--- | :--- | :--- |
| **Frontend** | React 18, TypeScript, Vite, Tailwind CSS, React Router | SaaS UI, routing, client-side crypto & recovery portals (`/enroll`, `/inheritance`, `/recover`) | Implemented |
| **Authentication** | Supabase Auth | Email/password auth, session management, password recovery | Implemented |
| **Application Database** | Supabase PostgreSQL + RLS | Non-sensitive metadata, vault/asset indexing, release registry, account links, activity logs | Implemented |
| **Wallet Integration** | Ethers.js (EIP-1193 / EIP-712) | Wallet linking, typed enrollment/link/release proofs | Implemented |
| **Smart Contracts** | Solidity (`AevumVault`, Hardhat Local `31337`) | Vault ownership, beneficiary authorization, check-ins, recovery eligibility & claims | Implemented (local) |
| **Decentralized Storage** | Pinata + public IPFS | Signed ciphertext-only uploads and client-side verified retrieval | Implemented |
| **Cryptography** | Web Crypto (PBKDF2, AES-256-GCM, AES-KW, RSA-OAEP-3072) | Per-asset DEKs, owner wrapping, doubly sealed conditional release envelopes, recovery kits | Implemented |
| **Conditional Key Release** | Node release backend + `beneficiary-account-link` Edge Function | Claim finality checks, outer key release, verified account linking | Implemented (local MVP verified) |

See [docs/beneficiary-key-release.md](docs/beneficiary-key-release.md) for the verified end-to-end local recovery results and reproducible demonstration procedure, and [docs/database-schema.md](docs/database-schema.md) for migration history and manual reconciliation notes.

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