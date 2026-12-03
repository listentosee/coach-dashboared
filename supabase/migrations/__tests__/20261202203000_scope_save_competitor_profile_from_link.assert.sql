-- Catalog-only by default. Link behavior uses a marked disposable database
-- and rolls back every synthetic competitor and profile.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.save_competitor_profile_from_link(text,jsonb,text,boolean)'::regprocedure;
  subject name;
  competitors regclass := 'public.competitors'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'text'::regtype
      AND p.provolatile = 'v' AND NOT p.proretset AND p.proconfig = ARRAY['search_path=pg_catalog, public, pg_temp']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'save_competitor_profile_from_link') <> 1
  THEN RAISE EXCEPTION 'Profile link save identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
      OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'Profile link save direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'Profile link save effective ACL differs'; END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, competitors, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, competitors, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A workload has direct competitor privileges'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3q_local_fixture}
\if :b3q_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(151,160) n);
  changes jsonb := '{"grade":"12","gender":"fixture","race":"fixture","ethnicity":"fixture",
    "years_competing":2,"level_of_technology":"pc","email_personal":"own-school@example.invalid",
    "parent_name":"Fixture Parent","parent_email":"new-parent@example.invalid"}';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3q profile save fixture'
  THEN RAISE EXCEPTION 'Profile save behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]),(ids[2]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'fixture@b3q.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture'),
      (ids[2],' Profile-Conflict@Example.Invalid ','coach','Fixture Other','Fixture','Other','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name)
    SELECT ids[n],CASE WHEN n = 8 THEN ids[2] ELSE ids[1] END,'Fixture',n::text FROM generate_series(3,9) n;
  UPDATE public.competitors AS competitor
    SET profile_update_token = fixture.token, profile_update_token_expires = fixture.expires,
      parent_email = ' Old-Parent@Example.Invalid ', parent_email_is_valid = false,
      parent_email_validated_at = '2026-01-01T00:00:00Z', parent_email_invalid_reason = 'fixture prior state',
      status = fixture.status
  FROM (VALUES
    (ids[3],repeat('a',64),statement_timestamp()+interval '1 hour','pending'),
    (ids[4],repeat('b',64),statement_timestamp()-interval '1 hour','pending'),
    (ids[5],repeat('c',64),NULL::timestamptz,'pending'),
    (ids[6],repeat('d',64),statement_timestamp()+interval '1 hour','profile'),
    (ids[7],repeat('e',64),statement_timestamp()+interval '1 hour','pending'),
    (ids[9],repeat('f',64),statement_timestamp()+interval '1 hour','profile')
  ) AS fixture(id,token,expires,status) WHERE competitor.id = fixture.id;
  UPDATE public.competitors SET email_school = 'own-school@example.invalid' WHERE id = ids[3];
  UPDATE public.competitors SET email_school = ' School-Conflict@Example.Invalid ',
    email_personal = ' Personal-Conflict@Example.Invalid ' WHERE id = ids[8];

  PERFORM set_config('coach_b3q.ids', ids::text, true);
  PERFORM set_config('coach_b3q.changes', changes::text, true);
END;
$fixture$;

CREATE FUNCTION pg_temp.reject_profile_onboarding_fixture()
RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  IF current_setting('coach_b3q.reject_enqueue', true) = 'true'
    AND NEW.task_type = 'game_platform_onboard_competitors' AND NEW.payload->>'source' = 'profile_update'
  THEN RAISE EXCEPTION 'Synthetic enqueue rejection'; END IF;
  RETURN NEW;
END;
$trigger$;
CREATE TRIGGER b3q_reject_profile_onboarding_fixture BEFORE INSERT ON public.job_queue
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_profile_onboarding_fixture();

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.save_competitor_profile_from_link(repeat('a',64),current_setting('coach_b3q.changes')::jsonb,NULL,false);
    RAISE EXCEPTION 'A non-gateway connection reached profile save';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Profile link save scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  changes constant jsonb := current_setting('coach_b3q.changes')::jsonb;
  observed constant text := 'OLD-PARENT@EXAMPLE.INVALID';
  attempt text;
  invalid jsonb;
BEGIN
  FOREACH attempt IN ARRAY ARRAY[NULL, '', repeat('b',64), repeat('c',64), repeat('A',64), repeat('9',64)]::text[] LOOP
    IF public.save_competitor_profile_from_link(attempt,changes,observed,false) IS DISTINCT FROM 'link_invalid'
    THEN RAISE EXCEPTION 'An inactive or malformed link reached the update'; END IF;
  END LOOP;

  IF public.save_competitor_profile_from_link(repeat('a',64),changes,NULL,true) IS DISTINCT FROM 'profile_changed'
  THEN RAISE EXCEPTION 'A stale parent observation reached the update'; END IF;

  FOREACH attempt IN ARRAY ARRAY['profile-conflict@example.invalid','school-conflict@example.invalid','personal-conflict@example.invalid'] LOOP
    IF public.save_competitor_profile_from_link(repeat('a',64),
      jsonb_set(changes,'{email_personal}',to_jsonb(attempt)),observed,true) IS DISTINCT FROM 'email_conflict'
    THEN RAISE EXCEPTION 'A normalized email conflict was missed'; END IF;
  END LOOP;

  FOREACH invalid IN ARRAY ARRAY[
    changes || '{"coach_id":"fixture-private"}'::jsonb, changes - 'gender',
    changes || '{"gender":" "}'::jsonb, changes || '{"years_competing":1.5}'::jsonb,
    changes || '{"years_competing":21}'::jsonb, changes || '{"parent_email":[]}'::jsonb,
    jsonb_set(changes,'{parent_name}',to_jsonb(repeat('x',201)))
  ] LOOP
    BEGIN
      PERFORM public.save_competitor_profile_from_link(repeat('a',64),invalid,observed,true);
      RAISE EXCEPTION 'Invalid profile details reached the update';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM 'Invalid profile details' THEN RAISE; END IF;
    END;
  END LOOP;

  IF public.save_competitor_profile_from_link(repeat('a',64),changes,observed,true) IS DISTINCT FROM 'updated'
    OR public.save_competitor_profile_from_link(repeat('a',64),changes,observed,true) IS DISTINCT FROM 'link_invalid'
  THEN RAISE EXCEPTION 'Profile save did not consume the link exactly once'; END IF;

  IF public.save_competitor_profile_from_link(repeat('d',64),changes ||
    '{"email_personal":null,"parent_email":"old-parent@example.invalid"}'::jsonb,observed,false) IS DISTINCT FROM 'updated'
    OR public.save_competitor_profile_from_link(repeat('f',64),changes ||
    '{"email_personal":null}'::jsonb,observed,false) IS DISTINCT FROM 'updated'
  THEN RAISE EXCEPTION 'Already-profile saves returned the wrong outcome'; END IF;

  PERFORM set_config('coach_b3q.reject_enqueue','true',true);
  BEGIN
    PERFORM public.save_competitor_profile_from_link(repeat('e',64),changes ||
      '{"email_personal":null}'::jsonb,observed,true);
    RAISE EXCEPTION 'Profile save ignored the enqueue failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'Synthetic enqueue rejection' THEN RAISE; END IF;
  END;
  IF public.read_competitor_profile_for_update(repeat('e',64)) IS NULL
  THEN RAISE EXCEPTION 'The link was lost after enqueue failure'; END IF;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
DECLARE
  ids constant uuid[] := current_setting('coach_b3q.ids')::uuid[];
  queued jsonb;
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[3] AND coach_id = ids[1]
    AND first_name = 'Fixture' AND last_name = '3' AND grade = '12' AND years_competing = 2
    AND email_school = 'own-school@example.invalid' AND email_personal = 'own-school@example.invalid'
    AND parent_email = 'new-parent@example.invalid' AND parent_email_is_valid IS TRUE
    AND parent_email_validated_at IS NOT NULL AND parent_email_invalid_reason IS NULL
    AND status = 'profile' AND profile_update_token IS NULL AND profile_update_token_expires IS NULL)
  THEN RAISE EXCEPTION 'Saved row has incorrect scope, editable fields or link state'; END IF;

  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[6] AND profile_update_token IS NULL
    AND parent_email = 'old-parent@example.invalid' AND parent_email_is_valid IS FALSE
    AND parent_email_validated_at = '2026-01-01T00:00:00Z' AND parent_email_invalid_reason = 'fixture prior state')
    OR NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[9] AND profile_update_token IS NULL
      AND parent_email = 'new-parent@example.invalid' AND parent_email_is_valid IS NULL
      AND parent_email_validated_at IS NULL AND parent_email_invalid_reason IS NULL)
  THEN RAISE EXCEPTION 'Parent verification fields did not preserve or reset correctly'; END IF;

  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[7] AND grade IS NULL AND email_personal IS NULL
    AND status = 'pending' AND parent_email = ' Old-Parent@Example.Invalid ' AND parent_email_is_valid IS FALSE
    AND profile_update_token = repeat('e',64) AND profile_update_token_expires > statement_timestamp())
  THEN RAISE EXCEPTION 'The rejected enqueue did not roll back the entire profile save'; END IF;

  SELECT payload INTO queued FROM public.job_queue
    WHERE task_type = 'game_platform_onboard_competitors' AND payload->>'source' = 'profile_update';
  IF queued IS DISTINCT FROM jsonb_build_object('competitorIds',ARRAY[ids[3]],'coachId',ids[1],
      'onlyActive',false,'source','profile_update')
    OR (SELECT count(*) FROM public.job_queue WHERE task_type = 'game_platform_onboard_competitors'
        AND payload->>'source' = 'profile_update' AND status = 'pending' AND max_attempts = 5) <> 1
  THEN RAISE EXCEPTION 'Profile onboarding job scope, status or multiplicity differs'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
