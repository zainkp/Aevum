# Beneficiary enrollment and recovery kits

## Phase 5.5A flow

On **Beneficiaries**, the authenticated owner selects **Create enrollment invitation** and signs an EIP-712 message. Aevum checks the saved beneficiary wallet and reads the configured on-chain vault before the signature prompt and again before showing the link. The connected account must own that vault, the saved beneficiary must match its current designation, and the vault must be unrecovered. The owner copies the link and shares it directly with the designated wallet holder.

The beneficiary opens `/enroll` and connects their designated wallet on the invitation’s network. This route uses its own wallet flow and can open without a Supabase session. Aevum verifies the owner signature, configured deployment and current vault state before allowing kit operations. Account, network or provider disconnect events clear pending operations and transient form state. The chain and vault checks run again before sensitive steps and after asynchronous signing or verification work.

The beneficiary chooses a unique passphrase, confirms it, acknowledges what losing it or the kit means, and generates a kit locally. The wallet signs a public manifest, and the browser downloads the encrypted kit as `aevum-recovery-kit.json`. The beneficiary selects the downloaded file and re-enters the passphrase. Success displays **Recovery kit verified** and explains that public key registration is next. An existing kit can be verified after refresh. A new valid invitation for the same chain, deployment, vault and wallet pair can be used to verify a kit made with an earlier invitation.

## Invitation formats

The link consists of the application origin, `/enroll`, and `#invitation=` followed by percent-encoded JSON. The fragment stays out of the HTTP request. The signed record has these fields.

| Field | Encoding |
| --- | --- |
| `version`, `purpose` | `1` or `2`, `beneficiary-enrollment` |
| `chainId`, `contractAddress` | Numeric chain ID and configured EVM contract address |
| `vaultId` | Permanent on-chain `bytes32` identifier |
| `owner`, `beneficiary` | EVM addresses |
| `nonce` | Random 32-byte public identifier |
| `issuedAt`, `expiresAt` | Whole Unix seconds, exactly 604,800 seconds apart |
| `signature` | 65-byte owner Ethereum signature as hex |
| `enrollmentGeneration` | Database-assigned UUID, required in v2 |
| `designationBlock`, `designationBlockHash` | Approved chain checkpoint, required in v2 |

The EIP-712 domain uses `name: Aevum`, `version: 1`, `chainId` and `verifyingContract`. The `EnrollmentInvitation` type signs the remaining fields in the order declared in `enrollmentInvitation.ts`. The contract address is looked up in the application deployment registry. The invitation carries only public identifiers, and readers must still validate its signature even when the link comes from a known contact.

The owner app issues v2 when the proposed Phase 5.5B database columns are available. The checkpoint pins a block number and hash on the configured deployment. Before export and import, Aevum checks the pinned block and queries that vault’s `BeneficiaryUpdated` events after it. A change away and back invalidates the invitation. A stored wallet change also rotates the database generation, and a deleted beneficiary row gets a fresh generation when recreated. V1 links remain usable for recovery-kit verification. A beneficiary with an existing kit can request a v2 link and explicitly register the same key while the wallet pair and vault still match.

## Recovery kit v1

The outer JSON contains `version`, `proof` and `encryptedKit`. `encryptedKit` is the Phase 5.1 recovery kit. Inside the browser, Web Crypto creates a fresh RSA-OAEP-3072/SHA-256 pair and protects the PKCS#8 private key with AES-256-GCM using a key derived from the recovery passphrase. The inner format, including its authenticated public key fingerprint, stays compatible with the existing crypto engine.

`proof` contains the signed owner `invitation`, a `manifest`, the Base64 DER SPKI `publicEncryptionKey` and the beneficiary wallet `signature`. The `RecoveryKitManifest` primary type uses the same domain and signs the version, `beneficiary-recovery-kit` purpose, vault ID, beneficiary address, EIP-712 invitation digest, Base64 SHA-256 SPKI fingerprint and `encryptedKitHash`. The kit hash is Keccak-256 of the UTF-8 JSON array of the inner fields in the order specified by `encryptedKitHash()` in `enrollmentRecoveryKit.ts`. Whitespace and JSON property order do not affect this hash. The beneficiary signature authenticates the context, exact encrypted payload and public key fingerprint. Verification then checks the SPKI fingerprint, restores a non-extractable private key with the passphrase, and runs the crypto engine’s fresh RSA-OAEP/AES-GCM key-pair challenge. The verification service returns the public `BeneficiaryRegistrationProof`.

