-- Catalog-only by default. Behavioral checks use a marked disposable database
-- and roll back every synthetic profile and competitor.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.email_conflict_indexes(uuid,text[],uuid[],uuid[])'::regprocedure;
  subject name;
  relation regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'integer[]'::regtype
      AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'email_conflict_indexes') <> 1
  THEN RAISE EXCEPTION 'Email conflict lookup identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
      OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'Email conflict lookup direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
  LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'Email conflict lookup effective ACL differs'; END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    FOREACH relation IN ARRAY ARRAY['public.profiles'::regclass, 'public.competitors'::regclass] LOOP
      IF has_any_column_privilege(subject, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(subject, relation, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      THEN RAISE EXCEPTION 'A workload has direct profile or competitor privileges'; END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3l_local_fixture}
\if :b3l_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000091';
  coach_id constant uuid := 'b3a00000-0000-4000-8000-000000000092';
  other_id constant uuid := 'b3a00000-0000-4000-8000-000000000093';
  missing_profile constant uuid := 'b3a00000-0000-4000-8000-000000000094';
  own_competitor constant uuid := 'b3a00000-0000-4000-8000-000000000095';
  other_competitor constant uuid := 'b3a00000-0000-4000-8000-000000000096';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3l email conflict assertion fixture'
  THEN RAISE EXCEPTION 'Email conflict behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id), (other_id), (missing_profile);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_id,'Admin@b3l.fixture.invalid','admin','Fixture Admin','Fixture','Admin','Fixture'),
    (coach_id,' Coach@b3l.fixture.invalid ','coach','Fixture Coach','Fixture','Coach','Fixture'),
    (other_id,'Other@b3l.fixture.invalid','coach','Fixture Other','Fixture','Other','Fixture');
  INSERT INTO public.competitors (id,coach_id,first_name,last_name,email_school,email_personal)
  VALUES (own_competitor,coach_id,'Fixture','Own',' Own.School@b3l.fixture.invalid ','Own.Personal@b3l.fixture.invalid'),
    (other_competitor,other_id,'Fixture','Other','Other.School@b3l.fixture.invalid','Other.Personal@b3l.fixture.invalid');

  PERFORM set_config('coach_b3l.admin', admin_id::text, true);
  PERFORM set_config('coach_b3l.coach', coach_id::text, true);
  PERFORM set_config('coach_b3l.other', other_id::text, true);
  PERFORM set_config('coach_b3l.missing_profile', missing_profile::text, true);
  PERFORM set_config('coach_b3l.own_competitor', own_competitor::text, true);
  PERFORM set_config('coach_b3l.other_competitor', other_competitor::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.email_conflict_indexes(current_setting('coach_b3l.coach')::uuid,
      ARRAY['fresh@b3l.fixture.invalid'], ARRAY[]::uuid[], ARRAY[]::uuid[]);
    RAISE EXCEPTION 'A non-gateway connection reached email lookup';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Email conflict scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  admin_id constant uuid := current_setting('coach_b3l.admin')::uuid;
  coach_id constant uuid := current_setting('coach_b3l.coach')::uuid;
  other_id constant uuid := current_setting('coach_b3l.other')::uuid;
  own_competitor constant uuid := current_setting('coach_b3l.own_competitor')::uuid;
  other_competitor constant uuid := current_setting('coach_b3l.other_competitor')::uuid;
  empty_ids constant uuid[] := ARRAY[]::uuid[];
  invalid record;
BEGIN
  IF public.email_conflict_indexes(coach_id,
      ARRAY['  COACH@b3l.fixture.invalid  ','fresh@b3l.fixture.invalid'], empty_ids, empty_ids) IS DISTINCT FROM ARRAY[0]
    OR public.email_conflict_indexes(coach_id,
      ARRAY['Other.School@b3l.fixture.invalid','other.personal@b3l.fixture.invalid'], empty_ids, empty_ids) IS DISTINCT FROM ARRAY[0,1]
    OR public.email_conflict_indexes(coach_id,
      ARRAY['OTHER@b3l.fixture.invalid','other@b3l.fixture.invalid'], empty_ids, empty_ids) IS DISTINCT FROM ARRAY[0,1]
    OR public.email_conflict_indexes(coach_id,
      ARRAY['fresh@b3l.fixture.invalid'], empty_ids, empty_ids) IS DISTINCT FROM ARRAY[]::integer[]
  THEN RAISE EXCEPTION 'Email conflict indexes differ for normalized input or positions'; END IF;

  IF public.email_conflict_indexes(coach_id,
      ARRAY['coach@b3l.fixture.invalid','other@b3l.fixture.invalid'], ARRAY[coach_id,other_id], empty_ids) IS DISTINCT FROM ARRAY[1]
    OR public.email_conflict_indexes(coach_id,
      ARRAY['own.school@b3l.fixture.invalid','other.personal@b3l.fixture.invalid'], empty_ids,
      ARRAY[own_competitor,other_competitor]) IS DISTINCT FROM ARRAY[1]
    OR public.email_conflict_indexes(admin_id,
      ARRAY['admin@b3l.fixture.invalid','other@b3l.fixture.invalid'], ARRAY[admin_id,other_id], empty_ids) IS DISTINCT FROM ARRAY[1]
    OR public.email_conflict_indexes(admin_id,
      ARRAY['other.personal@b3l.fixture.invalid'], empty_ids, ARRAY[other_competitor]) IS DISTINCT FROM ARRAY[]::integer[]
  THEN RAISE EXCEPTION 'Email conflict exclusions escaped the current actor scope'; END IF;

  BEGIN
    PERFORM public.email_conflict_indexes(current_setting('coach_b3l.missing_profile')::uuid,
      ARRAY[' fresh@b3l.fixture.invalid '], empty_ids, empty_ids);
    RAISE EXCEPTION 'An actor without a profile reached email lookup';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Email conflict scope denied' THEN RAISE; END IF;
  END;

  FOR invalid IN SELECT * FROM (VALUES
    (NULL::text[], empty_ids, empty_ids),
    (ARRAY[]::text[], empty_ids, empty_ids),
    (ARRAY['first','second','third'], empty_ids, empty_ids),
    (ARRAY[repeat('e',255)], empty_ids, empty_ids),
    (ARRAY[NULL::text], empty_ids, empty_ids),
    (ARRAY['   '], empty_ids, empty_ids),
    (ARRAY[['nested','input']], empty_ids, empty_ids),
    (ARRAY['address'], ARRAY[NULL::uuid], empty_ids),
    (ARRAY['address'], empty_ids, ARRAY[NULL::uuid]),
    (ARRAY['address'], ARRAY[[coach_id,other_id]], empty_ids),
    (ARRAY['address'], empty_ids, ARRAY[[own_competitor,other_competitor]]),
    (ARRAY['address'], empty_ids, ARRAY[own_competitor,other_competitor,coach_id])
  ) inputs(emails, profiles, competitors) LOOP
    BEGIN
      PERFORM public.email_conflict_indexes(coach_id, invalid.emails, invalid.profiles, invalid.competitors);
      RAISE EXCEPTION 'Email conflict lookup accepted malformed arrays';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM 'Invalid email conflict inputs' THEN RAISE; END IF;
    END;
  END LOOP;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
ROLLBACK;
\endif
\endif
