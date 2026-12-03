-- Catalog-only by default. Mutating assertions run only on a marked
-- disposable database and roll back all fixture records and triggers.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  routine regprocedure := 'public.record_sendgrid_email_events(jsonb)'::regprocedure;
  subject name;
  relation regclass;
BEGIN
  IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole
    AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = 'jsonb'::regtype
    AND p.provolatile = 'v' AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""'])
    OR (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace
      AND proname = 'record_sendgrid_email_events') <> 1
  THEN RAISE EXCEPTION 'SendGrid event routine identity differs'; END IF;

  IF EXISTS (
    SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
    WHERE p.oid = routine AND (acl.grantor <> 'postgres'::regrole
      OR acl.grantee NOT IN ('postgres'::regrole, 'coach_ingress'::regrole)
      OR (acl.grantee = 'coach_ingress'::regrole AND acl.is_grantable))
  ) THEN RAISE EXCEPTION 'SendGrid event routine direct ACL differs'; END IF;

  FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role',
    'coach_ingress','coach_app','coach_admin']::name[] LOOP
    IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_ingress')
      OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
    THEN RAISE EXCEPTION 'SendGrid event routine effective ACL differs'; END IF;
  END LOOP;

  FOREACH relation IN ARRAY ARRAY['public.competitor_certificates','public.competitor_announcement_campaigns',
    'public.competitor_announcement_recipients','public.competitors','public.agreements']::regclass[] LOOP
    IF has_any_column_privilege('coach_ingress', relation, 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege('coach_ingress', relation, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    THEN RAISE EXCEPTION 'Ingress can access a SendGrid event table directly'; END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3t_local_fixture}
\if :b3t_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
    FROM generate_series(201,219) n);
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3t SendGrid event fixture'
  THEN RAISE EXCEPTION 'SendGrid event behavior requires a marked disposable database'; END IF;

  INSERT INTO auth.users(id) VALUES (ids[1]);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
    VALUES (ids[1],'coach@b3t.fixture.invalid','coach','Fixture Coach','Fixture','Coach','Fixture School');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name,parent_email)
    VALUES (ids[2],ids[1],'Fixture','One',' Primary@B3T.Fixture.Invalid '),
           (ids[3],ids[1],'Fixture','Two','second@b3t.fixture.invalid'),
           (ids[4],ids[1],'Fixture','Three','rollback@b3t.fixture.invalid');
  INSERT INTO public.competitor_certificates(id,competitor_id,certificate_year) VALUES (ids[5],ids[2],2026);
  INSERT INTO public.competitor_announcement_campaigns(id,created_by,subject,body_markdown,body_html,status)
    VALUES (ids[6],ids[1],'Fixture','Fixture','Fixture','sending'),
           (ids[7],ids[1],'Duplicate fixture','Fixture','Fixture','sending');
  INSERT INTO public.competitor_announcement_recipients(id,campaign_id,competitor_id,email)
    VALUES (ids[8],ids[6],ids[2],'first@b3t.fixture.invalid'),
           (ids[9],ids[6],ids[3],'second@b3t.fixture.invalid'),
           (ids[10],ids[7],ids[2],'first@b3t.fixture.invalid'),
           (ids[11],ids[7],ids[2],'first@b3t.fixture.invalid');
  INSERT INTO public.agreements(id,competitor_id,request_id,template_kind,recipient_email_verification_status)
    VALUES (ids[12],ids[2],'b3t-bounce-fixture','minor','pending'),
           (ids[13],ids[3],'b3t-delivery-fixture','minor','pending'),
           (ids[14],ids[4],'b3t-rollback-fixture','minor','pending'),
           (ids[15],ids[4],'b3t-adult-fixture','adult','pending');
  PERFORM set_config('coach_b3t.ids', ids::text, true);
END;
$fixture$;

