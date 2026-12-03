-- Remove the per-route workload objects listed in the Phase C appendix.
BEGIN;
SET LOCAL search_path = pg_catalog;

CREATE TEMP TABLE cleanup_routines ON COMMIT DROP AS
SELECT signature, split_part(signature, '.', 1) AS schema_name,
  split_part(split_part(signature, '.', 2), '(', 1) AS routine_name,
  to_regprocedure(signature)::oid AS oid
FROM (VALUES
  ('public.active_competitor_profile_id(text)'),
  ('public.admin_create_analytics_share_link(uuid,text,integer,integer)'),
  ('public.admin_message_read_status(uuid,uuid)'),
  ('public.admin_run_season_archive(uuid,text,boolean)'),
  ('public.admin_seed_nice_work_roles(uuid,jsonb)'),
  ('public.admin_set_coach_school_geo(uuid,uuid,jsonb)'),
  ('public.admit_zoho_webhook_event(text,text)'),
  ('public.analytics_share_link_redeem(text)'),
  ('public.announcement_admin_delete_draft(uuid,uuid)'),
  ('public.announcement_admin_history_stats(uuid,uuid[])'),
  ('public.announcement_admin_save_draft(uuid,uuid,text,text,text)'),
  ('public.begin_fillout_survey_enrichment(uuid,integer)'),
  ('public.begin_zoho_agreement_completion(uuid,integer)'),
  ('public.complete_competitor_participation(text,text)'),
  ('public.complete_fillout_survey_enrichment(uuid,integer,text,text,jsonb,text)'),
  ('public.complete_profile_onboarding_job(uuid,integer,integer,text,text,text,text)'),
  ('public.complete_zoho_agreement_job(uuid,integer)'),
  ('public.email_conflict_indexes(uuid,text[],uuid[],uuid[])'),
  ('public.game_dashboard_private_rows(uuid,uuid,uuid[],text[])'),
  ('public.game_stats_begin(uuid,boolean,boolean)'),
  ('public.game_stats_finish(uuid,uuid,boolean,integer,integer)'),
  ('public.game_stats_flash_plan(uuid,uuid,text[],uuid[])'),
  ('public.job_enqueue_admin(uuid,text,uuid,boolean,integer,boolean,uuid)'),
  ('public.job_enqueue_alert(uuid,uuid)'),
  ('public.job_enqueue_child(uuid,integer,uuid)'),
  ('public.job_enqueue_roster(uuid,uuid,uuid,uuid[],boolean)'),
  ('public.job_worker_claim(integer)'),
  ('public.job_worker_fail(uuid,integer,text,integer)'),
  ('public.job_worker_prune_succeeded(uuid)'),
  ('public.job_worker_succeed(uuid,integer,jsonb)'),
  ('public.message_queue_admin_alerts(uuid,uuid)'),
  ('public.read_competitor_profile_for_update(text)'),
  ('public.read_profile_onboarding_job(uuid,integer)'),
  ('public.record_fillout_surveys(jsonb)'),
  ('public.record_profile_onboarding_coach(uuid,integer,integer,text,text)'),
  ('public.record_profile_onboarding_failure(uuid,integer,text)'),
  ('public.record_sendgrid_email_events(jsonb)'),
  ('public.release_competitor_participation(text)'),
  ('public.reserve_competitor_participation(text,text,text)'),
  ('public.save_competitor_profile_from_link(text,jsonb,text,boolean)'),
  ('zoho_webhook_security.can_insert_signed_pdf(text)'),
  ('fillout_survey_security.projection(text,text,text,jsonb,boolean)'),
  ('fillout_survey_security.is_older_answer(text,jsonb)'),
  ('fillout_survey_security.lock_claimed_survey(uuid,integer)'),
  ('fillout_survey_security.valid_projection(jsonb,text,text,text)')
) AS targets(signature);

CREATE TEMP TABLE cleanup_tables ON COMMIT DROP AS
SELECT name, to_regclass(name)::oid AS oid
FROM (VALUES
  ('participation_security.pending_sends'),
  ('zoho_webhook_security.pending_completions'),
  ('fillout_survey_security.pending_enrichment')
) AS targets(name);

CREATE TEMP TABLE cleanup_schemas ON COMMIT DROP AS
SELECT name, to_regnamespace(name)::oid AS oid
FROM (VALUES
  ('participation_security'),
  ('zoho_webhook_security'),
  ('fillout_survey_security')
) AS targets(name);

