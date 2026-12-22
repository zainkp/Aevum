-- Proposed only. Requires the audited Phase 1 baseline, Phase 5.2 columns, and Phase 5.5B proposal.
-- Automatically integrates with Phase 5.5C (asset_release_envelopes retirement trigger) and
-- Phase 6.2 (beneficiary_account_links cleanup trigger) when those proposals are installed.
--
-- Security model (two-stage fail-closed renewal):
-- - Existing vault_beneficiaries registration, release envelopes, and inheritance account links
--   remain intact until the owner explicitly confirms a fresh v2 registration bound to a
--   database-issued pending_enrollment_generation.
-- - Direct client INSERT/UPDATE/DELETE on beneficiary_registration_renewals is revoked.
-- - All state transitions run through owner-authenticated SECURITY DEFINER RPCs with
--   SET search_path = '' and FOR UPDATE row locks to prevent concurrent/conflicting renewals.
-- - aevum_guard_beneficiary_registration() continues to block direct client generation rotation
--   and registration replacement; it permits renewal transitions ONLY when invoked by the
--   confirm_beneficiary_registration_renewal() definer (current_user NOT IN ('authenticated','anon'))
--   with a matching locked 'pending' renewal record.
-- - Note: EIP-712 secp256k1 signature verification stays in the browser (matching Phase 5.5B);
--   this migration enforces schema shape, owner/wallet/vault binding, generation rotation,
--   non-replay of previous generations, concurrency locking, and timestamp validity.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS public.beneficiary_registration_renewals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  vault_id uuid NOT NULL REFERENCES public.vaults (id) ON DELETE CASCADE,
  beneficiary_id uuid NOT NULL REFERENCES public.vault_beneficiaries (id) ON DELETE CASCADE,
  previous_enrollment_generation uuid NOT NULL,
  pending_enrollment_generation uuid NOT NULL DEFAULT gen_random_uuid(),
  beneficiary_wallet text NOT NULL,
  status text NOT NULL DEFAULT 'pending',
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT (now() + interval '7 days'),
  resolved_at timestamptz,
  CONSTRAINT aevum_registration_renewal_v1 CHECK (
    previous_enrollment_generation <> pending_enrollment_generation
    AND beneficiary_wallet ~ '^0x[0-9a-fA-F]{40}$'
    AND status IN ('pending', 'confirmed', 'cancelled')
    AND (
      (status = 'pending' AND resolved_at IS NULL)
      OR (status IN ('confirmed', 'cancelled') AND resolved_at IS NOT NULL)
    )
    AND expires_at > created_at
    AND expires_at <= created_at + interval '7 days'
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS aevum_pending_renewal_per_beneficiary
  ON public.beneficiary_registration_renewals (beneficiary_id)
  WHERE status = 'pending';

CREATE UNIQUE INDEX IF NOT EXISTS aevum_renewal_pending_generation_unique
  ON public.beneficiary_registration_renewals (pending_enrollment_generation);

CREATE INDEX IF NOT EXISTS aevum_registration_renewals_owner_idx
  ON public.beneficiary_registration_renewals (owner_id, vault_id, beneficiary_id);

ALTER TABLE public.beneficiary_registration_renewals ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS aevum_registration_renewals_owner_select
  ON public.beneficiary_registration_renewals;
CREATE POLICY aevum_registration_renewals_owner_select
  ON public.beneficiary_registration_renewals FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

REVOKE ALL ON TABLE public.beneficiary_registration_renewals FROM PUBLIC, anon, authenticated;
GRANT SELECT ON TABLE public.beneficiary_registration_renewals TO authenticated;

-- Upgrade the Phase 5.5B trigger guard so direct client updates keep every existing restriction
-- while allowing verified two-stage renewals executed by confirm_beneficiary_registration_renewal().
CREATE OR REPLACE FUNCTION public.aevum_guard_beneficiary_registration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_renewal_id_text text;
  v_renewal_id uuid;
  v_valid_renewal boolean := false;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW.enrollment_generation := gen_random_uuid();
    IF NEW.registration_proof IS NOT NULL OR NEW.encryption_key_version IS NOT NULL THEN
      RAISE EXCEPTION 'Create the beneficiary before registering a key';
    END IF;
    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.owner_id, NEW.vault_id) IS DISTINCT FROM ROW(OLD.id, OLD.owner_id, OLD.vault_id) THEN
    RAISE EXCEPTION 'Cannot move a beneficiary registration to another owner or vault';
  END IF;

  IF NEW.enrollment_generation IS DISTINCT FROM OLD.enrollment_generation THEN
    IF current_user NOT IN ('authenticated', 'anon') THEN
      v_renewal_id_text := NULLIF(current_setting('aevum.confirmed_renewal_id', true), '');
      IF v_renewal_id_text IS NOT NULL AND v_renewal_id_text ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
        v_renewal_id := v_renewal_id_text::uuid;
        SELECT EXISTS (
          SELECT 1
            FROM public.beneficiary_registration_renewals r
           WHERE r.id = v_renewal_id
             AND r.status = 'pending'
             AND r.owner_id = OLD.owner_id
             AND r.vault_id = OLD.vault_id
             AND r.beneficiary_id = OLD.id
             AND r.previous_enrollment_generation = OLD.enrollment_generation
             AND r.pending_enrollment_generation = NEW.enrollment_generation
             AND lower(r.beneficiary_wallet) = lower(OLD.wallet_address)
             AND lower(COALESCE(NEW.wallet_address, '')) = lower(OLD.wallet_address)
             AND r.expires_at > clock_timestamp()
        ) INTO v_valid_renewal;
      END IF;
    END IF;

    IF NOT v_valid_renewal THEN
      RAISE EXCEPTION 'Enrollment generation is controlled by the database';
    END IF;

    IF NEW.registration_proof IS NULL THEN
      RAISE EXCEPTION 'Renewal requires a verified registration proof';
    END IF;

    NEW.encryption_key_registered_at := clock_timestamp();
    IF ((NEW.registration_proof->>'issuedAt') ~ '^[0-9]{1,12}$'
        AND (NEW.registration_proof->>'expiresAt') ~ '^[0-9]{1,12}$'
        AND (NEW.registration_proof#>>'{invitation,expiresAt}') ~ '^[0-9]{1,12}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid public key registration validity period';
    END IF;
    IF extract(epoch FROM NEW.encryption_key_registered_at) < (NEW.registration_proof->>'issuedAt')::numeric
        OR extract(epoch FROM NEW.encryption_key_registered_at) >= (NEW.registration_proof->>'expiresAt')::numeric
        OR (NEW.registration_proof->>'expiresAt')::numeric > (NEW.registration_proof#>>'{invitation,expiresAt}')::numeric THEN
      RAISE EXCEPTION 'Public key registration is outside its validity period';
    END IF;
    RETURN NEW;
  END IF;

  IF lower(NEW.wallet_address) IS DISTINCT FROM lower(OLD.wallet_address) THEN
    NEW.enrollment_generation := gen_random_uuid();
    NEW.registration_proof := NULL;
    NEW.public_encryption_key := NULL;
    NEW.public_key_fingerprint := NULL;
    NEW.encryption_key_version := NULL;
    NEW.encryption_key_registered_at := NULL;
    NEW.is_synced_on_chain := false;
    RETURN NEW;
  END IF;

  IF ROW(NEW.registration_proof, NEW.public_encryption_key, NEW.public_key_fingerprint,
         NEW.encryption_key_version, NEW.encryption_key_registered_at)
      IS NOT DISTINCT FROM ROW(OLD.registration_proof, OLD.public_encryption_key, OLD.public_key_fingerprint,
         OLD.encryption_key_version, OLD.encryption_key_registered_at) THEN
    RETURN NEW;
  END IF;

  IF OLD.registration_proof IS NOT NULL OR OLD.public_encryption_key IS NOT NULL OR OLD.public_key_fingerprint IS NOT NULL
     OR OLD.encryption_key_version IS NOT NULL OR OLD.encryption_key_registered_at IS NOT NULL
     OR NEW.registration_proof IS NULL THEN
    RAISE EXCEPTION 'Only an unregistered beneficiary can register a public key';
  END IF;

  NEW.encryption_key_registered_at := clock_timestamp();
  IF ((NEW.registration_proof->>'issuedAt') ~ '^[0-9]{1,12}$'
      AND (NEW.registration_proof->>'expiresAt') ~ '^[0-9]{1,12}$'
      AND (NEW.registration_proof#>>'{invitation,expiresAt}') ~ '^[0-9]{1,12}$') IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid public key registration validity period';
  END IF;
  IF extract(epoch FROM NEW.encryption_key_registered_at) < (NEW.registration_proof->>'issuedAt')::numeric
      OR extract(epoch FROM NEW.encryption_key_registered_at) >= (NEW.registration_proof->>'expiresAt')::numeric
      OR (NEW.registration_proof->>'expiresAt')::numeric > (NEW.registration_proof#>>'{invitation,expiresAt}')::numeric THEN
    RAISE EXCEPTION 'Public key registration is outside its validity period';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.aevum_guard_beneficiary_registration() FROM PUBLIC, anon, authenticated;

-- Stage 1: Owner starts a pending renewal without altering existing registration, envelopes, or links.
CREATE OR REPLACE FUNCTION public.start_beneficiary_registration_renewal(
  p_vault_id uuid,
  p_beneficiary_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_vault record;
  v_ben record;
  v_profile_wallet text;
  v_pending_gen uuid;
  v_renewal record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT v.id, v.owner_id, v.owner_wallet_address
    INTO v_vault
    FROM public.vaults v
   WHERE v.id = p_vault_id
     AND v.owner_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vault not found for the authenticated owner';
  END IF;

  SELECT p.primary_wallet_address
    INTO v_profile_wallet
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF v_profile_wallet IS NULL OR btrim(v_profile_wallet) = '' THEN
    RAISE EXCEPTION 'Verify your owner wallet before starting a registration renewal';
  END IF;

  IF v_vault.owner_wallet_address IS NOT NULL
     AND btrim(v_vault.owner_wallet_address) <> ''
     AND lower(btrim(v_vault.owner_wallet_address)) <> lower(btrim(v_profile_wallet)) THEN
    RAISE EXCEPTION 'Verified owner wallet does not match the vault record';
  END IF;

  SELECT vb.id, vb.owner_id, vb.vault_id, vb.wallet_address, vb.enrollment_generation,
         vb.registration_proof, vb.encryption_key_version
    INTO v_ben
    FROM public.vault_beneficiaries vb
   WHERE vb.id = p_beneficiary_id
     AND vb.vault_id = p_vault_id
     AND vb.owner_id = v_uid
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Beneficiary not found for this vault';
  END IF;

  IF v_ben.wallet_address IS NULL OR v_ben.wallet_address !~ '^0x[0-9a-fA-F]{40}$' THEN
    RAISE EXCEPTION 'Beneficiary wallet address is required before renewal';
  END IF;

  IF v_ben.registration_proof IS NULL OR v_ben.encryption_key_version IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'Only an existing registered beneficiary can start a renewal';
  END IF;

  -- Expire any stale pending renewal before checking for an active concurrent renewal.
  UPDATE public.beneficiary_registration_renewals r
     SET status = 'cancelled',
         resolved_at = clock_timestamp()
   WHERE r.beneficiary_id = v_ben.id
     AND r.status = 'pending'
     AND r.expires_at <= clock_timestamp();

  IF EXISTS (
    SELECT 1
      FROM public.beneficiary_registration_renewals r
     WHERE r.beneficiary_id = v_ben.id
       AND r.status = 'pending'
  ) THEN
    RAISE EXCEPTION 'A registration renewal is already pending for this beneficiary';
  END IF;

  LOOP
    v_pending_gen := gen_random_uuid();
    EXIT WHEN v_pending_gen <> v_ben.enrollment_generation
      AND NOT EXISTS (
        SELECT 1
          FROM public.beneficiary_registration_renewals r
         WHERE r.pending_enrollment_generation = v_pending_gen
            OR r.previous_enrollment_generation = v_pending_gen
      );
  END LOOP;

  INSERT INTO public.beneficiary_registration_renewals (
    owner_id,
    vault_id,
    beneficiary_id,
    previous_enrollment_generation,
    pending_enrollment_generation,
    beneficiary_wallet,
    status,
    created_at,
    expires_at,
    resolved_at
  )
  VALUES (
    v_uid,
    v_vault.id,
    v_ben.id,
    v_ben.enrollment_generation,
    v_pending_gen,
    lower(v_ben.wallet_address),
    'pending',
    clock_timestamp(),
    clock_timestamp() + interval '7 days',
    NULL
  )
  RETURNING id, owner_id, vault_id, beneficiary_id, previous_enrollment_generation,
            pending_enrollment_generation, beneficiary_wallet, status, created_at, expires_at
    INTO v_renewal;

  RETURN jsonb_build_object(
    'id', v_renewal.id,
    'owner_id', v_renewal.owner_id,
    'vault_id', v_renewal.vault_id,
    'beneficiary_id', v_renewal.beneficiary_id,
    'previous_enrollment_generation', v_renewal.previous_enrollment_generation,
    'pending_enrollment_generation', v_renewal.pending_enrollment_generation,
    'beneficiary_wallet', v_renewal.beneficiary_wallet,
    'status', v_renewal.status,
    'created_at', v_renewal.created_at,
    'expires_at', v_renewal.expires_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.start_beneficiary_registration_renewal(uuid, uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.start_beneficiary_registration_renewal(uuid, uuid) TO authenticated;

-- Cancel a pending renewal without altering existing registration, release envelopes, or account links.
CREATE OR REPLACE FUNCTION public.cancel_beneficiary_registration_renewal(
  p_renewal_id uuid
)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_updated uuid;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  UPDATE public.beneficiary_registration_renewals r
     SET status = 'cancelled',
         resolved_at = clock_timestamp()
   WHERE r.id = p_renewal_id
     AND r.owner_id = v_uid
     AND r.status = 'pending'
  RETURNING r.id INTO v_updated;

  RETURN v_updated IS NOT NULL;
END;
$$;

REVOKE ALL ON FUNCTION public.cancel_beneficiary_registration_renewal(uuid) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.cancel_beneficiary_registration_renewal(uuid) TO authenticated;

-- Stage 2: Atomically rotate enrollment_generation and save the fresh verified registration proof.
-- Existing AFTER UPDATE triggers on vault_beneficiaries automatically retire superseded
-- asset_release_envelopes (Phase 5.5C) and delete stale beneficiary_account_links (Phase 6.2).
CREATE OR REPLACE FUNCTION public.confirm_beneficiary_registration_renewal(
  p_renewal_id uuid,
  p_registration_proof jsonb,
  p_public_encryption_key text,
  p_public_key_fingerprint text
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_uid uuid := auth.uid();
  v_now timestamptz := clock_timestamp();
  v_renewal record;
  v_vault record;
  v_ben record;
  v_profile_wallet text;
  v_inv_owner text;
  v_updated record;
BEGIN
  IF v_uid IS NULL THEN
    RAISE EXCEPTION 'Authentication required';
  END IF;

  SELECT r.id, r.owner_id, r.vault_id, r.beneficiary_id, r.previous_enrollment_generation,
         r.pending_enrollment_generation, r.beneficiary_wallet, r.status, r.expires_at
    INTO v_renewal
    FROM public.beneficiary_registration_renewals r
   WHERE r.id = p_renewal_id
     AND r.owner_id = v_uid
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Pending registration renewal not found';
  END IF;

  IF v_renewal.status <> 'pending' THEN
    RAISE EXCEPTION 'This registration renewal is no longer pending';
  END IF;

  IF v_renewal.expires_at <= v_now THEN
    UPDATE public.beneficiary_registration_renewals
       SET status = 'cancelled', resolved_at = v_now
     WHERE id = v_renewal.id;
    RAISE EXCEPTION 'This registration renewal has expired. Start a new renewal.';
  END IF;

  SELECT v.id, v.owner_id, v.owner_wallet_address, v.on_chain_vault_id, v.chain_id, v.contract_address
    INTO v_vault
    FROM public.vaults v
   WHERE v.id = v_renewal.vault_id
     AND v.owner_id = v_uid;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Vault not found for the authenticated owner';
  END IF;

  SELECT p.primary_wallet_address
    INTO v_profile_wallet
    FROM public.profiles p
   WHERE p.id = v_uid;

  IF v_profile_wallet IS NULL OR btrim(v_profile_wallet) = '' THEN
    RAISE EXCEPTION 'Verify your owner wallet before confirming renewal';
  END IF;

  SELECT vb.id, vb.owner_id, vb.vault_id, vb.wallet_address, vb.enrollment_generation
    INTO v_ben
    FROM public.vault_beneficiaries vb
   WHERE vb.id = v_renewal.beneficiary_id
     AND vb.vault_id = v_renewal.vault_id
     AND vb.owner_id = v_uid
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Beneficiary not found for this vault';
  END IF;

  IF v_ben.enrollment_generation <> v_renewal.previous_enrollment_generation THEN
    RAISE EXCEPTION 'The beneficiary registration changed while renewal was pending. Start a new renewal.';
  END IF;

  IF lower(COALESCE(v_ben.wallet_address, '')) <> lower(v_renewal.beneficiary_wallet) THEN
    RAISE EXCEPTION 'The beneficiary wallet changed while renewal was pending. Start a new renewal.';
  END IF;

  IF (
    p_registration_proof IS NOT NULL
    AND jsonb_typeof(p_registration_proof) = 'object'
    AND octet_length(p_registration_proof::text) <= 8192
    AND (p_registration_proof - ARRAY['version', 'purpose', 'invitation', 'invitationDigest',
      'publicEncryptionKey', 'publicKeyFingerprint', 'issuedAt', 'expiresAt', 'signature']) = '{}'::jsonb
    AND jsonb_typeof(p_registration_proof->'invitation') = 'object'
    AND ((p_registration_proof->'invitation') - ARRAY['version', 'purpose', 'chainId', 'contractAddress', 'vaultId',
      'owner', 'beneficiary', 'nonce', 'issuedAt', 'expiresAt', 'signature', 'enrollmentGeneration',
      'designationBlock', 'designationBlockHash']) = '{}'::jsonb
    AND p_registration_proof->'version' = '1'::jsonb
    AND p_registration_proof->>'purpose' = 'beneficiary-public-key-registration'
    AND p_registration_proof#>'{invitation,version}' = '2'::jsonb
    AND p_registration_proof#>>'{invitation,purpose}' = 'beneficiary-enrollment'
    AND p_registration_proof#>>'{invitation,enrollmentGeneration}' = v_renewal.pending_enrollment_generation::text
    AND p_registration_proof#>>'{invitation,enrollmentGeneration}' <> v_ben.enrollment_generation::text
    AND lower(p_registration_proof#>>'{invitation,beneficiary}') = lower(v_ben.wallet_address)
    AND p_registration_proof->>'publicEncryptionKey' = p_public_encryption_key
    AND p_registration_proof->>'publicKeyFingerprint' = p_public_key_fingerprint
    AND (p_registration_proof->>'issuedAt') ~ '^[0-9]{1,12}$'
    AND (p_registration_proof->>'expiresAt') ~ '^[0-9]{1,12}$'
    AND (p_registration_proof#>>'{invitation,expiresAt}') ~ '^[0-9]{1,12}$'
    AND (p_registration_proof#>>'{invitation,chainId}') ~ '^[0-9]{1,10}$'
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'Invalid renewal registration proof';
  END IF;

  v_inv_owner := lower(p_registration_proof#>>'{invitation,owner}');
  IF v_inv_owner <> lower(btrim(v_profile_wallet))
     OR (
       v_vault.owner_wallet_address IS NOT NULL
       AND btrim(v_vault.owner_wallet_address) <> ''
       AND lower(btrim(v_vault.owner_wallet_address)) <> v_inv_owner
     ) THEN
    RAISE EXCEPTION 'Verified owner wallet does not match the renewal invitation signer';
  END IF;

  IF v_vault.on_chain_vault_id IS NOT NULL
     AND lower(v_vault.on_chain_vault_id) <> lower(p_registration_proof#>>'{invitation,vaultId}') THEN
    RAISE EXCEPTION 'Renewal invitation does not match this vault';
  END IF;

  IF v_vault.chain_id IS NOT NULL
     AND v_vault.chain_id::bigint <> (p_registration_proof#>>'{invitation,chainId}')::bigint THEN
    RAISE EXCEPTION 'Renewal invitation chain ID does not match this vault';
  END IF;

  IF v_vault.contract_address IS NOT NULL
     AND lower(v_vault.contract_address) <> lower(p_registration_proof#>>'{invitation,contractAddress}') THEN
    RAISE EXCEPTION 'Renewal invitation contract address does not match this vault';
  END IF;

  IF extract(epoch FROM v_now) < (p_registration_proof->>'issuedAt')::numeric
     OR extract(epoch FROM v_now) >= (p_registration_proof->>'expiresAt')::numeric
     OR (p_registration_proof->>'expiresAt')::numeric > (p_registration_proof#>>'{invitation,expiresAt}')::numeric THEN
    RAISE EXCEPTION 'Renewal registration is outside its validity period';
  END IF;

  PERFORM set_config('aevum.confirmed_renewal_id', p_renewal_id::text, true);

  UPDATE public.vault_beneficiaries
     SET enrollment_generation = v_renewal.pending_enrollment_generation,
         registration_proof = p_registration_proof,
         public_encryption_key = p_public_encryption_key,
         public_key_fingerprint = p_public_key_fingerprint,
         encryption_key_version = 1,
         encryption_key_registered_at = v_now,
         updated_at = v_now
   WHERE id = v_ben.id
     AND owner_id = v_uid
     AND vault_id = v_vault.id
     AND enrollment_generation = v_renewal.previous_enrollment_generation
  RETURNING id, owner_id, vault_id, wallet_address, enrollment_generation,
            registration_proof, public_encryption_key, public_key_fingerprint,
            encryption_key_version, encryption_key_registered_at
    INTO v_updated;

  PERFORM set_config('aevum.confirmed_renewal_id', '', true);

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Could not apply registration renewal';
  END IF;

  UPDATE public.beneficiary_registration_renewals
     SET status = 'confirmed',
         resolved_at = v_now
   WHERE id = v_renewal.id;

  RETURN jsonb_build_object(
    'renewal_id', v_renewal.id,
    'previous_enrollment_generation', v_renewal.previous_enrollment_generation,
    'id', v_updated.id,
    'owner_id', v_updated.owner_id,
    'vault_id', v_updated.vault_id,
    'wallet_address', v_updated.wallet_address,
    'enrollment_generation', v_updated.enrollment_generation,
    'registration_proof', v_updated.registration_proof,
    'public_encryption_key', v_updated.public_encryption_key,
    'public_key_fingerprint', v_updated.public_key_fingerprint,
    'encryption_key_version', v_updated.encryption_key_version,
    'encryption_key_registered_at', v_updated.encryption_key_registered_at
  );
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_beneficiary_registration_renewal(uuid, jsonb, text, text) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.confirm_beneficiary_registration_renewal(uuid, jsonb, text, text) TO authenticated;

COMMIT;
