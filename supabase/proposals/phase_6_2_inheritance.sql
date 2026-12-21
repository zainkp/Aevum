-- Proposed only. Requires the audited Phase 1 baseline, Phase 5.2 columns, and Phase 5.5B proposal.
-- Adds verified beneficiary account linking, optional owner-approved beneficiary display labels,
-- and database-enforced inheritance read filtering so private and draft files never leave Postgres.
--
-- Security model (fail-closed):
-- - Direct writes from `anon` and `authenticated` to `beneficiary_account_links`,
--   `beneficiary_link_challenges`, and `beneficiary_link_nonces` are revoked.
-- - `issue_beneficiary_link_challenge(...)` and `link_beneficiary_account_verified(...)` are
--   executable ONLY by `service_role`.
-- - The trusted `beneficiary-account-link` Edge Function authenticates the Supabase JWT,
--   verifies the user's saved profile wallet, issues a short-lived single-use server challenge,
--   independently verifies the EIP-712 `BeneficiaryAccountLink` secp256k1 signature AND the
--   owner/beneficiary EIP-712 `registration_proof` signatures, then persists via
--   `link_beneficiary_account_verified`.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.assets
  ADD COLUMN IF NOT EXISTS beneficiary_label text;

ALTER TABLE public.assets
  DROP CONSTRAINT IF EXISTS aevum_asset_beneficiary_label_v1;

ALTER TABLE public.assets
  ADD CONSTRAINT aevum_asset_beneficiary_label_v1 CHECK (
    beneficiary_label IS NULL OR (
      share_with_beneficiary IS TRUE
      AND char_length(btrim(beneficiary_label)) BETWEEN 1 AND 120
    )
  );

CREATE TABLE IF NOT EXISTS public.beneficiary_account_links (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  beneficiary_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  vault_beneficiary_id uuid NOT NULL REFERENCES public.vault_beneficiaries (id) ON DELETE CASCADE,
  vault_id uuid NOT NULL REFERENCES public.vaults (id) ON DELETE CASCADE,
  owner_id uuid NOT NULL,
  enrollment_generation uuid NOT NULL,
  beneficiary_wallet text NOT NULL,
  invitation_digest text NOT NULL,
  wallet_proof jsonb NOT NULL,
  linked_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT aevum_beneficiary_account_link_v1 CHECK ((
    beneficiary_wallet ~ '^0x[0-9a-fA-F]{40}$'
    AND invitation_digest ~ '^0x[0-9a-f]{64}$'
    AND jsonb_typeof(wallet_proof) = 'object'
    AND octet_length(wallet_proof::text) <= 4096
    AND (wallet_proof - ARRAY[
      'version', 'purpose', 'chainId', 'userId', 'beneficiary',
      'nonce', 'issuedAt', 'expiresAt', 'signature'
    ]) = '{}'::jsonb
    AND wallet_proof->'version' = '1'::jsonb
    AND wallet_proof->>'purpose' = 'beneficiary-account-link'
    AND wallet_proof->>'userId' = beneficiary_user_id::text
    AND lower(wallet_proof->>'beneficiary') = lower(beneficiary_wallet)
    AND (wallet_proof->>'chainId') ~ '^[0-9]{1,10}$'
    AND (wallet_proof->>'nonce') ~ '^0x[0-9a-f]{64}$'
    AND (wallet_proof->>'issuedAt') ~ '^[0-9]{1,12}$'
    AND (wallet_proof->>'expiresAt') ~ '^[0-9]{1,12}$'
    AND (wallet_proof->>'signature') ~ '^0x[0-9a-fA-F]{130}$'
  ) IS TRUE)
);

CREATE UNIQUE INDEX IF NOT EXISTS aevum_beneficiary_link_per_registration
  ON public.beneficiary_account_links (beneficiary_user_id, vault_beneficiary_id);

CREATE UNIQUE INDEX IF NOT EXISTS aevum_beneficiary_link_generation_unique
  ON public.beneficiary_account_links (vault_beneficiary_id, enrollment_generation);

CREATE INDEX IF NOT EXISTS aevum_beneficiary_links_user_idx
  ON public.beneficiary_account_links (beneficiary_user_id);

