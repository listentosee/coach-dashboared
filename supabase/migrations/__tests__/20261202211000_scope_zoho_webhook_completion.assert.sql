-- Catalog-only by default. Fixture mutations require a marked
-- disposable database and are rolled back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  expected record;
  routine oid;
  subject name;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('public.admit_zoho_webhook_event(text,text)', 'coach_ingress'),
    ('public.begin_zoho_agreement_completion(uuid,integer)', 'coach_app'),
    ('public.complete_zoho_agreement_job(uuid,integer)', 'coach_app'),
    ('zoho_webhook_security.can_insert_signed_pdf(text)', 'coach_app')
  ) routines(signature, role) LOOP
    routine := to_regprocedure(expected.signature);
    IF NOT EXISTS (SELECT FROM pg_proc p WHERE p.oid = routine AND p.proowner = 'postgres'::regrole AND p.prosecdef)
    THEN RAISE EXCEPTION 'Zoho webhook definer identity differs: %', expected.signature; END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role',
      'coach_ingress','coach_app','coach_admin']::name[] LOOP
      IF has_function_privilege(subject, routine, 'EXECUTE') IS DISTINCT FROM (subject = expected.role)
        OR has_function_privilege(subject, routine, 'EXECUTE WITH GRANT OPTION')
        OR has_schema_privilege(subject, 'zoho_webhook_security', 'USAGE,CREATE')
      THEN RAISE EXCEPTION 'Zoho webhook routine or private schema ACL differs'; END IF;
    END LOOP;
  END LOOP;
  IF NOT EXISTS (
    SELECT FROM pg_policy policy WHERE policy.polrelid = 'storage.objects'::regclass
      AND policy.polname = 'zoho_webhook_insert_reserved_pdf' AND policy.polcmd = 'a'
      AND policy.polroles = ARRAY['coach_app'::regrole::oid] AND policy.polqual IS NULL
      AND pg_get_expr(policy.polwithcheck, policy.polrelid)
        = '((bucket_id = ''signatures''::text) AND zoho_webhook_security.can_insert_signed_pdf(name))'
  ) OR NOT has_schema_privilege('coach_app','storage','USAGE')
    OR NOT has_table_privilege('coach_app','storage.objects','INSERT')
    OR has_any_column_privilege('coach_app','storage.objects','SELECT,UPDATE,REFERENCES')
    OR has_table_privilege('coach_app','storage.objects','DELETE,TRUNCATE,TRIGGER,MAINTAIN')
    OR has_any_column_privilege('coach_app','storage.buckets','SELECT,INSERT,UPDATE,REFERENCES')
  THEN RAISE EXCEPTION 'Zoho webhook insert-only Storage boundary differs'; END IF;
END;
$catalog$;
ROLLBACK;

