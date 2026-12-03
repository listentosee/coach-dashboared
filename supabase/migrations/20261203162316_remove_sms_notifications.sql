BEGIN;
SET LOCAL search_path = pg_catalog;

LOCK TABLE public.profiles, public.alert_log IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.job_queue IN SHARE ROW EXCLUSIVE MODE;

CREATE TEMP VIEW sms_removal_public_state AS
SELECT 'schema'::text AS kind, n.oid::text AS identity, to_jsonb(n.nspacl) AS contents
FROM pg_namespace n WHERE n.nspname = 'public'
UNION ALL
SELECT 'relation', c.oid::text, to_jsonb(c.relacl)
FROM pg_class c WHERE c.relnamespace = 'public'::regnamespace
UNION ALL
SELECT 'column', format('%s:%s', a.attrelid, a.attnum), to_jsonb(a.attacl)
FROM pg_attribute a JOIN pg_class c ON c.oid = a.attrelid
WHERE c.relnamespace = 'public'::regnamespace AND a.attnum > 0 AND NOT a.attisdropped
  AND (c.oid <> 'public.profiles'::regclass OR a.attname NOT IN ('sms_notifications_enabled', 'instant_sms_enabled'))
UNION ALL
SELECT 'type', t.oid::text, to_jsonb(t.typacl)
FROM pg_type t WHERE t.typnamespace = 'public'::regnamespace
UNION ALL
SELECT 'default', d.oid::text, to_jsonb(d)
FROM pg_default_acl d WHERE d.defaclnamespace IN (0, 'public'::regnamespace)
UNION ALL
SELECT 'policy', p.oid::text, to_jsonb(p)
FROM pg_policy p JOIN pg_class c ON c.oid = p.polrelid WHERE c.relnamespace = 'public'::regnamespace
UNION ALL
SELECT 'routine', p.oid::text, to_jsonb(p)
FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace
  AND p.oid IS DISTINCT FROM to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])')
  AND p.oid IS DISTINCT FROM to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean)');

CREATE TEMP TABLE sms_removal_before ON COMMIT DROP AS SELECT * FROM pg_temp.sms_removal_public_state;

CREATE TEMP VIEW sms_removal_digest_contract AS
SELECT to_jsonb(p) - ARRAY['oid','prosrc','proacl','proallargtypes','proargmodes','proargnames','proargdefaults'] AS metadata,
  p.prosrc AS source,
  pg_get_function_result(p.oid) AS result,
  pg_get_function_arguments(p.oid) AS arguments,
  (SELECT array_agg(r.rolname ORDER BY r.rolname) FROM aclexplode(p.proacl) acl
    JOIN pg_roles r ON r.oid = acl.grantee) AS grantees,
  NOT EXISTS (SELECT FROM aclexplode(p.proacl) acl
    WHERE acl.grantor <> p.proowner OR acl.privilege_type <> 'EXECUTE' OR acl.is_grantable OR acl.grantee = 0) AS acl_valid
FROM pg_proc p WHERE p.oid = to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])');

CREATE TEMP TABLE sms_removal_digest_before ON COMMIT DROP AS SELECT * FROM pg_temp.sms_removal_digest_contract;

DO $preflight$
DECLARE
  old_result constant text := 'TABLE(coach_id uuid, email text, full_name text, first_name text, mobile_number text, unread_count integer, email_alerts_enabled boolean, email_alert_address text, sms_notifications_enabled boolean, last_unread_alert_at timestamp with time zone, last_unread_alert_count integer)';
  email_result constant text := 'TABLE(coach_id uuid, email text, full_name text, first_name text, unread_count integer, email_alerts_enabled boolean, email_alert_address text, last_unread_alert_at timestamp with time zone, last_unread_alert_count integer)';
  digest oid := to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])');
  legacy_digest oid := to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean)');
  observed record;
  retired_columns smallint[];
  column_pattern constant text := '\m(sms_notifications_enabled|instant_sms_enabled)\M';
  channel_rule text;
