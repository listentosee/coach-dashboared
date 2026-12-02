-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render.ts.
-- SQL body SHA-256: dac5570bca062749d90f0da29902e96683adb19c3f811f9bad4090f45cef0ad6
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $role_setup$
DECLARE
  workload text;
  workload_id oid;
  gateway_id oid := to_regrole('authenticator');
  executor_id oid := (SELECT oid FROM pg_roles WHERE rolname = current_user);
  bootstrap_grantor CONSTANT oid := 10;
BEGIN
  IF current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'Scoped role setup requires PostgreSQL 16 or later';
  END IF;
  IF gateway_id IS NULL THEN
    RAISE EXCEPTION 'Scoped role setup requires the existing gateway role';
  END IF;

  FOREACH workload IN ARRAY ARRAY['coach_admin', 'coach_app'] LOOP
    workload_id := to_regrole(workload);
    IF workload_id IS NULL THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', workload);
      EXECUTE format('GRANT %I TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE', workload);
      CONTINUE;
    END IF;

    IF NOT EXISTS (
      SELECT FROM pg_roles
      WHERE oid = workload_id
        AND NOT (rolcanlogin OR rolinherit OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
        AND rolconnlimit = -1 AND rolvaliduntil IS NULL
    ) OR EXISTS (SELECT FROM pg_db_role_setting WHERE setrole = workload_id) THEN
      RAISE EXCEPTION 'Existing scoped role attributes do not match: %', workload;
    END IF;

    IF NOT EXISTS (
      SELECT FROM pg_auth_members
      WHERE roleid = workload_id AND member = gateway_id AND grantor = executor_id
        AND NOT admin_option AND NOT inherit_option AND set_option
    ) OR EXISTS (
      SELECT FROM pg_auth_members
      WHERE member = workload_id OR (
        roleid = workload_id AND NOT (
          (member = gateway_id AND grantor = executor_id
            AND NOT admin_option AND NOT inherit_option AND set_option)
          -- PostgreSQL records a non-superuser creator's automatic ADMIN-only edge.
          OR (member = executor_id AND grantor = bootstrap_grantor
            AND admin_option AND NOT inherit_option AND NOT set_option)
        )
      )
    ) THEN
      RAISE EXCEPTION 'Existing scoped role memberships do not match: %', workload;
    END IF;

    IF EXISTS (
      SELECT FROM pg_shdepend
      WHERE refclassid = 'pg_authid'::regclass AND refobjid = workload_id
        AND deptype IN ('o', 'a', 'i', 'r')
    ) THEN
      RAISE EXCEPTION 'Existing scoped role has an object dependency: %', workload;
    END IF;
  END LOOP;
END;
$role_setup$;

COMMIT;
