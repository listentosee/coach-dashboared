-- Catalog-only by default. Behavior requires a marked, disposable database
-- and rolls back the synthetic records and trigger.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  expected record;
  routine oid;
  subject name;
  relation regclass;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('read_profile_onboarding_job','uuid,integer','jsonb'),
    ('record_profile_onboarding_coach','uuid,integer,integer,text,text','boolean'),
    ('complete_profile_onboarding_job','uuid,integer,integer,text,text,text,text','boolean'),
    ('record_profile_onboarding_failure','uuid,integer,text','boolean')
  ) AS routines(name,args,result) LOOP
    routine := to_regprocedure(format('public.%I(%s)', expected.name, expected.args));
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = expected.result::regtype
      AND p.provolatile = 'v' AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""'])
      OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
        AND proname = expected.name) <> 1
    THEN RAISE EXCEPTION 'Profile onboarding routine identity differs: %', expected.name; END IF;

    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
        OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
        OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
    ) THEN RAISE EXCEPTION 'Profile onboarding routine direct ACL differs'; END IF;

    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role',
      'coach_ingress','coach_app','coach_admin']::name[] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Profile onboarding routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;

  FOREACH relation IN ARRAY ARRAY['public.competitors','public.game_platform_profiles',
    'public.game_platform_stats','public.activity_logs','public.profiles']::regclass[] LOOP
    IF has_any_column_privilege('coach_app', relation, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege('coach_app', relation, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'Workload has direct access to profile onboarding relation %', relation; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3s_local_fixture}
\if :b3s_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(181,199) n);
  ordinal integer;
  target uuid;
  other_coach uuid;
  ids_json jsonb;
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3s profile onboarding fixture'
  THEN RAISE EXCEPTION 'Profile onboarding behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]),(ids[2]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'coach@b3s.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Example School'),
           (ids[2],'other@b3s.fixture.invalid','coach','Other Coach','Other','Coach','Other School');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,email_school,is_18_or_over)
    SELECT ids[n],ids[1],'Fixture',n::text,format('school-%s@b3s.fixture.invalid',n),true
    FROM generate_series(3,6) n;
  UPDATE public.competitors
    SET grade='12', gender='fixture', race='fixture', ethnicity='fixture', years_competing=2,
        level_of_technology='pc', division='high_school', status='profile'
    WHERE id IN (ids[3],ids[5],ids[6]);
  UPDATE public.competitors SET email_personal='personal@b3s.fixture.invalid' WHERE id=ids[3];
  INSERT INTO public.game_platform_stats(competitor_id,challenges_completed,total_score) VALUES (ids[5],17,91);

  FOR ordinal IN 7..17 LOOP
    target := CASE ordinal WHEN 14 THEN ids[4] WHEN 15 THEN ids[5] WHEN 16 THEN ids[6] ELSE ids[3] END;
    other_coach := CASE ordinal WHEN 10 THEN ids[2] ELSE ids[1] END;
    ids_json := CASE ordinal
      WHEN 11 THEN jsonb_build_array(target,ids[5])
      WHEN 12 THEN jsonb_build_array('invalid id')
      WHEN 17 THEN '{}'::jsonb
      ELSE jsonb_build_array(target)
    END;
    INSERT INTO public.job_queue(id,task_type,status,attempts,payload)
    VALUES (ids[ordinal],
      CASE WHEN ordinal=9 THEN 'game_platform_sync' ELSE 'game_platform_onboard_competitors' END,
      CASE WHEN ordinal=8 THEN 'pending' ELSE 'running' END, 2,
      jsonb_build_object('source',CASE WHEN ordinal=13 THEN 'admin' ELSE 'profile_update' END,
        'competitorIds',ids_json,'coachId',other_coach,'onlyActive',false));
  END LOOP;
  PERFORM set_config('coach_b3s.ids', ids::text, true);
END;
$fixture$;

CREATE FUNCTION pg_temp.reject_profile_onboarding_disclosure_fixture()
RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  IF current_setting('coach_b3s.reject_disclosure', true) = 'true'
    AND NEW.action = 'data_disclosed_game_platform'
  THEN RAISE EXCEPTION 'Synthetic disclosure rejection'; END IF;
  RETURN NEW;
END;
$trigger$;
CREATE TRIGGER b3s_reject_profile_onboarding_disclosure_fixture BEFORE INSERT ON public.activity_logs
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_profile_onboarding_disclosure_fixture();

