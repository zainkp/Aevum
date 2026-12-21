# Aevum — Technical project reference

**Mini Project YIT · 21 December 2026**

Aevum lets an individual prepare a private digital vault and select records that a designated beneficiary may recover after prolonged inactivity. A typical record is a family instruction, an inventory of financial accounts, a personal message, or a file explaining where to find important information. The beneficiary receives access to the selected information. Aevum does not transfer the underlying money, cryptocurrency, account rights or legal title.

## 1. Scope and evidence

This reference covers the Aevum workspace on branch `main` at commit `ad5b40e60d9f90db8cdcf78879d6ecb7ce7d60e2`, including uncommitted and untracked working-tree changes inspected on 21 December 2026.

| Project question | Evidence and conclusion |
|---|---|
| Can an owner encrypt and save assets? | Verified in source (`assetCreation.ts`, `assetEncryption.ts`, `cryptoPersistence.ts`, `pinata-signed-upload`) and mocked unit/browser tests. |
| Can an owner retrieve a file? | Verified in source (`ipfsService.ts`, `assetDownload.ts`, `AssetDownloadAction.tsx`, `MyVaultPage.tsx`) and mocked unit/browser tests. |
| Can a beneficiary enroll and view shared records? | Verified in source (`EnrollmentPage.tsx`, `InheritancePage.tsx`, `beneficiary-account-link/handler.ts`, `phase_6_2_inheritance.sql` proposal) and mocked unit/browser tests. |
| Is release deployed and verified end to end? | Local-demo release (`backend/src/`, `RecoveryPortalPage.tsx`, `InheritancePage.tsx`) is implemented and passes mocked/Hardhat `31337` tests. Hosted Supabase, live Pinata, and non-local deployment remain unverified. |
| Does Aevum use threshold secret sharing? | No. The inspected code implements per-asset AES-256-GCM DEK wrapping (AES-KW for owner, RSA-OAEP-3072 for beneficiary, and AES-256-GCM + RSA-OAEP-3072 outer sealing for release). |

## 2. Problem, users and requirements

A family member may know that important records exist without knowing where to find them. Sending copies in advance grants access immediately, while keeping everything in a private account can leave the family unable to retrieve it. Aevum gives the owner a per-item sharing choice and a check-in schedule. Its trigger is elapsed time since an on-chain check-in. A missed deadline establishes inactivity under that rule and cannot establish death or incapacity.

| Actor | What the system enables |
|---|---|
| Owner | Sign in, configure a vault passphrase, connect and verify a wallet, set a schedule, designate a beneficiary, save files or instructions, choose which items to share and check in. |
| Beneficiary | Accept an invitation, create and verify a personal recovery kit, return public registration information, link an account, see approved shared labels and request recovery when eligible. |
| Unrelated signed-in user | Manage their own vault. Another owner's inheritance listing requires a verified link. |
| Service operator | Configure authentication, database rules, storage authorization, chain deployment and the later release service. Service availability affects recovery. |

The five organizing categories are financial and investment records, digital accounts and services, cryptocurrency and Web3, personal memories and messages, and private files and instructions. For a review, use a fictional account inventory as the shared file and a different synthetic note as the private control. This demonstrates the product without needing real credentials or identity documents.

## 3. Architecture and technology stack

