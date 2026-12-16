-- Review only. Keep aevum_upload_limits outside the exposed Data API schemas.
BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE SCHEMA aevum_upload_limits;
REVOKE ALL ON SCHEMA aevum_upload_limits FROM PUBLIC, anon, authenticated;
GRANT USAGE ON SCHEMA aevum_upload_limits TO authenticated;

CREATE TABLE aevum_upload_limits.attempts (
  user_id uuid PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  window_start timestamptz NOT NULL,
  used integer NOT NULL CHECK (used BETWEEN 1 AND 10)
);
ALTER TABLE aevum_upload_limits.attempts ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE aevum_upload_limits.attempts FROM PUBLIC, anon, authenticated;

-- Only the counter update needs elevated privileges. Never read vault data here.
CREATE FUNCTION aevum_upload_limits.consume()
RETURNS boolean
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  caller uuid := auth.uid();
  bucket timestamptz := date_trunc('minute', statement_timestamp());
BEGIN
  IF caller IS NULL THEN RETURN false; END IF;

  INSERT INTO aevum_upload_limits.attempts AS a (user_id, window_start, used)
  VALUES (caller, bucket, 1)
  ON CONFLICT (user_id) DO UPDATE
    SET window_start = EXCLUDED.window_start,
        used = CASE WHEN a.window_start < EXCLUDED.window_start THEN 1 ELSE a.used + 1 END
    WHERE a.window_start < EXCLUDED.window_start
       OR (a.window_start = EXCLUDED.window_start AND a.used < 10);
  RETURN FOUND;
END;
$$;
REVOKE ALL ON FUNCTION aevum_upload_limits.consume() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION aevum_upload_limits.consume() TO authenticated;

CREATE FUNCTION public.consume_upload_authorization()
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY INVOKER SET search_path = ''
AS $$ SELECT aevum_upload_limits.consume() $$;
REVOKE ALL ON FUNCTION public.consume_upload_authorization() FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.consume_upload_authorization() TO authenticated;
COMMIT;
