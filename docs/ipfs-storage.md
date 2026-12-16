# IPFS upload authorization

Phase 4.1 authorizes an upload. It does not upload, download, pin, persist a CID
or change the UI. Public IPFS content can outlive a pin. The Phase 4.2 client
must encrypt locally before requesting authorization and send only ciphertext.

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
defaults to private. Confirm provider enforcement in staging before Phase 4.2.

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
frontend settings unchanged. Never put a Pinata credential in Vite, scripts,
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

## Phase 4.2 integration

Use the active owner and persisted vault UUID, a stable asset UUID and the
unlocked encryption session. Encrypt the file and metadata locally with the
existing engine. Request authorization using `file.ciphertext.byteLength`.
Recheck session identity and expiry immediately before using the URL. Send
only the encrypted bytes as `application/octet-stream` with the generated
filename and public network selection. Never forward a Supabase credential.
The size restriction is a ceiling. Neither MIME nor size proves encryption.
An altered client with a grant can submit other bytes.

Verify Pinata's success, network, CID and byte count before persisting the CID
through the existing adapter. The adapter stores original size, subtracting the
16-byte tag. Keep original names and other sensitive details inside encrypted
metadata. Plan for expired grants, retries, orphaned pins and session changes.