SET LOCAL ROLE coach_app;
DO $direct$
DECLARE ids constant uuid[] := current_setting('coach_b3s.ids')::uuid[];
BEGIN
  BEGIN
    PERFORM public.read_profile_onboarding_job(ids[7],2);
    RAISE EXCEPTION 'A non-gateway session reached profile onboarding';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Profile onboarding claim denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  ids constant uuid[] := current_setting('coach_b3s.ids')::uuid[];
  attempt record;
  receipt jsonb;
  checked boolean;
  personal constant text := 'personal@b3s.fixture.invalid';
BEGIN
  FOR attempt IN SELECT * FROM (VALUES (ids[7],1), (ids[8],2), (ids[9],2),
    (ids[10],2), (ids[11],2), (ids[12],2), (ids[13],2), (ids[17],2), (NULL::uuid,2)
  ) AS claims(id,number) LOOP
    BEGIN
      PERFORM public.read_profile_onboarding_job(attempt.id,attempt.number);
      RAISE EXCEPTION 'Invalid job reached profile onboarding';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM <> 'Profile onboarding claim denied' THEN RAISE; END IF;
    END;
  END LOOP;

  -- All writes independently recheck the active attempt.
  FOR attempt IN SELECT * FROM (VALUES
    ('record_profile_onboarding_coach','10,NULL,''approved'''),
    ('complete_profile_onboarding_job','11,NULL,''approved'',NULL,NULL'),
    ('record_profile_onboarding_failure','''provider_failed''')
  ) AS operations(name,args) LOOP
    BEGIN
      EXECUTE format('SELECT public.%I($1,1,%s)', attempt.name, attempt.args) USING ids[7];
      RAISE EXCEPTION 'Stale attempt reached a profile onboarding write';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM <> 'Profile onboarding claim denied' THEN RAISE; END IF;
    END;
  END LOOP;

  IF public.read_profile_onboarding_job(ids[14],2) IS DISTINCT FROM '{"outcome":"requires_profile"}'::jsonb
  THEN RAISE EXCEPTION 'Ineligible competitor returned a provider payload'; END IF;
  receipt := public.read_profile_onboarding_job(ids[7],2);
  IF receipt IS DISTINCT FROM jsonb_build_object('outcome','ready','coachBinding',NULL,
    'competitor',jsonb_build_object('id',ids[3],'first_name','Fixture','last_name','3',
      'email_school','school-3@b3s.fixture.invalid','email_personal',personal,'grade','12','division','high_school',
      'syned_school_id','Example School','syned_region_id','high_school'),
    'coach',jsonb_build_object('id',ids[1],'first_name','Fixture','last_name','Coach','full_name','Fixture Coach',
      'email','coach@b3s.fixture.invalid','school_name','Example School','division',receipt->'coach'->'division'))
  THEN RAISE EXCEPTION 'Scoped provider receipt shape or values changed'; END IF;

  BEGIN
    PERFORM public.record_profile_onboarding_coach(ids[7],2,0,NULL,'approved');
    RAISE EXCEPTION 'Invalid provider ID reached a profile onboarding write';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Invalid profile onboarding provider result' THEN RAISE; END IF;
  END;
  IF public.record_profile_onboarding_coach(ids[7],2,100,'fixture-coach','pending') IS DISTINCT FROM true
    OR public.read_profile_onboarding_job(ids[7],2)->>'coachBinding' IS NOT NULL
  THEN RAISE EXCEPTION 'An unready coach mapping was admitted'; END IF;
  IF public.record_profile_onboarding_coach(ids[7],2,100,'fixture-coach','approved') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Provider-confirmed coach mapping failed'; END IF;
  receipt := public.read_profile_onboarding_job(ids[7],2);
  IF receipt->>'coachBinding' IS DISTINCT FROM ids[1]::text OR receipt->'coach' IS DISTINCT FROM 'null'::jsonb
  THEN RAISE EXCEPTION 'Existing coach mapping did not remove coach personal fields'; END IF;

  BEGIN
    PERFORM public.complete_profile_onboarding_job(ids[7],2,101,'fixture-user','approved','old@fixture.invalid',ids[1]::text);
    RAISE EXCEPTION 'A stale email observation reached the commit';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'Profile onboarding inputs changed' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.complete_profile_onboarding_job(ids[7],2,101,'fixture-user','approved',personal,ids[2]::text);
    RAISE EXCEPTION 'A stale coach observation reached the commit';
  EXCEPTION WHEN object_not_in_prerequisite_state THEN
    IF SQLERRM <> 'Profile onboarding inputs changed' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.record_profile_onboarding_failure(ids[7],2,'arbitrary provider detail');
    RAISE EXCEPTION 'Arbitrary provider error reached the database';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Invalid profile onboarding failure category' THEN RAISE; END IF;
  END;

  IF public.record_profile_onboarding_failure(ids[7],2,'missing_email') IS DISTINCT FROM true
    OR public.record_profile_onboarding_failure(ids[16],2,'provider_failed') IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Fixed failure category did not write'; END IF;
  IF public.complete_profile_onboarding_job(ids[7],2,101,'fixture-user','approved',personal,ids[1]::text) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Profile onboarding did not complete'; END IF;
  IF public.complete_profile_onboarding_job(ids[7],2,101,'fixture-user','approved',personal,ids[1]::text) IS DISTINCT FROM false
    OR public.record_profile_onboarding_failure(ids[7],2,'provider_failed') IS DISTINCT FROM false
    OR public.read_profile_onboarding_job(ids[7],2) IS DISTINCT FROM '{"outcome":"already_synced"}'::jsonb
  THEN RAISE EXCEPTION 'A repeated or late update reached a successful competitor'; END IF;
  IF public.complete_profile_onboarding_job(ids[15],2,102,NULL,'user_created',
    'school-5@b3s.fixture.invalid',ids[1]::text) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Onboarding with existing stats did not complete'; END IF;

  PERFORM set_config('coach_b3s.reject_disclosure','true',true);
  BEGIN
    checked := public.complete_profile_onboarding_job(ids[16],2,103,NULL,'approved',
      'school-6@b3s.fixture.invalid',ids[1]::text);
    RAISE EXCEPTION 'Profile onboarding swallowed a disclosure insert failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Synthetic disclosure rejection' THEN RAISE; END IF;
  END;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
