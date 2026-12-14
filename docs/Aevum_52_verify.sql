-- Read only. Expect 6 rows, columns_ok, constraints_ok and rls_enabled true.
WITH expected(t,cols,ck) AS (VALUES
 ('vaults','{"owner_key_record":"jsonb","encryption_version":"int4","encryption_enabled_at":"timestamptz"}'::jsonb,'aevum_owner_v1'),
 ('assets','{"encrypted_metadata":"jsonb","encryption_version":"int4","encrypted_dek_envelope":"jsonb"}','aevum_asset_v1'),
 ('vault_beneficiaries','{"public_key_fingerprint":"text","encryption_key_version":"int4","encryption_key_registered_at":"timestamptz","public_encryption_key":"text"}','aevum_beneficiary_v1'),
 ('profiles','{}',NULL),('activity_events','{}',NULL),('vault_check_ins','{}',NULL)
)
SELECT e.t AS table_name,
 NOT EXISTS (SELECT FROM jsonb_each_text(e.cols) x WHERE NOT EXISTS (
   SELECT FROM information_schema.columns c WHERE c.table_schema='public'
   AND c.table_name=e.t AND c.column_name=x.key AND c.udt_name=x.value AND c.is_nullable='YES'
 )) AS columns_ok,
 (ck IS NULL OR EXISTS (SELECT FROM pg_constraint WHERE conrelid=r.oid
 AND conname=ck AND contype='c' AND convalidated)) AS constraints_ok,
 r.relrowsecurity AS rls_enabled,
 (SELECT count(*) FROM pg_policies WHERE schemaname='public' AND tablename=e.t) AS policies,
 has_table_privilege('anon',r.oid,'TRUNCATE') AS anon_truncate,
 has_table_privilege('authenticated',r.oid,'TRUNCATE') AS authenticated_truncate
FROM expected e LEFT JOIN pg_class r ON r.oid=to_regclass('public.'||e.t)
ORDER BY e.t;
