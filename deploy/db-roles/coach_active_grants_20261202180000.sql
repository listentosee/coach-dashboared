-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 6bf1dda390457ec215dab764cce1860b4ae30767586239e730d19aeeec3fcec6
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamp with time zone,integer)')
      AND p.proowner = 'postgres'::regrole AND p.prokind = 'f' AND NOT p.prosecdef
      AND p.prorettype = 'public.job_queue'::regtype AND NOT p.proretset
      AND p.proconfig IS NULL
  ) OR EXISTS (
    SELECT FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN ('job_enqueue_roster', 'job_enqueue_admin', 'job_enqueue_alert', 'job_enqueue_child')
      AND (NOT COALESCE(p.oid = ANY(ARRAY[to_regprocedure('public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean)'), to_regprocedure('public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid)'), to_regprocedure('public.job_enqueue_alert(uuid, uuid)'), to_regprocedure('public.job_enqueue_child(uuid, integer, uuid)')]), false)
        OR p.proowner <> 'postgres'::regrole
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3c scoped job enqueue')
  )
  THEN
    RAISE EXCEPTION 'Scoped enqueue migration prerequisites do not match';
  END IF;
END;
$preflight$;

-- The existing invoker enqueue routine resolves its job_queue row type by
-- name. Keep only the trusted catalog and application schemas before pg_temp.
CREATE OR REPLACE FUNCTION public.job_enqueue_roster(
  p_actor uuid, p_coach_context uuid, p_team_id uuid, p_competitor_ids uuid[], p_bulk boolean
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $roster$
DECLARE
  caller_role text := pg_catalog.current_setting('role', true);
  actor_role text;
  admitted integer;
  task_name text;
  task_payload jsonb;
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR caller_role IS NULL OR caller_role NOT IN ('coach_app', 'coach_admin')
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  SELECT profile.role INTO actor_role FROM public.profiles profile WHERE profile.id = p_actor FOR SHARE;
  IF actor_role IS DISTINCT FROM (CASE WHEN caller_role = 'coach_app' THEN 'coach' ELSE 'admin' END)
    OR (caller_role = 'coach_app' AND p_actor IS DISTINCT FROM p_coach_context)
    OR (caller_role <> 'coach_app' AND p_bulk IS TRUE)
    OR p_bulk IS NULL
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.profiles profile WHERE profile.id = p_coach_context AND profile.role = 'coach' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  IF p_team_id IS NOT NULL THEN
    IF COALESCE(cardinality(p_competitor_ids), 0) <> 0 OR p_bulk THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    PERFORM FROM public.teams team WHERE team.id = p_team_id AND team.coach_id = p_coach_context FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    task_name := 'game_platform_onboard_coaches';
    task_payload := pg_catalog.jsonb_build_object('coachId', p_coach_context, 'source', 'manual');
  ELSE
    IF p_competitor_ids IS NULL OR cardinality(p_competitor_ids) = 0
      OR array_ndims(p_competitor_ids) IS DISTINCT FROM 1
      OR (NOT p_bulk AND cardinality(p_competitor_ids) <> 1)
    THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    SELECT count(*) INTO admitted FROM (
      SELECT competitor.id FROM public.competitors competitor
      WHERE competitor.id = ANY(p_competitor_ids) AND competitor.coach_id = p_coach_context
        AND NULLIF(competitor.game_platform_id, '') IS NULL
      ORDER BY competitor.id FOR SHARE
    ) roster;
    IF admitted <> cardinality(p_competitor_ids) THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
    task_name := 'game_platform_onboard_competitors';
    task_payload := pg_catalog.jsonb_build_object('competitorIds', p_competitor_ids, 'coachId', p_coach_context,
      'onlyActive', p_bulk, 'source', CASE WHEN p_bulk THEN 'bulk_import' ELSE 'manual' END);
    IF NOT p_bulk THEN
      task_payload := task_payload || pg_catalog.jsonb_build_object('initiatedByUserId', p_actor);
    END IF;
  END IF;

  inserted := public.job_queue_enqueue(task_name, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$roster$;

CREATE OR REPLACE FUNCTION public.job_enqueue_admin(
  p_actor uuid, p_task text, p_coach_id uuid, p_dry_run boolean, p_batch_size integer,
  p_force_all boolean, p_campaign_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $admin$
DECLARE
  task_payload jsonb;
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_admin' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.profiles profile WHERE profile.id = p_actor AND profile.role = 'admin' FOR SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  CASE p_task
    WHEN 'game_platform_sync' THEN
      IF p_batch_size IS NOT NULL OR p_force_all IS NOT NULL OR p_campaign_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE(p_dry_run, false), 'coachId', p_coach_id);
    WHEN 'game_platform_totals_sweep' THEN
      IF p_batch_size <= 0 OR p_campaign_id IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE(p_dry_run, false), 'coachId', p_coach_id,
        'batchSize', COALESCE(p_batch_size, 100), 'forceAll', COALESCE(p_force_all, false));
    WHEN 'team_image_bulk_generate' THEN
      IF p_coach_id IS NOT NULL OR p_dry_run IS NOT NULL OR p_batch_size IS NOT NULL
        OR p_force_all IS NOT NULL OR p_campaign_id IS NOT NULL
      THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('requestedBy', p_actor);
    WHEN 'competitor_announcement_dispatch' THEN
      IF p_coach_id IS NOT NULL OR p_dry_run IS NOT NULL OR p_batch_size IS NOT NULL OR p_force_all IS NOT NULL THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      PERFORM FROM public.competitor_announcement_campaigns campaign
      WHERE campaign.id = p_campaign_id AND campaign.created_by = p_actor AND campaign.status = 'pending'
      FOR UPDATE;
      IF NOT FOUND THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_payload := pg_catalog.jsonb_build_object('campaignId', p_campaign_id);
    ELSE
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END CASE;

  IF p_coach_id IS NOT NULL THEN
    PERFORM FROM public.profiles profile WHERE profile.id = p_coach_id AND profile.role = 'coach' FOR SHARE;
    IF NOT FOUND THEN
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
    END IF;
  END IF;

  IF p_task = 'competitor_announcement_dispatch' THEN
    SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
    WHERE job.task_type = p_task AND job.payload = task_payload AND job.status IN ('pending', 'running')
    ORDER BY job.created_at, job.id LIMIT 1;
    IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;
  END IF;

  inserted := public.job_queue_enqueue(p_task, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$admin$;

CREATE OR REPLACE FUNCTION public.job_enqueue_alert(p_actor uuid, p_message_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $alert$
DECLARE
  inserted public.job_queue;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  PERFORM FROM public.messages message
  JOIN public.admin_alert_queue pending ON pending.message_id = message.id
  JOIN public.profiles recipient ON recipient.id = pending.recipient_id AND recipient.role = 'admin'
  JOIN public.conversation_members member
    ON member.conversation_id = message.conversation_id AND member.user_id = pending.recipient_id
  WHERE message.id = p_message_id AND message.sender_id = p_actor AND message.high_priority IS TRUE
    AND pending.recipient_id <> p_actor
  ORDER BY pending.id LIMIT 1 FOR SHARE OF message, pending, recipient, member;
  IF NOT FOUND THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  inserted := public.job_queue_enqueue('admin_alert_dispatch',
    pg_catalog.jsonb_build_object('roles', ARRAY['admin'], 'allowSms', false, 'force', true, 'windowMinutes', 5),
    pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$alert$;

CREATE OR REPLACE FUNCTION public.job_enqueue_child(p_parent_id uuid, p_parent_attempt integer, p_target_id uuid)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $child$
DECLARE
  parent public.job_queue;
  inserted public.job_queue;
  task_name text;
  task_payload jsonb;
  selected_teams jsonb;
  explicitly_selected boolean := false;
  has_image boolean;
  requested_by uuid;
  parent_coach_id uuid;
  prior_cursor uuid;
  expected_cursor uuid;
  batch_size integer;
BEGIN
  IF session_user IS DISTINCT FROM 'authenticator'
    OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_app'
    OR p_target_id IS NULL OR p_parent_attempt IS NULL OR p_parent_attempt < 1
  THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;
  SELECT * INTO parent FROM public.job_queue job
  WHERE job.id = p_parent_id AND job.status = 'running' AND job.attempts = p_parent_attempt
  FOR UPDATE;
  IF NOT FOUND OR pg_catalog.jsonb_typeof(parent.payload) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END IF;

  CASE parent.task_type
    WHEN 'team_image_bulk_generate' THEN
      selected_teams := parent.payload -> 'teamIds';
      IF selected_teams IS NOT NULL AND selected_teams <> 'null'::jsonb THEN
        IF pg_catalog.jsonb_typeof(selected_teams) IS DISTINCT FROM 'array' OR EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements(CASE WHEN pg_catalog.jsonb_typeof(selected_teams) = 'array'
            THEN selected_teams ELSE '[]'::jsonb END) team_id(value)
          WHERE pg_catalog.jsonb_typeof(team_id.value) IS DISTINCT FROM 'string'
            OR NOT pg_catalog.pg_input_is_valid(team_id.value #>> '{}', 'uuid')
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
        explicitly_selected := pg_catalog.jsonb_array_length(selected_teams) > 0;
        IF explicitly_selected AND NOT EXISTS (
          SELECT FROM pg_catalog.jsonb_array_elements_text(selected_teams) team_id(value)
          WHERE team_id.value::uuid = p_target_id
        ) THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
      END IF;
      IF parent.payload ->> 'requestedBy' IS NOT NULL THEN
        IF pg_catalog.jsonb_typeof(parent.payload -> 'requestedBy') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'requestedBy', 'uuid')
        THEN
          RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
        END IF;
        requested_by := (parent.payload ->> 'requestedBy')::uuid;
      END IF;

      SELECT team.image_url IS NOT NULL INTO has_image FROM public.teams team
      WHERE team.id = p_target_id FOR UPDATE;
      IF NOT FOUND OR (has_image AND NOT explicitly_selected) OR EXISTS (
        SELECT FROM public.team_image_candidates candidate
        WHERE candidate.team_id = p_target_id AND candidate.status = 'pending'
      ) THEN RETURN NULL; END IF;

      task_name := 'team_image_generate';
      task_payload := pg_catalog.jsonb_build_object('teamId', p_target_id);
      IF parent.payload ? 'requestedBy' THEN
        task_payload := task_payload || pg_catalog.jsonb_build_object('requestedBy', requested_by);
      END IF;
      SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
      WHERE job.task_type = task_name AND job.payload ->> 'teamId' = p_target_id::text
        AND job.status IN ('pending', 'running')
      ORDER BY job.created_at, job.id LIMIT 1;
      IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;

    WHEN 'game_platform_totals_sweep' THEN
      IF parent.payload -> 'forceAll' IS DISTINCT FROM 'true'::jsonb
        OR (parent.payload ->> 'batchSize' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'batchSize') IS DISTINCT FROM 'number'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'batchSize', 'integer')
        ))
        OR (parent.payload ->> 'dryRun' IS NOT NULL AND pg_catalog.jsonb_typeof(parent.payload -> 'dryRun') IS DISTINCT FROM 'boolean')
        OR (parent.payload ->> 'coachId' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'coachId') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload ->> 'coachId', 'uuid')
        ))
        OR (parent.payload ->> 'cursor' IS NOT NULL AND (
          pg_catalog.jsonb_typeof(parent.payload -> 'cursor') IS DISTINCT FROM 'object'
          OR pg_catalog.jsonb_typeof(parent.payload -> 'cursor' -> 'id') IS DISTINCT FROM 'string'
          OR NOT pg_catalog.pg_input_is_valid(parent.payload -> 'cursor' ->> 'id', 'uuid')
        ))
      THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;

      batch_size := COALESCE((parent.payload ->> 'batchSize')::integer, 100);
      parent_coach_id := (parent.payload ->> 'coachId')::uuid;
      prior_cursor := (parent.payload -> 'cursor' ->> 'id')::uuid;
      -- PostgREST never returns more than 1,000 rows to the worker. A
      -- larger legacy batch can run once but cannot produce a continuation.
      IF batch_size < 1 OR batch_size > 1000 THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      SELECT competitor.id INTO expected_cursor FROM public.competitors competitor
      WHERE competitor.game_platform_id IS NOT NULL AND (parent_coach_id IS NULL OR competitor.coach_id = parent_coach_id)
        AND (prior_cursor IS NULL OR competitor.id > prior_cursor)
      ORDER BY competitor.id OFFSET batch_size - 1 LIMIT 1 FOR SHARE;
      IF p_target_id IS DISTINCT FROM expected_cursor THEN
        RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
      END IF;
      task_name := parent.task_type;
      task_payload := pg_catalog.jsonb_build_object('dryRun', COALESCE((parent.payload ->> 'dryRun')::boolean, false),
        'coachId', parent_coach_id, 'batchSize', batch_size, 'forceAll', true,
        'cursor', pg_catalog.jsonb_build_object('id', p_target_id));
      SELECT job.id, job.status INTO inserted.id, inserted.status FROM public.job_queue job
      WHERE job.task_type = task_name AND job.payload = task_payload AND job.status IN ('pending', 'running')
      ORDER BY job.created_at, job.id LIMIT 1;
      IF FOUND THEN RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status); END IF;
    ELSE
      RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Job enqueue scope denied';
  END CASE;

  inserted := public.job_queue_enqueue(task_name, task_payload, pg_catalog.now(), 5);
  RETURN pg_catalog.jsonb_build_object('id', inserted.id, 'status', inserted.status);