DECLARE ids constant uuid[] := current_setting('coach_b3s.ids')::uuid[];
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitors WHERE id=ids[3] AND game_platform_id=ids[3]::text
    AND status='in_the_game_not_compliant' AND game_platform_onboarding_email='personal@b3s.fixture.invalid'
    AND game_platform_sync_error IS NULL AND game_platform_synced_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE competitor_id=ids[3]
      AND metactf_role='user' AND synced_user_id=ids[3]::text AND metactf_user_id=101
      AND status='approved' AND metactf_username='fixture-user' AND sync_error IS NULL)
    OR NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE coach_id=ids[1]
      AND metactf_role='coach' AND synced_user_id=ids[1]::text AND metactf_user_id=100
      AND status='approved' AND metactf_username='fixture-coach')
  THEN RAISE EXCEPTION 'Successful mapping or status values changed'; END IF;

  IF (SELECT count(*) FROM public.game_platform_stats WHERE competitor_id=ids[3]) <> 1
    OR NOT EXISTS (SELECT FROM public.game_platform_stats WHERE competitor_id=ids[3]
      AND challenges_completed=0 AND monthly_ctf_challenges=0 AND total_score=0)
    OR (SELECT count(*) FROM public.game_platform_stats WHERE competitor_id=ids[5]) <> 1
    OR NOT EXISTS (SELECT FROM public.game_platform_stats WHERE competitor_id=ids[5]
      AND challenges_completed=17 AND total_score=91)
  THEN RAISE EXCEPTION 'Initial stats were missing, overwritten or duplicated'; END IF;

  IF (SELECT count(*) FROM public.activity_logs WHERE entity_id=ids[3]
      AND action='data_disclosed_game_platform') <> 1
    OR NOT EXISTS (SELECT FROM public.activity_logs WHERE entity_id=ids[3]
      AND user_id IS NULL AND entity_type='competitor' AND action='data_disclosed_game_platform'
      AND metadata->>'disclosed_to'='MetaCTF Game Platform'
      AND metadata->'data_fields' @> '["email_personal"]' AND metadata->'data_fields' ? 'grade'
      AND metadata->'data_fields' ? 'division' AND metadata->>'disclosure_date' IS NOT NULL
      AND NOT metadata->'data_fields' ? 'email_school')
    OR NOT EXISTS (SELECT FROM public.activity_logs WHERE entity_id=ids[5]
      AND user_id IS NULL AND action='data_disclosed_game_platform' AND metadata->'data_fields' ? 'email_school')
  THEN RAISE EXCEPTION 'FERPA disclosure state is wrong'; END IF;

  IF EXISTS (SELECT FROM public.activity_logs WHERE entity_id=ids[6])
    OR EXISTS (SELECT FROM public.game_platform_stats WHERE competitor_id=ids[6])
    OR NOT EXISTS (SELECT FROM public.competitors WHERE id=ids[6] AND status='profile' AND game_platform_id IS NULL
      AND game_platform_synced_at IS NULL AND game_platform_sync_error='Profile Game Platform onboarding failed')
    OR NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE competitor_id=ids[6] AND status='error'
      AND synced_user_id IS NULL AND sync_error='Profile Game Platform onboarding failed')
  THEN RAISE EXCEPTION 'Atomic onboarding rollback or fixed failure state differs'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
