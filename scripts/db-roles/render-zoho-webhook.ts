import { signedLinkOnboardingDefinitions } from './render-profile-onboarding'

type ZohoRoutineGrant = { object: string; arguments: readonly string[] }

const marker = 'coach-dashboard B3u scoped Zoho webhook'
const apiRoles = 'PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin'
export const zohoStoragePolicyRoutine = {
  schema: 'zoho_webhook_security',
  name: 'can_insert_signed_pdf',
  signature: 'zoho_webhook_security.can_insert_signed_pdf(text)',
  arguments: ['text'],
}
export const zohoStoragePolicyExpression = "((bucket_id = 'signatures'::text) AND zoho_webhook_security.can_insert_signed_pdf(name))"

export function renderZohoWebhookGrants(routines: ZohoRoutineGrant[], uploadPolicyName: string) {
  const all = [
    ...routines.map((grant) => ({
      schema: 'public',
      name: grant.object,
      signature: `public.${grant.object}(${grant.arguments.join(', ')})`,
    })),
    zohoStoragePolicyRoutine,
  ]
  const signatures = all.map((routine) => routine.signature)
  const routineIdentities = all.map(({ schema, name, signature }) =>
    `      ('${schema}', '${name}', '${signature}')`).join(',\n')
  const grants = signatures.map((signature) => `GRANT EXECUTE ON FUNCTION ${signature} TO coach_ingress;`).join('\n')
  const comments = signatures.map((signature) => `COMMENT ON FUNCTION ${signature} IS '${marker}';`).join('\n')
  const oids = signatures.map((signature) => `'${signature}'::regprocedure::oid`).join(', ')
  return `BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (
    SELECT FROM pg_class object_table WHERE object_table.oid = to_regclass('storage.objects')
      AND (object_table.relowner = 'postgres'::regrole OR COALESCE(
        (NULLIF(current_setting('supautils.policy_grants', true), '')::jsonb->'postgres') ? 'storage.objects', false
      ))
  ) OR EXISTS (
    SELECT FROM (VALUES
      ('public', 'agreements', 'id', 'uuid'::regtype),
      ('public', 'agreements', 'competitor_id', 'uuid'::regtype),
      ('public', 'agreements', 'request_id', 'text'::regtype),
      ('public', 'agreements', 'provider', 'text'::regtype),
      ('public', 'agreements', 'status', 'text'::regtype),
      ('public', 'agreements', 'template_kind', 'text'::regtype),
      ('public', 'agreements', 'metadata', 'jsonb'::regtype),
      ('public', 'agreements', 'updated_at', 'timestamptz'::regtype),
      ('public', 'agreements', 'completion_source', 'public.completion_source'::regtype),
      ('public', 'agreements', 'signed_pdf_path', 'text'::regtype),
      ('public', 'competitors', 'id', 'uuid'::regtype),
      ('public', 'competitors', 'coach_id', 'uuid'::regtype),
      ('public', 'competitors', 'status', 'text'::regtype),
      ('public', 'competitors', 'participation_agreement_date', 'timestamptz'::regtype),
      ('public', 'competitors', 'media_release_date', 'timestamptz'::regtype),
      ('public', 'competitors', 'grade', 'text'::regtype),
      ('public', 'competitors', 'gender', 'text'::regtype),
      ('public', 'competitors', 'race', 'text'::regtype),
      ('public', 'competitors', 'ethnicity', 'text'::regtype),
      ('public', 'competitors', 'level_of_technology', 'text'::regtype),
      ('public', 'competitors', 'years_competing', 'integer'::regtype),
      ('public', 'competitors', 'is_18_or_over', 'boolean'::regtype),
      ('public', 'competitors', 'email_school', 'text'::regtype),
      ('public', 'competitors', 'parent_name', 'text'::regtype),
      ('public', 'competitors', 'parent_email', 'text'::regtype),
      ('public', 'competitors', 'game_platform_id', 'text'::regtype),
      ('public', 'activity_logs', 'user_id', 'uuid'::regtype),
      ('public', 'activity_logs', 'action', 'text'::regtype),
      ('public', 'activity_logs', 'entity_type', 'text'::regtype),
      ('public', 'activity_logs', 'entity_id', 'uuid'::regtype),
      ('public', 'activity_logs', 'metadata', 'jsonb'::regtype),
      ('public', 'job_queue', 'id', 'uuid'::regtype),
      ('storage', 'objects', 'bucket_id', 'text'::regtype),
      ('storage', 'objects', 'name', 'text'::regtype),
      ('storage', 'objects', 'archived_at', 'timestamptz'::regtype),
      ('storage', 'objects', 'is_delete_marker', 'boolean'::regtype),
      ('storage', 'buckets', 'id', 'text'::regtype),
      ('storage', 'buckets', 'public', 'boolean'::regtype)
    ) AS expected(schema_name, relation_name, column_name, column_type)
    LEFT JOIN pg_class relation
      ON relation.oid = to_regclass(expected.schema_name || '.' || expected.relation_name)
    LEFT JOIN pg_attribute field ON field.attrelid = relation.oid AND field.attname = expected.column_name
      AND field.attnum > 0 AND NOT field.attisdropped
    WHERE relation.oid IS NULL OR relation.relkind <> 'r'
      OR (expected.schema_name = 'public' AND (relation.relowner <> 'postgres'::regrole OR NOT relation.relrowsecurity))
      OR (expected.schema_name = 'storage' AND relation.relowner NOT IN ('postgres'::regrole, 'supabase_storage_admin'::regrole))
      OR (expected.relation_name = 'objects' AND (NOT relation.relrowsecurity OR relation.relforcerowsecurity))
      OR field.atttypid IS DISTINCT FROM expected.column_type
  ) OR NOT EXISTS (SELECT FROM storage.buckets WHERE id = 'signatures' AND public IS FALSE)
    OR to_regprocedure('public.derive_competitor_status(public.competitors)') IS NULL
    OR to_regprocedure('public.job_queue_enqueue(text,jsonb,timestamptz,integer)') IS NULL
    OR to_regprocedure('extensions.gen_random_bytes(integer)') IS NULL
    OR to_regprocedure('extensions.digest(text,text)') IS NULL
    OR EXISTS (
      SELECT FROM pg_namespace n WHERE n.nspname = 'zoho_webhook_security'
        AND (n.nspowner <> 'postgres'::regrole OR obj_description(n.oid, 'pg_namespace')
          IS DISTINCT FROM 'coach-dashboard B3u private Zoho completions')
    ) OR EXISTS (
      SELECT FROM pg_class c WHERE c.oid = to_regclass('zoho_webhook_security.pending_completions')
        AND (c.relkind <> 'r' OR c.relowner <> 'postgres'::regrole OR obj_description(c.oid, 'pg_class')
          IS DISTINCT FROM 'coach-dashboard B3u private Zoho completions')
    ) OR EXISTS (
      SELECT FROM pg_proc p JOIN (VALUES
${routineIdentities}
      ) expected(schema_name, routine_name, signature)
        ON p.pronamespace = to_regnamespace(expected.schema_name) AND p.proname = expected.routine_name
      WHERE p.oid IS DISTINCT FROM to_regprocedure(expected.signature)::oid
        OR p.proowner <> 'postgres'::regrole OR obj_description(p.oid, 'pg_proc')
          IS DISTINCT FROM 'coach-dashboard B3u scoped Zoho webhook'
    ) OR EXISTS (
      SELECT FROM (VALUES
        ('public.read_profile_onboarding_job(uuid,integer)'),
        ('public.record_profile_onboarding_coach(uuid,integer,integer,text,text)'),
        ('public.complete_profile_onboarding_job(uuid,integer,integer,text,text,text,text)'),
        ('public.record_profile_onboarding_failure(uuid,integer,text)')
      ) expected(signature)
      LEFT JOIN pg_proc p ON p.oid = to_regprocedure(expected.signature)
      WHERE p.oid IS NULL OR p.proowner <> 'postgres'::regrole OR NOT p.prosecdef
        OR obj_description(p.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3s claimed profile onboarding'
    ) OR EXISTS (
      SELECT FROM pg_policy policy
      WHERE policy.polrelid = 'storage.objects'::regclass AND policy.polname = '${uploadPolicyName}'
        AND (policy.polcmd <> 'a' OR policy.polroles <> ARRAY['coach_ingress'::regrole::oid] OR NOT policy.polpermissive
          OR policy.polqual IS NOT NULL OR pg_get_expr(policy.polwithcheck, policy.polrelid)
            IS DISTINCT FROM '${zohoStoragePolicyExpression.replaceAll("'", "''")}')
    )
  THEN RAISE EXCEPTION 'Zoho webhook migration prerequisites do not match'; END IF;
END;
$preflight$;

${zohoWebhookDefinitions}

${signedLinkOnboardingDefinitions}

REVOKE ALL ON FUNCTION ${signatures.join(",\n  ")} FROM ${apiRoles};
${grants}
${comments}

GRANT USAGE ON SCHEMA storage TO coach_ingress;
GRANT INSERT ON TABLE storage.objects TO coach_ingress;

DROP POLICY IF EXISTS ${uploadPolicyName} ON storage.objects;
CREATE POLICY ${uploadPolicyName} ON storage.objects FOR INSERT TO coach_ingress
WITH CHECK (bucket_id = 'signatures' AND zoho_webhook_security.can_insert_signed_pdf(name));

DO $acl$
DECLARE
  routine oid;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  ingress_role oid := 'coach_ingress'::regrole;
BEGIN
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid,'authenticated'::regrole::oid,'authenticator'::regrole::oid,
    'service_role'::regrole::oid,'coach_ingress'::regrole::oid,'coach_app'::regrole::oid,'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'zoho_webhook_security', 'USAGE,CREATE')
      OR has_any_column_privilege(subject, 'zoho_webhook_security.pending_completions', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'zoho_webhook_security.pending_completions', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'An API role can access Zoho reservations directly'; END IF;

    FOREACH routine IN ARRAY ARRAY[${oids}] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = ingress_role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
      THEN RAISE EXCEPTION 'Zoho webhook effective routine ACL differs'; END IF;
    END LOOP;
  END LOOP;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = ANY(ARRAY[${oids}])
      AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, ingress_role)
        OR (acl.grantee = ingress_role AND acl.is_grantable))
  ) OR EXISTS (SELECT FROM pg_policy WHERE polrelid = 'zoho_webhook_security.pending_completions'::regclass)
  THEN RAISE EXCEPTION 'Zoho webhook direct routine ACL or reservation policy differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['coach_ingress'::regrole::oid,'coach_app'::regrole::oid,'coach_admin'::regrole::oid] LOOP
    IF has_schema_privilege(subject, 'storage', 'USAGE') IS DISTINCT FROM (subject = ingress_role)
      OR has_schema_privilege(subject, 'storage', 'CREATE,USAGE WITH GRANT OPTION')
      OR has_table_privilege(subject, 'storage.objects', 'INSERT') IS DISTINCT FROM (subject = ingress_role)
      OR has_any_column_privilege(subject, 'storage.objects', 'INSERT') IS DISTINCT FROM (subject = ingress_role)
      OR has_any_column_privilege(subject, 'storage.objects', 'SELECT,UPDATE,REFERENCES,INSERT WITH GRANT OPTION')
      OR has_table_privilege(subject, 'storage.objects', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR has_any_column_privilege(subject, 'storage.buckets', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'storage.buckets', 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      OR pg_has_role(subject, 'anon', 'MEMBER')
    THEN RAISE EXCEPTION 'Zoho webhook Storage privileges differ'; END IF;
  END LOOP;

  IF NOT EXISTS (
    SELECT FROM pg_policy policy WHERE policy.polrelid = 'storage.objects'::regclass
      AND policy.polname = '${uploadPolicyName}' AND policy.polcmd = 'a' AND policy.polpermissive
      AND policy.polroles = ARRAY[ingress_role] AND policy.polqual IS NULL
      AND pg_get_expr(policy.polwithcheck, policy.polrelid) = '${zohoStoragePolicyExpression.replaceAll("'", "''")}'
  ) OR EXISTS (
    SELECT FROM pg_policy policy CROSS JOIN LATERAL unnest(policy.polroles) permitted(role_oid)
    WHERE policy.polrelid = 'storage.objects'::regclass AND policy.polname <> '${uploadPolicyName}'
      AND (CASE WHEN permitted.role_oid = 0 THEN true ELSE pg_has_role(ingress_role, permitted.role_oid, 'USAGE') END)
  )
  THEN RAISE EXCEPTION 'Zoho webhook Storage policies differ'; END IF;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
`
}

