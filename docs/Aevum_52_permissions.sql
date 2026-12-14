-- Separate hardening step for the two client roles. No CRUD or policy changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
REVOKE TRUNCATE, REFERENCES, TRIGGER ON TABLE
 public.profiles, public.vaults, public.assets, public.vault_beneficiaries,
 public.vault_check_ins, public.activity_events FROM anon, authenticated;
COMMIT;
