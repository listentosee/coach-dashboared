-- Catalog-only by default. Link behavior uses a marked disposable database
-- and rolls back every synthetic competitor and profile.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.active_competitor_profile_id(text)'::regprocedure;
  subject name;
  competitors regclass := 'public.competitors'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'uuid'::regtype
      AND p.provolatile = 's' AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'active_competitor_profile_id') <> 1
  THEN RAISE EXCEPTION 'Profile link lookup identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
      OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'Profile link lookup direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'Profile link lookup effective ACL differs'; END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, competitors, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, competitors, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A workload has direct competitor privileges'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3o_local_fixture}
\if :b3o_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(131,138) n);
  generated text;
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3o profile link fixture'
  THEN RAISE EXCEPTION 'Profile link behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'fixture@b3o.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name)
    SELECT ids[n],ids[1],'Fixture',n::text FROM generate_series(2,8) n;
  SELECT profile_update_token INTO generated FROM public.competitors WHERE id = ids[2];
  IF generated IS NULL OR length(generated) <> 64 OR generated COLLATE pg_catalog."C" !~ '^[0-9a-f]{64}$'
  THEN RAISE EXCEPTION 'Existing profile link generator shape differs'; END IF;

  UPDATE public.competitors AS competitor
    SET profile_update_token = fixture.token, profile_update_token_expires = fixture.expires
  FROM (VALUES
    (ids[2], repeat('a',64), statement_timestamp() + interval '1 hour'),
    (ids[3], repeat('b',64), statement_timestamp() - interval '1 hour'),
    (ids[4], repeat('c',64), NULL::timestamptz),
    (ids[5], NULL::text, NULL::timestamptz),
    (ids[6], repeat('A',64), statement_timestamp() + interval '1 hour'),
    (ids[7], repeat('a',63), statement_timestamp() + interval '1 hour'),
    (ids[8], repeat('é',64), statement_timestamp() + interval '1 hour')
  ) AS fixture(id, token, expires) WHERE competitor.id = fixture.id;
  PERFORM set_config('coach_b3o.active_id', ids[2]::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.active_competitor_profile_id(repeat('a',64));
    RAISE EXCEPTION 'A non-gateway connection reached profile link lookup';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Profile link lookup scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  active_id constant uuid := current_setting('coach_b3o.active_id')::uuid;
  invalid text;
BEGIN
  IF public.active_competitor_profile_id(repeat('a',64)) IS DISTINCT FROM active_id
    OR public.active_competitor_profile_id(repeat('a',64)) IS DISTINCT FROM active_id
  THEN RAISE EXCEPTION 'Active profile link failed or was consumed by a read'; END IF;

  FOREACH invalid IN ARRAY ARRAY[
    NULL, '', repeat('b',64), repeat('c',64), repeat('d',64),
    repeat('A',64), repeat('a',63), repeat('a',65), repeat('é',64), repeat('a',64) || chr(10)
  ]::text[] LOOP
    IF public.active_competitor_profile_id(invalid) IS NOT NULL
    THEN RAISE EXCEPTION 'An inactive or malformed profile link returned an ID'; END IF;
  END LOOP;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitors
    WHERE id = current_setting('coach_b3o.active_id')::uuid
      AND profile_update_token = repeat('a',64)
      AND profile_update_token_expires > statement_timestamp())
  THEN RAISE EXCEPTION 'Profile link lookup modified the active link'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
