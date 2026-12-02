-- Read-only catalog checks by default. Behavioral fixtures require an explicitly
-- marked disposable database and its local superuser. All fixture data rolls back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine oid := 'public.game_dashboard_private_rows(uuid, uuid, uuid[], text[])'::regprocedure;
  role_name name;
  relation regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=""']
      AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset
      AND p.proargnames = ARRAY['p_actor','p_coach_context','p_competitor_ids','p_synced_ids']
  ) OR (
    SELECT count(*) FROM pg_proc p
    WHERE p.pronamespace = 'public'::regnamespace AND p.proname = 'game_dashboard_private_rows'
  ) <> 1 THEN
    RAISE EXCEPTION 'Dashboard routine identity or owner contract does not match';
  END IF;
  FOREACH role_name IN ARRAY ARRAY['anon','authenticated','service_role','authenticator','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(role_name, routine, 'EXECUTE')
        IS DISTINCT FROM (role_name IN ('coach_app','coach_admin'))
      OR has_function_privilege(role_name, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Dashboard routine effective ACL does not match';
    END IF;
  END LOOP;
  FOREACH role_name IN ARRAY ARRAY['coach_app','coach_admin']::name[] LOOP
    FOREACH relation IN ARRAY ARRAY[
      'public.competitors'::regclass, 'public.profiles'::regclass,
      'public.game_platform_profiles'::regclass, 'public.game_platform_flash_ctf_events'::regclass,
      'public.game_platform_stats'::regclass, 'public.game_platform_sync_runs'::regclass
    ] LOOP
      IF has_any_column_privilege(role_name, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(role_name, relation, 'DELETE,TRUNCATE,TRIGGER')
      THEN
        RAISE EXCEPTION 'Dashboard workload can access a protected relation directly';
      END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3b_local_fixture}
\if :b3b_local_fixture
BEGIN;
-- The existing competitor profile-token trigger resolves its trusted helpers by name.
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  owner_id uuid := 'b3b00000-0000-4000-8000-000000000001';
  foreign_id uuid := 'b3b00000-0000-4000-8000-000000000002';
  admin_id uuid := 'b3b00000-0000-4000-8000-000000000003';
  own_competitor uuid := 'b3b00000-0000-4000-8000-000000000011';
  foreign_competitor uuid := 'b3b00000-0000-4000-8000-000000000012';
  stale_competitor uuid := 'b3b00000-0000-4000-8000-000000000013';
  wrong_binding_role uuid := 'b3b00000-0000-4000-8000-000000000014';
  zero_binding_id uuid := 'b3b00000-0000-4000-8000-000000000015';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3b dashboard assertion fixture'
  THEN
    RAISE EXCEPTION 'Dashboard behavior assertions require a marked disposable database';
  END IF;

  INSERT INTO auth.users(id) VALUES (owner_id), (foreign_id), (admin_id);
  INSERT INTO public.profiles(id, email, role, full_name, first_name, last_name, school_name)
  VALUES (owner_id, owner_id || '@test.invalid', 'coach', 'Fixture Own', 'Fixture', 'Own', 'Fixture'),
    (foreign_id, foreign_id || '@test.invalid', 'coach', 'Fixture Other', 'Fixture', 'Other', 'Fixture'),
    (admin_id, admin_id || '@test.invalid', 'admin', 'Fixture Admin', 'Fixture', 'Admin', 'Fixture');

  INSERT INTO public.competitors(id, coach_id, first_name, last_name, game_platform_id)
  VALUES (own_competitor, owner_id, 'Fixture', 'Own', own_competitor::text),
    (foreign_competitor, foreign_id, 'Fixture', 'Foreign', foreign_competitor::text),
    (stale_competitor, owner_id, 'Fixture', 'Stale', 'fixture-stale-alias'),
    (wrong_binding_role, owner_id, 'Fixture', 'Incorrect role', wrong_binding_role::text),
    (zero_binding_id, owner_id, 'Fixture', 'Zero provider id', zero_binding_id::text);
  INSERT INTO public.game_platform_profiles(competitor_id, metactf_role, synced_user_id, metactf_user_id)
  VALUES (own_competitor, 'user', own_competitor::text, 101),
    (foreign_competitor, 'user', foreign_competitor::text, 102),
    (stale_competitor, 'user', 'fixture-stale-alias', 103),
    (wrong_binding_role, 'coach', wrong_binding_role::text, 104),
    (zero_binding_id, 'user', zero_binding_id::text, 0);
  INSERT INTO public.game_platform_stats(competitor_id, challenges_completed, monthly_ctf_challenges, last_activity, total_score)
  VALUES (own_competitor, 5, 3, '2026-02-20T10:00:00Z', 100),
    (foreign_competitor, 7, 2, NULL, 200), (stale_competitor, 2, 1, NULL, 300);

  INSERT INTO public.game_platform_flash_ctf_events(
    synced_user_id, event_id, flash_ctf_name, rank, max_points_possible, started_at, raw_payload
  )
  VALUES (
    own_competitor::text, 'b3b-fixture-object', 'Fixture Object', 3, NULL, '2026-02-20T12:00:00Z',
    '{"rank":9,"max_points_possible":130,"private_provider_field":"synthetic","challenge_solves":[
      {"challenge_title":"Fixture Challenge","challenge_category":"crypto","challenge_points":50,"timestamp_unix":1771588800,
        "private_provider_field":"synthetic"},
      "not an object",{"challenge_title":{"unexpected":true},"challenge_points":"untyped","timestamp_unix":99999999999999999}]}'::jsonb
  ), (
    own_competitor::text, 'b3b-fixture-string', 'Fixture String', NULL, 155, '2026-02-19T12:00:00Z',
    to_jsonb('{"rank":4,"max_points_possible":999,"challenge_solves":[
      {"challenge_title":"String Challenge","challenge_category":"web","challenge_points":30,"timestamp_unix":1771502400}]}'::text)
  ), (
    own_competitor::text, 'b3b-fixture-malformed', 'Fixture Malformed', NULL, NULL, '2026-02-18T12:00:00Z',
    to_jsonb('{not json}'::text)
  ), (foreign_competitor::text, 'b3b-fixture-foreign', 'Fixture Foreign', 2, 100, '2026-02-17T12:00:00Z', NULL),
    (stale_competitor::text, 'b3b-fixture-stale-canonical', 'Fixture Stale', NULL, NULL, NULL, NULL),
    ('fixture-stale-alias', 'b3b-fixture-stale-alias', 'Fixture Alias', NULL, NULL, NULL, NULL),
    (wrong_binding_role::text, 'b3b-fixture-binding-role', 'Fixture Binding Role', NULL, NULL, NULL, NULL),
    (zero_binding_id::text, 'b3b-fixture-binding-id', 'Fixture Binding ID', NULL, NULL, NULL, NULL);

  -- Remove seeded run noise only within the rolled-back disposable transaction.
  DELETE FROM public.game_platform_sync_runs;
  INSERT INTO public.game_platform_sync_runs(started_at, completed_at, status, error_message)
  VALUES ('2026-02-04T10:00:00Z', '2026-02-04T11:00:00Z', 'completed', 'synthetic'),
    ('2026-02-05T10:00:00Z', '2026-02-05T11:00:00.321Z', 'completed', 'synthetic'),
    ('2026-02-06T10:00:00Z', NULL, 'completed', 'synthetic'),
    ('2026-02-07T10:00:00Z', '2026-02-07T11:00:00Z', 'failed', 'synthetic');

  PERFORM set_config('coach_b3b.owner', owner_id::text, true);
  PERFORM set_config('coach_b3b.foreign', foreign_id::text, true);
  PERFORM set_config('coach_b3b.admin', admin_id::text, true);
  PERFORM set_config('coach_b3b.own_competitor', own_competitor::text, true);
  PERFORM set_config('coach_b3b.foreign_competitor', foreign_competitor::text, true);
  PERFORM set_config('coach_b3b.competitor_ids', ARRAY[
    own_competitor, foreign_competitor, stale_competitor, wrong_binding_role, zero_binding_id
  ]::text, true);
  PERFORM set_config('coach_b3b.synced_ids', ARRAY[
    own_competitor::text, foreign_competitor::text, stale_competitor::text, wrong_binding_role::text,
    zero_binding_id::text, 'fixture-stale-alias'
  ]::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.game_dashboard_private_rows(current_setting('coach_b3b.owner')::uuid, NULL, '{}', '{}');
    RAISE EXCEPTION 'A direct session could invoke the dashboard projection';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Dashboard scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;

DO $coach$
DECLARE
  owner_id uuid := current_setting('coach_b3b.owner')::uuid;
  foreign_id uuid := current_setting('coach_b3b.foreign')::uuid;
  own_competitor uuid := current_setting('coach_b3b.own_competitor')::uuid;
  foreign_competitor uuid := current_setting('coach_b3b.foreign_competitor')::uuid;
  ids uuid[] := current_setting('coach_b3b.competitor_ids')::uuid[];
  synced_ids text[] := current_setting('coach_b3b.synced_ids')::text[];
  result jsonb;
  events jsonb;
BEGIN
  result := public.game_dashboard_private_rows(owner_id, owner_id, ids, synced_ids);
  events := result -> 'flashEvents';
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(result) key)
      IS DISTINCT FROM ARRAY['flashEvents','lastSyncAt','stats']
    OR result -> 'stats' IS DISTINCT FROM '[]'::jsonb
    OR result ->> 'lastSyncAt' IS DISTINCT FROM '2026-02-05T11:00:00.321Z'
    OR jsonb_array_length(events) <> 3
    OR events -> 0 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-object'
    OR events -> 1 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-string'
    OR events -> 2 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-malformed'
    OR result::text ~ 'private_provider_field|raw_payload|error_message'
  THEN
    RAISE EXCEPTION 'Coach roster, canonical bindings, order or fixed dashboard fields differ';
  END IF;
  IF (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(events -> 0) key) IS DISTINCT FROM
      ARRAY['challenge_details','challenges_solved','event_id','flash_ctf_name','max_points_possible',
        'points_earned','rank','started_at','synced_user_id']
    OR events -> 0 -> 'rank' IS DISTINCT FROM '3'::jsonb
    OR events -> 0 -> 'max_points_possible' IS DISTINCT FROM '130'::jsonb
    OR events -> 1 -> 'rank' IS DISTINCT FROM '4'::jsonb
    OR events -> 1 -> 'max_points_possible' IS DISTINCT FROM '155'::jsonb
    OR events -> 0 -> 'challenge_details' IS DISTINCT FROM '[
      {"challenge_title":"Fixture Challenge","challenge_category":"crypto","challenge_points":50,"timestamp_unix":1771588800},
      {"challenge_title":null,"challenge_category":null,"challenge_points":null,"timestamp_unix":null}
    ]'::jsonb
    OR events -> 1 -> 'challenge_details' IS DISTINCT FROM
      '[{"challenge_title":"String Challenge","challenge_category":"web","challenge_points":30,"timestamp_unix":1771502400}]'::jsonb
    OR events -> 2 -> 'challenge_details' IS DISTINCT FROM '[]'::jsonb
  THEN
    RAISE EXCEPTION 'Provider projection, parsing, or normalized fallback differs';
  END IF;

  result := public.game_dashboard_private_rows(owner_id, NULL, ARRAY[own_competitor], ARRAY[foreign_competitor::text]);
  IF result -> 'flashEvents' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'The synced roster list was not independently intersected';
  END IF;
  result := public.game_dashboard_private_rows(owner_id, NULL, ARRAY[foreign_competitor], ARRAY[own_competitor::text]);
  IF result -> 'flashEvents' IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'The competitor roster list was not independently intersected';
  END IF;
  result := public.game_dashboard_private_rows(owner_id, NULL, '{}', NULL);
  IF result IS DISTINCT FROM '{"lastSyncAt":"2026-02-05T11:00:00.321Z","stats":[],"flashEvents":[]}'::jsonb THEN
    RAISE EXCEPTION 'Empty roster did not retain only the global timestamp';
  END IF;

  BEGIN
    PERFORM public.game_dashboard_private_rows(owner_id, foreign_id, ids, synced_ids);
    RAISE EXCEPTION 'A coach could select a different coach';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.game_dashboard_private_rows(current_setting('coach_b3b.admin')::uuid, NULL, ids, synced_ids);
    RAISE EXCEPTION 'App workload admitted an admin actor';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM raw_payload FROM public.game_platform_flash_ctf_events;
    RAISE EXCEPTION 'App workload selected provider payload directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$coach$;

