-- Read-only ACL checks by default. Synthetic lifecycle and Flash checks require
-- a marked disposable database and its local superuser. All writes roll back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  contract record;
  subject name;
  relation regclass;
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ('public.game_stats_begin(uuid,boolean,boolean)'::regprocedure,'jsonb'::regtype),
    ('public.game_stats_finish(uuid,uuid,boolean,integer,integer)'::regprocedure,'boolean'::regtype),
    ('public.game_stats_flash_plan(uuid,uuid,text[],uuid[])'::regprocedure,'jsonb'::regtype)
  ) entries(signature, result_type)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = contract.signature AND p.proowner = 'postgres'::regrole
        AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = contract.result_type
        AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION 'Scoped stats routine owner or signature differs';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
    LOOP
      IF has_function_privilege(subject, contract.signature, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
        OR has_function_privilege(subject, contract.signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped stats routine effective ACL differs';
      END IF;
    END LOOP;
  END LOOP;
  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
      AND p.proname IN ('game_stats_begin','game_stats_finish','game_stats_flash_plan')) <> 3
  THEN
    RAISE EXCEPTION 'Unexpected scoped stats overload';
  END IF;
  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    FOREACH relation IN ARRAY ARRAY[
      'public.game_platform_sync_runs'::regclass, 'public.game_platform_flash_ctf_events'::regclass,
      'public.competitors'::regclass, 'public.profiles'::regclass
    ] LOOP
      IF has_any_column_privilege(subject, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(subject, relation, 'DELETE,TRUNCATE,TRIGGER')
      THEN
        RAISE EXCEPTION 'Scoped role can access a stats input table directly';
      END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3e_local_fixture}
\if :b3e_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;
SET LOCAL timezone = 'UTC';

DO $fixture$
DECLARE
  coach_a uuid := 'b3e00000-0000-4000-8000-000000000001';
  coach_b uuid := 'b3e00000-0000-4000-8000-000000000002';
  own_many uuid := 'b3e00000-0000-4000-8000-000000000011';
  own_one uuid := 'b3e00000-0000-4000-8000-000000000012';
  own_unlinked uuid := 'b3e00000-0000-4000-8000-000000000013';
  foreign_one uuid := 'b3e00000-0000-4000-8000-000000000014';
  own_zero uuid := 'b3e00000-0000-4000-8000-000000000015';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3e Game Platform sync assertion fixture'
  THEN
    RAISE EXCEPTION 'Scoped stats behavior requires a marked disposable database';
  END IF;

  INSERT INTO auth.users(id) VALUES (coach_a), (coach_b);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
  VALUES (coach_a,coach_a || '@test.invalid','coach','Fixture A','Fixture','A','Fixture'),
    (coach_b,coach_b || '@test.invalid','coach','Fixture B','Fixture','B','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,game_platform_id)
  VALUES (own_many,coach_a,'Fixture','Many','b3e-fixture-many'),
    (own_one,coach_a,'Fixture','One','b3e-fixture-one'),
    (own_unlinked,coach_a,'Fixture','Unlinked',''),
    (foreign_one,coach_b,'Fixture','Foreign','b3e-fixture-foreign'),
    (own_zero,coach_a,'Fixture','Zero','b3e-fixture-zero');

  INSERT INTO public.game_platform_flash_ctf_events (synced_user_id,event_id,flash_ctf_name)
  SELECT 'b3e-fixture-many', 'b3e-many-' || entry, 'b3e-mass-history'
  FROM generate_series(1, 1051) entry;
  INSERT INTO public.game_platform_flash_ctf_events (synced_user_id,event_id,flash_ctf_name)
  VALUES ('b3e-fixture-one','b3e-fixture-event','b3e-unrequested-name'),
    ('b3e-fixture-foreign','b3e-fixture-event','b3e-global-known');

  -- Preserve the test dataset outside this rollback-only transaction.
  DELETE FROM public.game_platform_sync_runs;
  INSERT INTO public.game_platform_sync_runs (started_at,completed_at,status,sync_type,error_message)
  VALUES ('2026-02-01T09:00:00Z','2026-02-01T10:00:00Z','completed','incremental',NULL),
    ('2026-02-02T09:00:00Z','2026-02-02T10:00:00.321Z','completed','incremental',NULL),
    ('2026-02-03T09:00:00Z','2026-02-03T10:00:00Z','completed','wave',NULL),
    ('2026-02-04T09:00:00Z','2026-02-04T10:00:00Z','failed','incremental','synthetic');

  PERFORM set_config('coach_b3e.coach_a',coach_a::text,true);
  PERFORM set_config('coach_b3e.coach_b',coach_b::text,true);
  PERFORM set_config('coach_b3e.own_many',own_many::text,true);
  PERFORM set_config('coach_b3e.own_one',own_one::text,true);
  PERFORM set_config('coach_b3e.own_unlinked',own_unlinked::text,true);
  PERFORM set_config('coach_b3e.foreign_one',foreign_one::text,true);
  PERFORM set_config('coach_b3e.own_zero',own_zero::text,true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.game_stats_begin(NULL,false,false);
    RAISE EXCEPTION 'Non-gateway session opened a stats run';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Game Platform sync scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;

DO $worker$
DECLARE
  coach_a uuid := current_setting('coach_b3e.coach_a')::uuid;
  coach_b uuid := current_setting('coach_b3e.coach_b')::uuid;
  own_many uuid := current_setting('coach_b3e.own_many')::uuid;
  own_one uuid := current_setting('coach_b3e.own_one')::uuid;
  own_unlinked uuid := current_setting('coach_b3e.own_unlinked')::uuid;
  foreign_one uuid := current_setting('coach_b3e.foreign_one')::uuid;
  own_zero uuid := current_setting('coach_b3e.own_zero')::uuid;
  scoped_run uuid;
  global_run uuid;
  wave_run uuid;
  result jsonb;
  denied text;
BEGIN
  result := public.game_stats_begin(coach_a,false,true);
  IF result ->> 'lastCompletedAt' IS DISTINCT FROM '2026-02-02T10:00:00.321Z'
    OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(result) key)
      IS DISTINCT FROM ARRAY['handle','lastCompletedAt']
  THEN RAISE EXCEPTION 'Scoped stats begin returned the wrong history or fields'; END IF;
  scoped_run := (result ->> 'handle')::uuid;

  result := public.game_stats_begin(NULL,false,false);
  global_run := (result ->> 'handle')::uuid;
  IF result -> 'lastCompletedAt' IS DISTINCT FROM 'null'::jsonb OR global_run = scoped_run THEN
    RAISE EXCEPTION 'No-history call returned a history value or reused a handle';
  END IF;
  result := public.game_stats_begin(coach_a,true,true);
  wave_run := (result ->> 'handle')::uuid;
  IF result -> 'lastCompletedAt' IS DISTINCT FROM 'null'::jsonb OR wave_run IN (scoped_run,global_run) THEN
    RAISE EXCEPTION 'A wave used global history or reused a handle';
  END IF;

  result := public.game_stats_flash_plan(scoped_run,coach_a,
    ARRAY['b3e-global-known','b3e-global-known'], ARRAY[own_many,own_one,own_unlinked,own_zero]);
  IF result IS DISTINCT FROM '{"hasNewEvent":false,"missingIndexes":[1,3]}'::jsonb THEN
    RAISE EXCEPTION 'Scope, zero-based indexes, duplicate names or exact historical count differs';
  END IF;
  result := public.game_stats_flash_plan(scoped_run,coach_a,
    ARRAY['b3e-global-known'], ARRAY[own_many,own_one,own_zero]);
  IF result IS DISTINCT FROM '{"hasNewEvent":false,"missingIndexes":[2]}'::jsonb THEN
    RAISE EXCEPTION 'Per-user counts were truncated or filtered by sentinel names';
  END IF;
  result := public.game_stats_flash_plan(scoped_run,coach_a,
    ARRAY['b3e-global-known','b3e-new-event'], ARRAY[own_one,own_zero]);
  IF result IS DISTINCT FROM '{"hasNewEvent":true,"missingIndexes":[]}'::jsonb THEN
    RAISE EXCEPTION 'Novel event did not suppress missing competitor indexes';
  END IF;
  result := public.game_stats_flash_plan(global_run,NULL,ARRAY['b3e-global-known'],ARRAY[foreign_one]);
  IF result IS DISTINCT FROM '{"hasNewEvent":false,"missingIndexes":[]}'::jsonb THEN
    RAISE EXCEPTION 'Global scope did not admit the other verified competitor';
  END IF;
  result := public.game_stats_flash_plan(scoped_run,coach_a,'{}','{}');
  IF result IS DISTINCT FROM '{"hasNewEvent":false,"missingIndexes":[]}'::jsonb THEN
    RAISE EXCEPTION 'Empty batches did not give the fixed empty plan';
  END IF;

  FOREACH denied IN ARRAY ARRAY[
    'SELECT public.game_stats_begin(NULL,NULL,false)',
    format('SELECT public.game_stats_begin(%L,false,false)', own_many),
    format('SELECT public.game_stats_finish(%L,%L,true,1,0)',scoped_run,coach_b),
    format('SELECT public.game_stats_finish(%L,NULL,true,1,0)',scoped_run),
    'SELECT public.game_stats_finish(gen_random_uuid(),NULL,true,1,0)',
    format('SELECT public.game_stats_finish(%L,%L,true,2147483647,2147483647)',scoped_run,coach_a),
    format('SELECT public.game_stats_finish(%L,%L,false,0,0)',scoped_run,coach_a),
    format('SELECT public.game_stats_finish(%L,%L,true,NULL,0)',scoped_run,coach_a),
    format('SELECT public.game_stats_flash_plan(%L,%L,ARRAY[''known''],ARRAY[%L]::uuid[])',scoped_run,coach_b,foreign_one),
    format('SELECT public.game_stats_flash_plan(%L,%L,ARRAY[''known''],ARRAY[%L]::uuid[])',scoped_run,coach_a,foreign_one),
    format('SELECT public.game_stats_flash_plan(%L,%L,ARRAY[''known''],ARRAY[%L]::uuid[])',scoped_run,coach_a,gen_random_uuid()),
    format('SELECT public.game_stats_flash_plan(%L,%L,NULL,''{}'')',scoped_run,coach_a),
    format('SELECT public.game_stats_flash_plan(%L,%L,ARRAY[''''],''{}'')',scoped_run,coach_a),
    format('SELECT public.game_stats_flash_plan(%L,%L,ARRAY[repeat(''a'',1025)],''{}'')',scoped_run,coach_a),
    format('SELECT public.game_stats_flash_plan(%L,%L,array_fill(''a''::text,ARRAY[1001]),''{}'')',scoped_run,coach_a),
    format('SELECT public.game_stats_flash_plan(%L,%L,''{}'',array_fill(%L::uuid,ARRAY[1001]))',scoped_run,coach_a,own_many)
  ] LOOP
    BEGIN
      EXECUTE denied;
      RAISE EXCEPTION 'Invalid stats operation was admitted';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Game Platform sync scope denied' THEN RAISE; END IF;
    END;
  END LOOP;

  IF NOT public.game_stats_finish(scoped_run,coach_a,true,3,1)
    OR public.game_stats_finish(scoped_run,coach_a,true,0,0)
    OR NOT public.game_stats_finish(wave_run,coach_a,false,NULL,NULL)
    OR public.game_stats_finish(wave_run,coach_a,false,NULL,NULL)
    OR NOT public.game_stats_finish(global_run,NULL,true,1,0)
  THEN RAISE EXCEPTION 'A scoped stats run did not settle exactly once'; END IF;
  BEGIN
    PERFORM public.game_stats_flash_plan(scoped_run,coach_a,'{}','{}');
    RAISE EXCEPTION 'A settled stats run retained Flash plan access';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Game Platform sync scope denied' THEN RAISE; END IF;
  END;

  PERFORM set_config('coach_b3e.scoped_run',scoped_run::text,true);
  PERFORM set_config('coach_b3e.global_run',global_run::text,true);
  PERFORM set_config('coach_b3e.wave_run',wave_run::text,true);
END;
$worker$;

SET LOCAL ROLE service_role;
DO $legacy$
BEGIN
  BEGIN
    PERFORM public.game_stats_begin(NULL,false,false);
    RAISE EXCEPTION 'Legacy service role invoked the workload operation';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$legacy$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $stored$
DECLARE
  coach_a uuid := current_setting('coach_b3e.coach_a')::uuid;
  scoped_run uuid := current_setting('coach_b3e.scoped_run')::uuid;
  global_run uuid := current_setting('coach_b3e.global_run')::uuid;
  wave_run uuid := current_setting('coach_b3e.wave_run')::uuid;
  scope_bytes bytea := decode('01','hex') || uuid_send(coach_a);
  domain_bytes bytea := convert_to('coach-dashboard/game-stats-run/v1','UTF8');
  stored_scoped uuid;
  stored_global uuid;
  stored_wave uuid;
BEGIN
  stored_scoped := substr(encode(sha256(domain_bytes || uuid_send(scoped_run) || scope_bytes),'hex'),1,32)::uuid;
  stored_global := substr(encode(sha256(domain_bytes || uuid_send(global_run) || decode('00','hex')),'hex'),1,32)::uuid;
  stored_wave := substr(encode(sha256(domain_bytes || uuid_send(wave_run) || scope_bytes),'hex'),1,32)::uuid;

  IF EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id IN (scoped_run,global_run,wave_run))
    OR NOT EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id = stored_scoped AND status = 'completed'
      AND sync_type = 'incremental' AND completed_at = now() AND competitors_synced = 3 AND competitors_failed = 1
      AND error_message IS NULL)
    OR NOT EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id = stored_global AND status = 'completed'
      AND competitors_synced = 1 AND competitors_failed = 0)
    OR NOT EXISTS (SELECT FROM public.game_platform_sync_runs WHERE id = stored_wave AND status = 'failed'
      AND sync_type = 'wave' AND completed_at IS NULL AND competitors_synced = 0 AND competitors_failed = 0
      AND error_message = 'Game Platform sync failed')
  THEN
    RAISE EXCEPTION 'Persisted hashed key or exact stats settlement differs';
  END IF;

  INSERT INTO public.game_platform_sync_runs (status,sync_type,completed_at) VALUES ('completed','incremental',NULL);
END;
$stored$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $null_history$
DECLARE result jsonb;
BEGIN
  result := public.game_stats_begin(NULL,false,true);
  IF result -> 'lastCompletedAt' IS DISTINCT FROM 'null'::jsonb THEN
    RAISE EXCEPTION 'Existing descending null-first completed history behavior changed';
  END IF;
  IF NOT public.game_stats_finish((result ->> 'handle')::uuid,NULL,false,NULL,NULL) THEN
    RAISE EXCEPTION 'Null-history run did not settle';
  END IF;
END;
$null_history$;
ROLLBACK;
\endif
\endif