\if :{?b3u_local_fixture}
\if :b3u_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE ids uuid[] := ARRAY(SELECT ('b3a00000-0000-4000-8000-' || lpad(n::text,12,'0'))::uuid
  FROM generate_series(231,245) n);
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3u Zoho completion fixture'
  THEN RAISE EXCEPTION 'Zoho behavior requires a marked disposable database'; END IF;
  INSERT INTO auth.users(id) VALUES (ids[1]);
  INSERT INTO public.profiles(id,email,role,first_name,last_name,full_name,school_name)
  VALUES (ids[1],'coach@b3u.fixture.invalid','coach','Fixture','Coach','Fixture Coach','Fixture School');

  INSERT INTO public.competitors(id,coach_id,first_name,last_name,grade,gender,race,ethnicity,
    years_competing,level_of_technology,is_18_or_over,email_school,parent_name,parent_email,game_platform_id,status)
  VALUES (ids[2],ids[1],'Adult','Fixture','12','fixture','fixture','fixture',1,'pc',true,
      'adult@b3u.fixture.invalid',NULL,NULL,ids[2]::text,'in_the_game_not_compliant'),
    (ids[3],ids[1],'Minor','Fixture','10','fixture','fixture','fixture',1,'pc',false,
      'minor@b3u.fixture.invalid','Fixture Parent','parent@b3u.fixture.invalid',NULL,'pending'),
    (ids[4],ids[1],'Rollback','Fixture','10','fixture','fixture','fixture',1,'pc',false,
      NULL,'Fixture Parent','parent2@b3u.fixture.invalid',NULL,'pending');

  INSERT INTO public.agreements(id,competitor_id,provider,request_id,template_kind,status,metadata)
  VALUES (ids[5],ids[2],'zoho','101','adult','sent',NULL),
    (ids[6],ids[3],'zoho','102','minor','sent',NULL),
    (ids[7],ids[4],'zoho','103','minor','sent',NULL),
    (ids[8],ids[2],'zoho','104','adult','sent','{"isPrintMode":true}'),
    (ids[9],ids[2],'zoho','105','adult','completed_manual','{"isPrintMode":true}'),
    (ids[10],ids[2],'zoho','106','adult','expired',NULL),
    (ids[11],ids[2],'zoho','107','adult','sent',NULL),
    (ids[12],ids[2],'zoho','107','adult','sent',NULL),
    (ids[13],ids[2],'fixture-other','108','adult','sent',NULL),
    (ids[14],ids[2],'zoho','109','adult','sent',NULL),
    (ids[15],ids[2],'zoho','110','adult','sent',NULL);
  UPDATE public.agreements
  SET completion_source = 'manual', manual_uploaded_path = 'manual/105.pdf', manual_completed_at = now()
  WHERE id = ids[9];
  INSERT INTO storage.buckets(id,name,public) VALUES ('coach-b3u-fixture-other','coach-b3u-fixture-other',false);
  PERFORM set_config('coach_b3u.ids', ids::text, true);
END;
$fixture$;

CREATE FUNCTION pg_temp.reject_zoho_onboarding_fixture()
RETURNS trigger LANGUAGE plpgsql AS $trigger$
BEGIN
  IF current_setting('coach_b3u.reject_enqueue', true) = 'true'
    AND NEW.task_type = 'game_platform_onboard_competitors' AND NEW.payload->>'source' = 'agreement_completed'
  THEN RAISE EXCEPTION 'Synthetic Zoho enqueue rejection'; END IF;
  RETURN NEW;
END;
$trigger$;
CREATE TRIGGER b3u_reject_zoho_onboarding_fixture BEFORE INSERT ON public.job_queue
  FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_zoho_onboarding_fixture();

SET LOCAL ROLE coach_ingress;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.admit_zoho_webhook_event('101','completed');
    RAISE EXCEPTION 'A direct scoped session admitted a Zoho event';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Zoho webhook scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_ingress;
DO $admission$
DECLARE request_id text;
BEGIN
  IF public.admit_zoho_webhook_event('104','completed')->>'outcome' IS DISTINCT FROM 'print_mode'
    OR public.admit_zoho_webhook_event('105','sent')->>'outcome' IS DISTINCT FROM 'already_completed'
    OR public.admit_zoho_webhook_event('106','sent')->>'outcome' IS DISTINCT FROM 'recorded'
    OR public.admit_zoho_webhook_event('107','completed')->>'outcome' IS DISTINCT FROM 'missing'
    OR public.admit_zoho_webhook_event('108','completed')->>'outcome' IS DISTINCT FROM 'missing'
  THEN RAISE EXCEPTION 'Zoho status or exact request admission differs'; END IF;
  BEGIN
    PERFORM public.admit_zoho_webhook_event('../101','completed');
    RAISE EXCEPTION 'An invalid Zoho request ID was accepted';
  EXCEPTION WHEN invalid_parameter_value THEN
    IF SQLERRM <> 'Invalid Zoho webhook event' THEN RAISE; END IF;
  END;

  FOREACH request_id IN ARRAY ARRAY['101','102','103','109','110'] LOOP
    IF public.admit_zoho_webhook_event(request_id,'completed') IS DISTINCT FROM '{"outcome":"queued"}'::jsonb
      OR public.admit_zoho_webhook_event(request_id,'completed') IS DISTINCT FROM '{"outcome":"duplicate"}'::jsonb
    THEN RAISE EXCEPTION 'Zoho completion admission did not deduplicate the active job'; END IF;
  END LOOP;
