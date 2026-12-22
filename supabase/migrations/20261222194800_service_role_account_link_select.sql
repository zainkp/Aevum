-- Tracked record of a manually applied Supabase permission fix for the
-- `beneficiary-account-link` Edge Function (Phase 6.2).
--
-- Migration history status:
-- - Applied manually in hosted Supabase SQL Editor prior to tracking here.
-- - Do NOT replay blindly via `supabase db push` without first reconciling
--   remote migration history (`supabase migration list` / `repair`) and
--   verifying existing table/column grants.
--
-- Security scope (least privilege):
-- - Grants column-level SELECT only to `service_role` on the exact columns
--   read by `supabase/functions/beneficiary-account-link/handler.ts` to verify
--   the authenticated user's profile wallet and confirmed registration proofs.
-- - Grants NO write privileges (`INSERT`, `UPDATE`, `DELETE`) and does NOT
--   alter `anon`, `authenticated`, or RLS policies.
BEGIN;
SET LOCAL lock_timeout = '5s';

GRANT SELECT (
  id,
  primary_wallet_address
) ON TABLE public.profiles TO service_role;

GRANT SELECT (
  id,
  vault_id,
  owner_id,
  wallet_address,
  enrollment_generation,
  encryption_key_version,
  encryption_key_registered_at,
  public_encryption_key,
  public_key_fingerprint,
  registration_proof
) ON TABLE public.vault_beneficiaries TO service_role;

GRANT SELECT (
  id,
  owner_id,
  owner_wallet_address,
  chain_id,
  contract_address,
  on_chain_vault_id
) ON TABLE public.vaults TO service_role;

COMMIT;
