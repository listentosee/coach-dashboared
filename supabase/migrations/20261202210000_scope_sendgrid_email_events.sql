-- Generated from deploy/db-roles/coach-role-grants.json by scripts/db-roles/render-active.ts.
-- SQL body SHA-256: 31653c6a929c9560f5d41ad4400ecb1c0794a2cdeb520c236fe42a01decbe0ad
BEGIN;

SET LOCAL search_path = pg_catalog;

DO $preflight$
BEGIN
  IF current_user <> 'postgres' OR NOT EXISTS (

    SELECT WHERE NOT EXISTS (
      SELECT FROM (VALUES
        ('competitor_certificates', 'id', 'uuid'::regtype),
        ('competitor_certificates', 'opened_at', 'timestamptz'::regtype),
        ('competitor_certificates', 'clicked_at', 'timestamptz'::regtype),
        ('competitor_certificates', 'emailed_at', 'timestamptz'::regtype),
        ('competitor_certificates', 'updated_at', 'timestamptz'::regtype),
        ('competitor_announcement_campaigns', 'id', 'uuid'::regtype),
        ('competitor_announcement_campaigns', 'status', 'text'::regtype),
        ('competitor_announcement_campaigns', 'completed_at', 'timestamptz'::regtype),
        ('competitor_announcement_recipients', 'id', 'uuid'::regtype),
        ('competitor_announcement_recipients', 'campaign_id', 'uuid'::regtype),
        ('competitor_announcement_recipients', 'competitor_id', 'uuid'::regtype),
        ('competitor_announcement_recipients', 'status', 'text'::regtype),
        ('competitor_announcement_recipients', 'error', 'text'::regtype),
        ('competitor_announcement_recipients', 'opened_at', 'timestamptz'::regtype),
        ('competitor_announcement_recipients', 'clicked_at', 'timestamptz'::regtype),
        ('competitor_announcement_recipients', 'updated_at', 'timestamptz'::regtype),
        ('agreements', 'id', 'uuid'::regtype),
        ('agreements', 'competitor_id', 'uuid'::regtype),
        ('agreements', 'provider', 'text'::regtype),
        ('agreements', 'template_kind', 'text'::regtype),
        ('agreements', 'recipient_email_verification_status', 'text'::regtype),
        ('agreements', 'recipient_email_verification_error', 'text'::regtype),
        ('competitors', 'id', 'uuid'::regtype),
        ('competitors', 'parent_email', 'text'::regtype),
        ('competitors', 'parent_email_is_valid', 'boolean'::regtype),
        ('competitors', 'parent_email_validated_at', 'timestamptz'::regtype),
        ('competitors', 'parent_email_invalid_reason', 'text'::regtype)
      ) AS expected(relation_name, column_name, column_type)
      LEFT JOIN pg_class relation ON relation.oid = to_regclass('public.' || expected.relation_name)
      LEFT JOIN pg_attribute field ON field.attrelid = relation.oid AND field.attname = expected.column_name
        AND field.attnum > 0 AND NOT field.attisdropped
      WHERE relation.oid IS NULL OR relation.relkind <> 'r'
        OR relation.relowner <> 'postgres'::regrole OR NOT relation.relrowsecurity
        OR field.atttypid IS DISTINCT FROM expected.column_type
    ) AND EXISTS (
      SELECT FROM pg_trigger trigger
      WHERE trigger.tgrelid = 'public.competitor_certificates'::regclass AND NOT trigger.tgisinternal
        AND trigger.tgname = 'update_competitor_certificates_updated_at'
        AND trigger.tgfoid = to_regprocedure('public.update_updated_at_column()')
        AND trigger.tgenabled IN ('O','A')
    )
  ) OR EXISTS (
    SELECT FROM pg_proc routine
    WHERE routine.pronamespace = 'public'::regnamespace AND routine.proname = 'record_sendgrid_email_events'
      AND (routine.oid IS DISTINCT FROM to_regprocedure('public.record_sendgrid_email_events(jsonb)')::oid
        OR routine.proowner <> 'postgres'::regrole
        OR obj_description(routine.oid, 'pg_proc') IS DISTINCT FROM 'coach-dashboard B3t SendGrid events')
  ) THEN
    RAISE EXCEPTION 'Scoped SendGrid events migration prerequisites do not match';
  END IF;