ALTER TABLE public.beneficiary_account_links ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS aevum_beneficiary_links_select ON public.beneficiary_account_links;
CREATE POLICY aevum_beneficiary_links_select
  ON public.beneficiary_account_links FOR SELECT TO authenticated
  USING (beneficiary_user_id = auth.uid() OR owner_id = auth.uid());

DROP POLICY IF EXISTS aevum_beneficiary_links_delete ON public.beneficiary_account_links;
CREATE POLICY aevum_beneficiary_links_delete
  ON public.beneficiary_account_links FOR DELETE TO authenticated
  USING (beneficiary_user_id = auth.uid() OR owner_id = auth.uid());

REVOKE ALL ON TABLE public.beneficiary_account_links FROM PUBLIC, anon;
REVOKE INSERT, UPDATE, TRUNCATE, REFERENCES, TRIGGER
  ON TABLE public.beneficiary_account_links FROM authenticated;
GRANT SELECT, DELETE
  ON TABLE public.beneficiary_account_links TO authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE
  ON TABLE public.beneficiary_account_links TO service_role;

CREATE TABLE IF NOT EXISTS public.beneficiary_link_challenges (
  beneficiary_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  nonce text NOT NULL,
  beneficiary_wallet text NOT NULL,
  chain_id bigint NOT NULL,
  issued_at timestamptz NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  PRIMARY KEY (beneficiary_user_id, nonce),
  CONSTRAINT aevum_beneficiary_link_challenge_v1 CHECK (
    nonce ~ '^0x[0-9a-f]{64}$'
    AND nonce <> '0x0000000000000000000000000000000000000000000000000000000000000000'
    AND beneficiary_wallet ~ '^0x[0-9a-f]{40}$'
    AND chain_id BETWEEN 1 AND 9999999999
    AND expires_at > issued_at
    AND expires_at <= issued_at + interval '15 minutes'
  )
);

CREATE INDEX IF NOT EXISTS aevum_beneficiary_link_challenges_expiry_idx
  ON public.beneficiary_link_challenges (beneficiary_user_id, expires_at);

ALTER TABLE public.beneficiary_link_challenges ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.beneficiary_link_challenges FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON TABLE public.beneficiary_link_challenges TO service_role;

CREATE TABLE IF NOT EXISTS public.beneficiary_link_nonces (
  beneficiary_user_id uuid NOT NULL REFERENCES auth.users (id) ON DELETE CASCADE,
  nonce text NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (beneficiary_user_id, nonce),
  CONSTRAINT aevum_beneficiary_link_nonce_v1 CHECK (nonce ~ '^0x[0-9a-f]{64}$')
);

ALTER TABLE public.beneficiary_link_nonces ENABLE ROW LEVEL SECURITY;

REVOKE ALL ON TABLE public.beneficiary_link_nonces FROM PUBLIC, anon, authenticated;
GRANT SELECT, INSERT, DELETE ON TABLE public.beneficiary_link_nonces TO service_role;

-- Remove stale account links whenever the owner changes the beneficiary wallet,
-- rotates enrollment_generation, updates key metadata, or clears registration_proof.
CREATE OR REPLACE FUNCTION public.aevum_sync_beneficiary_account_links()
RETURNS trigger
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.enrollment_generation IS DISTINCT FROM OLD.enrollment_generation
     OR NEW.registration_proof IS NULL
     OR NEW.encryption_key_version IS DISTINCT FROM OLD.encryption_key_version
     OR NEW.encryption_key_registered_at IS DISTINCT FROM OLD.encryption_key_registered_at
     OR NEW.public_key_fingerprint IS DISTINCT FROM OLD.public_key_fingerprint
     OR lower(COALESCE(NEW.wallet_address, '')) IS DISTINCT FROM lower(COALESCE(OLD.wallet_address, '')) THEN
    DELETE FROM public.beneficiary_account_links
     WHERE vault_beneficiary_id = NEW.id;
  END IF;
  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION public.aevum_sync_beneficiary_account_links() FROM PUBLIC, anon, authenticated;

DROP TRIGGER IF EXISTS aevum_sync_beneficiary_account_links ON public.vault_beneficiaries;
CREATE TRIGGER aevum_sync_beneficiary_account_links
AFTER UPDATE ON public.vault_beneficiaries
FOR EACH ROW EXECUTE FUNCTION public.aevum_sync_beneficiary_account_links();