The app keeps passphrases, keys and kit data in memory during these steps. The user-selected download is the durable copy. Object URLs are reclaimed by the existing browser download helper. There is no recovery kit upload or owner account data access from `/enroll`.

## Phase 5.5B public key registration

After **Recovery kit verified**, the beneficiary selects **Create registration file**, approves a new EIP-712 signature in the designated wallet, and shares `aevum-beneficiary-registration.json` with the vault owner. They keep the recovery kit and passphrase private. This works after generating a kit or verifying a saved kit under a current v2 invitation.

Registration v1 uses the same `Aevum` domain and the `BeneficiaryRegistration` primary type. The JSON contains `version`, `purpose` (`beneficiary-public-key-registration`), the original signed v2 `invitation`, its `invitationDigest`, canonical Base64 SPKI `publicEncryptionKey`, Base64 SHA-256 `publicKeyFingerprint`, `issuedAt`, `expiresAt` and the beneficiary `signature`. The signed message binds the purpose, vault, both wallets, invitation nonce and expiry, invitation digest, recomputed SPKI fingerprint, and registration timestamps. The nested invitation binds the chain, contract, generation and checkpoint. The registration expires at or before the invitation. The file contains public information only, including neither the encrypted private key nor the recovery kit manifest.

The owner selects **Import registration** on **Beneficiaries** and chooses the registration JSON. Aevum checks both signatures, the canonical RSA-OAEP-3072/SHA-256 public key, the expiry, chain history, the derived on-chain vault ID, the saved beneficiary wallet, and the authenticated owner’s saved verified wallet against the connected wallet and the live vault. The summary shows the purpose, beneficiary wallet and fingerprint. **Confirm registration** rechecks eligibility before saving. A successful save shows **Encryption key registered** and **Shared asset key synchronization pending**. The on-chain synchronization indicator continues to describe the wallet designation.

The atomic update requires the owner, vault, beneficiary row, beneficiary wallet, current generation, and empty key fields. One receipt can win. A repeated identical and still-valid receipt is idempotent. The app re-reads the saved row and verifies both signatures and the key columns. Reloading authenticates the stored receipt using its database registration time, even after the original import window expires. A pre-existing public key without a signed receipt requires explicit review and is never overwritten by the import flow.

### Proposed database change

Durable registration requires [the Phase 5.5B SQL proposal](../supabase/proposals/phase_5_5b_beneficiary_registration.sql). It adds `enrollment_generation` and `registration_proof` to `vault_beneficiaries`, keeps existing owner RLS, and uses an invoker trigger to stamp registration time, prevent direct replacement and reset the active key when the saved wallet changes. Existing public key rows remain in place. The proposal has not been applied remotely. Review the Phase 1 baseline and Phase 5.2 columns before applying it to a disposable local database. Run [the read-only verification query](../supabase/tests/Aevum_55B_verify.sql) and inspect its five flags and policy predicates.

### Trust assumptions and remaining work