END;
$admission$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $jobs$
DECLARE
  ids constant uuid[] := current_setting('coach_b3u.ids')::uuid[];
  candidate record;
BEGIN
  IF EXISTS (SELECT FROM zoho_webhook_security.pending_completions)
    OR (SELECT count(*) FROM public.job_queue WHERE task_type='zoho_complete_agreement'
      AND status='pending' AND max_attempts=5) <> 5
  THEN RAISE EXCEPTION 'The callback reserved Storage or created the wrong number of jobs'; END IF;

  FOR candidate IN SELECT job.id, a.request_id FROM public.job_queue job
    JOIN public.agreements a ON a.id::text = job.payload->>'agreementId'
    WHERE job.task_type='zoho_complete_agreement' LOOP
    UPDATE public.job_queue SET status='running', attempts=1 WHERE id=candidate.id;
    PERFORM set_config('coach_b3u.job' || candidate.request_id,candidate.id::text,true);
  END LOOP;

  UPDATE public.agreements SET status='completed_manual', completion_source='manual',
    manual_uploaded_path='manual/109.pdf', manual_completed_at=now() WHERE id=ids[14];
END;
$jobs$;

SET LOCAL ROLE coach_app;
DO $without_reservation$
BEGIN
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('signatures','signed/101.pdf');
    RAISE EXCEPTION 'A pending callback alone granted an upload';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$without_reservation$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $begin_job$
DECLARE request_id text;
BEGIN
  BEGIN
    PERFORM public.begin_zoho_agreement_completion(current_setting('coach_b3u.job101')::uuid,2);
    RAISE EXCEPTION 'A stale Zoho completion claim reserved an upload';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Zoho completion claim denied' THEN RAISE; END IF;
  END;
  IF public.begin_zoho_agreement_completion(current_setting('coach_b3u.job109')::uuid,1)->>'outcome'
    IS DISTINCT FROM 'already_completed'
  THEN RAISE EXCEPTION 'An already completed queued agreement was not skipped'; END IF;
  FOREACH request_id IN ARRAY ARRAY['101','102','103','110'] LOOP
    IF public.begin_zoho_agreement_completion(current_setting('coach_b3u.job' || request_id)::uuid,1)
      IS DISTINCT FROM jsonb_build_object('outcome','ready','requestId',request_id)
    THEN RAISE EXCEPTION 'The current Zoho completion claim did not reserve its PDF'; END IF;
  END LOOP;
  IF public.complete_zoho_agreement_job(current_setting('coach_b3u.job101')::uuid,1) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Zoho completion accepted an absent PDF'; END IF;
END;
$begin_job$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

UPDATE zoho_webhook_security.pending_completions
SET expires_at = clock_timestamp() - interval '1 second' WHERE request_id = '110';
UPDATE public.job_queue SET attempts=2 WHERE id=current_setting('coach_b3u.job103')::uuid;

-- These inserts exercise the role and RLS checks evaluated by Storage.
SET LOCAL ROLE coach_app;
DO $storage$
DECLARE item record;
BEGIN
  FOR item IN SELECT * FROM (VALUES
    ('signatures','signed/103.pdf'),
    ('signatures','signed/104.pdf'),
    ('signatures','signed/109.pdf'),
    ('signatures','signed/110.pdf'),
    ('signatures','manual/101.pdf'),
    ('signatures','x'),
    ('coach-b3u-fixture-other','signed/101.pdf')
  ) AS denied(bucket_id, object_name) LOOP
    BEGIN
      INSERT INTO storage.objects(bucket_id,name) VALUES (item.bucket_id,item.object_name);
      RAISE EXCEPTION 'Unreserved or cross-bucket Storage insert was admitted';
    EXCEPTION WHEN insufficient_privilege THEN NULL;
    END;
  END LOOP;
  INSERT INTO storage.objects(bucket_id,name) VALUES
    ('signatures','signed/101.pdf'),('signatures','signed/102.pdf');
  BEGIN
    PERFORM FROM storage.objects;
    RAISE EXCEPTION 'Worker read Storage directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE storage.objects SET name='signed/999.pdf';
    RAISE EXCEPTION 'Worker overwrote Storage directly';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$storage$;
