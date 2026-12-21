# Encrypted assets and IPFS

Phase 4.1 authorizes a file transfer. Phase 4.2 encrypts new assets on the
owner's device, uploads file ciphertext to public IPFS and stores the encrypted
record in Supabase. Public IPFS content can outlive a pin. Instructions stay
in Supabase. Phase 5.4 lets the owner retrieve and authenticate encrypted IPFS
files in My Vault. Encrypted editing and deletion remain unavailable.

## Request and trust boundaries

1. The [browser helper](../frontend/src/services/ipfsService.ts) calls
   `supabase.functions.invoke('pinata-signed-upload', …)` using the existing
   signed-in client. It sends exactly two fields in a JSON POST of at most 1 KiB.
2. The [function](../supabase/functions/pinata-signed-upload/handler.ts) checks
   the browser origin, bearer format, media type, streamed byte count and payload.
   The Supabase gateway has `verify_jwt` enabled for both legacy and asymmetric
   [signing keys](https://supabase.com/docs/guides/functions/auth-headers).
   The function independently calls [Auth getUser(token)](https://supabase.com/docs/reference/javascript/auth-getuser)
   and rejects missing, expired or anonymous sessions.
3. A request-scoped Supabase client uses a public project key and the caller's
   authorization header. It selects only the vault identity and three encryption
   columns under RLS, matching both `id = vaultId` and `owner_id = user.id`.
   The returned IDs must also match. Missing and inaccessible rows look identical.
4. The function checks the timestamp, version and full [v1 owner record](database-schema.md#owner-verification-and-beneficiary-registration),
   including the KDF profile and canonical Base64 lengths. Only an owner unlocking
   locally can authenticate the record's tag. No passphrase or key goes to the function.
5. After quota checks, the function requests one URL from Pinata with a five-second
   timeout and redirects disabled. The client receives a short-lived bearer URL
   in memory. Responses use `Cache-Control: no-store`. Never log the URL, bearer
   headers, credentials, or upstream bodies, including in analytics and error reports.

Example request and response with synthetic values

```json
{"vaultId":"50c34ceb-e903-4d3e-9dc0-a4620ca5b22b","ciphertextSizeBytes":12345}
```

```json
{
  "signedUploadUrl": "https://uploads.pinata.cloud/v3/files/<id>?X-Date=1800000000&X-Expires=60&X-Signature=<signature>",
  "expiresAt": "2027-01-15T08:01:00.000Z",
  "uploadFileName": "12f3b6ea-ecd5-42a5-b54c-d89d9dc18c62.enc"
}
```

The request accepts a persisted vault UUID and an integer from 17 through
10,485,776 bytes. This covers 1 byte through 10 MiB plus the 16-byte GCM tag.
No filenames, metadata, file bytes, owner identifiers or additional fields are accepted.

## Pinata contract

The [REST reference](https://docs.pinata.cloud/api-reference/endpoint/create-signed-upload-url)
documents the signing fields and a JSON response with a string in `data`. It
omits the network selector. Pinata's [official signer](https://github.com/PinataCloud/pinata/blob/main/src/core/functions/uploads/createSignedUploadURL.ts)
sends `network` and uses Unix seconds. Specify `public` explicitly because the
[upload endpoint](https://docs.pinata.cloud/api-reference/endpoint/upload-a-file)
defaults to private. Confirm provider enforcement in staging before using sensitive data.

```http
POST https://uploads.pinata.cloud/v3/files/sign
Authorization: Bearer <server-only credential>
Content-Type: application/json

{
  "date": 1800000000,
  "expires": 60,
  "network": "public",
  "max_file_size": 12345,
  "allow_mime_types": ["application/octet-stream"],
  "filename": "12f3b6ea-ecd5-42a5-b54c-d89d9dc18c62.enc"
}
```

```json
{"data":"https://uploads.pinata.cloud/v3/files/<id>?X-Date=1800000000&X-Expires=60&X-Signature=<signature>"}
```

The example query is abbreviated. Both sides validate the [public signed URL format](https://docs.pinata.cloud/sdk/upload/public/create-signed-url),
including HTTPS, the exact upload host, file path, signature presence and any
returned timing fields. They preserve the original URL. `expiresAt` is UTC,
calculated from the signing time plus 60 seconds. Keep clocks synchronized.
URL validation cannot authenticate Pinata's signature or establish single use.

## Configuration

Set these names in the intended project's **Edge Functions → Secrets** using
the [Supabase secrets guide](https://supabase.com/docs/guides/functions/secrets).

| Setting | Purpose |
| --- | --- |
| `PINATA_JWT` | Pinata signing credential with only the necessary file write permission. Keep it exclusively in hosted Edge Function secrets. |
| `ALLOWED_ORIGINS` | Comma-separated exact HTTP(S) origins including any non-default ports. No paths, trailing slashes, wildcards or opaque origins. Use HTTPS in production. |

Supabase supplies `SUPABASE_URL` and the default key in
`SUPABASE_PUBLISHABLE_KEYS`. Older environments can supply `SUPABASE_ANON_KEY`
when the key map is absent. No service-role client is used. Keep the existing
frontend Supabase settings unchanged. Never put a Pinata credential in Vite, scripts,
shell arguments, test fixtures or repository files.

The function answers allowed POST preflights without a session, using the
Supabase SDK header list and `Vary: Origin`. Requests without an Origin header
still need all authentication and authorization checks. CORS only constrains browsers.

## Abuse protection and errors

By default each warm isolate permits ten validated requests per authenticated
user per UTC minute, including failed vault lookups. It tracks at most 1,024 users
per window and rejects additional users until reset. Cold starts, concurrent
isolates and regions make this **instance-local**. Fixed windows allow bursts
across a minute boundary. Add gateway and account-wide cost controls before
broad rollout, including limits on unauthenticated traffic and account creation.

The [proposed migration](../supabase/proposals/phase_4_1_upload_rate_limit.sql)
is outside the migration path and has not been executed. For a shared limit,
review the private schema, grants, function ownership and concurrent behavior
in staging. Keep the counter schema unexposed. After separate approval and
installation, set the optional `SIGNING_RATE_LIMIT_MODE` to `database` in Edge
Function secrets. The additional RPC charges up to ten signing attempts per
minute across workers using `auth.uid()` and an atomic counter. It cannot read
vaults through its API. A missing RPC, error or non-boolean reply fails closed.
Verify concurrency, independent users, window rollover and denied direct table
access before relying on this mode. Limits on signing do not bound URL reuse.

Function errors use `{"error":{"code":"…"}}`. Gateway rejections can precede
the handler and use a different body. The helper maps HTTP status to local messages.

| HTTP | Meaning |
| --- | --- |
| 400 / 413 / 415 | Invalid request or preflight, oversized body, unsupported media type |
| 401 / 403 | Missing or invalid user token, denied browser origin |
| 404 / 409 | Vault unavailable, missing or malformed v1 encryption configuration |
| 405 / 429 | Unsupported method, throttled request with a 60-second retry delay |
| 502 / 504 | Pinata failure or invalid response, Pinata timeout |
| 503 | Missing configuration or unavailable authorization dependency |

## Local verification in Windows PowerShell

Use Node.js with npm and npx. The commands below were checked with Node 26.
The tracked `supabase/config.jsonc` was created by `npx --yes supabase@3.6.0 init`.
Skip initialization in this checkout. No global install, project link, Docker
or database is needed for the mock suite. The first dependency fetch needs
registry access. The Edge tests run without network or environment permissions.

```powershell
Set-Location -LiteralPath 'D:\PROJECTS\Aevum'
npx --yes supabase@3.6.0 config validate
npm run test:ipfs --workspace frontend
Push-Location -LiteralPath '.\supabase\functions\pinata-signed-upload'
try {
  npx --yes deno@2.9.9 check --frozen index.ts handler_test.ts
  npx --yes deno@2.9.9 lint -c deno.json . ../_shared
  npx --yes deno@2.9.9 fmt --check -c deno.json . ../_shared
  npx --yes deno@2.9.9 test --frozen --cached-only handler_test.ts
} finally {
  Pop-Location
}
```

For an existing local Supabase stack with the Phase 1 baseline, put only the
allowed development origins in `supabase/functions/.env.local`. Leave the
Pinata credential unset. Serve locally from the repository root with
`npx --yes supabase@3.6.0 functions serve pinata-signed-upload --env-file .\supabase\functions\.env.local`.
Check preflight and rejection paths. An authenticated request should fail closed
with 503 when the credential is absent. The tracked migrations alone cannot
bootstrap a fresh database. Do not replay them against the manually migrated project.

## Manual hosted deployment and checks

Only after approval, set the two secrets above in the target dashboard and
confirm owner-only RLS and the Phase 5.2 schema are already present. These
[deployment commands](https://supabase.com/docs/guides/functions/deploy) target
one function using CLI v3 without linking the repository or pushing a database.

```powershell
Set-Location -LiteralPath 'D:\PROJECTS\Aevum'
npx --yes supabase@3.6.0 login
if ($LASTEXITCODE) { throw 'Supabase login failed' }
$ProjectRef = Read-Host 'Approved Supabase project reference'
if ($ProjectRef -notmatch '^[a-z0-9]{20}$') { throw 'Invalid project reference' }
npx --yes supabase@3.6.0 functions deploy pinata-signed-upload --remote=$ProjectRef --use-api
```

1. From an allowed browser origin, check that OPTIONS for POST to
   `https://<project-ref>.supabase.co/functions/v1/pinata-signed-upload` returns
   204 with the exact origin. Check that a disallowed origin is blocked.
2. With test accounts, check missing or expired sessions, another owner's
   vault, a missing vault and an uninitialized vault. Expect 401, 404 or 409.
   Verify that RLS independently denies the other user's row.
3. Only during an approved live signing test, call the helper with an owned,
   initialized staging vault and a size of 17. Validate the returned shape
   and expiry in memory, discard the URL and let it expire. Do not print,
   save, open or upload to it. Live signing consumes provider resources.

## Phase 4.2 creation and retry

The [new asset form](../frontend/src/pages/AddAssetPage.tsx) requires the
persisted vault UUID and an unlocked session. A selected File lives only in
the form. A PDF, JPEG, PNG or TXT must have the corresponding extension and
MIME type and contain 1 through 10,485,760 bytes. These checks do not establish
the content type or prove encryption.

The [writer](../frontend/src/context/assetCreation.ts) generates an asset UUID,
then uses the existing v1 engine to encrypt the title, description, note and
optional file name, MIME type and size label as JSON. File and metadata share
a new per-asset DEK with separate GCM IVs and distinct AAD purposes. Both bind
the same vault and asset UUIDs. Only an owner key wrapping is created.

After encryption, the [upload service](../frontend/src/services/ipfsService.ts)
requests a grant for the actual ciphertext length, then follows the
[Pinata signed upload protocol](https://docs.pinata.cloud/files/uploading-files).
The browser posts multipart data directly to the unchanged signed URL.

| Part | Value |
| --- | --- |
| `file` | Binary ciphertext including the tag, `application/octet-stream`, with the exact authorized UUID and `.enc` suffix |
| `network` | `public` |

The browser generates the multipart boundary. No bearer header, cookies or
referrer accompany this POST. It has a 90-second timeout. A successful JSON
response must contain a supported IPFS CID and matching byte count in `data`.
The service rejects a non-public network or multiple files when reported.
The [response example](https://docs.pinata.cloud/api-reference/endpoint/upload-a-file)
omits the network field. A valid CID does not independently establish content
integrity. Phase 5.4 authenticates downloaded ciphertext with AES-GCM.

Only the [v1 adapter](../frontend/src/persistence/cryptoPersistence.ts) produces
the encrypted columns. New drafts use `is_draft = true` and
`recovery_status = 'draft'`. Other new assets use `false` and `'secured'`.
The database can see category, original byte count, sharing intent, status,
timestamps, identifiers and any CID. A sharing preference without a beneficiary
wrapping means pending enrollment. Neither status grants recovery access.

* An expired or rejected grant requires an explicit new save. Ambiguous
  uploads are never automatically repeated. They may have created a pin.
* After a confirmed upload, the tab retains the serialized ciphertext metadata,
  wrapped key, CID and original UUID for a database-only retry. It checks for
  a matching owner-scoped record before retrying an insert. A lost response
  can be reconciled without a second upload. Conflicting records are never
  overwritten.
* Locking, expiry, changing accounts or leaving the form cancels pending work
  and clears retry state. Already sent requests can still complete. Check
  My Vault before starting over. An unlinked pin can remain. No automatic
  unpin is attempted.
* Activity is best effort after the asset is confirmed. New activity text
  excludes titles, file names, notes and beneficiary identifiers. Prior records
  remain unchanged. A failure to log activity does not repeat an asset save.
* Locked views use placeholders. Unlocking authenticates the metadata locally.
  Malformed records stay redacted. No decrypted fields are saved to browser
  storage or copied to the persisted vault state.

## Phase 4.2 tests

Run `npm run test:assets --workspace frontend` and
`npm run test:browser --workspace frontend` from the repository root.
The Node tests use real Web Crypto and synthetic transports. The Playwright
suite uses an isolated Vite server, a fresh browser context, blocked remote
traffic and mocked services. It uses installed Chrome or Edge on Windows,
or Playwright Chromium when neither is available.

For an approved live test only, use a disposable staging account and an
initialized test vault. The following manual procedure creates actual records
and can leave public ciphertext pinned.

1. Confirm that the staging project has owner RLS, the existing Phase 5.2
   schema, the signing function and the allowed Vite origin.
2. In PowerShell create a harmless fixture with
   `Set-Content -LiteralPath "$env:TEMP\aevum-test.txt" -Value 'AEVUM synthetic test' -Encoding ascii -NoNewline`.
3. Run `npm run dev --workspace frontend`, sign in and unlock My Vault.
   Add an asset with a synthetic title, description and the test file.
   Select sharing, save once and wait for completion.
4. Check the pending sharing indicator, lock to verify placeholders, reload,
   unlock and verify the original details. Check the generic activity event.
5. In the staging dashboard verify the redacted fields, owner-only envelope,
   secured status, original file length and CID. In Pinata verify a public
   opaque file 16 bytes larger. Never copy credentials or signed URLs.
6. Save a separate instruction as a draft. Confirm draft status, encrypted
   metadata, null file columns and no new Pinata file.

## Phase 5.4 owner downloads

Set `VITE_PINATA_GATEWAY` in the frontend environment to a public, CORS-enabled
Pinata gateway HTTPS origin, for example `https://example-gateway.mypinata.cloud`.
Use the origin alone. The gateway must allow the app's origin and deliver
the binary ciphertext directly without HTTP redirects or credentials.
Restart Vite after changing the setting.

1. My Vault uses the active authenticated owner and persisted vault UUID to
   read the selected asset by its permanent UUID under RLS. The client checks
   all three returned identifiers and validates the v1 encrypted record.
2. The unlocked encryption session unwraps the owner DEK and authenticates the
   metadata locally using the existing metadata AAD. The browser validates
   the filename and matching PDF, JPEG, PNG or TXT MIME type.
3. The browser sends a credential-free GET to the configured gateway at
   `/ipfs/<validated-cid>`, with no referrer and redirects disabled. The
   request has a 30-second deadline spanning the response body. The stream
   must contain exactly the original byte count plus the 16-byte GCM tag,
   with a maximum of 10,485,776 bytes even without `Content-Length`.
4. The browser authenticates the file with its persisted IV and existing
   file AAD using the vault and asset UUIDs. Only verified plaintext becomes
   a Blob. The download uses a sanitized filename and a transient object URL
   that is revoked after dispatch. The app does not store or preview the file.
5. Lock, logout, account/vault changes and session expiry invalidate the
   operation. Web Crypto work already underway can finish, but session checks
   prevent stale output from reaching the browser download. An already
   dispatched browser download is controlled by the browser.

The gateway sees the requested CID and ordinary network information such as
the requester IP address. Retrieval depends on the gateway and public IPFS
availability. Owner download works while beneficiary key enrollment is pending.
Instructions and legacy metadata rows do not have a download action.

### Read-only live verification

1. Configure the staging gateway and start the frontend. Sign in to the owner
   test account and select the existing synthetic TXT asset in My Vault.
2. Check **Unlock to download** while locked. Unlock and select **Download file**.
   Verify the saved filename and compare the downloaded bytes with the original.
   From PowerShell, use `Get-FileHash -Algorithm SHA256 -LiteralPath <path>` on
   each file and compare the hashes.
3. In DevTools Network, verify the gateway GET returns 36 ciphertext bytes
   for the existing 20-byte fixture. Confirm the request has no Authorization,
   Cookie or Referer header. Confirm the download workflow makes no asset or
   activity writes.
4. Throttle the request and lock during **Retrieving file**. Verify cancellation,
   no new download and a successful retry after unlock. Verify an instruction
   and any legacy metadata-only asset have no download action.