| Component | Technology in the project | Responsibility |
|---|---|---|
| Application UI | React 18.3.1 range, TypeScript, Vite 7.3.8, Tailwind CSS 3, React Router 7, Lucide | Routes, forms, authenticated sessions, browser state and file operations. |
| Wallet integration | ethers 6, injected EIP-1193 wallet such as MetaMask | Obtain account and chain, request signatures, read contract state and submit transactions. |
| Browser cryptography | Web Crypto API, AES-GCM, AES-KW, PBKDF2, RSA-OAEP, SHA-256 | Encrypt content, protect each asset key, verify a passphrase and generate/import beneficiary keys. |
| Identity and application data | Supabase Auth, PostgreSQL, Supabase JavaScript client, row-level security (RLS) | Email/password accounts, owner-scoped rows, vault metadata, asset indexing and activity records. |
| Upload authorization | Supabase Edge Function using Deno | Verify caller and vault, limit requests and issue a short-lived Pinata upload URL. |
| File storage | Public IPFS via Pinata, CID validation with multiformats | Store and retrieve encrypted file bytes. Pinning and gateway availability matter for retrieval. |
| Blockchain | Solidity, Ethereum Virtual Machine, Hardhat 3, ethers, Mocha/Chai | Local network, contract compilation, deployment and tests. Hardhat runs the local chain. Solidity is the contract language. |
| Conditional release | TypeScript backend (`backend/src/*`) and shared wire contract (`shared/releaseContract.mts`) | Local-demo release service verifying on-chain `AevumVault` state, 3-block Hardhat confirmations, and single-use EIP-712 claimant requests using an outside-repo PEM key. |
| Build and verification | npm workspaces, Node.js 26 project runtime, Node test runner, Playwright | Coordinate frontend, backend, blockchain and shared packages. Exercise logic and browser workflows. |

**How a file moves.** The owner selects a file in React. Project code calls Web Crypto in the browser. The browser sends encrypted bytes directly to Pinata using a URL authorized by the Edge Function. Postgres indexes the returned CID and encrypted descriptors. The wallet separately submits registration and check-in transactions to the contract. During recovery, the later release service consults chain state, and the beneficiary uses the recovery kit locally. This architecture depends on Supabase, Pinata and the release service as well as the blockchain. Describe it as hybrid.

## 4. User interface, identity and isolation

| Screen or route | Implementation purpose |
|---|---|
| Login, signup, forgot/reset password | Supabase account lifecycle. Route guards control access to the signed-in experience. Resetting the login password and unlocking the encrypted vault are separate operations. |
| Overview, / | Vault summary and check-in status. The database supports display history while the contract supplies the recovery timing decision. |
| My Vault, /vault | Owner's records, categories, draft status and encrypted metadata. Later local work adds owner download. |
| Add Asset, /vault/new | Gather file or instruction, category, draft and sharing choice. The later local build adds an optional display label for a shared record. |
| Beneficiaries, /beneficiaries | Save contact and wallet designation. Later local enrollment adds invitation creation and signed registration import. |
| Recovery Settings, /recovery | Manage the check-in and grace periods and review on-chain configuration. |
| Activity, /activity | Display owner-scoped events. File contents and secret keys have no place in an activity message. |
| Enrollment, /enroll | Standalone route in `App.tsx` (isolated from `AccountApp.tsx`). Beneficiary verifies the invitation, creates or imports the kit, and exports the signed public registration. |
| Recovery Portal, /recover | Standalone lazy-loaded route in `App.tsx` (`RecoveryPortalPage.tsx`). Beneficiary discovers vaults, initiates recovery, and decrypts released assets. |
| Inheritance, /inheritance | Protected route in `AccountApp.tsx` (`InheritancePage.tsx`). Groups approved shared labels by owner, shows lock/release status, and exposes recovery actions for the linked beneficiary. |

Four identities or credentials appear in the workflow. The **Supabase user ID** selects the application account. The **wallet** signs messages or chain transactions. The **owner vault passphrase** unlocks the owner's encryption session. The **beneficiary kit and its passphrase** restore the beneficiary's private decryption capability. Knowing a beneficiary email address does not establish wallet ownership. An invitation export and an email delivery are also separate capabilities.

The published wallet service reads the injected account, supports network switching, constructs a verification message, requests a signature and saves the verified wallet association. A local enrollment signature has a different purpose: it binds public recovery information to a designation. The later inheritance flow adds another signature binding the beneficiary wallet to the signed-in application account.

## 5. Owner encryption and asset persistence

