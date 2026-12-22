-- Read only. Expect one row with all boolean checks true. Review policies separately below.
SELECT
  EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'beneficiary_registration_renewals' AND c.relkind = 'r') AS renewal_table_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.beneficiary_registration_renewals'::regclass
    AND conname = 'aevum_registration_renewal_v1' AND convalidated) AS renewal_constraint_ok,
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public'
    AND tablename = 'beneficiary_registration_renewals' AND indexname = 'aevum_pending_renewal_per_beneficiary') AS pending_unique_idx_ok,
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public'
    AND tablename = 'beneficiary_registration_renewals' AND indexname = 'aevum_renewal_pending_generation_unique') AS generation_unique_idx_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.beneficiary_registration_renewals'::regclass) AS renewal_rls_enabled,
  NOT has_table_privilege('anon', 'public.beneficiary_registration_renewals', 'SELECT') AS anon_cannot_select_renewals,
  NOT has_table_privilege('anon', 'public.beneficiary_registration_renewals', 'INSERT') AS anon_cannot_insert_renewals,
  has_table_privilege('authenticated', 'public.beneficiary_registration_renewals', 'SELECT') AS auth_can_select_renewals,
  NOT has_table_privilege('authenticated', 'public.beneficiary_registration_renewals', 'INSERT') AS auth_cannot_insert_renewals,
  NOT has_table_privilege('authenticated', 'public.beneficiary_registration_renewals', 'UPDATE') AS auth_cannot_update_renewals,
  NOT has_table_privilege('authenticated', 'public.beneficiary_registration_renewals', 'DELETE') AS auth_cannot_delete_renewals,
  EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.vault_beneficiaries'::regclass AND t.tgname = 'aevum_guard_beneficiary_registration'
    AND t.tgenabled = 'O' AND NOT p.prosecdef) AS guard_trigger_ok,
  NOT has_function_privilege('anon', 'public.start_beneficiary_registration_renewal(uuid, uuid)', 'EXECUTE') AS anon_cannot_start_renewal,
  has_function_privilege('authenticated', 'public.start_beneficiary_registration_renewal(uuid, uuid)', 'EXECUTE') AS auth_can_start_renewal,
  NOT has_function_privilege('anon', 'public.cancel_beneficiary_registration_renewal(uuid)', 'EXECUTE') AS anon_cannot_cancel_renewal,
  has_function_privilege('authenticated', 'public.cancel_beneficiary_registration_renewal(uuid)', 'EXECUTE') AS auth_can_cancel_renewal,
  NOT has_function_privilege('anon', 'public.confirm_beneficiary_registration_renewal(uuid, jsonb, text, text)', 'EXECUTE') AS anon_cannot_confirm_renewal,
  has_function_privilege('authenticated', 'public.confirm_beneficiary_registration_renewal(uuid, jsonb, text, text)', 'EXECUTE') AS auth_can_confirm_renewal,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'start_beneficiary_registration_renewal'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS start_fn_safe,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'cancel_beneficiary_registration_renewal'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS cancel_fn_safe,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'confirm_beneficiary_registration_renewal'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS confirm_fn_safe;

SELECT policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename = 'beneficiary_registration_renewals'
ORDER BY policyname;