BEGIN
  SELECT * INTO STRICT observed FROM pg_temp.sms_removal_digest_before;
  SELECT array_agg(attnum) INTO retired_columns FROM pg_attribute
    WHERE attrelid = 'public.profiles'::regclass AND NOT attisdropped
      AND attname IN ('sms_notifications_enabled', 'instant_sms_enabled');
  SELECT pg_get_constraintdef(oid) INTO channel_rule FROM pg_constraint
    WHERE conrelid = 'public.alert_log'::regclass AND conname = 'alert_log_channel_check';

  IF current_user <> 'postgres' OR NOT observed.acl_valid
    OR observed.grantees IS DISTINCT FROM ARRAY['authenticated','coach_admin','coach_app','postgres','service_role']::name[]
    OR NOT EXISTS (SELECT FROM pg_proc WHERE oid = digest AND proowner = 'postgres'::regrole
      AND proconfig = ARRAY['search_path=public'] AND provolatile = 's' AND NOT prosecdef AND pronargdefaults = 4
      AND prolang = (SELECT oid FROM pg_language WHERE lanname = 'sql'))
    OR (observed.result = old_result AND COALESCE(cardinality(retired_columns), 0) <> 2)
    OR (observed.result = email_result AND retired_columns IS NOT NULL)
    OR observed.result NOT IN (old_result, email_result)
  THEN
    RAISE EXCEPTION 'Unread candidate routine differs from the reviewed email contract';
  END IF;

  IF channel_rule IS NULL OR channel_rule NOT IN (
    'CHECK ((channel = ANY (ARRAY[''email''::text, ''sms''::text])))', 'CHECK ((channel = ''email''::text))'
  ) THEN
    RAISE EXCEPTION 'Alert log channel constraint differs from the reviewed contract';
  END IF;
  IF EXISTS (SELECT FROM public.alert_log WHERE channel IS DISTINCT FROM 'email') THEN
    RAISE EXCEPTION 'Alert log contains a non-email channel';
  END IF;

  IF legacy_digest IS NOT NULL AND NOT EXISTS (
    SELECT FROM pg_proc p WHERE p.oid = legacy_digest AND p.proowner = 'postgres'::regrole
      AND NOT p.prosecdef AND p.provolatile = 's' AND p.proconfig = ARRAY['search_path=public']
      AND encode(sha256(convert_to(p.prosrc, 'UTF8')), 'hex') = 'c7a6331581911b5233c9afc129d068c3f3413854912125bfc7d777b52571c2d2'
  ) THEN
    RAISE EXCEPTION 'Replay-only unread candidate routine differs from the tracked definition';
  END IF;

  IF EXISTS (
    SELECT FROM pg_depend d
    WHERE d.refclassid = 'pg_class'::regclass AND d.refobjid = 'public.profiles'::regclass
      AND d.refobjsubid = ANY(retired_columns)
      AND d.classid IN ('pg_rewrite'::regclass, 'pg_policy'::regclass, 'pg_trigger'::regclass, 'pg_proc'::regclass)
      AND (d.classid <> 'pg_proc'::regclass OR (d.objid <> digest AND d.objid IS DISTINCT FROM legacy_digest))
  ) OR EXISTS (
    SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE p.oid <> digest AND p.oid IS DISTINCT FROM legacy_digest AND n.nspname NOT LIKE 'pg\_%' AND n.nspname <> 'information_schema'
      AND CASE WHEN p.prokind IN ('f','p','w') THEN pg_get_functiondef(p.oid) ~* column_pattern ELSE false END
  ) THEN
    RAISE EXCEPTION 'Unreviewed dependency on a retired profile preference';
  END IF;

  DROP FUNCTION IF EXISTS public.fetch_unread_alert_candidates(integer, uuid, boolean) RESTRICT;
  IF observed.result = old_result THEN
    DROP FUNCTION public.fetch_unread_alert_candidates(integer, uuid, boolean, text[]) RESTRICT;
  END IF;
  IF channel_rule = 'CHECK ((channel = ANY (ARRAY[''email''::text, ''sms''::text])))' THEN
    ALTER TABLE public.alert_log DROP CONSTRAINT alert_log_channel_check,
      ADD CONSTRAINT alert_log_channel_check CHECK (channel = 'email');
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.fetch_unread_alert_candidates(
  p_window_minutes integer DEFAULT 1440,
  p_coach_id uuid DEFAULT NULL,
  p_force boolean DEFAULT false,
  p_roles text[] DEFAULT ARRAY['coach']
)
RETURNS TABLE (
  coach_id uuid,
  email text,
  full_name text,
  first_name text,
  unread_count integer,
  email_alerts_enabled boolean,
  email_alert_address text,
  last_unread_alert_at timestamptz,
  last_unread_alert_count integer
) LANGUAGE sql
SET search_path = public
STABLE
AS $$
  WITH unread AS (
    SELECT
      p.id AS coach_id,
      p.email,
      p.full_name,
      p.first_name,
      COALESCE(count_unread_by_receipts(p.id), count_unread_messages(p.id)) AS unread_count,
      p.email_alerts_enabled,
      p.email_alert_address,
      p.last_unread_alert_at,
      p.last_unread_alert_count
    FROM public.profiles p
    WHERE (
      p_roles IS NULL
      OR array_length(p_roles, 1) IS NULL
      OR p.role::text = ANY(p_roles)
    )
      AND (p_coach_id IS NULL OR p.id = p_coach_id)
  )
  SELECT *
  FROM unread
  WHERE unread_count > 0
    AND (
      p_force
      OR last_unread_alert_at IS NULL
      OR last_unread_alert_count IS NULL
      OR unread_count > last_unread_alert_count
      OR last_unread_alert_at < now() - make_interval(mins => COALESCE(p_window_minutes, 1440))
    )
  ORDER BY unread_count DESC;