1. **Set up encryption.** The owner supplies and confirms a vault passphrase of at least 12 characters and acknowledges the loss risk. The v1 profile uses PBKDF2 with SHA-256, 600,000 iterations and a random 16-byte salt. The stored owner verification record contains the KDF parameters and verification fields.
2. **Unlock.** The browser derives the necessary owner key material and authenticates the saved verification record. The session retains a CryptoKey in memory. Published code locks after 15 minutes of inactivity and invalidates outstanding work on lock or identity change. An invalid record produces an error instead of a plaintext fallback.
3. **Create an asset.** The writer uses a permanent asset UUID and the persisted vault UUID. A fresh data encryption key (DEK) protects that asset. AES-256-GCM encrypts metadata and file bytes separately, with distinct IVs. The authenticated context includes vault ID, asset ID, version and purpose, binding each payload to its intended use.
4. **Protect the DEK.** The owner-side envelope stores an AES-256-KW wrapping of the DEK. The passphrase is not used directly as a file key. Selecting sharing records intent. Beneficiary registration and release synchronization are further steps before recovery can work.
5. **Store the result.** For a file, upload ciphertext and persist the CID, file IV, original byte count, protected key and encrypted metadata. For an instruction-only asset, persist encrypted metadata without an IPFS upload. Published persistence accepts files from 1 byte to 10 MiB; AES-GCM adds a 16-byte tag.
6. **Retrieve as owner.** The later owner-download workflow retrieves the encrypted file through the gateway. The unlocked owner recovers the DEK from its owner wrapping and decrypts locally. A successful owner download does not exercise beneficiary release.

**What a reviewer means by “who encrypts the file.”** Aevum's TypeScript chooses the key, parameters and data, then calls the browser's Web Crypto API. The browser executes AES-GCM on the device. Pinata receives the ciphertext. The contract records authorization state and performs no file encryption.

**Consistency on retry.** The published writer separates encryption, upload and database persistence. A database retry uses the permanent UUID and can reconcile an ambiguous insert. An ambiguous upload should not be replayed automatically. The record distinguishes drafts from secured assets, and legacy records remain readable. Published encrypted editing and deletion are guarded pending lifecycle support.

## 6. Data dictionary and privacy boundaries

| Location | Data held | Why it exists |
|---|---|---|
| Supabase Auth and profiles | Account identity, profile details, saved primary wallet | Authenticate and associate application activity with the correct account. |
| vaults | Owner, schedule, chain identifiers, versioned owner verification record, encryption-enabled timestamp | Recover configuration on reload and verify vault unlock locally. |
| assets | Category, draft/sharing flags, storage status, encrypted metadata, DEK envelope, optional CID, file IV and original byte length | Locate and authenticate the encrypted record. For encrypted v1, the visible title is “Encrypted asset”; original filename and private description belong in encrypted metadata. |
| vault_beneficiaries | Contact, wallet, sync state, public encryption key and fingerprint; later registration proof and enrollment generation | Bind the current beneficiary designation to its verified public recovery identity. |
| vault_check_ins and activity_events | Check-in timestamps, optional transaction hash and owner-scoped display events | Show operational history and reconcile application actions with transactions. |
| beneficiary_account_links · local record | Verified application account association with a registration generation | Allow the beneficiary to discover only the relevant owner groups and shared listings. |
| asset_release_envelopes · local record | Per-asset release records for synchronized sharing | Coordinate conditional release. Confirm the final stored fields and release-service custody rules in the updated checkout. |
| Pinata / IPFS | Encrypted file bytes addressed by CID | Download the same payload later. Availability depends on continued retention and a reachable gateway. |
| EVM contract | Vault ID, owner and beneficiary addresses, timestamps, schedule and recovery flag | Determine who may act and when. The inspected contract contains no CID or file-content field. |
| Beneficiary device | Recovery kit containing protected private key material; passphrase supplied separately | Recover the beneficiary's key locally. Only public registration information is returned to the owner. |

