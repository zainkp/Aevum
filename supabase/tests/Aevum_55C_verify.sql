-- Read only. Expect one row with five true flags. Review the policies separately below.
SELECT
  EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relname = 'asset_release_envelopes' AND c.relkind = 'r') AS table_ok,
  EXISTS (SELECT FROM pg_constraint WHERE conrelid = 'public.asset_release_envelopes'::regclass
    AND conname = 'aevum_release_envelope_v1' AND convalidated) AS constraint_ok,
  EXISTS (SELECT FROM pg_indexes WHERE schemaname = 'public' AND tablename = 'asset_release_envelopes'
    AND indexname = 'aevum_active_release_per_asset') AS active_index_ok,
  EXISTS (SELECT FROM pg_trigger t JOIN pg_proc p ON p.oid = t.tgfoid
    WHERE t.tgrelid = 'public.asset_release_envelopes'::regclass AND t.tgname = 'aevum_guard_release_envelope'
    AND t.tgenabled = 'O' AND NOT p.prosecdef) AS guard_ok,
  (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.asset_release_envelopes'::regclass) AS rls_enabled;

SELECT policyname, roles, cmd, qual, with_check FROM pg_policies
WHERE schemaname = 'public' AND tablename = 'asset_release_envelopes'
ORDER BY policyname;