RESET ROLE;

SET LOCAL ROLE coach_ingress;
DO $ingress_storage$
BEGIN
  BEGIN
    INSERT INTO storage.objects(bucket_id,name) VALUES ('signatures','signed/101.pdf');
    RAISE EXCEPTION 'Ingress kept the worker Storage privilege';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$ingress_storage$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $complete$
BEGIN
  IF public.complete_zoho_agreement_job(current_setting('coach_b3u.job110')::uuid,1) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'An expired Zoho reservation reached completion'; END IF;
  IF public.complete_zoho_agreement_job(current_setting('coach_b3u.job101')::uuid,1) IS DISTINCT FROM true
    OR public.complete_zoho_agreement_job(current_setting('coach_b3u.job102')::uuid,1) IS DISTINCT FROM true
    OR public.complete_zoho_agreement_job(current_setting('coach_b3u.job101')::uuid,1) IS DISTINCT FROM false
  THEN RAISE EXCEPTION 'Zoho completion was missing or duplicated'; END IF;

  IF public.begin_zoho_agreement_completion(current_setting('coach_b3u.job103')::uuid,2)->>'outcome'
    IS DISTINCT FROM 'ready'
  THEN RAISE EXCEPTION 'The new attempt did not replace its reservation'; END IF;
  BEGIN
    PERFORM public.complete_zoho_agreement_job(current_setting('coach_b3u.job103')::uuid,1);
    RAISE EXCEPTION 'An expired Zoho job attempt reached completion';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM <> 'Zoho completion claim denied' THEN RAISE; END IF;
  END;
  INSERT INTO storage.objects(bucket_id,name) VALUES ('signatures','signed/103.pdf');
  PERFORM set_config('coach_b3u.reject_enqueue','true',true);
  BEGIN
    PERFORM public.complete_zoho_agreement_job(current_setting('coach_b3u.job103')::uuid,2);
    RAISE EXCEPTION 'Zoho completion ignored an enqueue failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Synthetic Zoho enqueue rejection' THEN RAISE; END IF;
  END;
  IF (public.job_worker_fail(current_setting('coach_b3u.job110')::uuid,1,'Zoho agreement completion failed',60000)).status
    IS DISTINCT FROM 'pending'
  THEN RAISE EXCEPTION 'The first failed Zoho attempt did not retry'; END IF;
END;
$complete$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $retry_state$
DECLARE failed_job public.job_queue;
BEGIN
  SELECT * INTO failed_job FROM public.job_queue WHERE id=current_setting('coach_b3u.job110')::uuid;
  IF failed_job.run_at IS DISTINCT FROM now() + interval '60 seconds'
    OR failed_job.last_error IS DISTINCT FROM 'Zoho agreement completion failed'
  THEN RAISE EXCEPTION 'Zoho retry delay or fixed error differs'; END IF;
  UPDATE public.job_queue SET attempts=5,status='running' WHERE id=failed_job.id;
END;
$retry_state$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $exhausted$
BEGIN
  IF (public.job_worker_fail(current_setting('coach_b3u.job110')::uuid,5,'Zoho agreement completion failed',60000)).status
    IS DISTINCT FROM 'failed'
  THEN RAISE EXCEPTION 'The fifth Zoho attempt did not settle as failed'; END IF;
END;
$exhausted$;
RESET ROLE;

SET LOCAL ROLE coach_ingress;
DO $late_events$
BEGIN
  IF public.admit_zoho_webhook_event('101','expired')->>'outcome' IS DISTINCT FROM 'already_completed'
    OR public.admit_zoho_webhook_event('102','completed')->>'outcome' IS DISTINCT FROM 'already_completed'
  THEN RAISE EXCEPTION 'A late callback changed a completed agreement'; END IF;
