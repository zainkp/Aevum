-- Read only. Expect one row with all boolean checks true. Review policies separately below.
SELECT
  EXISTS (SELECT FROM information_schema.columns WHERE table_schema = 'public'
    AND table_name = 'assets' AND column_name = 'beneficiary_label' AND data_type = 'text') AS label_column_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.assets'::regclass
    AND conname = 'aevum_asset_beneficiary_label_v1' AND convalidated) AS label_constraint_ok,
  EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'beneficiary_account_links' AND c.relkind = 'r') AS link_table_ok,
  EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'beneficiary_link_challenges' AND c.relkind = 'r') AS challenge_table_ok,
  EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'beneficiary_link_nonces' AND c.relkind = 'r') AS nonce_table_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.beneficiary_account_links'::regclass
    AND conname = 'aevum_beneficiary_account_link_v1' AND convalidated) AS link_constraint_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.beneficiary_link_challenges'::regclass
    AND conname = 'aevum_beneficiary_link_challenge_v1' AND convalidated) AS challenge_constraint_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.beneficiary_link_nonces'::regclass
    AND conname = 'aevum_beneficiary_link_nonce_v1' AND convalidated) AS nonce_constraint_ok,
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public'
    AND tablename = 'beneficiary_account_links' AND indexname = 'aevum_beneficiary_link_per_registration') AS link_user_unique_idx_ok,
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public'
    AND tablename = 'beneficiary_account_links' AND indexname = 'aevum_beneficiary_link_generation_unique') AS link_gen_unique_idx_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.beneficiary_account_links'::regclass) AS link_rls_enabled,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.beneficiary_link_challenges'::regclass) AS challenge_rls_enabled,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.beneficiary_link_nonces'::regclass) AS nonce_rls_enabled,
  EXISTS (SELECT FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'vault_beneficiaries'
      AND t.tgname = 'aevum_sync_beneficiary_account_links' AND NOT t.tgisinternal) AS sync_trigger_ok,
  NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'link_beneficiary_account') AS old_link_rpc_removed,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'aevum_sync_beneficiary_account_links'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS sync_fn_ok,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'issue_beneficiary_link_challenge'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS challenge_rpc_ok,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'link_beneficiary_account_verified'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS verified_link_rpc_ok,
  EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'get_beneficiary_inheritance'
      AND p.prosecdef AND p.proconfig @> ARRAY['search_path=""']) AS read_rpc_ok,
  NOT has_table_privilege('anon', 'public.beneficiary_account_links', 'SELECT') AS anon_cannot_select_links,
  NOT has_table_privilege('anon', 'public.beneficiary_account_links', 'INSERT') AS anon_cannot_insert_links,
  NOT has_table_privilege('anon', 'public.beneficiary_account_links', 'UPDATE') AS anon_cannot_update_links,
  NOT has_table_privilege('anon', 'public.beneficiary_account_links', 'DELETE') AS anon_cannot_delete_links,
  has_table_privilege('authenticated', 'public.beneficiary_account_links', 'SELECT') AS auth_can_select_links,
  has_table_privilege('authenticated', 'public.beneficiary_account_links', 'DELETE') AS auth_can_delete_links,
  NOT has_table_privilege('authenticated', 'public.beneficiary_account_links', 'INSERT') AS auth_cannot_insert_links,
  NOT has_table_privilege('authenticated', 'public.beneficiary_account_links', 'UPDATE') AS auth_cannot_update_links,
  NOT has_table_privilege('authenticated', 'public.beneficiary_account_links', 'TRUNCATE') AS auth_cannot_truncate_links,
  NOT has_table_privilege('anon', 'public.beneficiary_link_challenges', 'SELECT') AS anon_cannot_select_challenges,
  NOT has_table_privilege('authenticated', 'public.beneficiary_link_challenges', 'SELECT') AS auth_cannot_select_challenges,
  NOT has_table_privilege('authenticated', 'public.beneficiary_link_challenges', 'INSERT') AS auth_cannot_insert_challenges,
  NOT has_table_privilege('authenticated', 'public.beneficiary_link_challenges', 'UPDATE') AS auth_cannot_update_challenges,
  has_table_privilege('service_role', 'public.beneficiary_link_challenges', 'INSERT') AS service_can_insert_challenges,
  has_table_privilege('service_role', 'public.beneficiary_link_challenges', 'UPDATE') AS service_can_update_challenges,
  NOT has_table_privilege('anon', 'public.beneficiary_link_nonces', 'SELECT') AS anon_cannot_select_nonces,
  NOT has_table_privilege('authenticated', 'public.beneficiary_link_nonces', 'SELECT') AS auth_cannot_select_nonces,
  NOT has_table_privilege('authenticated', 'public.beneficiary_link_nonces', 'INSERT') AS auth_cannot_insert_nonces,
  has_table_privilege('service_role', 'public.beneficiary_link_nonces', 'INSERT') AS service_can_insert_nonces,
  NOT has_function_privilege('anon', 'public.aevum_sync_beneficiary_account_links()', 'EXECUTE') AS anon_cannot_exec_sync_fn,
  NOT has_function_privilege('authenticated', 'public.aevum_sync_beneficiary_account_links()', 'EXECUTE') AS auth_cannot_exec_sync_fn,
  NOT has_function_privilege('anon', 'public.issue_beneficiary_link_challenge(uuid, text, bigint, text, integer)', 'EXECUTE') AS anon_cannot_exec_challenge_rpc,
  NOT has_function_privilege('authenticated', 'public.issue_beneficiary_link_challenge(uuid, text, bigint, text, integer)', 'EXECUTE') AS auth_cannot_exec_challenge_rpc,
  has_function_privilege('service_role', 'public.issue_beneficiary_link_challenge(uuid, text, bigint, text, integer)', 'EXECUTE') AS service_can_exec_challenge_rpc,
  NOT has_function_privilege('anon', 'public.link_beneficiary_account_verified(uuid, jsonb, uuid[], text)', 'EXECUTE') AS anon_cannot_exec_verified_rpc,
  NOT has_function_privilege('authenticated', 'public.link_beneficiary_account_verified(uuid, jsonb, uuid[], text)', 'EXECUTE') AS auth_cannot_exec_verified_rpc,
  has_function_privilege('service_role', 'public.link_beneficiary_account_verified(uuid, jsonb, uuid[], text)', 'EXECUTE') AS service_can_exec_verified_rpc,
  NOT has_function_privilege('anon', 'public.get_beneficiary_inheritance()', 'EXECUTE') AS anon_cannot_exec_read_rpc,
  has_function_privilege('authenticated', 'public.get_beneficiary_inheritance()', 'EXECUTE') AS auth_can_exec_read_rpc;

SELECT tablename, policyname, roles, cmd, qual, with_check
FROM pg_policies
WHERE schemaname = 'public'
  AND tablename IN ('beneficiary_account_links', 'beneficiary_link_challenges', 'beneficiary_link_nonces')
ORDER BY tablename, policyname;
