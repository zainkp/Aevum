-- Proposed only. Requires the audited Phase 1 baseline, Phase 5.2 columns, and Phase 5.5B proposal.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE public.asset_release_envelopes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid NOT NULL,
  vault_id uuid NOT NULL REFERENCES public.vaults (id) ON DELETE CASCADE,
  asset_id uuid NOT NULL REFERENCES public.assets (id) ON DELETE CASCADE,
  beneficiary_id uuid NOT NULL REFERENCES public.vault_beneficiaries (id) ON DELETE CASCADE,
  enrollment_generation uuid NOT NULL,
  status text NOT NULL DEFAULT 'active',
  release_version integer NOT NULL DEFAULT 1,
  chain_id integer NOT NULL,
  contract_address text NOT NULL,
  on_chain_vault_id text NOT NULL,
  beneficiary_wallet text NOT NULL,
  public_key_fingerprint text NOT NULL,
  registration_digest text NOT NULL,
  release_key_id text NOT NULL,
  release_key_fingerprint text NOT NULL,
  envelope_hash text NOT NULL,
  sealed_envelope jsonb NOT NULL,
  owner_authorization jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  retired_at timestamptz,
  CONSTRAINT aevum_release_envelope_v1 CHECK (
    release_version = 1
    AND status IN ('active', 'retired')
    AND (status = 'active' AND retired_at IS NULL OR status = 'retired' AND retired_at IS NOT NULL)
    AND chain_id > 0
    AND contract_address ~ '^0x[0-9a-fA-F]{40}$'
    AND on_chain_vault_id ~ '^0x[0-9a-f]{64}$'
    AND beneficiary_wallet ~ '^0x[0-9a-fA-F]{40}$'
    AND public_key_fingerprint ~ '^[A-Za-z0-9+/]{43}=$'
    AND registration_digest ~ '^0x[0-9a-f]{64}$'
    AND release_key_id ~ '^[a-zA-Z0-9._-]{1,64}$'
    AND release_key_fingerprint ~ '^[A-Za-z0-9+/]{43}=$'
    AND envelope_hash ~ '^0x[0-9a-f]{64}$'
    AND jsonb_typeof(sealed_envelope) = 'object'
    AND octet_length(sealed_envelope::text) <= 8192
    AND (sealed_envelope - ARRAY['version', 'outerAlgorithm', 'innerAlgorithm', 'iv',
      'sealedBeneficiaryDek', 'wrappedOuterKey']) = '{}'::jsonb
    AND sealed_envelope->'version' = '1'::jsonb
    AND sealed_envelope->>'outerAlgorithm' = 'RSA-OAEP-3072-SHA256'
    AND sealed_envelope->>'innerAlgorithm' = 'AES-256-GCM'
    AND octet_length(sealed_envelope->>'iv') = 16
    AND octet_length(sealed_envelope->>'wrappedOuterKey') = 512
    AND octet_length(sealed_envelope->>'sealedBeneficiaryDek') BETWEEN 680 AND 4096
    AND jsonb_typeof(owner_authorization) = 'object'
    AND octet_length(owner_authorization::text) <= 8192
    AND owner_authorization->>'purpose' = 'beneficiary-release-envelope'
    AND lower(owner_authorization->>'envelopeHash') = envelope_hash
  )
);

CREATE UNIQUE INDEX aevum_active_release_per_asset
  ON public.asset_release_envelopes (asset_id)
  WHERE status = 'active';

CREATE INDEX aevum_release_envelopes_vault_gen_idx
  ON public.asset_release_envelopes (vault_id, enrollment_generation, status);

ALTER TABLE public.asset_release_envelopes ENABLE ROW LEVEL SECURITY;

CREATE POLICY aevum_release_envelopes_owner_select
  ON public.asset_release_envelopes FOR SELECT TO authenticated
  USING (owner_id = auth.uid());

CREATE POLICY aevum_release_envelopes_owner_insert
  ON public.asset_release_envelopes FOR INSERT TO authenticated
  WITH CHECK (owner_id = auth.uid());

CREATE POLICY aevum_release_envelopes_owner_update
  ON public.asset_release_envelopes FOR UPDATE TO authenticated
  USING (owner_id = auth.uid())
  WITH CHECK (owner_id = auth.uid());

REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE public.asset_release_envelopes FROM anon, authenticated;

