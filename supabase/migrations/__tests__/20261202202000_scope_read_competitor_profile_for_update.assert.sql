-- Catalog-only by default. Link behavior uses a marked disposable database
-- and rolls back every synthetic competitor and profile.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.read_competitor_profile_for_update(text)'::regprocedure;
  subject name;
  competitors regclass := 'public.competitors'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'jsonb'::regtype
      AND p.provolatile = 's' AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'read_competitor_profile_for_update') <> 1
  THEN RAISE EXCEPTION 'Profile form read identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
      OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'Profile form read direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'Profile form read effective ACL differs'; END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, competitors, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, competitors, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A workload has direct competitor privileges'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3p_local_fixture}
\if :b3p_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(141,148) n);
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3p profile form fixture'
  THEN RAISE EXCEPTION 'Profile form behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'fixture@b3p.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name)
    SELECT ids[n],ids[1],'Fixture',n::text FROM generate_series(2,8) n;

  UPDATE public.competitors AS competitor
    SET profile_update_token = fixture.token, profile_update_token_expires = fixture.expires
  FROM (VALUES
    (ids[2], repeat('a',64), statement_timestamp() + interval '1 hour'),
    (ids[3], repeat('b',64), statement_timestamp() - interval '1 hour'),
    (ids[4], repeat('c',64), NULL::timestamptz),
    (ids[5], repeat('d',64), statement_timestamp() + interval '1 hour'),
    (ids[6], repeat('A',64), statement_timestamp() + interval '1 hour'),
    (ids[7], repeat('a',63), statement_timestamp() + interval '1 hour'),
    (ids[8], NULL::text, NULL::timestamptz)
  ) AS fixture(id, token, expires) WHERE competitor.id = fixture.id;

  UPDATE public.competitors
  SET first_name = 'Fixture', last_name = 'Participant', grade = '12', gender = 'fixture-gender',
    race = 'fixture-race', ethnicity = 'fixture-ethnicity', years_competing = 2,
    level_of_technology = 'pc', is_18_or_over = false, email_personal = 'fixture@example.invalid',
    parent_name = 'Fixture Parent', parent_email = 'fixture-parent@example.invalid',
    email_school = 'excluded-school@example.invalid', game_platform_id = 'excluded-platform'
  WHERE id = ids[2];
  UPDATE public.competitors SET is_18_or_over = NULL WHERE id = ids[5];
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.read_competitor_profile_for_update(repeat('a',64));
    RAISE EXCEPTION 'A non-gateway connection reached profile form read';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Profile form read scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  invalid text;
  expected jsonb := jsonb_build_object(
    'first_name','Fixture','last_name','Participant','grade','12','gender','fixture-gender',
    'race','fixture-race','ethnicity','fixture-ethnicity','years_competing',2,
    'level_of_technology','pc','is_18_or_over',false,'email_personal','fixture@example.invalid',
    'parent_name','Fixture Parent','parent_email','fixture-parent@example.invalid'
  );
  empty_fields jsonb := jsonb_build_object(
    'first_name','Fixture','last_name','5','grade',NULL,'gender',NULL,'race',NULL,'ethnicity',NULL,
    'years_competing',NULL,'level_of_technology',NULL,'is_18_or_over',NULL,'email_personal',NULL,
    'parent_name',NULL,'parent_email',NULL
  );
BEGIN
  IF public.read_competitor_profile_for_update(repeat('a',64)) IS DISTINCT FROM expected
    OR public.read_competitor_profile_for_update(repeat('d',64)) IS DISTINCT FROM empty_fields
    OR public.read_competitor_profile_for_update(repeat('a',64)) IS DISTINCT FROM expected
  THEN RAISE EXCEPTION 'Profile form keys, types or nullable fields differ'; END IF;

  FOREACH invalid IN ARRAY ARRAY[
    NULL, '', repeat('b',64), repeat('c',64), repeat('e',64),
    repeat('A',64), repeat('a',63), repeat('a',65), repeat('é',64), repeat('a',64) || chr(10)
  ]::text[] LOOP
    IF public.read_competitor_profile_for_update(invalid) IS NOT NULL
    THEN RAISE EXCEPTION 'An inactive or malformed profile link returned form fields'; END IF;
  END LOOP;
END;
$gateway$;
ROLLBACK;
\endif
\endif