END;
$late_events$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $verify$
DECLARE ids constant uuid[] := current_setting('coach_b3u.ids')::uuid[];
  queued uuid;
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[2] AND participation_agreement_date IS NOT NULL
      AND media_release_date IS NULL AND status = 'complete')
    OR NOT EXISTS (SELECT FROM public.competitors WHERE id = ids[3] AND media_release_date IS NOT NULL
      AND participation_agreement_date IS NULL AND status = 'profile')
    OR EXISTS (SELECT FROM public.competitors WHERE id = ids[4] AND (status <> 'pending' OR media_release_date IS NOT NULL))
  THEN RAISE EXCEPTION 'Zoho completion consent, age-group or status writes differ'; END IF;

  IF (SELECT count(*) FROM public.agreements WHERE id IN (ids[5],ids[6]) AND status = 'completed'
      AND completion_source = 'zoho' AND signed_pdf_path = 'signed/' || request_id || '.pdf') <> 2
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id = ids[7] AND status = 'sent' AND signed_pdf_path IS NULL)
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id = ids[8] AND status = 'print_ready')
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id = ids[9] AND status = 'completed_manual')
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id = ids[10] AND status = 'expired')
    OR EXISTS (SELECT FROM zoho_webhook_security.pending_completions WHERE agreement_id IN (ids[5],ids[6],ids[14]))
    OR NOT EXISTS (SELECT FROM public.agreements WHERE id=ids[15] AND status='sent' AND signed_pdf_path IS NULL)
  THEN RAISE EXCEPTION 'Zoho agreement state or reservation cleanup differs'; END IF;

  IF (SELECT count(*) FROM public.activity_logs WHERE entity_id IN (ids[5],ids[6])
    AND action='agreement_signed' AND entity_type='agreement' AND user_id IS NULL
    AND metadata ?& ARRAY['competitor_id','provider','request_id','signed_at','signed_via','system_actor','template_kind']
    AND metadata->>'system_actor' = 'zoho_webhook') <> 2
    OR EXISTS (SELECT FROM public.activity_logs WHERE entity_id = ids[7])
  THEN RAISE EXCEPTION 'Zoho audit rows were missing, duplicated or escaped rollback'; END IF;

  SELECT id INTO STRICT queued FROM public.job_queue WHERE task_type = 'game_platform_onboard_competitors'
    AND payload = jsonb_build_object('source','agreement_completed','competitorIds',ARRAY[ids[3]],
      'coachId',ids[1],'onlyActive',false) AND status = 'pending';
  IF (SELECT count(*) FROM public.job_queue WHERE payload->>'source' = 'agreement_completed') <> 1
  THEN RAISE EXCEPTION 'Zoho completion enqueued an extra or rolled-back job'; END IF;
  UPDATE public.job_queue SET status='running', attempts=1 WHERE id=queued;
  PERFORM set_config('coach_b3u.queued',queued::text,true);
END;
$verify$;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;
DO $worker$
DECLARE
  queued constant uuid := current_setting('coach_b3u.queued')::uuid;
  ids constant uuid[] := current_setting('coach_b3u.ids')::uuid[];
BEGIN
  IF public.read_profile_onboarding_job(queued,1)->>'outcome' IS DISTINCT FROM 'ready'
  THEN RAISE EXCEPTION 'Claim-scoped onboarding rejected the authorized agreement completion source'; END IF;
  IF public.record_profile_onboarding_failure(queued,1,'provider_failed') IS DISTINCT FROM true
    OR public.record_profile_onboarding_coach(queued,1,901,'fixture-coach','approved') IS DISTINCT FROM true
    OR public.complete_profile_onboarding_job(queued,1,902,'fixture-student','approved',
      'minor@b3u.fixture.invalid',ids[1]::text) IS DISTINCT FROM true
  THEN RAISE EXCEPTION 'An onboarding write rejected the authorized agreement completion source'; END IF;
END;
$worker$;
RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $disclosure$
DECLARE ids constant uuid[] := current_setting('coach_b3u.ids')::uuid[];
BEGIN
  IF NOT EXISTS (SELECT FROM public.activity_logs WHERE action='data_disclosed_game_platform'
    AND entity_id=ids[3] AND user_id IS NULL) THEN RAISE EXCEPTION 'Agreement job disclosure has the wrong actor'; END IF;
END;
$disclosure$;
ROLLBACK;
\endif
\endif