END;
$preflight$;

CREATE OR REPLACE FUNCTION public.record_sendgrid_email_events(p_events jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $sendgrid_events$
DECLARE
  item jsonb;
  kind text;
  event_type text;
  classification text;
  reason text;
  target_id uuid;
  actor_competitor uuid;
  recipient_ids uuid[];
  recipient_email text;
  status_value text;
  event_time timestamptz;
  changed integer;
  ignored integer := 0;
  agreements_changed integer := 0;
  parent_addresses_marked integer := 0;
  recipients_changed integer := 0;
  campaigns_completed integer := 0;
  terminal_recipient_statuses constant text[] := ARRAY['delivered','bounced','dropped','blocked','skipped','unconfirmed'];
  uuid_pattern constant text := '^[a-fA-F0-9]{8}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{4}-[a-fA-F0-9]{12}$';
BEGIN
  IF session_user <> 'authenticator' OR pg_catalog.current_setting('role', true) IS DISTINCT FROM 'coach_ingress'
  THEN RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'SendGrid event scope denied'; END IF;
  IF pg_catalog.jsonb_typeof(p_events) IS DISTINCT FROM 'array'
    OR pg_catalog.pg_column_size(p_events) > 550000
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid SendGrid event batch'; END IF;
  IF pg_catalog.jsonb_array_length(p_events) > 1000
  THEN RAISE EXCEPTION USING ERRCODE = '22023', MESSAGE = 'Invalid SendGrid event batch'; END IF;

  -- Take locks in the same target order across overlapping batches. Preserve
  -- provider event order within the same certificate, campaign or competitor.
  FOR item IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_events) WITH ORDINALITY AS batch(value, ordinal)
    ORDER BY value->>'kind',
      pg_catalog.lower(COALESCE(value->>'certificate_id', value->>'campaign_id', value->>'competitor_id')),
      ordinal
  LOOP
    IF pg_catalog.jsonb_typeof(item) IS DISTINCT FROM 'object'
    THEN ignored := ignored + 1; CONTINUE; END IF;
    IF EXISTS (
        SELECT FROM pg_catalog.jsonb_each(item) AS field(key, value)
        WHERE field.key NOT IN ('kind','event','certificate_id','campaign_id','competitor_id',
          'agreement_id','recipient','classification')
          OR pg_catalog.jsonb_typeof(field.value) <> 'string'
          OR pg_catalog.octet_length(field.value #>> '{}') >
            CASE WHEN field.key = 'recipient' THEN 320 ELSE 64 END
      )
    THEN ignored := ignored + 1; CONTINUE; END IF;

    kind := item->>'kind';
    event_type := item->>'event';
    event_time := pg_catalog.clock_timestamp();
    IF event_type IS NULL THEN ignored := ignored + 1; CONTINUE; END IF;

    IF kind = 'certificate' THEN
      IF event_type NOT IN ('open', 'click', 'delivered')
        OR (item->>'certificate_id' ~ uuid_pattern) IS DISTINCT FROM true
        OR item - ARRAY['kind','event','certificate_id'] <> '{}'::jsonb
      THEN ignored := ignored + 1; CONTINUE; END IF;

      target_id := (item->>'certificate_id')::uuid;
      PERFORM FROM public.competitor_certificates certificate WHERE certificate.id = target_id FOR UPDATE;
      IF NOT FOUND THEN ignored := ignored + 1; CONTINUE; END IF;
      UPDATE public.competitor_certificates certificate
      SET opened_at = CASE WHEN event_type = 'open' THEN event_time ELSE certificate.opened_at END,
          clicked_at = CASE WHEN event_type = 'click' THEN event_time ELSE certificate.clicked_at END,
          emailed_at = CASE WHEN event_type = 'delivered' THEN event_time ELSE certificate.emailed_at END
      WHERE certificate.id = target_id AND (
        (event_type = 'open' AND certificate.opened_at IS NULL)
        OR (event_type = 'click' AND certificate.clicked_at IS NULL)
        OR (event_type = 'delivered' AND certificate.emailed_at IS NULL)
      );
      GET DIAGNOSTICS changed = ROW_COUNT;
      IF event_type = 'delivered' THEN
        agreements_changed := agreements_changed + changed;
      ELSE
        recipients_changed := recipients_changed + changed;
      END IF;
      CONTINUE;
    END IF;

    classification := CASE item->>'classification'
      WHEN 'invalid_address' THEN 'invalid address'
      WHEN 'technical' THEN 'technical issue'
      WHEN 'content' THEN 'content'
      WHEN 'reputation' THEN 'sender reputation'
      WHEN 'frequency_volume' THEN 'sending frequency or volume'
      WHEN 'mailbox_unavailable' THEN 'mailbox unavailable'
      ELSE 'unclassified'
    END;
    reason := CASE event_type
      WHEN 'bounce' THEN 'SendGrid bounce (' || classification || ')'
      WHEN 'dropped' THEN 'SendGrid drop (' || classification || ')'
      WHEN 'blocked' THEN 'SendGrid block (' || classification || ')'
    END;

    IF kind = 'announcement' THEN
      IF event_type NOT IN ('open','click','delivered','bounce','dropped','blocked')
        OR (item->>'campaign_id' ~ uuid_pattern) IS DISTINCT FROM true
        OR (item->>'competitor_id' ~ uuid_pattern) IS DISTINCT FROM true
        OR item - ARRAY['kind','event','campaign_id','competitor_id','classification'] <> '{}'::jsonb
      THEN ignored := ignored + 1; CONTINUE; END IF;
      target_id := (item->>'campaign_id')::uuid;
      actor_competitor := (item->>'competitor_id')::uuid;
      -- Serializes completion for this campaign and blocks new FK references
      -- while checking the otherwise unenforced recipient pair.
      PERFORM FROM public.competitor_announcement_campaigns campaign WHERE campaign.id = target_id FOR UPDATE;
      IF NOT FOUND THEN ignored := ignored + 1; CONTINUE; END IF;

      SELECT pg_catalog.array_agg(candidate.id) INTO recipient_ids FROM (
        SELECT recipient.id FROM public.competitor_announcement_recipients recipient
        WHERE recipient.campaign_id = target_id AND recipient.competitor_id = actor_competitor
        ORDER BY recipient.id LIMIT 2 FOR UPDATE
      ) candidate;
      IF pg_catalog.cardinality(recipient_ids) IS DISTINCT FROM 1
      THEN ignored := ignored + 1; CONTINUE; END IF;

      IF event_type IN ('open','click') THEN
        UPDATE public.competitor_announcement_recipients recipient
        SET opened_at = CASE WHEN event_type = 'open' THEN event_time ELSE recipient.opened_at END,
            clicked_at = CASE WHEN event_type = 'click' THEN event_time ELSE recipient.clicked_at END,
            updated_at = event_time
        WHERE recipient.id = recipient_ids[1] AND (
          (event_type = 'open' AND recipient.opened_at IS NULL)
          OR (event_type = 'click' AND recipient.clicked_at IS NULL)
        );
        GET DIAGNOSTICS changed = ROW_COUNT;
        recipients_changed := recipients_changed + changed;
        CONTINUE;
      END IF;

      status_value := CASE WHEN event_type = 'bounce' THEN 'bounced' ELSE event_type END;
      UPDATE public.competitor_announcement_recipients recipient
      SET status = status_value, error = reason, updated_at = event_time
      WHERE recipient.id = recipient_ids[1]
        AND (recipient.status IS DISTINCT FROM status_value OR recipient.error IS DISTINCT FROM reason);
      GET DIAGNOSTICS changed = ROW_COUNT;
      recipients_changed := recipients_changed + changed;

      UPDATE public.competitor_announcement_campaigns campaign
      SET status = 'sent', completed_at = event_time
      WHERE campaign.id = target_id AND campaign.status = 'sending' AND NOT EXISTS (
        SELECT FROM public.competitor_announcement_recipients recipient
        WHERE recipient.campaign_id = campaign.id AND recipient.status <> ALL(terminal_recipient_statuses)
      );
      GET DIAGNOSTICS changed = ROW_COUNT;
      campaigns_completed := campaigns_completed + changed;
      CONTINUE;
    END IF;

    IF kind = 'parent_probe' THEN
      IF event_type NOT IN ('delivered','bounce','dropped','blocked')
        OR (item->>'agreement_id' ~ uuid_pattern) IS DISTINCT FROM true
        OR (item->>'competitor_id' ~ uuid_pattern) IS DISTINCT FROM true
        OR item - ARRAY['kind','event','agreement_id','competitor_id','recipient','classification'] <> '{}'::jsonb
      THEN ignored := ignored + 1; CONTINUE; END IF;
      recipient_email := NULLIF(pg_catalog.lower(pg_catalog.btrim(item->>'recipient')), '');
      IF recipient_email IS NULL THEN ignored := ignored + 1; CONTINUE; END IF;
      target_id := (item->>'agreement_id')::uuid;
      actor_competitor := (item->>'competitor_id')::uuid;

      PERFORM FROM public.competitors competitor WHERE competitor.id = actor_competitor
        AND NULLIF(pg_catalog.lower(pg_catalog.btrim(competitor.parent_email)), '') = recipient_email
      FOR UPDATE;
      IF NOT FOUND THEN ignored := ignored + 1; CONTINUE; END IF;

      PERFORM FROM public.agreements agreement WHERE agreement.id = target_id
        AND agreement.competitor_id = actor_competitor AND agreement.provider = 'zoho'
        AND agreement.template_kind = 'minor'
      FOR UPDATE;
      IF NOT FOUND THEN ignored := ignored + 1; CONTINUE; END IF;

      UPDATE public.agreements agreement
      SET recipient_email_verification_status = event_type, recipient_email_verification_error = reason
      WHERE agreement.id = target_id
        AND (event_type <> 'delivered' OR agreement.recipient_email_verification_status NOT IN ('bounce','dropped','blocked'))
        AND (agreement.recipient_email_verification_status IS DISTINCT FROM event_type
          OR agreement.recipient_email_verification_error IS DISTINCT FROM reason);
      GET DIAGNOSTICS changed = ROW_COUNT;
      agreements_changed := agreements_changed + changed;

      IF reason IS NOT NULL THEN
        UPDATE public.competitors competitor
        SET parent_email_is_valid = false, parent_email_validated_at = event_time, parent_email_invalid_reason = reason
        WHERE competitor.id = actor_competitor
          AND (competitor.parent_email_is_valid IS DISTINCT FROM false
            OR competitor.parent_email_invalid_reason IS DISTINCT FROM reason
            OR competitor.parent_email_validated_at IS NULL);
        GET DIAGNOSTICS changed = ROW_COUNT;
        parent_addresses_marked := parent_addresses_marked + changed;
      END IF;
      CONTINUE;
    END IF;

    ignored := ignored + 1;
  END LOOP;

  RETURN pg_catalog.jsonb_build_object('ignored', ignored, 'updatedAgreements', agreements_changed,
    'markedInvalid', parent_addresses_marked, 'updatedAnnouncementRecipients', recipients_changed,
    'completedCampaigns', campaigns_completed);
END;
$sendgrid_events$;

REVOKE ALL ON FUNCTION public.record_sendgrid_email_events(jsonb)
  FROM PUBLIC, anon, authenticated, authenticator, service_role, coach_ingress, coach_app, coach_admin;
GRANT EXECUTE ON FUNCTION public.record_sendgrid_email_events(jsonb) TO coach_ingress;
COMMENT ON FUNCTION public.record_sendgrid_email_events(jsonb) IS 'coach-dashboard B3t SendGrid events';

DO $acl$
DECLARE
  routine regprocedure := 'public.record_sendgrid_email_events(jsonb)'::regprocedure;
  subject oid;
  owner_role oid := 'postgres'::regrole;
  ingress_role oid := 'coach_ingress'::regrole;
BEGIN
  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> owner_role OR acl.grantee NOT IN (owner_role, ingress_role)
      OR (acl.grantee = ingress_role AND acl.is_grantable))
  ) THEN
    RAISE EXCEPTION 'Scoped SendGrid events direct ACL does not match';
  END IF;
  FOREACH subject IN ARRAY ARRAY['anon'::regrole::oid, 'authenticated'::regrole::oid,
    'authenticator'::regrole::oid, 'service_role'::regrole::oid, 'coach_ingress'::regrole::oid,
    'coach_app'::regrole::oid, 'coach_admin'::regrole::oid] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = ingress_role)
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN
      RAISE EXCEPTION 'Scoped SendGrid events effective ACL does not match';
    END IF;
  END LOOP;
END;
$acl$;

NOTIFY pgrst, 'reload schema';
COMMIT;
