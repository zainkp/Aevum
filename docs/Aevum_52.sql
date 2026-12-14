-- Phase 5.2. Run once on the audited schema. On unexpected schema drift
-- the transaction fails instead of silently accepting a mismatched type.
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.vaults
  ADD COLUMN owner_key_record jsonb,
  ADD COLUMN encryption_version integer,
  ADD COLUMN encryption_enabled_at timestamptz,
  ADD CONSTRAINT aevum_owner_v1 CHECK ((
    (encryption_version IS NULL AND owner_key_record IS NULL AND encryption_enabled_at IS NULL)
    OR (encryption_version = 1 AND encryption_enabled_at IS NOT NULL
        AND jsonb_typeof(owner_key_record) = 'object' AND owner_key_record <> '{}'::jsonb)
  ) IS TRUE);

-- JSONB records contain only serialized public parameters and encrypted values.
-- The client validates the exact Phase 5.1 owner record before use.
ALTER TABLE public.vault_beneficiaries
  ADD COLUMN public_key_fingerprint text,
  ADD COLUMN encryption_key_registered_at timestamptz,
  ADD COLUMN encryption_key_version integer,
  ADD CONSTRAINT aevum_beneficiary_v1 CHECK ((
    (encryption_key_version IS NULL AND public_key_fingerprint IS NULL
      AND encryption_key_registered_at IS NULL)
    OR (encryption_key_version = 1 AND encryption_key_registered_at IS NOT NULL
      AND wallet_address IS NOT NULL AND btrim(public_encryption_key) <> ''
      AND public_key_fingerprint ~ '^[A-Za-z0-9+/]{43}=$')
  ) IS TRUE);

-- Legacy rows have no encryption_version. Never infer protection from status.
-- encrypted_metadata is a storage DTO with Base64 iv and ciphertext including tag.
-- encryption_iv refers ONLY to the IPFS file. Category stays visible for filtering.
ALTER TABLE public.assets
  ADD COLUMN encrypted_metadata jsonb,
  ADD COLUMN encryption_version integer,
  ADD CONSTRAINT aevum_asset_v1 CHECK ((
    (encryption_version IS NULL AND encrypted_metadata IS NULL)
    OR (
      encryption_version = 1 AND encryption_algorithm = 'AES-256-GCM'
      AND title = 'Encrypted asset' AND description = '' AND note = ''
      AND file_name IS NULL AND file_size_label IS NULL AND file_mime_type IS NULL
      AND jsonb_typeof(encrypted_metadata) = 'object'
      AND jsonb_typeof(encrypted_metadata->'iv') = 'string'
      AND encrypted_metadata->>'iv' ~ '^[A-Za-z0-9+/]{16}$'
      AND jsonb_typeof(encrypted_metadata->'ciphertext') = 'string'
      AND length(encrypted_metadata->>'ciphertext') >= 24
      AND encrypted_dek_envelope->'version' = '1'::jsonb
      AND encrypted_dek_envelope#>>'{owner,algorithm}' = 'AES-256-KW'
      AND encrypted_dek_envelope#>>'{owner,wrappedDek}' ~ '^[A-Za-z0-9+/]{54}==$'
      AND (
        NOT (encrypted_dek_envelope ? 'beneficiary')
        OR (share_with_beneficiary
          AND encrypted_dek_envelope#>>'{beneficiary,algorithm}' = 'RSA-OAEP-3072-SHA256'
          AND encrypted_dek_envelope#>>'{beneficiary,wrappedDek}' ~ '^([A-Za-z0-9+/]{128}){4}$'
          AND encrypted_dek_envelope#>>'{beneficiary,publicKeyFingerprint}' ~ '^[A-Za-z0-9+/]{43}=$')
      )
      AND (
        (storage_status = 'metadata_only' AND ipfs_cid IS NULL
          AND encryption_iv IS NULL AND file_size_bytes IS NULL)
        OR (storage_status = 'encrypted_ipfs' AND btrim(ipfs_cid) <> ''
          AND encryption_iv ~ '^[A-Za-z0-9+/]{16}$'
          AND encryption_iv <> (encrypted_metadata->>'iv')
          AND file_size_bytes BETWEEN 1 AND 10485760)
      )
    )
  ) IS TRUE);
COMMIT;