CREATE FUNCTION public.aevum_guard_release_envelope()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_asset record;
  v_ben record;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'active' OR NEW.retired_at IS NOT NULL THEN
      RAISE EXCEPTION 'New release envelopes must start active';
    END IF;

    SELECT id, owner_id, vault_id, encryption_version, is_draft, recovery_status, share_with_beneficiary,
           encrypted_dek_envelope
      INTO v_asset
      FROM public.assets
     WHERE id = NEW.asset_id;

    IF NOT FOUND OR v_asset.owner_id <> NEW.owner_id OR v_asset.vault_id <> NEW.vault_id
       OR v_asset.encryption_version <> 1 OR v_asset.is_draft IS DISTINCT FROM false
       OR v_asset.recovery_status = 'draft' OR v_asset.share_with_beneficiary IS DISTINCT FROM true
       OR (v_asset.encrypted_dek_envelope ? 'beneficiary') THEN
      RAISE EXCEPTION 'Asset is not eligible for conditional beneficiary key release';
    END IF;

    SELECT id, owner_id, vault_id, wallet_address, enrollment_generation, registration_proof,
           public_key_fingerprint, encryption_key_version
      INTO v_ben
      FROM public.vault_beneficiaries
     WHERE id = NEW.beneficiary_id;

    IF NOT FOUND OR v_ben.owner_id <> NEW.owner_id OR v_ben.vault_id <> NEW.vault_id
       OR v_ben.enrollment_generation <> NEW.enrollment_generation
       OR v_ben.registration_proof IS NULL OR v_ben.encryption_key_version <> 1
       OR lower(v_ben.wallet_address) <> lower(NEW.beneficiary_wallet)
       OR v_ben.public_key_fingerprint <> NEW.public_key_fingerprint THEN
      RAISE EXCEPTION 'Release envelope does not match the active verified beneficiary registration';
    END IF;

    UPDATE public.asset_release_envelopes
       SET status = 'retired', retired_at = clock_timestamp()
     WHERE asset_id = NEW.asset_id
       AND status = 'active'
       AND enrollment_generation <> NEW.enrollment_generation;

    RETURN NEW;
  END IF;

  IF ROW(NEW.id, NEW.owner_id, NEW.vault_id, NEW.asset_id, NEW.beneficiary_id, NEW.enrollment_generation,
         NEW.chain_id, NEW.contract_address, NEW.on_chain_vault_id, NEW.beneficiary_wallet,
         NEW.public_key_fingerprint, NEW.registration_digest, NEW.release_key_id,
         NEW.release_key_fingerprint, NEW.envelope_hash, NEW.sealed_envelope, NEW.owner_authorization)
     IS DISTINCT FROM
     ROW(OLD.id, OLD.owner_id, OLD.vault_id, OLD.asset_id, OLD.beneficiary_id, OLD.enrollment_generation,
         OLD.chain_id, OLD.contract_address, OLD.on_chain_vault_id, OLD.beneficiary_wallet,
         OLD.public_key_fingerprint, OLD.registration_digest, OLD.release_key_id,
         OLD.release_key_fingerprint, OLD.envelope_hash, OLD.sealed_envelope, OLD.owner_authorization) THEN
    RAISE EXCEPTION 'Sealed release envelopes are immutable; retire and insert a new record';
  END IF;

  IF OLD.status = 'retired' AND NEW.status = 'active' THEN
    RAISE EXCEPTION 'Retired release envelopes cannot be reactivated';
  END IF;
  IF OLD.status = 'active' AND NEW.status = 'retired' AND NEW.retired_at IS NULL THEN
    NEW.retired_at := clock_timestamp();
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.aevum_guard_release_envelope() FROM PUBLIC;

CREATE TRIGGER aevum_guard_release_envelope
BEFORE INSERT OR UPDATE ON public.asset_release_envelopes
FOR EACH ROW EXECUTE FUNCTION public.aevum_guard_release_envelope();

CREATE FUNCTION public.aevum_retire_release_on_beneficiary_change()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    UPDATE public.asset_release_envelopes
       SET status = 'retired', retired_at = clock_timestamp()
     WHERE beneficiary_id = OLD.id AND status = 'active';
    RETURN OLD;
  END IF;

  IF NEW.enrollment_generation IS DISTINCT FROM OLD.enrollment_generation
     OR lower(COALESCE(NEW.wallet_address, '')) IS DISTINCT FROM lower(COALESCE(OLD.wallet_address, '')) THEN
    UPDATE public.asset_release_envelopes
       SET status = 'retired', retired_at = clock_timestamp()
     WHERE beneficiary_id = NEW.id AND status = 'active';
  END IF;
  RETURN NEW;
END;
$$;

REVOKE EXECUTE ON FUNCTION public.aevum_retire_release_on_beneficiary_change() FROM PUBLIC;

CREATE TRIGGER aevum_retire_release_on_beneficiary_change
AFTER UPDATE OR DELETE ON public.vault_beneficiaries
FOR EACH ROW EXECUTE FUNCTION public.aevum_retire_release_on_beneficiary_change();

COMMIT;
