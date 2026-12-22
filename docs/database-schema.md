# Database Schema

## Migration history

**These migrations require the existing Phase 1 Supabase schema.** They alter
existing tables and depend on earlier columns and owner-only policies. A fresh
database needs a separate baseline. The repository does not contain the full
Phase 1 DDL.

These changes were applied manually in hosted Supabase. The repository copies
preserve the applied SQL in order. The version IDs use UTC timestamps and do
not guarantee the exact remote execution timestamp.

| Order | Tracked file | Source / Phase | Effect |
| --- | --- | --- | --- |
| 1 | [20261214132535_aevum_52_encryption.sql](../supabase/migrations/20261214132535_aevum_52_encryption.sql) | `Aevum_52.sql` (Phase 5.2) | Adds eight nullable columns and three validated check constraints |
| 2 | [20261214132549_aevum_52_permissions.sql](../supabase/migrations/20261214132549_aevum_52_permissions.sql) | `Aevum_52_permissions.sql` (Phase 5.2) | Revokes three table privileges from `anon` and `authenticated` |
| 3 | [20261222194800_service_role_account_link_select.sql](../supabase/migrations/20261222194800_service_role_account_link_select.sql) | Manual fix (Phase 6.2) | Grants column-level `SELECT` only to `service_role` on `profiles`, `vault_beneficiaries`, and `vaults` for `beneficiary-account-link` |