**What to say about Supabase.** It holds security-relevant information including contact details, wallet associations, file references, timestamps, encrypted records and protected key material. The intended encrypted flow keeps original file contents, raw DEKs and passphrases out of the database. “Supabase stores nothing sensitive” would be inaccurate. The baseline uses owner filters alongside RLS. The later beneficiary listing is a narrower database projection with its own authorization requirements.

## 7. Storage authorization and API boundaries

The browser invokes **pinata-signed-upload** with the persisted vault UUID and ciphertext byte count. The handler checks request shape, size, allowed origin and caller identity. A request-scoped Supabase client operating under the caller's authorization checks the vault owner and validates the encryption record. After the quota check, the function uses its server-side PINATA_JWT to request a short-lived URL for a public upload. The browser receives a generated .enc filename and uploads application/octet-stream content. The published configuration requests a 60-second URL. An IPFS gateway is a retrieval path for ciphertext; knowledge of a CID does not supply a DEK.

The published default rate limiter operates per warm function instance. A separate proposal describes distributed limiting. An allowed browser origin, a signed URL and a successful upload each address different steps. None proves that a beneficiary is authorized to decrypt a file.

## 8. Contract state machine

Let T be the on-chain lastCheckIn timestamp, I the configured interval and G the grace period. The project default is 180 days plus 30 days. The contract evaluates block time when called; crossing a deadline alone sends no transaction.

| Condition in the inspected contract | Result |
|---|---|
| Current time ≤ T + I, unrecovered | Active, including the exact check-in deadline. |
| T + I < current time ≤ T + I + G, unrecovered | GracePeriod. At the exact end of grace a claim is still rejected. |
| Current time > T + I + G, unrecovered | RecoveryEligible status. A successful claim also requires the designated, nonzero beneficiary as caller. |
| Beneficiary successfully calls initiateRecovery | Contract sets recovered and recoveredAt, emits RecoveryInitiated and disallows subsequent owner updates and repeated claims. |

**Registration.** registerVault records the sender as owner and initializes createdAt and lastCheckIn to block time. Duplicate vault IDs and self-designation are rejected. A zero beneficiary is allowed as an unset designation. The contract accepts check-in intervals from 1 through 3,650 days and grace periods from 1 through 365 days.

**Owner actions.** checkIn refreshes lastCheckIn. updateBeneficiary and updateSchedule change the designated address or timing. All three require the owner and an unrecovered vault. This means an owner may still check in after eligibility begins if the beneficiary has not yet successfully claimed. The chain determines transaction ordering.

**Read path.** getVault, getVaultStatus, getDeadlines and isRecoveryEligible expose state to clients. A status read can report RecoveryEligible based on time while isRecoveryEligible returns false for an unset beneficiary. Contract recovery records an authorization event. Successful file access additionally needs a matching release record, the beneficiary kit and ciphertext retrieval.

## 9. Beneficiary enrollment, inheritance and release

The following describes the **later local implementation record**. The published repository also contains the lower-level RSA key and recovery-kit utilities. A utility implementing an operation is distinct from a deployed end-to-end workflow.