CREATE FUNCTION pg_temp.reject_sendgrid_parent_fixture()
RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  IF current_setting('coach_b3t.reject_parent', true) = 'true' AND NEW.parent_email_is_valid IS FALSE
  THEN RAISE EXCEPTION 'Synthetic parent update rejection'; END IF;
  RETURN NEW;
END;
$trigger$;
CREATE TRIGGER b3t_reject_sendgrid_parent_fixture BEFORE UPDATE ON public.competitors
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_sendgrid_parent_fixture();

SET LOCAL ROLE coach_ingress;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.record_sendgrid_email_events('[]');
    RAISE EXCEPTION 'A direct role session reached the SendGrid routine';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'SendGrid event scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_ingress;
DO $gateway$
DECLARE
  ids constant uuid[] := current_setting('coach_b3t.ids')::uuid[];
  certificate constant jsonb := jsonb_build_object('kind','certificate','certificate_id',ids[5]);
  first_recipient constant jsonb := jsonb_build_object('kind','announcement','campaign_id',ids[6],'competitor_id',ids[2]);
  second_recipient constant jsonb := jsonb_build_object('kind','announcement','campaign_id',ids[6],'competitor_id',ids[3]);
  first_probe constant jsonb := jsonb_build_object('kind','parent_probe','agreement_id',ids[12],'competitor_id',ids[2],
    'recipient','primary@b3t.fixture.invalid');
  second_probe constant jsonb := jsonb_build_object('kind','parent_probe','agreement_id',ids[13],'competitor_id',ids[3],
    'recipient','second@b3t.fixture.invalid');
  empty_counts constant jsonb := '{"ignored":0,"updatedAgreements":0,"markedInvalid":0,
    "updatedAnnouncementRecipients":0,"completedCampaigns":0}';
  receipt jsonb;
  invalid jsonb;
BEGIN
  FOREACH invalid IN ARRAY ARRAY[NULL, '{}'::jsonb, (SELECT jsonb_agg(1) FROM generate_series(1,1001)),
    jsonb_build_array(repeat('x',600000))]::jsonb[] LOOP
    BEGIN
      PERFORM public.record_sendgrid_email_events(invalid);
      RAISE EXCEPTION 'An invalid event batch was accepted';
    EXCEPTION WHEN invalid_parameter_value THEN
      IF SQLERRM <> 'Invalid SendGrid event batch' THEN RAISE; END IF;
    END;
  END LOOP;

  receipt := public.record_sendgrid_email_events(jsonb_build_array(
    certificate || '{"event":"open"}', certificate || '{"event":"click"}',
    certificate || '{"event":"delivered"}', certificate || '{"event":"open"}',
    first_recipient || '{"event":"bounce","classification":"invalid_address"}',
    first_recipient || '{"event":"open"}',
    first_recipient || jsonb_build_object('campaign_id',ids[7],'event','blocked'),
    first_recipient || jsonb_build_object('competitor_id',ids[4],'event','delivered'),
    first_probe || '{"event":"bounce","classification":"mailbox_unavailable"}',
    first_probe || '{"event":"delivered"}',
    first_probe || '{"event":"dropped","recipient":"stale@b3t.fixture.invalid"}',
    first_probe || jsonb_build_object('agreement_id',ids[13],'event','blocked'),
    second_probe || '{"event":"delivered"}',
    certificate || jsonb_build_object('certificate_id',ids[19],'event','open'),
    certificate || '{"event":"open","reason":"should not reach a column"}',
    first_probe || jsonb_build_object('event','bounce','recipient',repeat('x',321)),
    first_probe || jsonb_build_object('event','bounce','classification',repeat('y',65)),
    jsonb_build_object('kind','parent_probe','agreement_id',ids[15],'competitor_id',ids[4],'event','bounce',
      'recipient','rollback@b3t.fixture.invalid'),
    '[]'::jsonb, NULL
  ));
  IF receipt IS DISTINCT FROM '{"ignored":11,"updatedAgreements":3,"markedInvalid":1,
    "updatedAnnouncementRecipients":4,"completedCampaigns":0}'::jsonb
  THEN RAISE EXCEPTION 'SendGrid event counts differ: %', receipt; END IF;

  receipt := public.record_sendgrid_email_events(jsonb_build_array(
    first_recipient || '{"event":"delivered"}',
    second_recipient || '{"event":"dropped","classification":"reason@b3t.fixture.invalid"}',
    first_probe || '{"event":"bounce","classification":"mailbox_unavailable"}'
  ));
  IF receipt IS DISTINCT FROM (empty_counts || '{"updatedAnnouncementRecipients":2,"completedCampaigns":1}')::jsonb
  THEN RAISE EXCEPTION 'Campaign terminal settlement counts differ: %', receipt; END IF;

  receipt := public.record_sendgrid_email_events(jsonb_build_array(
    certificate || '{"event":"delivered"}', first_recipient || '{"event":"delivered"}',
    first_probe || '{"event":"delivered"}', second_probe || '{"event":"delivered"}'
  ));
  IF receipt IS DISTINCT FROM empty_counts THEN RAISE EXCEPTION 'A repeated event counted as an update'; END IF;

  PERFORM set_config('coach_b3t.reject_parent','true',true);
  BEGIN
    PERFORM public.record_sendgrid_email_events(jsonb_build_array(
      jsonb_build_object('kind','parent_probe','agreement_id',ids[14],'competitor_id',ids[4],'event','bounce',
        'recipient','rollback@b3t.fixture.invalid','classification','technical')
    ));
    RAISE EXCEPTION 'SendGrid event routine ignored a parent update failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Synthetic parent update rejection' THEN RAISE; END IF;
  END;
