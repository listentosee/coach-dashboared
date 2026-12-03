-- Catalog-only by default. Behavior assertions require a marked disposable database
-- and roll back all synthetic users, messages, alert rows, and jobs.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.message_queue_admin_alerts(uuid,uuid)'::regprocedure;
  subject name;
  queue regclass := 'public.admin_alert_queue'::regclass;
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
      AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'boolean'::regtype
      AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
  ) OR (SELECT count(*) FROM pg_proc
    WHERE pronamespace = 'public'::regnamespace AND proname = 'message_queue_admin_alerts') <> 1
  THEN RAISE EXCEPTION 'Message alert queue routine identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_app'::regrole)
      OR (acl.grantee = 'coach_app'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'Message alert queue direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_app')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'Message alert queue effective ACL differs'; END IF;
  END LOOP;

  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, queue, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, queue, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'A workload has direct admin alert queue privileges'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3m_local_fixture}
\if :b3m_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(101, 115) n);
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3m message admin alert fixture'
  THEN RAISE EXCEPTION 'Message alert queue behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) SELECT ids[n] FROM generate_series(1, 5) n;
  INSERT INTO public.profiles(id, email, role, full_name, first_name, last_name, school_name)
  SELECT ids[n], ids[n] || '@test.invalid', (CASE WHEN n = 2 THEN 'coach' ELSE 'admin' END)::public.user_role,
    'Fixture User', 'Fixture', 'User', 'Fixture' FROM generate_series(1, 5) n;
  INSERT INTO public.conversations(id, type, created_by)
    VALUES (ids[6], 'group', ids[1]), (ids[7], 'group', ids[1]);
  INSERT INTO public.conversation_members(conversation_id, user_id)
    VALUES (ids[6], ids[1]), (ids[6], ids[2]), (ids[6], ids[3]), (ids[6], ids[4]),
      (ids[7], ids[1]), (ids[7], ids[2]);
  INSERT INTO public.messages(id, conversation_id, sender_id, body, high_priority)
    VALUES (ids[8], ids[6], ids[1], 'Synthetic priority message', true),
      (ids[9], ids[7], ids[1], 'Synthetic message without eligible recipients', false),
      (ids[10], ids[6], ids[2], 'Synthetic coach message', false);
  INSERT INTO public.admin_alert_queue(id, recipient_id, message_id, created_at)
    VALUES (ids[11], ids[3], ids[8], '2026-01-01 00:00:00+00');
  PERFORM set_config('coach_b3m.ids', ids::text, true);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
DECLARE
  ids constant uuid[] := current_setting('coach_b3m.ids')::uuid[];
BEGIN
  BEGIN
    PERFORM public.message_queue_admin_alerts(ids[1],ids[8]);
    RAISE EXCEPTION 'A non-gateway session reached the queue routine';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Message alert queue scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $gateway$
DECLARE
  ids constant uuid[] := current_setting('coach_b3m.ids')::uuid[];
  invalid record;
  job jsonb;
BEGIN
  FOR invalid IN SELECT * FROM (VALUES
    (ids[2], ids[8]), (ids[1], ids[12]), (NULL::uuid, ids[8]), (ids[1], NULL::uuid)
  ) AS attempts(actor_id, message_id) LOOP
    BEGIN
      PERFORM public.message_queue_admin_alerts(invalid.actor_id, invalid.message_id);
      RAISE EXCEPTION 'An invalid actor/message pair reached the queue';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Message alert queue scope denied' THEN RAISE; END IF;
    END;
  END LOOP;

  IF public.message_queue_admin_alerts(ids[1],ids[8]) IS DISTINCT FROM true
    OR public.message_queue_admin_alerts(ids[1],ids[9]) IS DISTINCT FROM false
    OR public.message_queue_admin_alerts(ids[2],ids[10]) IS DISTINCT FROM true
    OR public.message_queue_admin_alerts(ids[1],ids[8]) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'Message alert queue boolean differs'; END IF;

  job := public.job_enqueue_alert(ids[1],ids[8]);
  IF job->>'id' IS NULL OR job->>'status' IS DISTINCT FROM 'pending'
  THEN RAISE EXCEPTION 'Existing high-priority job rejected newly queued recipients'; END IF;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
DECLARE
  ids constant uuid[] := current_setting('coach_b3m.ids')::uuid[];
BEGIN
  IF (SELECT array_agg(recipient_id ORDER BY recipient_id) FROM public.admin_alert_queue
      WHERE message_id = ids[8]) IS DISTINCT FROM ARRAY[ids[3],ids[4]]
    OR EXISTS (SELECT FROM public.admin_alert_queue WHERE message_id = ids[9])
    OR (SELECT array_agg(recipient_id ORDER BY recipient_id) FROM public.admin_alert_queue
      WHERE message_id = ids[10]) IS DISTINCT FROM ARRAY[ids[1],ids[3],ids[4]]
    OR NOT EXISTS (SELECT FROM public.admin_alert_queue WHERE id = ids[11]
      AND message_id = ids[8] AND recipient_id = ids[3] AND created_at = '2026-01-01 00:00:00+00')
  THEN RAISE EXCEPTION 'Message alert queue selected the wrong recipients or rewrote an existing row'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