1. **Designate.** The owner registers the vault on the intended deployment and synchronizes the beneficiary wallet. The owner creates a signed invitation for the current designation.
2. **Enroll.** The beneficiary opens the enrollment flow and verifies the invitation. The browser creates or restores an RSA-OAEP-3072 key pair using SHA-256. The passphrase-protected kit contains private recovery material. The published kit utility verifies that the restored private key matches the public key by wrapping and recovering a challenge key.
3. **Return public registration.** The beneficiary signs and exports registration JSON containing the public key, its SHA-256 fingerprint and signed invitation information. The owner imports it, reviews the wallet and fingerprint, and confirms. The recorded implementation verifies both signatures, preserves a receipt and rejects conflicting keys or outdated designations. An identical re-import is idempotent.
4. **Synchronize a shared asset.** The owner unlocks the vault and chooses an asset for sharing. The local release design prepares a protected per-asset release record associated with the current designation. “Key wrapped” indicates preparation. The report should establish where each protected layer resides from the final release service before asserting a precise custody guarantee.
5. **Link the beneficiary account.** The beneficiary signs into their own Supabase account, verifies the designated wallet and links inheritance. The local record describes a short-lived EIP-712 wallet proof bound to the account. An enrollment generation allows stale links to be invalidated after designation changes.
6. **List before release.** The Inheritance page groups records by owner. The database projection excludes private and draft items. Listed items may show an owner-approved display label, category and a locked status. The returned listing excludes encrypted metadata, DEK envelope, CID and file IV. Seeing an approved label is distinct from accessing the original file.
7. **Claim and download.** Once the contract permits it, the beneficiary initiates recovery. The reported local workflow waits for three confirmations, rechecks release status, and prompts for the recovery kit and passphrase. After successful release, the beneficiary can decrypt the shared asset locally. A private asset should remain absent throughout.

**Resolved implementation details (as-built):**

1. **Shared file trace (owner upload to beneficiary download):**
   - **Browser encryption & owner wrapping:** `assetCreation.ts` generates a permanent asset UUID, calls `assetEncryption.ts` (AES-256-GCM with fresh DEK, separate file/metadata IVs, and purpose-specific AAD), and wraps the DEK with AES-256-KW under the owner's in-memory key.
   - **IPFS upload & Postgres persistence:** `ipfsService.ts` requests a 60-second signed upload URL from `pinata-signed-upload`, uploads ciphertext to Pinata, and `cryptoPersistence.ts` / `vaultService.ts` persists the CID, IV, original byte length, wrapped DEK, and encrypted metadata to `assets`. Private files set `share_with_beneficiary = false` and are excluded from release sync and beneficiary projections; drafts set `is_draft = true`, skip Pinata for instructions, and stay excluded from release.
   - **Beneficiary registration & release sync:** Owner creates a v2 EIP-712 invitation (`EnrollmentInvitationAction.tsx`), beneficiary generates/verifies a local RSA-OAEP-3072 kit on `/enroll` (`EnrollmentPage.tsx`, `enrollmentRecoveryKit.ts`) and exports a signed registration (`beneficiaryRegistration.ts`), and owner imports it (`registrationPersistence.ts` -> `vault_beneficiaries`). Unlocked owner sync (`releaseSync.ts` -> `releaseEnvelope.ts` -> `releaseService.ts`) seals the beneficiary-wrapped DEK under a fresh AES-256-GCM outer key, wraps that outer key under the release service's RSA-OAEP-3072 public key, and registers it with `backend/src/releaseService.ts` (`POST /v1/release-envelopes`).
   - **Account link & inheritance listing:** `inheritanceService.ts` calls `supabase/functions/beneficiary-account-link/handler.ts`, which verifies the Supabase JWT, saved profile wallet, single-use challenge (`issue_beneficiary_link_challenge`), EIP-712 `BeneficiaryAccountLink` signature, and `registration_proof` signatures before calling `link_beneficiary_account_verified`. In `supabase/proposals/phase_6_2_inheritance.sql`, direct `INSERT`/`UPDATE` on `beneficiary_account_links` is revoked from `PUBLIC`, `anon`, and `authenticated`, and `EXECUTE` on `issue_beneficiary_link_challenge` and `link_beneficiary_account_verified` is granted **only to `service_role`**. `get_beneficiary_inheritance()` returns only approved shared labels (excluding private/draft rows).
   - **On-chain recovery, confirmation checks, kit unlock & decryption:** `contractService.ts` (`initiateRecoveryOnChain`) submits `initiateRecovery` on `AevumVault`. `RecoveryPortalPage.tsx` / `InheritancePage.tsx` requests release from `backend/src/releaseService.ts` (`POST /v1/key-release`), where `backend/src/chainVerifier.ts` verifies the `Recovered` state, zero `BeneficiaryUpdated` events since `designationBlock`, and at least 3 block confirmations (`AEVUM_RELEASE_CONFIRMATIONS`, minimum 2). The browser opens the outer key (`releaseEnvelope.ts`), unlocks the local kit with the beneficiary passphrase (`unlockEnrollmentRecoveryKit`), unwraps the DEK, fetches ciphertext via `ipfsService.ts`, decrypts locally, and triggers `browserDownload.ts`.
