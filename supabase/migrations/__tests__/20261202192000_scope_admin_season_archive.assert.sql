-- Read-only catalog checks by default. The marked, empty fixture exercises
-- both modes with synthetic rows and rolls back the sweep and audit events.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.admin_run_season_archive(uuid,text,boolean)'::regprocedure;
  legacy regprocedure := 'public.run_season_archive(text,boolean)'::regprocedure;
  subject name;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'jsonb'::regtype
      AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""'] AND p.pronargdefaults = 1
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'admin_run_season_archive') <> 1 THEN
    RAISE EXCEPTION 'Season archive wrapper identity differs';
  END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_admin'::regrole)
      OR (acl.grantee = 'coach_admin'::regrole AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Season archive wrapper direct ACL differs';
  END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_admin')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      OR has_function_privilege(subject, legacy, 'EXECUTE') IS DISTINCT FROM (subject = 'service_role')
    THEN
      RAISE EXCEPTION 'Season archive routine effective ACL differs';
    END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_schema_privilege(subject, 'student_archive', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, 'public.activity_logs', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'public.activity_logs', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN
      RAISE EXCEPTION 'A workload role has direct archive or audit access';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3i_local_fixture}
\if :b3i_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000051';
  coach_id constant uuid := 'b3a00000-0000-4000-8000-000000000052';
  student_id constant uuid := 'b3a00000-0000-4000-8000-000000000053';
  source_table regclass;
  populated boolean;
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3i season archive assertion fixture'
  THEN
    RAISE EXCEPTION 'Season archive behavior requires a marked disposable database';
  END IF;

  FOREACH source_table IN ARRAY ARRAY[
    'public.competitors'::regclass, 'public.agreements'::regclass, 'public.teams'::regclass,
    'public.team_members'::regclass, 'public.game_platform_profiles'::regclass, 'public.game_platform_stats'::regclass,
    'public.game_platform_challenge_solves'::regclass, 'public.game_platform_flash_ctf_events'::regclass,
    'public.competitor_certificates'::regclass, 'public.survey_results'::regclass,
    'public.competitor_announcement_recipients'::regclass, 'public.game_platform_sync_state'::regclass,
    'public.game_platform_stats_raw_data_backup'::regclass, 'student_archive.snapshots'::regclass
  ] LOOP
    EXECUTE format('SELECT EXISTS (SELECT FROM %s)', source_table) INTO populated;
    IF populated THEN RAISE EXCEPTION 'Archive source or snapshot fixture must start empty'; END IF;
  END LOOP;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_id,admin_id || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture'),
    (coach_id,coach_id || '@test.invalid','coach','Fixture Coach','Fixture','Coach','Fixture');
  INSERT INTO public.competitors (id, coach_id, first_name, last_name)
  VALUES (student_id, coach_id, 'Fixture', 'Student');
  INSERT INTO public.job_queue_settings (id, processing_enabled) VALUES (1, true)
  ON CONFLICT (id) DO UPDATE SET processing_enabled = EXCLUDED.processing_enabled;

  PERFORM set_config('coach_b3i.admin', admin_id::text, true);
  PERFORM set_config('coach_b3i.coach', coach_id::text, true);
  PERFORM set_config('coach_b3i.student', student_id::text, true);
END;
$fixture$;

-- Read the existing Auth resolver under the same owner authority as the wrapper.
-- The real workload roles keep their current Auth schema privileges.
CREATE SCHEMA disposable_b3i_probe;
GRANT USAGE ON SCHEMA disposable_b3i_probe TO coach_admin;
CREATE FUNCTION disposable_b3i_probe.seen_actor() RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = '' AS 'SELECT auth.uid()';
REVOKE ALL ON FUNCTION disposable_b3i_probe.seen_actor() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION disposable_b3i_probe.seen_actor() TO coach_admin;

SET LOCAL ROLE coach_admin;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.admin_run_season_archive(current_setting('coach_b3i.admin')::uuid, 'fixture-direct');
    RAISE EXCEPTION 'A non-gateway session reached the archive';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Season archive admin scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $active$
DECLARE
  workload constant uuid := 'b3a00000-0000-4000-8000-000000000061';
BEGIN
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', workload, 'role', 'coach_admin')::text, true);
  PERFORM set_config('request.jwt.claim.sub', '', true);
  BEGIN
    PERFORM public.admin_run_season_archive(current_setting('coach_b3i.admin')::uuid, 'fixture-queue-active');
    RAISE EXCEPTION 'An active queue reached a successful archive';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'job queue must be paused before archiving' THEN RAISE; END IF;
  END;
  IF disposable_b3i_probe.seen_actor() IS DISTINCT FROM workload THEN
    RAISE EXCEPTION 'Archive did not restore the scoped actor after a queue error';
  END IF;
END;
$active$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

UPDATE public.job_queue_settings SET processing_enabled = false WHERE id = 1;
ALTER TABLE public.activity_logs ADD CONSTRAINT disposable_archive_audit_refusal
  CHECK (metadata ->> 'seasonLabel' <> 'fixture-audit-rejected') NOT VALID;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $gateway$
DECLARE
  admin_id constant uuid := current_setting('coach_b3i.admin')::uuid;
  coach_id constant uuid := current_setting('coach_b3i.coach')::uuid;
  workload constant uuid := 'b3a00000-0000-4000-8000-000000000061';
  flat_uid constant uuid := 'b3a00000-0000-4000-8000-000000000062';
  result jsonb;
BEGIN
  PERFORM set_config('request.jwt.claim.sub', flat_uid::text, true);
  result := public.admin_run_season_archive(admin_id, 'fixture-dry-run');
  IF result -> 'dry_run' IS DISTINCT FROM 'true'::jsonb
    OR result ? 'snapshot_id' OR result -> 'counts' -> 'competitors' IS DISTINCT FROM '1'::jsonb
    OR disposable_b3i_probe.seen_actor() IS DISTINCT FROM flat_uid
    OR current_setting('request.jwt.claim.sub', true) IS DISTINCT FROM flat_uid::text
  THEN
    RAISE EXCEPTION 'Dry-run default or flat subject restoration differs';
  END IF;

  PERFORM set_config('request.jwt.claim.sub', '', true);
  result := public.admin_run_season_archive(admin_id, 'fixture-null-dry-run', NULL);
  IF result -> 'dry_run' IS DISTINCT FROM 'true'::jsonb OR result ? 'snapshot_id'
    OR disposable_b3i_probe.seen_actor() IS DISTINCT FROM workload OR current_setting('request.jwt.claim.sub', true) <> ''
  THEN
    RAISE EXCEPTION 'Null dry-run or structured subject restoration differs';
  END IF;

  BEGIN
    PERFORM public.admin_run_season_archive(coach_id, 'fixture-non-admin', false);
    RAISE EXCEPTION 'A non-admin actor reached the archive';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Season archive admin scope denied' THEN RAISE; END IF;
  END;

  BEGIN
    PERFORM public.admin_run_season_archive(admin_id, 'fixture-audit-rejected', false);
    RAISE EXCEPTION 'An audit failure allowed the sweep to commit';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM NOT LIKE '%disposable_archive_audit_refusal%' THEN RAISE; END IF;
  END;
  IF disposable_b3i_probe.seen_actor() IS DISTINCT FROM workload THEN
    RAISE EXCEPTION 'Archive did not restore the scoped actor after an audit error';
  END IF;

  result := public.admin_run_season_archive(admin_id, 'fixture-sweep', false);
  IF result -> 'dry_run' IS DISTINCT FROM 'false'::jsonb OR NOT (result ? 'snapshot_id')
    OR result -> 'counts' -> 'competitors' IS DISTINCT FROM '1'::jsonb
    OR disposable_b3i_probe.seen_actor() IS DISTINCT FROM workload OR current_setting('request.jwt.claim.sub', true) <> ''
  THEN
    RAISE EXCEPTION 'Sweep result, atomic rollback or scoped subject restoration differs';
  END IF;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $verify$
DECLARE
  admin_id constant uuid := current_setting('coach_b3i.admin')::uuid;
  student_id constant uuid := current_setting('coach_b3i.student')::uuid;
  audit_rows integer;
BEGIN
  IF (SELECT count(*) FROM student_archive.snapshots) <> 1
    OR NOT EXISTS (SELECT FROM student_archive.snapshots WHERE season_label = 'fixture-sweep'
      AND status = 'complete' AND archived_by = admin_id AND counts -> 'competitors' = '1'::jsonb)
    OR NOT EXISTS (SELECT FROM student_archive.competitors WHERE id = student_id AND season_label = 'fixture-sweep')
    OR EXISTS (SELECT FROM public.competitors WHERE id = student_id)
  THEN
    RAISE EXCEPTION 'The synthetic archive did not bind the admin or preserve atomicity';
  END IF;

  SELECT count(*) INTO audit_rows FROM public.activity_logs
  WHERE user_id = admin_id AND action = 'student_archive_run' AND entity_type = 'student_archive'
    AND metadata ?& ARRAY['seasonLabel', 'dryRun', 'counts']
    AND metadata - ARRAY['seasonLabel', 'dryRun', 'counts'] = '{}'::jsonb
    AND metadata -> 'counts' -> 'competitors' = '1'::jsonb
    AND CASE metadata ->> 'seasonLabel'
      WHEN 'fixture-sweep' THEN metadata -> 'dryRun' = 'false'::jsonb
      WHEN 'fixture-dry-run' THEN metadata -> 'dryRun' = 'true'::jsonb
      WHEN 'fixture-null-dry-run' THEN metadata -> 'dryRun' = 'true'::jsonb
      ELSE false
    END;
  IF audit_rows <> 3 OR (SELECT count(*) FROM public.activity_logs WHERE action = 'student_archive_run') <> 3 THEN
    RAISE EXCEPTION 'Unexpected archive audit rows or metadata';
  END IF;
END;
$verify$;

-- Exercise a provider change that ignores the flat claim. Roll back the
-- replacement alongside the synthetic rows.
CREATE OR REPLACE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql STABLE AS $unsupported$
  SELECT (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid
$unsupported$;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $precedence$
DECLARE
  original constant uuid := disposable_b3i_probe.seen_actor();
BEGIN
  BEGIN
    PERFORM public.admin_run_season_archive(current_setting('coach_b3i.admin')::uuid, 'fixture-binding-failed');
    RAISE EXCEPTION 'The archive did not fail closed on a changed auth.uid implementation';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'Season archive actor binding unavailable' THEN RAISE; END IF;
  END;
  IF original IS NULL OR disposable_b3i_probe.seen_actor() IS DISTINCT FROM original THEN
    RAISE EXCEPTION 'The scoped actor changed after a failed bind';
  END IF;
END;
$precedence$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $refused$
BEGIN
  IF EXISTS (SELECT FROM student_archive.snapshots WHERE season_label = 'fixture-binding-failed')
    OR EXISTS (SELECT FROM public.activity_logs WHERE metadata ->> 'seasonLabel' = 'fixture-binding-failed')
  THEN RAISE EXCEPTION 'The failed bind left an archive side effect'; END IF;
END;
$refused$;
ROLLBACK;
\endif
\endif
