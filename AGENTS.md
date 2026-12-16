# Repository Guidelines

## Architecture and Scope

Aevum is a digital continuity vault. Supabase Auth and Postgres provide identity and owner-scoped persistence. The browser encrypts assets locally, uploads file ciphertext to public IPFS through Pinata, and stores the CID and encrypted record in Postgres. Solidity governs on-chain ownership, check-ins, and recovery eligibility.

- `frontend/` uses React, TypeScript, Vite, Tailwind, and ethers/MetaMask. Keep pages and components in `src/`, external calls in `services/`, and session orchestration in `context/`. Reuse the design references in `frontend/stitch_aevum/`.
- `blockchain/` contains Solidity contracts, Hardhat/Mocha tests, and deployment scripts. `supabase/` contains Deno Edge Functions, SQL migrations, verification queries, and separate proposals. `backend/` and `shared/` are scaffolding.
- Encrypted creation, drafts, and owner metadata viewing are implemented. File retrieval, beneficiary enrollment, and end-to-end beneficiary recovery remain planned. Keep encrypted edits and deletion disabled pending lifecycle support. A sharing flag records intent. On-chain eligibility alone grants neither a decryption key nor database access.

## Security and Compatibility

- Reuse `frontend/src/crypto/`, `context/encryptionSession.ts`, and `persistence/cryptoPersistence.ts`. Preserve v1 PBKDF2 parameters, AES-256-GCM with a fresh DEK and separate file/metadata IVs, and AES-KW owner wrapping. Use persisted vault and permanent asset UUIDs in the existing purpose-specific AAD. Keep keys and decrypted details in memory and invalidate access on lock, expiry, or identity change.
- Preserve owner RLS and explicit owner filters. The signing function verifies Supabase Auth and uses the caller's authorization. Keep `PINATA_JWT` in Edge secrets and use only public Supabase client configuration from `frontend/.env.example`. Exclude credentials, signed URLs, and plaintext vault data from Git, logs, and activity events.
- Upload ciphertext only, up to 10 MiB plus the 16-byte tag. Store original byte length. Skip Pinata for instructions. Retry database writes by permanent UUID and reconcile ambiguous inserts. Avoid automatic replay of ambiguous uploads.
- Keep legacy rows readable and retain edit/delete guards requiring null encryption version and metadata. New rows use `draft` or `secured`. Preserve existing RLS, schema constraints, and the no-plaintext-fallback behavior for invalid encrypted rows.

## Development and Verification

Use Node.js 26, the verified runtime. From the repository root:

- `npm ci` installs workspace dependencies. `npm run dev --workspace frontend` starts Vite.
- `npm run build --workspace frontend` runs TypeScript and the production build.
- `node --test frontend/test/*.test.mjs` runs frontend tests. `npm run test:browser --workspace frontend` runs Playwright with mocked services and requires a supported browser.
- `npm test --workspace blockchain` runs contract tests.

From `supabase/functions/pinata-signed-upload/`, use Deno 2.9.9 with `deno check --frozen index.ts handler_test.ts`, `deno test --frozen handler_test.ts`, and `deno lint -c deno.json . ../_shared`.

Use two-space indentation and single quotes in TypeScript. Use PascalCase for components and camelCase for functions and hooks. Retain existing test suffixes and add synthetic regression cases for affected boundaries.

## References

Use `docs/database-schema.md` for persisted shapes and migration history, and `docs/ipfs-storage.md` for signing, upload, and test setup. The migrations require the existing Phase 1 baseline, which is absent from this checkout. Review `supabase/proposals/` separately before adopting its rate-limit migration.