SET LOCAL ROLE coach_admin;
DO $admin$
DECLARE
  admin_id uuid := current_setting('coach_b3b.admin')::uuid;
  coach_id uuid := current_setting('coach_b3b.foreign')::uuid;
  competitor_id uuid := current_setting('coach_b3b.foreign_competitor')::uuid;
  ids uuid[] := current_setting('coach_b3b.competitor_ids')::uuid[];
  synced_ids text[] := current_setting('coach_b3b.synced_ids')::text[];
  result jsonb;
BEGIN
  result := public.game_dashboard_private_rows(admin_id, NULL, ids, synced_ids);
  IF jsonb_array_length(result -> 'stats') <> 3 OR jsonb_array_length(result -> 'flashEvents') <> 4
    OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(result -> 'stats' -> 0) key)
      IS DISTINCT FROM ARRAY['challenges_completed','competitor_id','last_activity','monthly_ctf_challenges']
  THEN
    RAISE EXCEPTION 'Admin global projection boundaries differ';
  END IF;

  result := public.game_dashboard_private_rows(admin_id, coach_id, ids, synced_ids);
  IF jsonb_array_length(result -> 'stats') <> 1 OR jsonb_array_length(result -> 'flashEvents') <> 1
    OR result -> 'stats' -> 0 ->> 'competitor_id' IS DISTINCT FROM competitor_id::text
    OR result -> 'flashEvents' -> 0 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-foreign'
  THEN
    RAISE EXCEPTION 'Admin selected-coach projection boundaries differ';
  END IF;
  BEGIN
    PERFORM public.game_dashboard_private_rows(coach_id, NULL, ids, synced_ids);
    RAISE EXCEPTION 'Admin workload admitted a coach actor';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.game_dashboard_private_rows(admin_id, admin_id, ids, synced_ids);
    RAISE EXCEPTION 'Admin workload admitted a non-coach selection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$admin$;

