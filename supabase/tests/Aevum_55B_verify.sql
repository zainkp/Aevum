-- Read only. Expect one row with five true flags. Review the policies separately below.
SELECT
  EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'vault_beneficiaries' AND column_name = 'enrollment_generation'
    AND data_type = 'uuid' AND is_nullable = 'NO') AS generation_ok,
  EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'vault_beneficiaries' AND column_name = 'registration_proof' AND data_type = 'jsonb') AS proof_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.vault_beneficiaries'::regclass
    AND conname = 'aevum_registration_proof_v1' AND convalidated) AS constraint_ok,
  EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.vault_beneficiaries'::regclass AND t.tgname = 'aevum_guard_beneficiary_registration'
    AND t.tgenabled = 'O' AND NOT p.prosecdef) AS guard_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.vault_beneficiaries'::regclass) AS rls_enabled;

SELECT policyname, roles, cmd, qual, with_check FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'vault_beneficiaries'
ORDER BY policyname;