const zohoWebhookDefinitions = `CREATE SCHEMA IF NOT EXISTS zoho_webhook_security AUTHORIZATION postgres;
REVOKE ALL ON SCHEMA zoho_webhook_security FROM PUBLIC, anon, authenticated, authenticator,
  service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON SCHEMA zoho_webhook_security IS 'coach-dashboard B3u private Zoho completions';

CREATE TABLE IF NOT EXISTS zoho_webhook_security.pending_completions (
  agreement_id uuid PRIMARY KEY REFERENCES public.agreements(id) ON DELETE CASCADE,
  request_id text NOT NULL UNIQUE CHECK (request_id ~ '^[0-9]{1,32}$'),
  handle_digest bytea NOT NULL UNIQUE CHECK (pg_catalog.octet_length(handle_digest) = 32),
  expires_at timestamptz NOT NULL
);
ALTER TABLE zoho_webhook_security.pending_completions ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE zoho_webhook_security.pending_completions FROM PUBLIC, anon, authenticated, authenticator,
  service_role, coach_ingress, coach_app, coach_admin;
COMMENT ON TABLE zoho_webhook_security.pending_completions IS 'coach-dashboard B3u private Zoho completions';

CREATE OR REPLACE FUNCTION zoho_webhook_security.can_insert_signed_pdf(p_name text)
RETURNS boolean
LANGUAGE sql
SECURITY DEFINER
SET search_path = ''
AS $can_insert_pdf$
  SELECT pg_catalog.current_setting('role', true) = 'coach_ingress'
    AND p_name ~ '^signed/[0-9]{1,32}\\.pdf$'
    AND EXISTS (
      SELECT FROM zoho_webhook_security.pending_completions reservation
      JOIN public.agreements agreement ON agreement.id = reservation.agreement_id
      JOIN storage.buckets bucket ON bucket.id = 'signatures' AND bucket.public IS FALSE
      WHERE reservation.request_id = pg_catalog.substring(p_name, '^signed/([0-9]{1,32})\\.pdf$')
        AND reservation.expires_at > pg_catalog.clock_timestamp()
        AND agreement.provider = 'zoho' AND agreement.request_id = reservation.request_id
        AND agreement.status NOT IN ('completed', 'completed_manual', 'print_ready')
        AND (agreement.metadata->'isPrintMode') IS DISTINCT FROM 'true'::jsonb
        AND NOT EXISTS (
          SELECT FROM public.agreements duplicate
          WHERE duplicate.provider = 'zoho' AND duplicate.request_id = reservation.request_id
            AND duplicate.id <> reservation.agreement_id
        )
    );
$can_insert_pdf$;

CREATE OR REPLACE FUNCTION public.admit_zoho_webhook_event(p_request_id text, p_status text)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $admit_zoho$
DECLARE
  agreement_ids uuid[];
  agreement public.agreements;
  handle text;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho webhook scope denied'; END IF;
  IF p_request_id IS NULL OR p_request_id !~ '^[0-9]{1,32}$'
    OR p_status IS NULL OR p_status NOT IN ('completed', 'sent', 'declined', 'expired')
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid Zoho webhook event'; END IF;

  SELECT pg_catalog.array_agg(candidate.id) INTO agreement_ids FROM (
    SELECT a.id FROM public.agreements a WHERE a.provider = 'zoho' AND a.request_id = p_request_id
    ORDER BY a.id LIMIT 2 FOR UPDATE
  ) candidate;
  IF pg_catalog.cardinality(agreement_ids) IS DISTINCT FROM 1
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'missing'); END IF;
  SELECT a.* INTO agreement FROM public.agreements a WHERE a.id = agreement_ids[1];

  IF agreement.status IN ('completed', 'completed_manual')
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'already_completed'); END IF;
  IF agreement.status = 'print_ready' OR agreement.metadata->'isPrintMode' = 'true'::jsonb THEN
    UPDATE public.agreements SET status = 'print_ready', updated_at = pg_catalog.transaction_timestamp()
    WHERE id = agreement.id AND status IS DISTINCT FROM 'print_ready';
    RETURN pg_catalog.jsonb_build_object('outcome', 'print_mode');
  END IF;

  IF p_status <> 'completed' THEN
    UPDATE public.agreements SET status = p_status, updated_at = pg_catalog.transaction_timestamp()
    WHERE id = agreement.id AND status IS DISTINCT FROM p_status
      AND (p_status <> 'sent' OR status NOT IN ('declined', 'expired', 'viewed', 'cancelled'));
    RETURN pg_catalog.jsonb_build_object('outcome', 'recorded');
  END IF;

  DELETE FROM zoho_webhook_security.pending_completions reservation
  WHERE reservation.agreement_id = agreement.id AND reservation.expires_at <= pg_catalog.clock_timestamp();
  IF EXISTS (SELECT FROM zoho_webhook_security.pending_completions reservation WHERE reservation.agreement_id = agreement.id)
  THEN RETURN pg_catalog.jsonb_build_object('outcome', 'busy'); END IF;

  handle := pg_catalog.encode(extensions.gen_random_bytes(32), 'hex');
  INSERT INTO zoho_webhook_security.pending_completions(agreement_id, request_id, handle_digest, expires_at)
  VALUES (agreement.id, agreement.request_id, extensions.digest(handle, 'sha256'),
    pg_catalog.clock_timestamp() + interval '5 minutes');
  RETURN pg_catalog.jsonb_build_object('outcome', 'reserved', 'handle', handle);
END;
$admit_zoho$;

CREATE OR REPLACE FUNCTION public.complete_zoho_webhook_agreement(p_handle text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = pg_catalog, public, pg_temp
AS $complete_zoho$
DECLARE
  digest bytea;
  reservation zoho_webhook_security.pending_completions;
  agreement public.agreements;
  competitor public.competitors;
  pdf_path text;
  previous_status text;
  completed_at timestamptz;
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho webhook scope denied'; END IF;
  IF p_handle IS NULL OR p_handle !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  digest := extensions.digest(p_handle, 'sha256');

  SELECT r.* INTO reservation FROM zoho_webhook_security.pending_completions r
  WHERE r.handle_digest = digest AND r.expires_at > pg_catalog.clock_timestamp();
  IF NOT FOUND THEN RETURN false; END IF;

  -- Match the lock order used by other consent writers and revalidate after locking.
  SELECT c.* INTO competitor FROM public.competitors c
  JOIN public.agreements a ON a.competitor_id = c.id
  WHERE a.id = reservation.agreement_id FOR UPDATE OF c;
  IF NOT FOUND THEN RETURN false; END IF;
  SELECT a.* INTO agreement FROM public.agreements a
  WHERE a.id = reservation.agreement_id AND a.competitor_id = competitor.id
    AND a.provider = 'zoho' AND a.request_id = reservation.request_id
  FOR UPDATE;
  IF NOT FOUND OR EXISTS (
    SELECT FROM public.agreements duplicate
    WHERE duplicate.provider = 'zoho' AND duplicate.request_id = agreement.request_id AND duplicate.id <> agreement.id
  ) THEN RETURN false; END IF;

  SELECT r.* INTO reservation FROM zoho_webhook_security.pending_completions r
  WHERE r.handle_digest = digest AND r.agreement_id = agreement.id AND r.expires_at > pg_catalog.clock_timestamp()
  FOR UPDATE;
  IF NOT FOUND THEN RETURN false; END IF;
  IF agreement.status IN ('completed', 'completed_manual') THEN
    DELETE FROM zoho_webhook_security.pending_completions WHERE agreement_id = agreement.id;
    RETURN true;
  END IF;
  IF agreement.status = 'print_ready' OR agreement.metadata->'isPrintMode' = 'true'::jsonb
    OR agreement.template_kind NOT IN ('minor', 'adult')
  THEN RETURN false; END IF;

  pdf_path := 'signed/' || agreement.request_id || '.pdf';
  PERFORM FROM storage.objects object JOIN storage.buckets bucket ON bucket.id = object.bucket_id
  WHERE bucket.id = 'signatures' AND bucket.public IS FALSE AND object.name = pdf_path
    AND object.archived_at IS NULL AND NOT object.is_delete_marker
  FOR SHARE OF object;
  IF NOT FOUND THEN RETURN false; END IF;

  completed_at := pg_catalog.clock_timestamp();
  previous_status := competitor.status;
  IF agreement.template_kind = 'adult' THEN
    competitor.participation_agreement_date := completed_at;
  ELSE
    competitor.media_release_date := completed_at;
  END IF;
  competitor.status := public.derive_competitor_status(competitor);
  UPDATE public.competitors c
  SET participation_agreement_date = competitor.participation_agreement_date,
      media_release_date = competitor.media_release_date, status = competitor.status
  WHERE c.id = competitor.id;

  UPDATE public.agreements a SET status = 'completed', completion_source = 'zoho',
      signed_pdf_path = pdf_path, updated_at = completed_at WHERE a.id = agreement.id;

  INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
  VALUES (NULL, 'agreement_signed', 'agreement', agreement.id, pg_catalog.jsonb_build_object(
    'competitor_id', competitor.id, 'provider', 'zoho', 'request_id', agreement.request_id,
    'signed_at', completed_at, 'signed_via', 'zoho_webhook', 'system_actor', 'zoho_webhook',
    'template_kind', agreement.template_kind
  ));

  IF competitor.status = 'profile' AND previous_status IS DISTINCT FROM 'profile' THEN
    IF (public.job_queue_enqueue('game_platform_onboard_competitors', pg_catalog.jsonb_build_object(
      'competitorIds', ARRAY[competitor.id], 'coachId', competitor.coach_id,
      'onlyActive', false, 'source', 'agreement_completed'
    ), completed_at, 5)).id IS NULL
    THEN RAISE EXCEPTION 'Agreement onboarding queue did not admit the completed row'; END IF;
  END IF;

  DELETE FROM zoho_webhook_security.pending_completions WHERE agreement_id = agreement.id;
  RETURN true;
END;
$complete_zoho$;

CREATE OR REPLACE FUNCTION public.release_zoho_webhook_completion(p_handle text)
RETURNS boolean
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $release_zoho$
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'Zoho webhook scope denied'; END IF;
  IF p_handle IS NULL OR p_handle !~ '^[a-f0-9]{64}$' THEN RETURN false; END IF;
  DELETE FROM zoho_webhook_security.pending_completions reservation
  WHERE reservation.handle_digest = extensions.digest(p_handle, 'sha256');
  RETURN FOUND;
END;
$release_zoho$;`
