-- Catalog-only by default. Reservation behavior uses a marked disposable database
-- and rolls back all synthetic rows.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure;
  subject name;
  queue regclass := 'participation_security.pending_sends'::regclass;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_class WHERE oid = queue AND relowner = 'postgres'::regrole AND relrowsecurity)
    OR EXISTS (SELECT FROM pg_policy WHERE polrelid = queue)
    OR EXISTS (SELECT FROM pg_attribute WHERE attrelid = queue AND NOT attisdropped
      AND attname IN ('handle','profile_update_token'))
  THEN RAISE EXCEPTION 'Participation reservation storage differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_schema_privilege(subject, 'participation_security', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, queue, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, queue, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A non-owner role has direct reservation access'; END IF;
  END LOOP;

  FOREACH routine IN ARRAY ARRAY['public.reserve_competitor_participation(text,text,text)'::regprocedure,
    'public.complete_competitor_participation(text,text)'::regprocedure,
    'public.release_competitor_participation(text)'::regprocedure] LOOP
    IF NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
        AND p.prokind = 'f' AND p.prosecdef AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
    ) THEN RAISE EXCEPTION 'Participation reservation routine identity differs'; END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Participation reservation routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3r_local_fixture}
\if :b3r_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(181,188) n);
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3r participation reservation fixture'
  THEN RAISE EXCEPTION 'Participation reservation behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]), (ids[2]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'coach@b3r.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture School'),
      (ids[2],'no-school@b3r.fixture.invalid','coach','Fixture Other','Fixture','Other','');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name)
    SELECT ids[n], CASE WHEN n=8 THEN ids[2] ELSE ids[1] END, 'Fixture', n::text FROM generate_series(3,8) n;
  UPDATE public.competitors c SET grade = CASE WHEN c.id=ids[6] THEN NULL ELSE '12' END,
    is_18_or_over = c.id <> ids[5], email_school = 'school@b3r.fixture.invalid',
    email_personal = CASE WHEN c.id=ids[4] THEN 'personal@b3r.fixture.invalid' END,
    profile_update_token = fixture.token, profile_update_token_expires = fixture.expires
  FROM (VALUES
    (ids[3],repeat('a',64),statement_timestamp()+interval '1 hour'),
    (ids[4],repeat('b',64),statement_timestamp()+interval '1 hour'),
    (ids[5],repeat('c',64),statement_timestamp()+interval '1 hour'),
    (ids[6],repeat('d',64),statement_timestamp()+interval '1 hour'),
    (ids[7],repeat('e',64),statement_timestamp()+interval '1 hour'),
    (ids[8],repeat('f',64),statement_timestamp()+interval '1 hour')
  ) AS fixture(id, token, expires) WHERE c.id=fixture.id;

  INSERT INTO public.agreements(competitor_id, provider, template_kind, request_id, status, created_at)
  VALUES (ids[7], 'zoho','adult','old-active-fixture','viewed','2026-01-01');
  INSERT INTO public.agreements(competitor_id, provider, template_kind, request_id, status, created_at)
  SELECT ids[7], 'zoho','adult','new-completed-fixture-'||n,'completed','2026-01-02' FROM generate_series(1,11) n;
  PERFORM set_config('coach_b3r.ids',ids::text,true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.reserve_competitor_participation(repeat('a',64),NULL,'fixture-template');
    RAISE EXCEPTION 'A non-gateway connection reached reservation';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Participation reservation scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $reserve$
DECLARE
  a jsonb;
  b jsonb;
BEGIN
  IF public.reserve_competitor_participation(repeat('9',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"link_invalid"}'::jsonb
    OR public.reserve_competitor_participation('invalid',NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"link_invalid"}'::jsonb
    OR public.reserve_competitor_participation(repeat('c',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"adult_required"}'::jsonb
    OR public.reserve_competitor_participation(repeat('d',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"grade_required"}'::jsonb
    OR public.reserve_competitor_participation(repeat('a',64),'invalid','fixture-template') IS DISTINCT FROM '{"outcome":"email_invalid"}'::jsonb
    OR public.reserve_competitor_participation(repeat('f',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"school_required"}'::jsonb
    OR public.reserve_competitor_participation(repeat('e',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"active_agreement"}'::jsonb
  THEN RAISE EXCEPTION 'Participation admission outcome differs'; END IF;

  a := public.reserve_competitor_participation(repeat('a',64),'override@b3r.fixture.invalid','fixture-template');
  IF a - 'handle' IS DISTINCT FROM '{"outcome":"reserved","name":"Fixture 3","grade":"12","school":"Fixture School","email":"override@b3r.fixture.invalid"}'::jsonb
    OR (a->>'handle' COLLATE pg_catalog."C" ~ '^[0-9a-f]{64}$') IS DISTINCT FROM true
    OR public.reserve_competitor_participation(repeat('a',64),NULL,'fixture-template') IS DISTINCT FROM '{"outcome":"active_agreement"}'::jsonb
  THEN RAISE EXCEPTION 'Reservation receipt or duplicate gate differs'; END IF;
  b := public.reserve_competitor_participation(repeat('b',64),NULL,'fixture-template');
  IF b->>'email' IS DISTINCT FROM 'personal@b3r.fixture.invalid' OR a->>'handle' = b->>'handle'
  THEN RAISE EXCEPTION 'Reservation address fallback or handle generation differs'; END IF;
  IF public.release_competitor_participation(repeat('9',64))
    OR public.complete_competitor_participation(repeat('9',64),'fixture-wrong-request')
    OR public.complete_competitor_participation(a->>'handle',NULL)
  THEN RAISE EXCEPTION 'An unknown handle or invalid provider receipt changed a reservation'; END IF;
  PERFORM set_config('coach_b3r.handle_a',a->>'handle',true);
  PERFORM set_config('coach_b3r.handle_b',b->>'handle',true);
END;
$reserve$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $persisted$
DECLARE
  ids constant uuid[] := current_setting('coach_b3r.ids')::uuid[];
BEGIN
  IF NOT EXISTS (SELECT FROM participation_security.pending_sends WHERE competitor_id=ids[3]
    AND handle_digest=extensions.digest(current_setting('coach_b3r.handle_a'),'sha256')
    AND expires_at BETWEEN statement_timestamp()+interval '4 minutes' AND statement_timestamp()+interval '5 minutes')
  THEN RAISE EXCEPTION 'Reservation storage did not retain only the digest and bounded expiry'; END IF;
  IF EXISTS (SELECT FROM public.agreements WHERE competitor_id IN (ids[3],ids[4]))
  THEN RAISE EXCEPTION 'An agreement placeholder was created'; END IF;

  UPDATE public.competitors SET profile_update_token=NULL, profile_update_token_expires=NULL,
    first_name='Changed after reservation' WHERE id=ids[3];
  UPDATE participation_security.pending_sends SET expires_at=statement_timestamp()-interval '1 second'
    WHERE competitor_id=ids[4];
END;
$persisted$;

CREATE FUNCTION pg_temp.reject_participation_fixture()
RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  IF current_setting('coach_b3r.reject_completion', true) = 'true'
    AND NEW.request_id = 'fixture-provider-request'
  THEN RAISE EXCEPTION 'Synthetic agreement insert rejection'; END IF;
  RETURN NEW;
END;
$trigger$;
CREATE TRIGGER b3r_reject_participation_fixture BEFORE INSERT ON public.agreements
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_participation_fixture();

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $finish$
DECLARE
  first_handle constant text := current_setting('coach_b3r.handle_a');
  expired_handle constant text := current_setting('coach_b3r.handle_b');
  next_handle text;
BEGIN
  PERFORM set_config('coach_b3r.reject_completion','true',true);
  BEGIN
    PERFORM public.complete_competitor_participation(first_handle,'fixture-provider-request');
    RAISE EXCEPTION 'Completion ignored an agreement insert failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM IS DISTINCT FROM 'Synthetic agreement insert rejection' THEN RAISE; END IF;
  END;
  PERFORM set_config('coach_b3r.reject_completion','false',true);

  IF public.complete_competitor_participation(first_handle,'fixture-provider-request') IS DISTINCT FROM true
    OR public.complete_competitor_participation(first_handle,'fixture-provider-request') IS DISTINCT FROM false
    OR public.complete_competitor_participation(expired_handle,'fixture-expired-request') IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Completion ignored one-use or expiry semantics'; END IF;

  next_handle := public.reserve_competitor_participation(repeat('b',64),NULL,'fixture-template')->>'handle';
  IF next_handle IS NULL OR next_handle=expired_handle
    OR public.release_competitor_participation(expired_handle) IS DISTINCT FROM false
    OR public.release_competitor_participation(next_handle) IS DISTINCT FROM true
    OR public.release_competitor_participation(next_handle) IS DISTINCT FROM false
    OR public.reserve_competitor_participation(repeat('b',64),NULL,'fixture-template')->>'outcome' IS DISTINCT FROM 'reserved'
  THEN RAISE EXCEPTION 'Expiry or release did not restore the ability to send'; END IF;
END;
$finish$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
DECLARE
  ids constant uuid[] := current_setting('coach_b3r.ids')::uuid[];
BEGIN
  IF EXISTS (SELECT FROM participation_security.pending_sends WHERE competitor_id=ids[3])
    OR (SELECT count(*) FROM public.agreements WHERE competitor_id=ids[3]) <> 1
    OR NOT EXISTS (SELECT FROM public.agreements WHERE competitor_id=ids[3]
      AND provider='zoho' AND template_kind='adult' AND request_id='fixture-provider-request' AND status='sent'
      AND signers='[{"role":"Participant","email":"override@b3r.fixture.invalid","name":"Fixture 3","status":"sent"}]'::jsonb
      AND metadata='{"templateId":"fixture-template","mode":"email","notes":"Please review and sign the Mayors Cup participation agreement."}'::jsonb)
    OR EXISTS (SELECT FROM public.agreements WHERE competitor_id=ids[4])
  THEN RAISE EXCEPTION 'Completed agreement scope or exact values differ'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