CREATE TEMP TABLE cleanup_policies ON COMMIT DROP AS
SELECT targets.relation_name, targets.policy_name, p.oid
FROM (VALUES
  ('storage.objects', 'zoho_webhook_insert_reserved_pdf'),
  ('public.job_queue_settings', 'job_queue_settings_coach_app_select'),
  ('public.job_worker_runs', 'job_worker_runs_coach_admin_insert'),
  ('public.job_worker_runs', 'job_worker_runs_coach_admin_select'),
  ('public.job_worker_runs', 'job_worker_runs_coach_admin_update'),
  ('public.job_worker_runs', 'job_worker_runs_coach_app_insert'),
  ('public.job_worker_runs', 'job_worker_runs_coach_app_select'),
  ('public.job_worker_runs', 'job_worker_runs_coach_app_update')
) AS targets(relation_name, policy_name)
LEFT JOIN pg_policy p ON p.polrelid = to_regclass(targets.relation_name)
  AND p.polname = targets.policy_name;

CREATE TEMP TABLE cleanup_targets ON COMMIT DROP AS
SELECT 'pg_proc'::regclass::oid AS classid, oid AS objid FROM cleanup_routines WHERE oid IS NOT NULL
UNION ALL SELECT 'pg_class'::regclass, oid FROM cleanup_tables WHERE oid IS NOT NULL
UNION ALL SELECT 'pg_namespace'::regclass, oid FROM cleanup_schemas WHERE oid IS NOT NULL
UNION ALL SELECT 'pg_policy'::regclass, oid FROM cleanup_policies WHERE oid IS NOT NULL;

CREATE TEMP TABLE cleanup_foreign_keys ON COMMIT DROP AS
SELECT c.oid FROM pg_constraint c
JOIN cleanup_tables t ON t.oid = c.conrelid
WHERE c.contype = 'f';

DO $preflight$
DECLARE
  unexpected text;
  target record;
  populated boolean;
  found_count integer := (SELECT count(*) FROM cleanup_targets);
