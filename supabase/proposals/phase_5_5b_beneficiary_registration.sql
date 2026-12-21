-- Proposed only. Requires the audited Phase 1 baseline and Phase 5.2 columns.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.vault_beneficiaries
  ADD COLUMN enrollment_generation uuid NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN registration_proof jsonb,
  ADD CONSTRAINT aevum_registration_proof_v1 CHECK (
    registration_proof IS NULL OR ((
      jsonb_typeof(registration_proof) = 'object'
      AND octet_length(registration_proof::text) <= 8192
      AND (registration_proof - ARRAY['version', 'purpose', 'invitation', 'invitationDigest',
        'publicEncryptionKey', 'publicKeyFingerprint', 'issuedAt', 'expiresAt', 'signature']) = '{}'::jsonb
      AND jsonb_typeof(registration_proof->'invitation') = 'object'
      AND ((registration_proof->'invitation') - ARRAY['version', 'purpose', 'chainId', 'contractAddress', 'vaultId',
        'owner', 'beneficiary', 'nonce', 'issuedAt', 'expiresAt', 'signature', 'enrollmentGeneration',
        'designationBlock', 'designationBlockHash']) = '{}'::jsonb
      AND registration_proof->'version' = '1'::jsonb
      AND registration_proof->>'purpose' = 'beneficiary-public-key-registration'
      AND registration_proof#>'{invitation,version}' = '2'::jsonb
      AND registration_proof#>>'{invitation,enrollmentGeneration}' = enrollment_generation::text
      AND lower(registration_proof#>>'{invitation,beneficiary}') = lower(wallet_address)
      AND registration_proof->>'publicEncryptionKey' = public_encryption_key
      AND registration_proof->>'publicKeyFingerprint' = public_key_fingerprint
      AND encryption_key_version = 1
      AND encryption_key_registered_at IS NOT NULL
    ) IS TRUE)
  );

-- The invoker keeps the caller's grants and RLS. The browser independently verifies both EIP-712 signatures.
CREATE FUNCTION public.aevum_guard_beneficiary_registration()
RETURNS trigger
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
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
    RAISE EXCEPTION 'Enrollment generation is controlled by the database';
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

REVOKE EXECUTE ON FUNCTION public.aevum_guard_beneficiary_registration() FROM PUBLIC;

CREATE TRIGGER aevum_guard_beneficiary_registration
BEFORE INSERT OR UPDATE ON public.vault_beneficiaries
FOR EACH ROW EXECUTE FUNCTION public.aevum_guard_beneficiary_registration();

COMMIT;
