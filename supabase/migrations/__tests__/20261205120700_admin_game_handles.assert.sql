-- Rollback-only assertions for the admin handle allocation migration.
BEGIN;
DO $fixture$
DECLARE
  workload text;
  privilege_name text;
BEGIN
  IF current_user <> 'supabase_admin' OR pg_catalog.shobj_description(
    (SELECT oid FROM pg_catalog.pg_database WHERE datname = current_database()), 'pg_database'
  ) IS DISTINCT FROM 'codex disposable admin game handles fixture' THEN
    RAISE EXCEPTION 'Admin handle assertions require the disposable fixture';
  END IF;

  IF NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.game_handles'::regclass)
    OR (SELECT count(*) FROM pg_policy WHERE polrelid = 'public.game_handles'::regclass) <> 4 THEN
    RAISE EXCEPTION 'Game handles must retain RLS and exactly four role-specific policies';
  END IF;

  FOREACH workload IN ARRAY ARRAY['coach_app', 'coach_admin'] LOOP
    IF NOT EXISTS (
      SELECT 1 FROM pg_policy
      WHERE polrelid = 'public.game_handles'::regclass AND polcmd = 'r' AND polpermissive
        AND polname = replace(workload, 'coach_', 'central_') || '_select_game_handles'
        AND polroles = ARRAY[(workload::regrole)::oid]
        AND pg_get_expr(polqual, polrelid) = 'true' AND polwithcheck IS NULL
    ) OR NOT EXISTS (
      SELECT 1 FROM pg_policy
      WHERE polrelid = 'public.game_handles'::regclass AND polcmd = 'a' AND polpermissive
        AND polname = replace(workload, 'coach_', 'central_') || '_insert_game_handles'
        AND polroles = ARRAY[(workload::regrole)::oid]
        AND polqual IS NULL AND pg_get_expr(polwithcheck, polrelid) = 'true'
    ) OR NOT has_column_privilege(workload, 'public.profiles', 'game_handle', 'SELECT')
      OR NOT has_column_privilege(workload, 'public.profiles', 'game_handle', 'UPDATE') THEN
      RAISE EXCEPTION 'Handle allocation policy differs for %', workload;
    END IF;
  END LOOP;

  FOREACH workload IN ARRAY ARRAY['coach_app', 'coach_admin', 'coach_student', 'authenticated', 'anon', 'service_role'] LOOP
    FOREACH privilege_name IN ARRAY ARRAY[
      'SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'TRIGGER', 'REFERENCES', 'MAINTAIN'
    ] LOOP
      IF has_table_privilege(workload, 'public.game_handles', privilege_name)
        IS DISTINCT FROM (workload IN ('coach_app', 'coach_admin') AND privilege_name IN ('SELECT', 'INSERT')) THEN
        RAISE EXCEPTION 'Unexpected registry % grant for %', privilege_name, workload;
      END IF;
    END LOOP;
    IF has_any_column_privilege(workload, 'public.game_handles', 'UPDATE,REFERENCES')
      OR (workload NOT IN ('coach_app', 'coach_admin')
        AND has_any_column_privilege(workload, 'public.game_handles', 'SELECT,INSERT')) THEN
      RAISE EXCEPTION 'Unexpected registry column privileges for %', workload;
    END IF;
  END LOOP;
END;
$fixture$;

SELECT gen_random_uuid() AS fixture_admin \gset
INSERT INTO auth.users (id) VALUES (:'fixture_admin');
INSERT INTO public.profiles (id, email, full_name, first_name, last_name, school_name, role)
VALUES (:'fixture_admin', :'fixture_admin' || '@example.invalid', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture School', 'admin');
SELECT set_config('coach_test.game_handle_admin', :'fixture_admin', true) \gset

SET LOCAL ROLE coach_admin;
DO $admin$
DECLARE
  admin_id uuid := current_setting('coach_test.game_handle_admin')::uuid;
  mutation text;
BEGIN
  INSERT INTO public.game_handles (handle, owner_kind, owner_id) VALUES ('cg-fg5hj6', 'coach', admin_id);
  IF NOT EXISTS (
    SELECT 1 FROM public.game_handles WHERE handle = 'cg-fg5hj6' AND owner_kind = 'coach' AND owner_id = admin_id
  ) THEN RAISE EXCEPTION 'Admin could not read its handle reservation'; END IF;

  UPDATE public.profiles SET game_handle = 'cg-fg5hj6' WHERE id = admin_id;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin could not assign its handle'; END IF;

  BEGIN
    UPDATE public.profiles SET game_handle = NULL WHERE id = admin_id;
    RAISE EXCEPTION 'Admin cleared an assigned game handle';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Assigned game handles are immutable' THEN RAISE; END IF;
  END;

  FOREACH mutation IN ARRAY ARRAY[
    $$UPDATE public.game_handles SET created_at = now() WHERE handle = 'cg-fg5hj6'$$,
    $$DELETE FROM public.game_handles WHERE handle = 'cg-fg5hj6'$$,
    $$TRUNCATE public.game_handles$$
  ] LOOP
    BEGIN
      EXECUTE mutation;
      RAISE EXCEPTION 'Admin mutated an existing registry reservation';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;

  IF NOT EXISTS (SELECT 1 FROM public.profiles WHERE id = admin_id AND game_handle = 'cg-fg5hj6') THEN
    RAISE EXCEPTION 'Admin profile did not retain its assigned handle';
  END IF;
END;
$admin$;
RESET ROLE;

-- Exercise the statement trigger independently of table ACL in this fixture.
SET LOCAL client_min_messages = warning;
DO $registry_guard$
DECLARE mutation text;
BEGIN
  FOREACH mutation IN ARRAY ARRAY[
    $$UPDATE public.game_handles SET created_at = now() WHERE handle = 'cg-fg5hj6'$$,
    $$DELETE FROM public.game_handles WHERE handle = 'cg-fg5hj6'$$,
    $$TRUNCATE public.game_handles CASCADE$$
  ] LOOP
    BEGIN
      EXECUTE mutation;
      RAISE EXCEPTION 'The registry permitted a privileged mutation';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM <> 'Game handle reservations are permanent' THEN RAISE; END IF;
    END;
  END LOOP;
END;
$registry_guard$;
ROLLBACK;
