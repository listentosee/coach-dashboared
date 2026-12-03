-- Catalog-only by default. The behavior branch is for a marked disposable
-- database and rolls back its synthetic digests and link records.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  rule record;
  subject name;
  link_table regclass := 'public.analytics_share_links'::regclass;
BEGIN
  IF (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace
      AND proname IN ('admin_create_analytics_share_link', 'analytics_share_link_redeem')) <> 2
  THEN RAISE EXCEPTION 'Unexpected analytics share routine overload'; END IF;

  FOR rule IN SELECT * FROM (VALUES
    ('public.admin_create_analytics_share_link(uuid,text,integer,integer)'::regprocedure,'coach_admin'::name),
    ('public.analytics_share_link_redeem(text)'::regprocedure,'coach_app'::name)
  ) reviewed(signature, allowed_role) LOOP
    IF NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = rule.signature AND p.proowner = 'postgres'::regrole
        AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'jsonb'::regtype
        AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
    ) THEN RAISE EXCEPTION 'Analytics share routine identity differs'; END IF;

    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = rule.signature AND (acl.grantor <> 'postgres'::regrole
        OR acl.grantee NOT IN ('postgres'::regrole, rule.allowed_role::regrole)
        OR (acl.grantee = rule.allowed_role::regrole AND acl.is_grantable))
    ) THEN RAISE EXCEPTION 'Analytics share routine direct ACL differs'; END IF;

    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
    LOOP
      IF has_function_privilege(subject, rule.signature, 'EXECUTE') IS DISTINCT FROM (subject = rule.allowed_role)
        OR has_function_privilege(subject, rule.signature, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Analytics share routine effective ACL differs'; END IF;
    END LOOP;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, link_table, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, link_table, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A workload has direct analytics share table privileges'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3k_local_fixture}
\if :b3k_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_id constant uuid := 'b3a00000-0000-4000-8000-000000000081';
  coach_id constant uuid := 'b3a00000-0000-4000-8000-000000000082';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3k analytics share assertion fixture'
  THEN RAISE EXCEPTION 'Analytics share behavior requires a marked disposable database'; END IF;
  IF EXISTS (SELECT FROM public.analytics_share_links) THEN
    RAISE EXCEPTION 'Analytics share behavior requires an empty fixture table';
  END IF;

  INSERT INTO auth.users (id) VALUES (admin_id), (coach_id);
  INSERT INTO public.profiles (id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_id,admin_id || '@test.invalid','admin','Fixture Admin','Fixture','Admin','Fixture'),
    (coach_id,coach_id || '@test.invalid','coach','Fixture Coach','Fixture','Coach','Fixture');

  INSERT INTO public.analytics_share_links (token,expires_at,max_uses,use_count,revoked_at,created_by)
  VALUES (repeat('a',64),now() + interval '1 day',1,0, now(),admin_id),
    (repeat('b',64),now() - interval '1 day',1,0,NULL,admin_id),
    (repeat('c',64),now() + interval '1 day',1,1,NULL,admin_id),
    (repeat('e',48),now() - interval '1 day',25,7,NULL,admin_id);

  PERFORM set_config('coach_b3k.admin', admin_id::text, true);
  PERFORM set_config('coach_b3k.coach', coach_id::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.analytics_share_link_redeem(repeat('b',64));
    RAISE EXCEPTION 'A non-gateway session reached redemption';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Analytics share redemption scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;
DO $creation$
DECLARE
  admin_id constant uuid := current_setting('coach_b3k.admin')::uuid;
  coach_id constant uuid := current_setting('coach_b3k.coach')::uuid;
  got jsonb;
  invalid record;
BEGIN
  got := public.admin_create_analytics_share_link(admin_id,repeat('d',64),2,1);
  IF got ->> 'created_by' IS DISTINCT FROM admin_id::text OR got ->> 'report_type' <> 'analytics_donor'
    OR got ->> 'max_uses' <> '1' OR got ->> 'use_count' <> '0'
    OR got ->> 'expires_at' IS NULL OR (got ->> 'expires_at')::timestamptz <= now()
    OR got ? 'token' OR got ? 'digest'
  THEN RAISE EXCEPTION 'Unexpected analytics share creation receipt'; END IF;

  BEGIN
    PERFORM public.admin_create_analytics_share_link(coach_id,repeat('f',64),1,1);
    RAISE EXCEPTION 'A non-admin actor created a share link';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Analytics share admin scope denied' THEN RAISE; END IF;
  END;

  FOR invalid IN SELECT * FROM (VALUES
    (repeat('0',48), 1, 1), (repeat('0',64), NULL::int, 1),
    (repeat('0',64), 0, 1), (repeat('0',64), 366, 1),
    (repeat('0',64), 1, NULL::int), (repeat('0',64), 1, 0), (repeat('0',64), 1, 501)
  ) inputs(digest, days, uses) LOOP
    BEGIN
      PERFORM public.admin_create_analytics_share_link(admin_id,invalid.digest,invalid.days,invalid.uses);
      RAISE EXCEPTION 'Creation accepted invalid digest or non-finite limits';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM IS DISTINCT FROM 'Invalid analytics share link settings' THEN RAISE; END IF;
    END;
  END LOOP;
END;
$creation$;
RESET ROLE;

SET LOCAL ROLE coach_app;
DO $redemption$
DECLARE
  example record;
  missing constant jsonb := '{"report_type":null,"outcome":"missing"}';
BEGIN
  IF public.analytics_share_link_redeem(repeat('f',64)) IS DISTINCT FROM missing
    OR public.analytics_share_link_redeem(repeat('e',48)) IS DISTINCT FROM missing
    OR public.analytics_share_link_redeem('invalid') IS DISTINCT FROM missing
  THEN RAISE EXCEPTION 'Unmatched, legacy and malformed inputs must have one missing response'; END IF;

  FOR example IN SELECT * FROM (VALUES
    (repeat('a',64),'revoked'), (repeat('b',64),'expired'),
    (repeat('c',64),'exhausted'), (repeat('d',64),'valid'), (repeat('d',64),'exhausted')
  ) inputs(digest, outcome) LOOP
    IF public.analytics_share_link_redeem(example.digest) IS DISTINCT FROM
      jsonb_build_object('report_type','analytics_donor','outcome',example.outcome)
    THEN RAISE EXCEPTION 'Unexpected analytics share redemption outcome'; END IF;
  END LOOP;
END;
$redemption$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $verify$
BEGIN
  IF NOT EXISTS (SELECT FROM public.analytics_share_links WHERE token = repeat('d',64)
      AND use_count = 1 AND last_used_at IS NOT NULL AND max_uses = 1)
    OR NOT EXISTS (SELECT FROM public.analytics_share_links WHERE token = repeat('e',48)
      AND use_count = 7 AND last_used_at IS NULL)
    OR (SELECT count(*) FROM public.analytics_share_links) <> 5
  THEN RAISE EXCEPTION 'The use limit or legacy row changed unexpectedly'; END IF;
END;
$verify$;
ROLLBACK;
\endif
\endif