2. **On-chain enrollment checkpoint:** `enrollmentBlock` in `frontend/src/services/enrollmentWallet.ts` throws `'Could not verify the on-chain enrollment checkpoint.'` when `eth_getBlockByNumber` throws/fails or returns a missing or malformed block `number` or `hash`. `requireUnchangedDesignation` checks both `latest` and `invitation.designationBlock` and queries `BeneficiaryUpdated` logs between them. The successful path is covered in `frontend/test/beneficiaryEnrollment.test.mjs` and `frontend/browser/beneficiaryEnrollment.test.mjs`; the cause of an earlier live failure cannot be established from the static checkout alone without the RPC/node logs from that session.

## 10. Development setup and deployment

| Step | Repository-supported action or local prerequisite |
|---|---|
| Install | Use Node.js 26 and run `npm ci` from the monorepo root. The frontend example names VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY. |
| Database | The tracked Phase 5.2 migrations extend an existing Phase 1 schema. The complete starting DDL is absent from the inspected checkout. Compare actual migration history, policies and grants before reproducing the database. |
| Storage | Configure the signer with its server-only Pinata credential and allowed frontend origin. The later retrieval flow needs a working gateway configuration. |
| Local chain | Run `npx hardhat node` from blockchain/, then `npm run deploy:local --workspace blockchain` from the root. The script emits the frontend ABI and per-chain deployment address. Local network ID used in the demo is 31337. |
| Frontend | Run `npm run dev --workspace frontend`. Use the origin allowed by the Edge Function. Run `npm run build --workspace frontend` for the production bundle. |
| Later release service | The local record uses `npm run start --workspace backend`, VITE_RELEASE_SERVICE_URL and service-owned key/store files outside the repository. Confirm the current launch script and required configuration in Antigravity. |
| Hosted deployment | The blockchain package contains a Sepolia deployment script. Its existence does not establish a live testnet deployment. Record actual network, contract address, ABI revision, reachable release service, database migration state, gateway and tested frontend origin. |

A restarted disposable Hardhat chain can have the same chain ID and different state. A previously stored database flag does not establish that the corresponding vault and beneficiary exist in the new deployment. For a repeatable demo, check the current contract address, owner, beneficiary and register/read results on the running node.

## 11. Verification and report evidence

Verified in this workspace on 21 December 2026 (branch `main`, commit `ad5b40e60d9f90db8cdcf78879d6ecb7ce7d60e2` plus uncommitted working-tree changes):

- `npm run build --workspace frontend`: **passed** (`tsc -b && vite build`, `vite v7.3.8`).
- `node --test frontend/test/*.test.mjs`: **156/156 passed** (mocked services).
- `npm run test:browser --workspace frontend`: **30/30 passed** (Playwright with mocked Supabase/IPFS and local Hardhat `31337`).
- `npm test --workspace backend`: **5/5 passed**.
- `npm test --workspace blockchain`: **8/8 passed** (Hardhat/Mocha).
- Deno Edge Function checks (`deno check` / `deno test` / `deno lint`): **blocked** (`deno` CLI is not installed in this environment).
- Hosted Supabase, live Pinata, and non-local chain deployment: **unverified** (SQL files in `supabase/proposals/` are unapplied proposals).