BEGIN
  IF found_count NOT IN (0, 59) THEN
    RAISE EXCEPTION 'Phase C expected 59 cleanup objects or an already-applied migration, found %', found_count;
  END IF;

  SELECT p.oid::regprocedure::text INTO unexpected
  FROM pg_proc p
  JOIN pg_namespace n ON n.oid = p.pronamespace
  JOIN cleanup_routines r ON r.schema_name = n.nspname AND r.routine_name = p.proname
  WHERE p.oid IS DISTINCT FROM r.oid
    OR p.prokind <> 'f' OR p.proowner <> 'postgres'::regrole
    OR (n.nspname = 'public' AND (obj_description(p.oid, 'pg_proc') LIKE 'coach-dashboard B3%') IS NOT TRUE)
  LIMIT 1;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'Phase C refused an unexpected routine: %', unexpected;
  END IF;

  SELECT format('%s on %s', t.policy_name, t.relation_name) INTO unexpected
  FROM cleanup_policies t JOIN pg_policy p ON p.oid = t.oid
  WHERE p.polroles IS DISTINCT FROM ARRAY[
    CASE WHEN t.policy_name LIKE 'job_worker_runs_coach_admin_%' THEN 'coach_admin'::regrole::oid
      ELSE 'coach_app'::regrole::oid END
  ]
  LIMIT 1;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'Phase C refused an unexpected workload policy: %', unexpected;
  END IF;

  FOR target IN SELECT * FROM cleanup_tables WHERE oid IS NOT NULL ORDER BY name LOOP
    IF NOT EXISTS (
      SELECT FROM pg_class WHERE oid = target.oid AND relkind = 'r' AND relowner = 'postgres'::regrole
    ) THEN
      RAISE EXCEPTION 'Phase C refused an unexpected table: %', target.name;
    END IF;
    -- Keep writers out between the presence check and the drop.
    EXECUTE format('LOCK TABLE %s IN ACCESS EXCLUSIVE MODE', target.oid::regclass);
    EXECUTE format('SELECT EXISTS (SELECT FROM %s)', target.oid::regclass) INTO populated;
    IF populated THEN
      RAISE EXCEPTION 'Phase C refused a nonempty table: %', target.name;
    END IF;
  END LOOP;

  -- Table-owned internals disappear with their table. Treat every other
  -- dependent as an independent object, even when PostgreSQL would drop it.
  WITH RECURSIVE table_internals(classid, objid) AS (
    SELECT 'pg_class'::regclass::oid, oid FROM cleanup_tables WHERE oid IS NOT NULL
    UNION
    SELECT d.classid, d.objid
    FROM pg_depend d JOIN table_internals t ON (d.refclassid, d.refobjid) = (t.classid, t.objid)
    WHERE d.deptype IN ('a', 'i')
      AND (d.classid IN ('pg_attrdef'::regclass, 'pg_type'::regclass)
        OR (d.classid = 'pg_constraint'::regclass AND EXISTS (
          SELECT FROM pg_constraint c JOIN cleanup_tables t ON t.oid = c.conrelid WHERE c.oid = d.objid
        ))
        OR (d.classid = 'pg_class'::regclass AND EXISTS (
          SELECT FROM pg_class c WHERE c.oid = d.objid AND c.relkind IN ('i', 't')
        )))
  ), allowed AS (
    SELECT * FROM cleanup_targets UNION SELECT * FROM table_internals
    UNION
    SELECT 'pg_trigger'::regclass, t.oid
    FROM pg_trigger t
    JOIN cleanup_foreign_keys f ON f.oid = t.tgconstraint
    JOIN pg_depend d ON d.classid = 'pg_trigger'::regclass AND d.objid = t.oid
      AND d.refclassid = 'pg_constraint'::regclass AND d.refobjid = f.oid AND d.deptype = 'i'
    WHERE t.tgisinternal
  )
  SELECT pg_describe_object(d.classid, d.objid, d.objsubid) || ' depends on '
    || pg_describe_object(d.refclassid, d.refobjid, d.refobjsubid) INTO unexpected
  FROM pg_depend d JOIN allowed a ON (d.refclassid, d.refobjid) = (a.classid, a.objid)
  WHERE NOT EXISTS (SELECT FROM allowed WHERE (classid, objid) = (d.classid, d.objid))
  LIMIT 1;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'Phase C refused an external dependency: %', unexpected;
  END IF;

  -- PL/pgSQL and string-body SQL references may be absent from pg_depend.
  SELECT p.oid::regprocedure::text || ' references ' || r.routine_name INTO unexpected
  FROM pg_proc p
  CROSS JOIN cleanup_routines r
  WHERE r.oid IS NOT NULL
    AND NOT EXISTS (SELECT FROM cleanup_routines WHERE oid = p.oid)
    AND p.prosrc ~* CASE
      WHEN r.schema_name = 'public' THEN format('\m%s\M', r.routine_name)
      ELSE format('\m%s\M[[:space:]"]*\.[[:space:]"]*\m%s\M', r.schema_name, r.routine_name)
    END
  LIMIT 1;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'Phase C refused a stored routine reference: %', unexpected;
  END IF;

  SELECT p.oid::regprocedure::text || ' references ' || s.name INTO unexpected
  FROM pg_proc p CROSS JOIN cleanup_schemas s
  WHERE s.oid IS NOT NULL
    AND NOT EXISTS (SELECT FROM cleanup_routines WHERE oid = p.oid)
    AND (p.prosrc ~* format('\m%s\M', s.name)
      OR array_to_string(p.proconfig, ',') ~* format('\m%s\M', s.name))
  LIMIT 1;
  IF unexpected IS NOT NULL THEN
    RAISE EXCEPTION 'Phase C refused a stored routine reference: %', unexpected;
  END IF;
END;
$preflight$;

-- Compare retained catalog entries in the same transaction. Routine rows cover
-- the competitor guard and all Vault readers, including their definitions and ACLs.
CREATE TEMP TABLE cleanup_before ON COMMIT DROP AS
SELECT 'routine'::text AS kind, p.oid AS object_id, to_jsonb(p) AS contents
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
  AND NOT EXISTS (SELECT FROM cleanup_routines WHERE oid = p.oid)
UNION ALL
SELECT 'policy', p.oid, to_jsonb(p)
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
  AND NOT EXISTS (SELECT FROM cleanup_policies WHERE oid = p.oid)
