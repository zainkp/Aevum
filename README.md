<div align="center">

<img src="frontend/public/icon-192.png" alt="Aevum icon" width="88" height="88" />

# Aevum

**A digital continuity vault for the people you trust.**

Encrypt files in your browser, keep your vault active through check-ins, and prepare selected information for a designated beneficiary.

[How it works](#how-it-works) · [Architecture](#architecture) · [Local setup](#local-setup) · [Documentation](#documentation)

**Academic mini-project · Working local MVP · Hardhat Local (31337)**

</div>

---

## Why Aevum?

Important information often lives across devices and online accounts. If its owner becomes unavailable, loved ones may not know what exists, where to find it, or how to access it.

Aevum brings that information into an encrypted vault and connects recovery to an inactivity schedule. The owner maintains control through check-ins. After the check-in interval and grace period expire, the designated beneficiary can submit an on-chain recovery claim and use their recovery kit to decrypt eligible assets.

The current implementation combines **browser-side encryption**, **IPFS file storage**, **Supabase authentication and persistence**, and a **Solidity recovery contract**. A separate release service checks the recovery claim before releasing an additional key layer.

> **Project status:** The end-to-end recovery flow has been demonstrated with Hardhat Local and hosted Supabase. This is a hybrid system with a trusted release service; public-network deployment and production key custody remain future work.

## Features

- **Encrypted files and instructions:** Encrypt supported files, titles, descriptions, notes, and original filenames locally before persistence.
- **Owner vault access:** Unlock with a vault passphrase, view encrypted records, and decrypt files for download in the browser.
- **Configurable check-ins:** Default to a **180-day check-in interval** and **30-day grace period**, with supported options of 90/180/365 days and 30/45/60 days respectively.
- **Wallet-based beneficiary enrollment:** Exchange a signed invitation and a public-key registration file, while the beneficiary retains a private encrypted recovery kit.
- **Conditional key release:** Synchronize protected asset-key envelopes and release the outer key layer after a verified recovery claim reaches the configured confirmation count.
- **Inheritance dashboard:** Link a beneficiary account to its wallet and view eligible records grouped by owner.
- **Draft isolation:** Exclude drafts and existing owner-only assets from beneficiary recovery.
- **Account access and activity:** Supabase email/password authentication, password recovery, and vault activity history.

New finalized assets are intended for inheritance automatically. Enrollment and key synchronization must complete before they are recoverable; saving an asset alone does not establish recovery readiness. Existing private records retain their sharing preference.

## What can the vault contain?

| Category | Example information |
| --- | --- |
| Financial & Investment Records | Insurance policy information, account references, and continuity instructions |
| Digital Accounts & Services | Important service references, subscriptions, and account closure or transfer instructions |
| Cryptocurrency & Web3 | Public wallet addresses, exchange references, and recovery guidance |
| Personal Memories & Messages | Letters, photographs, and messages for loved ones |
| Private Files & Instructions | Selected documents and step-by-step personal instructions |

The current upload form accepts **PDF, JPG/JPEG, PNG, and TXT**, from **1 byte to 10 MiB** per file. Instructions can be saved without an attachment. Audio and video uploads are not currently supported.

Follow the application's guidance: do not upload passwords, seed phrases, or wallet private keys. Aevum shares information; it does not automatically transfer cryptocurrency, change account ownership, or determine whether someone has died.

## How it works

### Owner

1. Sign in, connect the owner wallet, initialize vault encryption, and register the vault on-chain.
2. Configure the check-in schedule and designate the beneficiary wallet.
3. Create a signed enrollment invitation and share its link directly with the beneficiary.
4. Import the beneficiary's signed **public registration file**, review the wallet and key fingerprint, and confirm registration.
5. Add encrypted assets and synchronize shared asset keys. Confirm synchronization succeeds.
6. Check in before the deadline to keep the vault active.

### Beneficiary

1. Open the invitation with the designated wallet.
2. Generate and verify an encrypted recovery kit, then send the public registration file to the owner.
3. Keep the **recovery kit and its passphrase private**. The owner needs neither.
4. Sign in and link the beneficiary wallet on the **Inheritance** page.
5. Once the check-in interval and grace period have expired, submit the recovery claim.
6. Wait for the required confirmations, unlock the recovery kit, and decrypt eligible instructions or download files locally.

**Eligibility is not the same as release.** The contract must record a successful recovery claim, the release service must verify it, and the beneficiary must hold the matching recovery kit and passphrase. The local demo requires **three confirmations**, counting the claim block.

## Architecture

```mermaid
flowchart TD
    Browser["React app · browser encryption"]
    Supabase["Supabase Auth and PostgreSQL"]
    Edge["Supabase Edge Functions"]
    IPFS["Pinata and public IPFS"]
    Chain["AevumVault · Hardhat Local"]
    Release["Conditional release service"]

    Browser -->|"Sessions, encrypted records and indexes"| Supabase
    Browser -->|"Upload grants and account linking"| Edge
    Edge -->|"Authorization and persistence"| Supabase
    Browser -->|"Upload and retrieve file ciphertext"| IPFS
    Browser -->|"Wallet transactions and chain reads"| Chain
    Browser -->|"Envelope synchronization and release requests"| Release
    Release -->|"Verify recovery claim and confirmations"| Chain
```

The browser uploads ciphertext directly to Pinata using a short-lived signed upload URL. The release backend protects a separate outer key layer; the beneficiary's private key remains necessary to open the asset key and decrypt the content.

| Component | Technology | Role |
| --- | --- | --- |
| Web application | React 18, TypeScript, Vite, Tailwind CSS, React Router | Owner dashboard, enrollment, inheritance, and recovery |
| Wallet integration | ethers.js 6, MetaMask, EIP-712 signatures | Wallet proofs, enrollment signatures, and contract interaction |
| Authentication and database | Supabase Auth, PostgreSQL, Row Level Security | User sessions, encrypted records, indexes, and controlled account linking |
| Edge Functions | Deno, Supabase Functions | Pinata upload authorization and verified beneficiary account linking |
| File storage | Pinata, public IPFS, configured gateway | Storage and retrieval of encrypted file bytes |
| Blockchain | Solidity 0.8.28, Hardhat 3 | Ownership, beneficiary designation, schedules, check-ins, and recovery claims |
| Release backend | Node.js, TypeScript, local release store | Envelope registration, chain verification, and conditional outer-key release |
| Browser cryptography | Web Crypto API | PBKDF2, AES-256-GCM, AES-KW, and RSA-OAEP-3072 |

## Privacy and key handling

Each new asset receives a fresh data encryption key. File content and sensitive metadata are encrypted using **AES-256-GCM**, with separate IVs and context bound to the vault and asset identifiers. The owner accesses that key through **AES-KW** wrapping under a passphrase-derived key.

For beneficiary recovery, the browser wraps the asset key for the registered beneficiary and protects that wrapped key with an additional release layer. The release service opens only the outer key layer after its authorization checks; the beneficiary's recovery kit supplies the private key needed for the remaining decryption.

| Location | What it holds |
| --- | --- |
| Owner browser | Passphrase, active encryption keys, and decrypted content during use |
| Beneficiary's recovery kit | Passphrase-encrypted private recovery key and supporting proof |
| Supabase | Profiles, wallet/contact information, schedules, encrypted metadata, wrapped/sealed key material, CIDs, signatures, indexes, and activity |
| Public IPFS | Encrypted file bytes |
| Smart contract | Public wallet addresses, vault identifiers, timing configuration, check-ins, and recovery state |
| Release service | A separate release private key and release records; local demo files stay outside the repository |

**Some metadata remains visible.** Categories, byte counts, sharing/draft flags, identifiers, timestamps, wallet/contact details, and optional beneficiary display labels are not all encrypted. Keep display labels free of sensitive information. Legacy entries are explicitly marked unencrypted and are not automatically migrated.

The system depends on the application code, browsers and wallets, Supabase access controls, chain RPC, storage availability, and the release operator. Release-key custody is a central trust boundary in this MVP. Losing a required passphrase or recovery kit can prevent access; resetting the sign-in password does not restore encryption keys.

## Local setup

### Prerequisites

- **Node.js 26** and npm, matching the repository's verified runtime.
- A browser with MetaMask and two separate local test wallets.
- A configured Supabase project with the required schema, policies, and Edge Functions.
- Pinata credentials held by the upload function and a public, CORS-enabled HTTPS gateway.
- Supabase CLI and Deno when deploying or checking Edge Functions.

> **Database setup is not yet self-contained.** The full Phase 1 schema baseline is absent from the repository. Tracked migrations modify existing tables, and some active hosted changes still live under `supabase/proposals/`. Read [database setup and migration status](docs/database-schema.md) before provisioning a database or running a database push. The commands below assume that prerequisite is already satisfied.

### 1. Install dependencies

```bash
git clone https://github.com/zainkp/Aevum.git
cd Aevum
npm ci
```

### 2. Configure services

Copy [frontend/.env.example](frontend/.env.example) to `frontend/.env` and fill in:

```dotenv
VITE_SUPABASE_URL=https://your-project.supabase.co
VITE_SUPABASE_ANON_KEY=your-publishable-or-anon-key
VITE_PINATA_GATEWAY=https://your-gateway.mypinata.cloud
VITE_RELEASE_SERVICE_URL=http://127.0.0.1:8787
```

Use the gateway **origin only**, without an `/ipfs` suffix. Never put a Supabase service-role key, Pinata JWT, or private key in a `VITE_` variable.

Configure and deploy `pinata-signed-upload` and `beneficiary-account-link` in the intended Supabase project. The upload function requires `PINATA_JWT`; both functions require appropriate Supabase configuration and `ALLOWED_ORIGINS`. Follow [IPFS setup](docs/ipfs-storage.md) and [database permissions](docs/database-schema.md) for the associated configuration. Enrollment links are copied and shared directly; they are not automatically emailed.

### 3. Start the local blockchain

In one terminal:

```bash
cd blockchain
npx hardhat node
```

In another terminal, from the repository root:

```bash
npm run deploy:local --workspace blockchain
```

Deployment regenerates the frontend ABI and deployment registry. Add Hardhat Local to MetaMask with RPC `http://127.0.0.1:8545` and chain ID `31337`. Use Hardhat's development accounts only for this local demo.

### 4. Start the release service

Generate the demo release key once, at a private location **outside the repository**. This Bash example also sets a persistent release-store path:

```bash
mkdir -p "$HOME/.aevum-demo"
npm run keygen --workspace backend -- --out "$HOME/.aevum-demo/release-key.pem"

export AEVUM_RELEASE_PRIVATE_KEY_FILE="$HOME/.aevum-demo/release-key.pem"
export AEVUM_RELEASE_STORE_FILE="$HOME/.aevum-demo/release-store.json"
npm run start --workspace backend
```

For PowerShell, use:

```powershell
$demoPath = Join-Path $env:LOCALAPPDATA 'aevum-demo'
New-Item -ItemType Directory -Force -Path $demoPath | Out-Null
npm run keygen --workspace backend -- --out "$demoPath/release-key.pem"

$env:AEVUM_RELEASE_PRIVATE_KEY_FILE = "$demoPath/release-key.pem"
$env:AEVUM_RELEASE_STORE_FILE = "$demoPath/release-store.json"
npm run start --workspace backend
```

On subsequent starts, reuse the existing key and store and set the environment variables again. The backend reads process environment variables; copying [backend/.env.example](backend/.env.example) alone does not load them. Its default origin is `http://127.0.0.1:8787`, with three local confirmations required.

### 5. Start the application

From the repository root in another terminal:

```bash
npm run dev --workspace frontend
```

Open **http://localhost:5173**. Vite uses a strict port: free port 5173 if it is occupied, and restart Vite after changing frontend environment variables.

Use separate browser profiles for owner and beneficiary testing. Follow the [reproducible MVP demonstration](docs/beneficiary-key-release.md#reproducible-mvp-demonstration-procedure) for enrollment, key synchronization, local time advancement, claim confirmation, and download verification. A Hardhat restart resets chain state; saved database records and wallet transaction history may then need reconciliation.

## Verification

Run from the repository root:

```bash
# Frontend unit and integration tests
node --test frontend/test/*.test.mjs

# Release service tests
npm test --workspace backend

# Smart contract tests
npm test --workspace blockchain

# TypeScript check and frontend production build
npm run build --workspace frontend

# Browser scenarios, run sequentially
npm run test:browser --workspace frontend
```

Browser tests require a supported installed browser or Playwright Chromium. Edge Function checks use Deno; see the relevant function directories and [IPFS testing instructions](docs/ipfs-storage.md). These suites use synthetic fixtures and mocks where applicable; a passing build does not establish hosted deployment readiness.

The repository's [local recovery demonstration record](docs/beneficiary-key-release.md#verified-live-local-recovery-results-2026-12-23) documents beneficiary linking, a successful claim, three confirmations, local decryption, and downloads, with private and draft records excluded.

## Repository layout

| Path | Contents |
| --- | --- |
| [frontend/](frontend/) | React application, browser cryptography, services, and frontend/browser tests |
| [backend/](backend/) | Conditional release service, key generation, local store, and tests |
| [blockchain/](blockchain/) | Solidity contract, Hardhat configuration, deployment script, and contract tests |
| [shared/](shared/) | Shared release payloads, signature definitions, and envelope context |
| [supabase/](supabase/) | Edge Functions, tracked migrations, SQL proposals, and verification queries |
| [docs/](docs/) | Technical reference, schema history, storage setup, and recovery documentation |

## Documentation

- [Technical reference](docs/Aevum_Technical_Reference.md)
- [Database schema, permissions, and migration status](docs/database-schema.md)
- [IPFS uploads, retrieval, and configuration](docs/ipfs-storage.md)
- [Beneficiary invitations, recovery kits, and registration](docs/beneficiary-enrollment.md)
- [Conditional key release, implemented MVP, and demo procedure](docs/beneficiary-key-release.md)

Some documents retain earlier design-stage sections. For current recovery behavior, read **Implemented MVP** and the demonstration sections of the conditional-release document alongside the current code and migration-status notes.

## Current scope and next steps

The approved application deployment currently targets **Hardhat Local (31337)**. A Sepolia deployment script exists, but it does not establish a verified public-network recovery deployment.

Before production use, the project needs a complete database baseline and reconciled migration history, managed release-key custody and durable service state, an approved public-network deployment with a suitable finality policy, and independent security review. Two-stage registration renewal and distributed upload rate limiting remain unapplied SQL proposals.

## Contributing and reuse

Ideas, bug reports, and focused improvements are welcome through [GitHub Issues](https://github.com/zainkp/Aevum/issues). Describe the expected behavior and reproduction steps, and use synthetic data when reporting problems.

For code contributions, keep changes scoped, document configuration changes, and run the checks relevant to the affected component. Never include credentials, private keys, recovery kits, or decrypted vault contents.

A repository-wide license file has not yet been supplied. Reuse permissions need an explicit license from the project owner.

--- 

Built by [Muhammed Zain K P](https://github.com/zainkp), [Hana Ibrahim Sheik](https://github.com/hanaibrahimmsheik) & Team as an academic mini-project.