| Demonstration | Expected observation | Evidence to retain for the report |
|---|---|---|
| Owner unlock and download | Correct passphrase unlocks the vault and retrieves the selected file. | Original and downloaded synthetic file hashes, owner UI with private values obscured. |
| Public storage boundary | A saved file has a CID, while its original filename and contents remain protected in the encrypted flow. | Sanitized sample row and encrypted payload size. |
| Enrolled beneficiary before deadline | Linked owner group appears with only approved shared labels and a locked status. | Screenshot from beneficiary account and evidence of the database projection. |
| Private, draft and unrelated-account controls | Private/draft rows stay absent. An unrelated account has no linked owner group. Switching accounts clears previous results. | Separate captures from the linked and unrelated accounts. |
| Deadline and claim | Claim is refused through the exact grace deadline. A valid beneficiary succeeds strictly after it on a disposable chain. | Chain ID, contract revision, block timestamps and claim transaction receipt. |
| End-to-end beneficiary recovery | After required confirmations and kit unlock, recovered shared file matches its original. Private file remains absent. | Record SHA-256 of original and recovered file, plus final inheritance listing. Mark pending until observed in the final build. |

The published verification commands are `node --test frontend/test/*.test.mjs`, `npm run test:browser --workspace frontend` and `npm test --workspace blockchain`. The Deno function has its own handler tests. Include the commit, date, suite and test environment alongside each result. Mocked browser tests establish workflow behavior under their fixtures; a live test establishes that the configured services worked together on that run.

## 12. Limitations and report-writing map

The main operational dependencies are access to the correct wallet, availability of the owner's or beneficiary's recovery credentials, persisted chain state, file pinning, and a correctly configured release service. The grace period reduces accidental recovery but does not measure a person's real-world condition. Public chain addresses and times, database contact details and deliberately visible labels carry privacy implications even when file bytes are encrypted. A successful recovery cannot recall plaintext already downloaded by a beneficiary.

| Report chapter | Material to use |
|---|---|
| Introduction and problem definition | Sections 1–2. Describe digital continuity for individuals and families. State the scope of the inactivity trigger. |
| Requirements and architecture | Sections 2–4. Use the actor and component tables for use cases and the file path for a system architecture diagram. |
| Detailed design and implementation | Sections 5–9. Explain the owner and beneficiary flows separately. Use the contract boundary table for a state diagram and the data dictionary for database design. |
| Testing and results | Section 11. Include actual test outputs and a verified shared/private-file demonstration, marking outstanding checks explicitly. |
| Conclusion and future work | Sections 9–12. Identify verified prototype features, operational dependencies and remaining deployment evidence. |

## 13. Source index and local reconciliation

Repository paths below are relative to the pinned snapshot linked in section 1.

| Topic | Source locators |
|---|---|
| Dependency versions, routing and workspaces | package.json, frontend/package.json, blockchain/package.json, backend/package.json, frontend/src/App.tsx |
| Account and vault operations | frontend/src/services/walletService.ts, frontend/src/services/vaultService.ts, frontend/src/context/encryptionSession.ts |
| Encryption, kit and write path | frontend/src/crypto/index.ts, assetEncryption.ts and recoveryKit.ts in that directory, frontend/src/context/assetCreation.ts, frontend/src/persistence/cryptoPersistence.ts |
| Storage and database | docs/ipfs-storage.md, docs/database-schema.md, supabase/functions/pinata-signed-upload/handler.ts, supabase/migrations/ |
| Contract and deployment | blockchain/contracts/AevumVault.sol, blockchain/scripts/deploy.ts |
| Local enrollment and inheritance | Phase 5.5B implementation update; saved Phase 6.2 implementation and test record named Pasted text(6).txt; subsequent server-verification and designation-checkpoint updates. |
| Original concept | Aevum Technical Team Briefing, especially the architecture and proposed technology stack. Use as design history. |

**What the latest checkout can settle.** Record its commit and uncommitted feature files. Trace the release request from recoveryPortalService through the backend to the contract check and store. Identify the actual enrollment checkpoint, confirmation rule, release envelope contents, server-side account-link verifier, database permissions and any subsequent fixes. Match each deployed service to that revision. These are the missing pieces for a final as-built account of beneficiary recovery.