$$;

REVOKE ALL ON FUNCTION public.fetch_unread_alert_candidates(integer, uuid, boolean, text[])
  FROM PUBLIC, anon, authenticator, coach_ingress;
GRANT EXECUTE ON FUNCTION public.fetch_unread_alert_candidates(integer, uuid, boolean, text[])
  TO authenticated, service_role, coach_admin, coach_app;

ALTER TABLE public.profiles DROP COLUMN IF EXISTS sms_notifications_enabled RESTRICT,
  DROP COLUMN IF EXISTS instant_sms_enabled RESTRICT;
COMMENT ON COLUMN public.alert_log.channel IS 'Delivery channel used for the email alert';

UPDATE public.job_queue
SET task_type = CASE WHEN task_type = 'sms_digest_processor' THEN 'coach_alert_digest' ELSE task_type END,
  payload = CASE WHEN jsonb_typeof(payload) = 'object' THEN payload - 'allowSms' ELSE payload END
WHERE task_type = 'sms_digest_processor' OR (jsonb_typeof(payload) = 'object' AND payload ? 'allowSms');

DO $verify$
DECLARE
  prior record;
  current_digest record;
  candidate oid := to_regprocedure('public.fetch_unread_alert_candidates(integer,uuid,boolean,text[])');
BEGIN
  SELECT * INTO STRICT prior FROM pg_temp.sms_removal_digest_before;
  SELECT * INTO STRICT current_digest FROM pg_temp.sms_removal_digest_contract;
  IF current_digest.metadata IS DISTINCT FROM prior.metadata
    OR current_digest.arguments IS DISTINCT FROM prior.arguments
    OR current_digest.source IS DISTINCT FROM replace(replace(prior.source,
      E'      p.mobile_number,\n', ''), E'      p.sms_notifications_enabled,\n', '')
    OR current_digest.result IS DISTINCT FROM replace(replace(prior.result,
      'mobile_number text, ', ''), 'sms_notifications_enabled boolean, ', '')
    OR NOT current_digest.acl_valid OR current_digest.grantees IS DISTINCT FROM prior.grantees
    OR has_function_privilege('anon', candidate, 'EXECUTE')
  THEN
    RAISE EXCEPTION 'Unread candidate routine changed outside its retired outputs';
  END IF;

  IF EXISTS (SELECT * FROM pg_temp.sms_removal_before EXCEPT ALL SELECT * FROM pg_temp.sms_removal_public_state)
    OR EXISTS (SELECT * FROM pg_temp.sms_removal_public_state EXCEPT ALL SELECT * FROM pg_temp.sms_removal_before)
  THEN
    RAISE EXCEPTION 'Unexpected change to an existing public ACL, policy or routine';
  END IF;
END;
$verify$;

DROP VIEW pg_temp.sms_removal_digest_contract;
DROP VIEW pg_temp.sms_removal_public_state;
NOTIFY pgrst, 'reload schema';
COMMIT;