SET LOCAL ROLE service_role;
DO $legacy$
BEGIN
  BEGIN
    PERFORM public.game_dashboard_private_rows(current_setting('coach_b3b.admin')::uuid, NULL, '{}', '{}');
    RAISE EXCEPTION 'Legacy service_role invoked the dashboard projection';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$legacy$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DELETE FROM public.game_platform_sync_runs WHERE status = 'completed';
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $fallback$
BEGIN
  IF public.game_dashboard_private_rows(current_setting('coach_b3b.owner')::uuid, NULL, '{}', '{}')
      ->> 'lastSyncAt' IS DISTINCT FROM '2026-02-07T11:00:00.000Z'
  THEN
    RAISE EXCEPTION 'The most recent run did not supply the fallback timestamp';
  END IF;
END;
$fallback$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
INSERT INTO public.game_platform_flash_ctf_events(synced_user_id, event_id, started_at)
SELECT current_setting('coach_b3b.own_competitor'),
  'b3b-fixture-cap-' || seq,
  '2026-02-21T00:00:00Z'::timestamptz + seq * interval '1 second'
FROM generate_series(1, 1001) seq;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $row_cap$
DECLARE
  competitor uuid := current_setting('coach_b3b.own_competitor')::uuid;
  events jsonb;
BEGIN
  events := public.game_dashboard_private_rows(current_setting('coach_b3b.owner')::uuid,
    NULL, ARRAY[competitor], ARRAY[competitor::text]) -> 'flashEvents';
  IF jsonb_array_length(events) <> 1000
    OR events -> 0 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-cap-1001'
    OR events -> 999 ->> 'event_id' IS DISTINCT FROM 'b3b-fixture-cap-2'
  THEN
    RAISE EXCEPTION 'Dashboard bound must be applied after sorting admitted Flash events';
  END IF;
END;
$row_cap$;
ROLLBACK;
\endif
\endif
