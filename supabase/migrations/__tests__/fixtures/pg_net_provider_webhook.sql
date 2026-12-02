\set ON_ERROR_STOP on
BEGIN;

-- Disposable preview shape. The trigger body only provides a pg_net dependency
-- marker. The fixture never queues a request or reads application rows.
DO $fixture$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_catalog.pg_roles WHERE rolname = 'supabase_functions_admin') THEN
    CREATE ROLE supabase_functions_admin NOLOGIN;
  END IF;
END;
$fixture$;

CREATE SCHEMA supabase_functions AUTHORIZATION supabase_admin;
GRANT USAGE ON SCHEMA supabase_functions TO postgres;

CREATE TABLE supabase_functions.migrations (version text PRIMARY KEY);
CREATE TABLE supabase_functions.hooks (id bigserial PRIMARY KEY);
ALTER TABLE supabase_functions.migrations OWNER TO supabase_functions_admin;
ALTER TABLE supabase_functions.hooks OWNER TO supabase_functions_admin;

CREATE FUNCTION supabase_functions.http_request()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = supabase_functions
AS $fixture$
BEGIN
  PERFORM 1 FROM net.http_request_queue WHERE false;
  RETURN NEW;
END;
$fixture$;
ALTER FUNCTION supabase_functions.http_request() OWNER TO supabase_functions_admin;
REVOKE EXECUTE ON FUNCTION supabase_functions.http_request() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION supabase_functions.http_request() TO postgres, anon, authenticated, service_role;

COMMIT;