**Before any future Supabase CLI database push**, compare all tracked versions
and the actual schema and grants with the remote migration history. Manual
changes bypass CLI migration tracking. Reconcile confirmed versions as already
applied (`supabase migration repair --status applied <version>`) and investigate
any drift before proceeding. Do not replay one-time DDL scripts on the manually
migrated project.
See [Supabase migration history and reconciliation](https://supabase.com/docs/guides/deployment/database-migrations#diagnosing-and-fixing-sync-errors).

### Proposals & live status

- [phase_5_5b_beneficiary_registration.sql](../supabase/proposals/phase_5_5b_beneficiary_registration.sql), [phase_5_5c_key_release.sql](../supabase/proposals/phase_5_5c_key_release.sql), and [phase_6_2_inheritance.sql](../supabase/proposals/phase_6_2_inheritance.sql) are active in the hosted project used for the verified local MVP demo (keep them under `supabase/proposals/` until baselined alongside Phase 1 DDL).
- [phase_6_2b_registration_renewal.sql](../supabase/proposals/phase_6_2b_registration_renewal.sql) and [phase_4_1_upload_rate_limit.sql](../supabase/proposals/phase_4_1_upload_rate_limit.sql) remain **unapplied** proposals for future hardening.
- The `20261222194800_service_role_account_link_select.sql` grants are strictly column-level `SELECT` for `service_role` on the exact fields queried by `supabase/functions/beneficiary-account-link/handler.ts`, leaving `anon`, `authenticated`, and RLS policies unchanged.

[Aevum_52_verify.sql](../supabase/tests/Aevum_52_verify.sql) is a separate
read-only inspection query. It reports six table names, selected column types
and nullability, named check constraints, RLS flags, policy counts and effective
`TRUNCATE` privileges. It does not test policy predicates or check the effective
`REFERENCES` and `TRIGGER` grants.

## Existing tables and access

The table responsibilities below follow the supplied SQL and the existing
[vault](../frontend/src/services/vaultService.ts) and
[wallet](../frontend/src/services/walletService.ts) services. They describe the
fields the client uses. Older defaults, indexes, foreign keys and full policy
definitions are outside the supplied migration.

| Public table | Responsibility |
| --- | --- |
| `profiles` | User profile details and primary wallet address, selected by user ID |
| `vaults` | Owner's vault, check-in and grace schedules, on-chain identifiers and owner key verification |
| `assets` | Vault records, category, draft and sharing flags, file references and encrypted payload descriptors |
| `vault_beneficiaries` | Beneficiary contact, invitation, wallet, on-chain sync state and public encryption key |
| `vault_check_ins` | Dated check-in history for a vault and owner, with an optional transaction hash |
| `activity_events` | Owner-scoped vault activity, event details and display information |

The existing RLS model scopes access to the authenticated owner via `auth.uid()`.
The client filters profiles by `id` and vault data by `owner_id`, with vault or
record IDs where applicable. A sharing flag, registered wallet or wrapped key
does not give a beneficiary database access. Phase 5.2 leaves CRUD privileges
and policies unchanged. It revokes `TRUNCATE`, `REFERENCES` and `TRIGGER` on
all six tables from `anon` and `authenticated`.

## Encryption columns added in Phase 5.2

All eight additions are nullable. Each check requires its entire expression
to be true, so a missing required v1 value cannot pass as SQL unknown.

| Table | New column | SQL type | v1 meaning |
| --- | --- | --- | --- |
| `vaults` | `owner_key_record` | `jsonb` | Serialized owner verification record |
| `vaults` | `encryption_version` | `integer` | Owner record format, currently 1 |
| `vaults` | `encryption_enabled_at` | `timestamptz` | Time encryption was enabled |
| `vault_beneficiaries` | `public_key_fingerprint` | `text` | Base64 SHA-256 digest of public SPKI DER |
| `vault_beneficiaries` | `encryption_key_registered_at` | `timestamptz` | Key registration time |
| `vault_beneficiaries` | `encryption_key_version` | `integer` | Key format, currently 1 |
| `assets` | `encrypted_metadata` | `jsonb` | Encrypted JSON metadata including its own IV and tag |
| `assets` | `encryption_version` | `integer` | Asset format, currently 1 |

### Owner verification and beneficiary registration

`aevum_owner_v1` permits either all three new vault fields null, or version 1
with a timestamp and a nonempty JSON object. The adapter stores just the
Phase 5.1 `OwnerKeyRecord`. Its fields are `version`, `purpose` (`owner-key-check`),
`algorithm` (`AES-256-GCM`), `kdf`, `iv` and `tag`. The v1 KDF uses PBKDF2,
SHA-256, 600,000 iterations and a Base64 16-byte salt. The IV and verification
tag are Base64 encodings of 12 and 16 bytes. The client validates the record
structure. `unlockOwnerKey` authenticates the tag when given the passphrase.

`aevum_beneficiary_v1` uses the existing `wallet_address` and
`public_encryption_key` columns. Version 1 requires a wallet, a registration
timestamp, a nonblank public key and a 44-character Base64 fingerprint ending
in `=`. The adapter exports the RSA-OAEP-3072 SHA-256 public key as SPKI Base64.
On read it imports the key and recomputes the fingerprint. This checks key
consistency. Wallet ownership and recipient identity require separate verification.
When all three new beneficiary fields are null, a pre-existing public key alone
does not count as a v1 registration.

Phase 5.5B requires the separate [registration proposal](../supabase/proposals/phase_5_5b_beneficiary_registration.sql).
It adds a beneficiary enrollment generation and signed JSONB registration
receipt. See [beneficiary enrollment](beneficiary-enrollment.md) for the
wallet-change rules, verifiers and rollout requirements.

Passphrases, KEKs, plaintext DEKs, private keys and recovery kits are excluded
from these column projections.

### Asset metadata and key envelope

`aevum_asset_v1` requires `encryption_algorithm = 'AES-256-GCM'` and encrypted
metadata even for files. The client stores the original Phase 5.1 objects as
JSONB, without double encoding. This example uses placeholders.

```json
{
  "encrypted_metadata": {
    "version": 1,
    "iv": "<Base64 metadata IV>",
    "ciphertext": "<Base64 ciphertext including the 16-byte GCM tag>"
  },
  "encrypted_dek_envelope": {
    "version": 1,
    "owner": {
      "algorithm": "AES-256-KW",
      "wrappedDek": "<Base64 owner wrapping>"
    },
    "beneficiary": {
      "algorithm": "RSA-OAEP-3072-SHA256",
      "wrappedDek": "<Base64 beneficiary wrapping>",
      "publicKeyFingerprint": "<Base64 SHA-256 digest>"
    }
  }
}
```

The existing `encrypted_dek_envelope` JSONB column holds the wrapped data
encryption key (DEK). The owner wrapping encodes 40 bytes as 56 characters
ending in `==`. The optional beneficiary wrapping encodes 384 bytes as 512
characters. Private envelopes omit the entire `beneficiary` member. Its presence
requires `share_with_beneficiary = true`. The reverse is optional under SQL.

The metadata IV has 16 Base64 characters. SQL checks for at least 24 ciphertext
characters. The adapter also checks canonical encoding, decoded length, the
metadata version and envelope shape. Authentication remains with Phase 5.1
using the stable vault UUID, asset UUID, version and payload purpose.

Encrypted writes keep `category` visible for filtering, set `title` to
`Encrypted asset`, set `description` and `note` to empty strings and set
`file_name`, `file_size_label` and `file_mime_type` to SQL null. Sensitive
values belong inside the encrypted metadata.

### Existing IPFS and file columns

| `storage_status` | `ipfs_cid` | `encryption_iv` | `file_size_bytes` |
| --- | --- | --- | --- |
| `metadata_only` | Null | Null | Null |
| `encrypted_ipfs` | Nonblank file CID | Base64 12-byte file IV, distinct from the metadata IV | 1 through 10,485,760 inclusive |

The [persistence adapters](../frontend/src/persistence/cryptoPersistence.ts)
keep binary ciphertext external. A caller can read metadata alone or supply
the ciphertext separately to reconstruct the Phase 5.1 file payload.
SQL specifies a size range but leaves tag accounting unspecified. The adapter
counts original bytes, subtracting the 16-byte GCM tag from the ciphertext
length. A 10 MiB file therefore has 10,485,776 encrypted bytes. Phase 4.2
authorizes the full encrypted length. Phase 5.1 can encrypt empty files and
files without metadata. The v1 storage adapter rejects both, as well as files
over the SQL limit.

### Asset recovery status

The existing schema audit identifies `public.assets.recovery_status` as
`text NOT NULL DEFAULT 'draft'`. The `assets_recovery_status_check` constraint
permits `draft`, `secured`, `locked`, `recoverable` and `recovered`. This is
part of the earlier schema and requires no Phase 4.2 migration.

The [encrypted creation path](ipfs-storage.md#phase-42-creation-and-retry)
sets `draft` for drafts and `secured` for completed non-drafts, including
owner-only instructions. It checks both this value and `is_draft` in the
returned row. Locking a browser tab does not update database recovery status.
Sharing intent without a beneficiary DEK wrapping denotes pending enrollment.
New assets have only an owner wrapping. Recovery transitions are reserved
for a future verified workflow.

### Legacy assets

An asset with SQL null in both `encryption_version` and `encrypted_metadata`
is legacy. Older fields such as storage status, file IV or a key envelope alone
cannot establish v1 protection. The read adapter returns `null` for legacy
encryption data and rejects unsupported versions and inconsistent v1 rows.
There is no backfill. Legacy edits still use the original fields and remain
unencrypted. New entries use the Phase 4.2 encrypted creation path.