- The application origin, its JavaScript, the browser and the injected wallet’s chain connection must be trusted. Use HTTPS outside local development. Only the configured Hardhat Local deployment (31337) is currently approved. Both wallets need the same chain instance and an RPC that can serve the checkpoint and event range. Aevum rejects unavailable history. Wallet RPC and Postgres are separate systems, so the eligibility read and database write cannot share a transaction. Any future use of the key must repeat the live checks.
- Invitation and import screens use the device clock. The database also enforces registration time. Invitation nonces identify signed invitations. Replay protection comes from the stored generation, the signed chain checkpoint and the conditional receipt write. V1 links carry no generation or checkpoint.
- Signature verification supports an externally owned Ethereum account and a wallet that implements `eth_signTypedData_v4`. The app asks for a read connection and typed signatures. Smart-contract-wallet signature validation would require an additional verification path.
- The database enforces receipt shape and consistency. Independent authenticity checks use both wallet signatures in the application. The beneficiary signature authorizes a public key. Local recovery-kit verification proves access to the corresponding private key in the app during export, and the shareable receipt does not let the owner independently prove the beneficiary still holds the kit or passphrase.
- Changing or removing a beneficiary wallet deactivates the current registration. Preserve old registration files and recovery kits with the records that depend on them. The change leaves previously distributed envelopes and their recipients’ ability to decrypt them intact. A future rotation workflow must retain prior evidence where required, explicitly issue replacement envelopes for authorized assets, and account for ciphertext and keys already distributed. Phase 5.5C must verify the signed receipt, key columns, current generation and live vault again before any beneficiary DEK wrapping. Recovery authorization remains later work.
- Asset key synchronization remains pending until a separate conditional-release mechanism is available. See the [Phase 5.5C release review](beneficiary-key-release.md) for the custody options and rollout checks.
- See [EIP-712 for typed signatures and replay considerations](https://eips.ethereum.org/EIPS/eip-712) and [EIP-1193 for wallet events](https://eips.ethereum.org/EIPS/eip-1193).

## Manual testing with a preconfigured local vault

1. Start the frontend with `npm run dev --workspace frontend`. Use a local account and preconfigured test vault on Hardhat chain `31337`. Its deployed contract must match `frontend/src/contracts/aevumVault.ts`, and its stored beneficiary wallet must match the contract. Use two synthetic MetaMask accounts, one for the registered owner and one for the designated beneficiary.
2. Sign in as the owner, connect the owner wallet, open **Beneficiaries**, click **Create enrollment invitation**, and approve the typed signature. Click **Copy link**. Check that the URL starts with the local frontend origin and `/enroll#invitation=`.
3. In a separate browser profile with MetaMask and no Aevum sign-in, open the copied link. Try connecting a different wallet or network first and check for rejection. Select the designated wallet on `31337`, then click **Connect beneficiary wallet** again.
4. Enter and confirm a synthetic passphrase of at least 12 characters, check the acknowledgement, click **Generate recovery kit**, and approve the manifest signature. Click **Download recovery kit** and confirm the browser saves `aevum-recovery-kit.json`.
5. Select the file and try a wrong passphrase. Confirm the error. Reselect the same file, enter the correct passphrase, and confirm **Recovery kit verified** and the public-key registration message. On the owner page, confirm the beneficiary’s approval status has not changed.
6. Refresh the enrollment page, reconnect, select **Verify an existing kit**, and repeat verification with the same file and passphrase. The browser should reach the same success state without a new signature prompt. To check cancellation, start creating a kit and change accounts or networks while signing is pending. The pending kit must become unavailable.

For Phase 5.5B, use a disposable local database with the proposal applied and a verified owner wallet. Create a new link and perform these steps.

1. Verify the saved kit with the designated wallet on the new link. Select **Create registration file** and approve the typed signature. Open the downloaded JSON and confirm that it contains the public fields described above. Share that file only with the synthetic owner.
2. As the owner, select **Import registration** and choose the JSON. Check the wallet and fingerprint before clicking **Confirm registration**. Confirm the status shows a registered key and asset-key synchronization pending. Reload and confirm the same status. Re-import the identical file while it is still valid and verify the registration time stays the same.
3. Import a copy with a changed fingerprint and a copy with a modified invitation. Confirm each fails. Change the connected owner wallet during confirmation and confirm the pending summary clears. On a disposable fixture, change the beneficiary wallet away and restore it, then verify that the old file fails and a new invitation is required.

For automated coverage without any local deployment or external service, run `node --test frontend/test/beneficiary*.test.mjs` and `npm run test:browser --workspace frontend` from the repository root. The browser command runs files sequentially.