-- Drop any prior client-callable `link_beneficiary_account` RPC overload if staged earlier.
DO $$
DECLARE
  v_sig text;
BEGIN
  FOR v_sig IN
    SELECT format('%I.%I(%s)', n.nspname, p.proname, pg_get_function_identity_arguments(p.oid))
      FROM pg_proc p
      JOIN pg_namespace n ON n.oid = p.pronamespace
     WHERE n.nspname = 'public'
       AND p.proname = 'link_beneficiary_account'
  LOOP
    EXECUTE 'DROP FUNCTION IF EXISTS ' || v_sig;
  END LOOP;
END;
$$;

-- Issues a short-lived, single-use server challenge bound to the authenticated user,
-- verified profile wallet, and target chain ID. Executable ONLY by `service_role`.
CREATE OR REPLACE FUNCTION public.issue_beneficiary_link_challenge(
  p_beneficiary_user_id uuid,
  p_beneficiary_wallet text,
  p_chain_id bigint,
  p_nonce text,
  p_ttl_seconds integer DEFAULT 300
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet text;
  v_nonce text;
  v_profile_wallet text;
  v_issued_epoch bigint;
  v_expires_epoch bigint;
BEGIN
  IF p_beneficiary_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated beneficiary user ID is required';
  END IF;

  IF p_beneficiary_wallet IS NULL OR p_beneficiary_wallet !~ '^0x[0-9a-fA-F]{40}$' THEN
    RAISE EXCEPTION 'Invalid beneficiary wallet address';
  END IF;

  v_wallet := lower(p_beneficiary_wallet);
  IF v_wallet = '0x0000000000000000000000000000000000000000' THEN
    RAISE EXCEPTION 'Invalid beneficiary wallet address';
  END IF;

  IF p_chain_id IS NULL OR p_chain_id < 1 OR p_chain_id > 9999999999 THEN
    RAISE EXCEPTION 'Invalid chain ID';
  END IF;

  IF p_nonce IS NULL OR p_nonce !~ '^0x[0-9a-f]{64}$'
     OR p_nonce = '0x0000000000000000000000000000000000000000000000000000000000000000' THEN
    RAISE EXCEPTION 'Invalid challenge nonce';
  END IF;
  v_nonce := lower(p_nonce);

  IF p_ttl_seconds IS NULL OR p_ttl_seconds < 60 OR p_ttl_seconds > 300 THEN
    RAISE EXCEPTION 'Invalid challenge TTL';
  END IF;

  SELECT p.primary_wallet_address
    INTO v_profile_wallet
    FROM public.profiles p
   WHERE p.id = p_beneficiary_user_id;

  IF v_profile_wallet IS NULL OR lower(btrim(v_profile_wallet)) <> v_wallet THEN
    RAISE EXCEPTION 'Wallet ownership proof does not match the verified account wallet';
  END IF;

  -- Prune expired challenges and keep active pending challenges bounded per user.
  DELETE FROM public.beneficiary_link_challenges blc
   WHERE blc.beneficiary_user_id = p_beneficiary_user_id
     AND blc.expires_at <= clock_timestamp();

  DELETE FROM public.beneficiary_link_challenges blc
   WHERE blc.beneficiary_user_id = p_beneficiary_user_id
     AND blc.consumed_at IS NULL
     AND blc.nonce IN (
       SELECT old_c.nonce
         FROM public.beneficiary_link_challenges old_c
        WHERE old_c.beneficiary_user_id = p_beneficiary_user_id
          AND old_c.consumed_at IS NULL
        ORDER BY old_c.issued_at DESC, old_c.nonce DESC
        OFFSET 9
     );

  v_issued_epoch := floor(extract(epoch FROM clock_timestamp()))::bigint;
  v_expires_epoch := v_issued_epoch + p_ttl_seconds;

  INSERT INTO public.beneficiary_link_challenges (
    beneficiary_user_id,
    nonce,
    beneficiary_wallet,
    chain_id,
    issued_at,
    expires_at,
    consumed_at
  )
  VALUES (
    p_beneficiary_user_id,
    v_nonce,
    v_wallet,
    p_chain_id,
    to_timestamp(v_issued_epoch),
    to_timestamp(v_expires_epoch),
    NULL
  );

  RETURN jsonb_build_object(
    'version', 1,
    'purpose', 'beneficiary-account-link',
    'chainId', p_chain_id,
    'userId', p_beneficiary_user_id::text,
    'beneficiary', v_wallet,
    'nonce', v_nonce,
    'issuedAt', v_issued_epoch,
    'expiresAt', v_expires_epoch
  );
END;
$$;

REVOKE ALL ON FUNCTION public.issue_beneficiary_link_challenge(uuid, text, bigint, text, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.issue_beneficiary_link_challenge(uuid, text, bigint, text, integer) TO service_role;

-- Persists verified beneficiary account links ONLY when invoked by trusted server code (`service_role`)
-- after secp256k1 EIP-712 verification of both the server-issued wallet-link proof and registration_proof.
CREATE OR REPLACE FUNCTION public.link_beneficiary_account_verified(
  p_beneficiary_user_id uuid,
  p_wallet_proof jsonb,
  p_verified_registration_ids uuid[],
  p_invitation_digest text DEFAULT NULL
)
RETURNS integer
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_wallet text;
  v_chain_id bigint;
  v_nonce text;
  v_issued_at bigint;
  v_expires_at bigint;
  v_now_epoch numeric := extract(epoch FROM clock_timestamp());
  v_consumed_challenge text;
  v_consumed_nonce text;
  v_existing_challenge record;
  v_profile_wallet text;
  v_linked_count integer := 0;
  v_row record;
BEGIN
  IF p_beneficiary_user_id IS NULL THEN
    RAISE EXCEPTION 'Authenticated beneficiary user ID is required';
  END IF;

  IF p_verified_registration_ids IS NULL THEN
    RAISE EXCEPTION 'Verified registration ID list is required';
  END IF;

  IF p_wallet_proof IS NULL
     OR jsonb_typeof(p_wallet_proof) <> 'object'
     OR octet_length(p_wallet_proof::text) > 4096
     OR (p_wallet_proof - ARRAY[
       'version', 'purpose', 'chainId', 'userId', 'beneficiary',
       'nonce', 'issuedAt', 'expiresAt', 'signature'
     ]) <> '{}'::jsonb
     OR p_wallet_proof->'version' <> '1'::jsonb
     OR p_wallet_proof->>'purpose' <> 'beneficiary-account-link'
     OR p_wallet_proof->>'userId' <> p_beneficiary_user_id::text
     OR COALESCE(p_wallet_proof->>'beneficiary', '') !~ '^0x[0-9a-fA-F]{40}$'
     OR COALESCE(p_wallet_proof->>'chainId', '') !~ '^[0-9]{1,10}$'
     OR COALESCE(p_wallet_proof->>'nonce', '') !~ '^0x[0-9a-f]{64}$'
     OR COALESCE(p_wallet_proof->>'issuedAt', '') !~ '^[0-9]{1,12}$'
     OR COALESCE(p_wallet_proof->>'expiresAt', '') !~ '^[0-9]{1,12}$'
     OR COALESCE(p_wallet_proof->>'signature', '') !~ '^0x[0-9a-fA-F]{130}$' THEN
    RAISE EXCEPTION 'Invalid wallet ownership proof';
  END IF;

  IF p_invitation_digest IS NOT NULL AND p_invitation_digest !~ '^0x[0-9a-fA-F]{64}$' THEN
    RAISE EXCEPTION 'Invalid invitation digest';
  END IF;

  v_wallet := lower(p_wallet_proof->>'beneficiary');
  v_chain_id := (p_wallet_proof->>'chainId')::bigint;
  v_nonce := lower(p_wallet_proof->>'nonce');
  v_issued_at := (p_wallet_proof->>'issuedAt')::bigint;
  v_expires_at := (p_wallet_proof->>'expiresAt')::bigint;

  IF v_chain_id < 1 OR v_chain_id > 9999999999 THEN
    RAISE EXCEPTION 'Invalid wallet ownership proof';
  END IF;

  IF v_issued_at > v_now_epoch + 30
     OR v_now_epoch >= v_expires_at
     OR (v_expires_at - v_issued_at) <= 0
     OR (v_expires_at - v_issued_at) > 300 THEN
    RAISE EXCEPTION 'Wallet ownership proof is expired or outside its validity window';
  END IF;

  -- Require the account to have a saved verified profile wallet matching the signed proof.
  SELECT p.primary_wallet_address
    INTO v_profile_wallet
    FROM public.profiles p
   WHERE p.id = p_beneficiary_user_id;

  IF v_profile_wallet IS NULL OR lower(btrim(v_profile_wallet)) <> v_wallet THEN
    RAISE EXCEPTION 'Wallet ownership proof does not match the verified account wallet';
  END IF;

  -- Atomically consume the matching short-lived server-issued challenge (single-use).
  UPDATE public.beneficiary_link_challenges blc
     SET consumed_at = clock_timestamp()
   WHERE blc.beneficiary_user_id = p_beneficiary_user_id
     AND blc.nonce = v_nonce
     AND blc.beneficiary_wallet = v_wallet
     AND blc.chain_id = v_chain_id
     AND blc.issued_at = to_timestamp(v_issued_at)
     AND blc.expires_at = to_timestamp(v_expires_at)
     AND blc.consumed_at IS NULL
     AND blc.expires_at > clock_timestamp()
     AND blc.issued_at <= clock_timestamp() + interval '30 seconds'
  RETURNING blc.nonce INTO v_consumed_challenge;

  IF v_consumed_challenge IS NULL THEN
    SELECT blc.consumed_at, blc.expires_at
      INTO v_existing_challenge
      FROM public.beneficiary_link_challenges blc
     WHERE blc.beneficiary_user_id = p_beneficiary_user_id
       AND blc.nonce = v_nonce;

    IF FOUND AND v_existing_challenge.consumed_at IS NOT NULL THEN
      RAISE EXCEPTION 'Wallet ownership proof nonce has already been used';
    END IF;
    IF FOUND AND v_existing_challenge.expires_at <= clock_timestamp() THEN
      RAISE EXCEPTION 'Wallet ownership proof is expired or outside its validity window';
    END IF;
    RAISE EXCEPTION 'Wallet ownership challenge is invalid or expired';
  END IF;

  -- Clean up expired nonces for this user, then record nonce in the permanent replay guard.
  DELETE FROM public.beneficiary_link_nonces bln
   WHERE bln.beneficiary_user_id = p_beneficiary_user_id
     AND bln.expires_at <= clock_timestamp();

  INSERT INTO public.beneficiary_link_nonces (
    beneficiary_user_id,
    nonce,
    expires_at
  )
  VALUES (
    p_beneficiary_user_id,
    v_nonce,
    to_timestamp(v_expires_at)
  )
  ON CONFLICT (beneficiary_user_id, nonce) DO NOTHING
  RETURNING nonce INTO v_consumed_nonce;

  IF v_consumed_nonce IS NULL THEN
    RAISE EXCEPTION 'Wallet ownership proof nonce has already been used';
  END IF;

  FOR v_row IN
    SELECT vb.id AS vault_beneficiary_id,
           vb.vault_id,
           vb.owner_id,
           vb.enrollment_generation,
           lower(vb.wallet_address) AS beneficiary_wallet,
           lower(vb.registration_proof->>'invitationDigest') AS invitation_digest
      FROM public.vault_beneficiaries vb
      JOIN public.vaults v
        ON v.id = vb.vault_id
       AND v.owner_id = vb.owner_id
     WHERE vb.id = ANY(p_verified_registration_ids)
       AND vb.registration_proof IS NOT NULL
       AND vb.encryption_key_version = 1
       AND vb.encryption_key_registered_at IS NOT NULL
       AND lower(vb.wallet_address) = v_wallet
       AND lower(vb.registration_proof#>>'{invitation,beneficiary}') = v_wallet
       AND vb.registration_proof#>>'{invitation,enrollmentGeneration}' = vb.enrollment_generation::text
       AND COALESCE(vb.registration_proof->>'invitationDigest', '') ~ '^0x[0-9a-fA-F]{64}$'
       AND (
         v.owner_wallet_address IS NULL
         OR lower(btrim(v.owner_wallet_address)) = lower(vb.registration_proof#>>'{invitation,owner}')
       )
       AND vb.owner_id <> p_beneficiary_user_id
       AND (
         p_invitation_digest IS NULL
         OR lower(vb.registration_proof->>'invitationDigest') = lower(p_invitation_digest)
       )
  LOOP
    -- Skip registrations already verified and linked to a different Supabase account.
    IF EXISTS (
      SELECT 1
        FROM public.beneficiary_account_links bal
       WHERE bal.vault_beneficiary_id = v_row.vault_beneficiary_id
         AND bal.enrollment_generation = v_row.enrollment_generation
         AND bal.beneficiary_user_id <> p_beneficiary_user_id
    ) THEN
      CONTINUE;
    END IF;

    INSERT INTO public.beneficiary_account_links (
      beneficiary_user_id,
      vault_beneficiary_id,
      vault_id,
      owner_id,
      enrollment_generation,
      beneficiary_wallet,
      invitation_digest,
      wallet_proof,
      linked_at
    )
    VALUES (
      p_beneficiary_user_id,
      v_row.vault_beneficiary_id,
      v_row.vault_id,
      v_row.owner_id,
      v_row.enrollment_generation,
      v_row.beneficiary_wallet,
      v_row.invitation_digest,
      p_wallet_proof,
      clock_timestamp()
    )
    ON CONFLICT (beneficiary_user_id, vault_beneficiary_id) DO UPDATE
      SET enrollment_generation = EXCLUDED.enrollment_generation,
          beneficiary_wallet = EXCLUDED.beneficiary_wallet,
          invitation_digest = EXCLUDED.invitation_digest,
          wallet_proof = EXCLUDED.wallet_proof,
          linked_at = EXCLUDED.linked_at
      WHERE public.beneficiary_account_links.owner_id = EXCLUDED.owner_id
        AND public.beneficiary_account_links.vault_id = EXCLUDED.vault_id;

    v_linked_count := v_linked_count + 1;
  END LOOP;

  RETURN v_linked_count;
END;
$$;

REVOKE ALL ON FUNCTION public.link_beneficiary_account_verified(uuid, jsonb, uuid[], text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.link_beneficiary_account_verified(uuid, jsonb, uuid[], text) TO service_role;

-- Returns owner-grouped shared non-draft asset summaries for the signed-in beneficiary.
-- Private assets, drafts, retired registrations, encrypted payloads, IPFS CIDs, and owner secrets never leave Postgres.
CREATE OR REPLACE FUNCTION public.get_beneficiary_inheritance()
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_has_release_table boolean := to_regclass('public.asset_release_envelopes') IS NOT NULL;
  v_result jsonb := '[]'::jsonb;
  v_link record;
  v_assets jsonb;
  v_owner_label text;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  FOR v_link IN
    SELECT bal.id AS link_id,
           bal.linked_at,
           bal.owner_id,
           bal.vault_id,
           bal.vault_beneficiary_id,
           bal.enrollment_generation,
           bal.beneficiary_wallet,
           bal.wallet_proof,
           vb.public_key_fingerprint,
           vb.registration_proof,
           v.on_chain_vault_id,
           v.chain_id,
           v.contract_address,
           NULLIF(btrim(op.full_name), '') AS owner_full_name,
           COALESCE(
             NULLIF(btrim(v.owner_wallet_address), ''),
             lower(vb.registration_proof#>>'{invitation,owner}')
           ) AS owner_wallet
      FROM public.beneficiary_account_links bal
      JOIN public.profiles bp
        ON bp.id = v_uid
       AND bp.primary_wallet_address IS NOT NULL
       AND lower(btrim(bp.primary_wallet_address)) = lower(bal.beneficiary_wallet)
      JOIN public.vault_beneficiaries vb
        ON vb.id = bal.vault_beneficiary_id
       AND vb.vault_id = bal.vault_id
       AND vb.owner_id = bal.owner_id
       AND vb.enrollment_generation = bal.enrollment_generation
       AND vb.registration_proof IS NOT NULL
       AND vb.encryption_key_version = 1
       AND vb.encryption_key_registered_at IS NOT NULL
       AND lower(vb.wallet_address) = lower(bal.beneficiary_wallet)
       AND lower(vb.registration_proof#>>'{invitation,beneficiary}') = lower(bal.beneficiary_wallet)
       AND vb.registration_proof#>>'{invitation,enrollmentGeneration}' = vb.enrollment_generation::text
      JOIN public.vaults v
        ON v.id = vb.vault_id
       AND v.owner_id = vb.owner_id
      LEFT JOIN public.profiles op
        ON op.id = v.owner_id
     WHERE bal.beneficiary_user_id = v_uid
       AND bal.owner_id <> v_uid
     ORDER BY bal.linked_at DESC
  LOOP
    v_owner_label := COALESCE(
      v_link.owner_full_name,
      CASE
        WHEN v_link.owner_wallet IS NOT NULL AND length(v_link.owner_wallet) >= 10
          THEN left(v_link.owner_wallet, 6) || '...' || right(v_link.owner_wallet, 4)
        ELSE 'Vault owner'
      END
    );

    IF v_has_release_table THEN
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'assetId', a.id,
            'displayLabel', COALESCE(
              NULLIF(btrim(a.beneficiary_label), ''),
              CASE WHEN a.encryption_version IS NULL THEN a.title ELSE a.category END
            ),
            'category', a.category,
            'storageStatus', a.storage_status,
            'encryptionVersion', a.encryption_version,
            'releaseSynced', EXISTS (
              SELECT 1
                FROM public.asset_release_envelopes arel
               WHERE arel.asset_id = a.id
                 AND arel.vault_id = v_link.vault_id
                 AND arel.owner_id = v_link.owner_id
                 AND arel.beneficiary_id = v_link.vault_beneficiary_id
                 AND arel.enrollment_generation = v_link.enrollment_generation
                 AND arel.status = 'active'
            ),
            'updatedAt', a.updated_at
          )
          ORDER BY a.updated_at DESC NULLS LAST, a.created_at DESC NULLS LAST
        ),
        '[]'::jsonb
      )
      INTO v_assets
      FROM public.assets a
      WHERE a.vault_id = v_link.vault_id
        AND a.owner_id = v_link.owner_id
        AND a.share_with_beneficiary IS TRUE
        AND a.is_draft IS FALSE
        AND a.recovery_status IN ('secured', 'locked', 'recoverable', 'recovered');
    ELSE
      SELECT COALESCE(
        jsonb_agg(
          jsonb_build_object(
            'assetId', a.id,
            'displayLabel', COALESCE(
              NULLIF(btrim(a.beneficiary_label), ''),
              CASE WHEN a.encryption_version IS NULL THEN a.title ELSE a.category END
            ),
            'category', a.category,
            'storageStatus', a.storage_status,
            'encryptionVersion', a.encryption_version,
            'releaseSynced', false,
            'updatedAt', a.updated_at
          )
          ORDER BY a.updated_at DESC NULLS LAST, a.created_at DESC NULLS LAST
        ),
        '[]'::jsonb
      )
      INTO v_assets
      FROM public.assets a
      WHERE a.vault_id = v_link.vault_id
        AND a.owner_id = v_link.owner_id
        AND a.share_with_beneficiary IS TRUE
        AND a.is_draft IS FALSE
        AND a.recovery_status IN ('secured', 'locked', 'recoverable', 'recovered');
    END IF;

    v_result := v_result || jsonb_build_array(
      jsonb_build_object(
        'linkId', v_link.link_id,
        'linkedAt', v_link.linked_at,
        'ownerId', v_link.owner_id,
        'ownerDisplayName', v_owner_label,
        'ownerWallet', v_link.owner_wallet,
        'vaultId', v_link.vault_id,
        'onChainVaultId', v_link.on_chain_vault_id,
        'chainId', v_link.chain_id,
        'contractAddress', v_link.contract_address,
        'beneficiaryId', v_link.vault_beneficiary_id,
        'beneficiaryWallet', v_link.beneficiary_wallet,
        'enrollmentGeneration', v_link.enrollment_generation,
        'publicKeyFingerprint', v_link.public_key_fingerprint,
        'registrationProof', v_link.registration_proof,
        'walletProof', v_link.wallet_proof,
        'assets', v_assets
      )
    );
  END LOOP;

  RETURN v_result;
END;
$$;

REVOKE ALL ON FUNCTION public.get_beneficiary_inheritance() FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.get_beneficiary_inheritance() TO authenticated;

COMMIT;