END;
$gateway$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $state$
DECLARE ids constant uuid[] := current_setting('coach_b3t.ids')::uuid[];
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitor_certificates WHERE id=ids[5]
    AND opened_at IS NOT NULL AND clicked_at IS NOT NULL AND emailed_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public.competitor_announcement_campaigns
      WHERE id=ids[6] AND status='sent' AND completed_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public.competitor_announcement_recipients
      WHERE id=ids[8] AND status='delivered' AND error IS NULL AND opened_at IS NOT NULL)
    OR NOT EXISTS (SELECT FROM public.competitor_announcement_recipients
      WHERE id=ids[9] AND status='dropped' AND error='SendGrid drop (unclassified)')
    OR EXISTS (SELECT FROM public.competitor_announcement_recipients
      WHERE campaign_id=ids[7] AND (status<>'queued' OR error IS NOT NULL))
  THEN RAISE EXCEPTION 'Certificate or announcement event state differs'; END IF;

  IF NOT EXISTS (SELECT FROM public.agreements WHERE id=ids[12] AND recipient_email_verification_status='bounce'
    AND recipient_email_verification_error='SendGrid bounce (mailbox unavailable)')
    OR NOT EXISTS (SELECT FROM public.competitors WHERE id=ids[2] AND parent_email_is_valid IS FALSE
      AND parent_email_validated_at IS NOT NULL AND parent_email_invalid_reason='SendGrid bounce (mailbox unavailable)')
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id=ids[13] AND recipient_email_verification_status='delivered'
      AND recipient_email_verification_error IS NULL)
    OR EXISTS (SELECT FROM public.competitors WHERE id IN (ids[3],ids[4]) AND
      (parent_email_is_valid IS NOT NULL OR parent_email_validated_at IS NOT NULL OR parent_email_invalid_reason IS NOT NULL))
    OR EXISTS (SELECT FROM public.agreements WHERE id IN (ids[14],ids[15]) AND
      (recipient_email_verification_status IS DISTINCT FROM 'pending' OR recipient_email_verification_error IS NOT NULL))
  THEN RAISE EXCEPTION 'Parent probe status, safety checks or atomic rollback differ'; END IF;
END;
$state$;
ROLLBACK;
\endif
\endif
