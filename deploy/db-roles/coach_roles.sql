-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render.ts.
-- SQL body SHA-256: f1d0153b755c6a0955dfe1c6f464121359b197f2e295ea46d735977a4ab64142
BEGIN;

DO $role_setup$
BEGIN
  IF pg_catalog.current_setting('server_version_num')::integer < 160000 THEN
    RAISE EXCEPTION 'Scoped role setup requires PostgreSQL 16 or later';
  END IF;
  IF pg_catalog.to_regrole('authenticator') IS NULL THEN
    RAISE EXCEPTION 'Scoped role setup requires the existing gateway role';
  END IF;
  IF pg_catalog.to_regrole('coach_admin') IS NOT NULL OR pg_catalog.to_regrole('coach_app') IS NOT NULL THEN
    RAISE EXCEPTION 'Scoped role names must be unused before this migration';
  END IF;
END;
$role_setup$;

CREATE ROLE coach_admin NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
CREATE ROLE coach_app NOLOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
GRANT coach_admin, coach_app TO authenticator WITH ADMIN FALSE, INHERIT FALSE, SET TRUE;

COMMIT;