UNION ALL
SELECT 'relation', c.oid, jsonb_build_array(c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'column', c.oid, jsonb_build_array(a.attnum, a.attacl)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'schema', n.oid, jsonb_build_array(n.nspowner, n.nspacl)
FROM pg_namespace n WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'default ACL', a.oid, to_jsonb(a)
FROM pg_default_acl a
WHERE a.defaclnamespace = 0 OR a.defaclnamespace IN (
  SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'storage', 'coach_secrets')
)
UNION ALL
SELECT 'type', t.oid, jsonb_build_array(t.typowner, t.typacl)
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'constraint', c.oid, to_jsonb(c)
FROM pg_constraint c WHERE c.conrelid <> 0
  AND NOT EXISTS (SELECT FROM cleanup_tables WHERE oid = c.conrelid)
UNION ALL
SELECT 'non-internal trigger', t.oid, to_jsonb(t)
FROM pg_trigger t WHERE NOT t.tgisinternal
  AND NOT EXISTS (SELECT FROM cleanup_tables WHERE oid = t.tgrelid);


DROP POLICY IF EXISTS zoho_webhook_insert_reserved_pdf ON storage.objects RESTRICT;
DROP POLICY IF EXISTS job_queue_settings_coach_app_select ON public.job_queue_settings RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_insert ON public.job_worker_runs RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_select ON public.job_worker_runs RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_admin_update ON public.job_worker_runs RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_app_insert ON public.job_worker_runs RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_app_select ON public.job_worker_runs RESTRICT;
DROP POLICY IF EXISTS job_worker_runs_coach_app_update ON public.job_worker_runs RESTRICT;
DROP FUNCTION IF EXISTS public.active_competitor_profile_id(text) RESTRICT;
DROP FUNCTION IF EXISTS public.admin_create_analytics_share_link(uuid,text,integer,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.admin_message_read_status(uuid,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.admin_run_season_archive(uuid,text,boolean) RESTRICT;
DROP FUNCTION IF EXISTS public.admin_seed_nice_work_roles(uuid,jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.admin_set_coach_school_geo(uuid,uuid,jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.admit_zoho_webhook_event(text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.analytics_share_link_redeem(text) RESTRICT;
DROP FUNCTION IF EXISTS public.announcement_admin_delete_draft(uuid,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.announcement_admin_history_stats(uuid,uuid[]) RESTRICT;
DROP FUNCTION IF EXISTS public.announcement_admin_save_draft(uuid,uuid,text,text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.begin_fillout_survey_enrichment(uuid,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.begin_zoho_agreement_completion(uuid,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.complete_competitor_participation(text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.complete_fillout_survey_enrichment(uuid,integer,text,text,jsonb,text) RESTRICT;
DROP FUNCTION IF EXISTS public.complete_profile_onboarding_job(uuid,integer,integer,text,text,text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.complete_zoho_agreement_job(uuid,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.email_conflict_indexes(uuid,text[],uuid[],uuid[]) RESTRICT;
DROP FUNCTION IF EXISTS public.game_dashboard_private_rows(uuid,uuid,uuid[],text[]) RESTRICT;
DROP FUNCTION IF EXISTS public.game_stats_begin(uuid,boolean,boolean) RESTRICT;
DROP FUNCTION IF EXISTS public.game_stats_finish(uuid,uuid,boolean,integer,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.game_stats_flash_plan(uuid,uuid,text[],uuid[]) RESTRICT;
DROP FUNCTION IF EXISTS public.job_enqueue_admin(uuid,text,uuid,boolean,integer,boolean,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.job_enqueue_alert(uuid,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.job_enqueue_child(uuid,integer,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.job_enqueue_roster(uuid,uuid,uuid,uuid[],boolean) RESTRICT;
DROP FUNCTION IF EXISTS public.job_worker_claim(integer) RESTRICT;
DROP FUNCTION IF EXISTS public.job_worker_fail(uuid,integer,text,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.job_worker_prune_succeeded(uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.job_worker_succeed(uuid,integer,jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.message_queue_admin_alerts(uuid,uuid) RESTRICT;
DROP FUNCTION IF EXISTS public.read_competitor_profile_for_update(text) RESTRICT;
DROP FUNCTION IF EXISTS public.read_profile_onboarding_job(uuid,integer) RESTRICT;
DROP FUNCTION IF EXISTS public.record_fillout_surveys(jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.record_profile_onboarding_coach(uuid,integer,integer,text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.record_profile_onboarding_failure(uuid,integer,text) RESTRICT;
DROP FUNCTION IF EXISTS public.record_sendgrid_email_events(jsonb) RESTRICT;
DROP FUNCTION IF EXISTS public.release_competitor_participation(text) RESTRICT;
DROP FUNCTION IF EXISTS public.reserve_competitor_participation(text,text,text) RESTRICT;
DROP FUNCTION IF EXISTS public.save_competitor_profile_from_link(text,jsonb,text,boolean) RESTRICT;
DROP FUNCTION IF EXISTS zoho_webhook_security.can_insert_signed_pdf(text) RESTRICT;
DROP FUNCTION IF EXISTS fillout_survey_security.projection(text,text,text,jsonb,boolean) RESTRICT;
DROP FUNCTION IF EXISTS fillout_survey_security.is_older_answer(text,jsonb) RESTRICT;
DROP FUNCTION IF EXISTS fillout_survey_security.lock_claimed_survey(uuid,integer) RESTRICT;
DROP FUNCTION IF EXISTS fillout_survey_security.valid_projection(jsonb,text,text,text) RESTRICT;
DROP TABLE IF EXISTS participation_security.pending_sends RESTRICT;
DROP TABLE IF EXISTS zoho_webhook_security.pending_completions RESTRICT;
DROP TABLE IF EXISTS fillout_survey_security.pending_enrichment RESTRICT;
DROP SCHEMA IF EXISTS participation_security RESTRICT;
DROP SCHEMA IF EXISTS zoho_webhook_security RESTRICT;
DROP SCHEMA IF EXISTS fillout_survey_security RESTRICT;

CREATE TEMP TABLE cleanup_after ON COMMIT DROP AS
SELECT 'routine'::text AS kind, p.oid AS object_id, to_jsonb(p) AS contents
FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
  AND NOT EXISTS (SELECT FROM cleanup_routines WHERE oid = p.oid)
UNION ALL
SELECT 'policy', p.oid, to_jsonb(p)
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
  AND NOT EXISTS (SELECT FROM cleanup_policies WHERE oid = p.oid)
UNION ALL
SELECT 'relation', c.oid, jsonb_build_array(c.relowner, c.relacl, c.relrowsecurity, c.relforcerowsecurity)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'column', c.oid, jsonb_build_array(a.attnum, a.attacl)
FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum > 0 AND NOT a.attisdropped
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'schema', n.oid, jsonb_build_array(n.nspowner, n.nspacl)
FROM pg_namespace n WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'default ACL', a.oid, to_jsonb(a)
FROM pg_default_acl a
WHERE a.defaclnamespace = 0 OR a.defaclnamespace IN (
  SELECT oid FROM pg_namespace WHERE nspname IN ('public', 'storage', 'coach_secrets')
)
UNION ALL
SELECT 'type', t.oid, jsonb_build_array(t.typowner, t.typacl)
FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
WHERE n.nspname IN ('public', 'storage', 'coach_secrets')
UNION ALL
SELECT 'constraint', c.oid, to_jsonb(c)
FROM pg_constraint c WHERE c.conrelid <> 0
  AND NOT EXISTS (SELECT FROM cleanup_tables WHERE oid = c.conrelid)
UNION ALL
SELECT 'non-internal trigger', t.oid, to_jsonb(t)
FROM pg_trigger t WHERE NOT t.tgisinternal
  AND NOT EXISTS (SELECT FROM cleanup_tables WHERE oid = t.tgrelid);

DO $verify$
BEGIN
  IF EXISTS (
    (SELECT * FROM cleanup_before EXCEPT SELECT * FROM cleanup_after)
    UNION ALL
    (SELECT * FROM cleanup_after EXCEPT SELECT * FROM cleanup_before)
  ) THEN
    RAISE EXCEPTION 'Phase C changed a retained catalog entry';
  END IF;

  IF EXISTS (
    SELECT FROM pg_constraint c JOIN cleanup_tables t ON t.oid = c.confrelid
  ) OR EXISTS (
    SELECT FROM pg_trigger t
    WHERE t.tgconstraint IN (SELECT oid FROM cleanup_foreign_keys)
      OR t.tgfoid IN (SELECT oid FROM cleanup_routines)
      OR t.tgconstrrelid IN (SELECT oid FROM cleanup_tables)
  ) THEN
    RAISE EXCEPTION 'Phase C left a constraint or trigger referencing a dropped object';
  END IF;
END;
$verify$;

COMMIT;