END;
$child$;

REVOKE ALL ON FUNCTION public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean) TO coach_admin, coach_app;
COMMENT ON FUNCTION public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean) IS 'coach-dashboard B3c scoped job enqueue';

REVOKE ALL ON FUNCTION public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid) TO coach_admin;
COMMENT ON FUNCTION public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid) IS 'coach-dashboard B3c scoped job enqueue';

REVOKE ALL ON FUNCTION public.job_enqueue_alert(uuid, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.job_enqueue_alert(uuid, uuid) TO coach_app;
COMMENT ON FUNCTION public.job_enqueue_alert(uuid, uuid) IS 'coach-dashboard B3c scoped job enqueue';

REVOKE ALL ON FUNCTION public.job_enqueue_child(uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.job_enqueue_child(uuid, integer, uuid) TO coach_app;
COMMENT ON FUNCTION public.job_enqueue_child(uuid, integer, uuid) IS 'coach-dashboard B3c scoped job enqueue';

DO $acl$
DECLARE
  contract record;
  owner_role oid := 'postgres'::regrole;
  subject oid;
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ('public.job_enqueue_roster(uuid, uuid, uuid, uuid[], boolean)'::regprocedure, ARRAY['coach_admin'::regrole::oid, 'coach_app'::regrole::oid]),
    ('public.job_enqueue_admin(uuid, text, uuid, boolean, integer, boolean, uuid)'::regprocedure, ARRAY['coach_admin'::regrole::oid]),
    ('public.job_enqueue_alert(uuid, uuid)'::regprocedure, ARRAY['coach_app'::regrole::oid]),
    ('public.job_enqueue_child(uuid, integer, uuid)'::regprocedure, ARRAY['coach_app'::regrole::oid])
  ) items(signature, allowed) LOOP
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = contract.signature AND (acl.grantor <> owner_role OR (
        acl.grantee <> owner_role AND (acl.is_grantable OR acl.grantee <> ALL(contract.allowed))
      ))
    ) THEN
      RAISE EXCEPTION 'Scoped enqueue direct ACL does not match';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
      'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
      'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
      IF has_function_privilege(subject, contract.signature, 'EXECUTE') IS DISTINCT FROM (subject = ANY(contract.allowed))
        OR has_function_privilege(subject, contract.signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped enqueue effective ACL does not match';
      END IF;
    END LOOP;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
