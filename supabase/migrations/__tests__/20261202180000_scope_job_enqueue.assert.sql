-- Read-only ACL checks by default. Behavior requires an explicitly marked,
-- network-isolated disposable database and its local superuser. Fixtures roll back.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  contract record;
  subject name;
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ('public.job_enqueue_roster(uuid,uuid,uuid,uuid[],boolean)'::regprocedure, ARRAY['coach_app','coach_admin']),
    ('public.job_enqueue_admin(uuid,text,uuid,boolean,integer,boolean,uuid)'::regprocedure, ARRAY['coach_admin']),
    ('public.job_enqueue_alert(uuid,uuid)'::regprocedure, ARRAY['coach_app']),
    ('public.job_enqueue_child(uuid,integer,uuid)'::regprocedure, ARRAY['coach_app'])
  ) entries(signature, admitted)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = contract.signature AND p.proowner = 'postgres'::regrole
        AND p.prosecdef AND p.prokind = 'f' AND p.prorettype = 'jsonb'::regtype AND NOT p.proretset
        AND p.proconfig = ARRAY['search_path=pg_catalog, public, pg_temp']
    ) THEN
      RAISE EXCEPTION 'Scoped enqueue routine catalog contract differs';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','service_role','authenticator','coach_ingress','coach_app','coach_admin']::name[]
    LOOP
      IF has_function_privilege(subject, contract.signature, 'EXECUTE')
          IS DISTINCT FROM (subject::text = ANY(contract.admitted))
        OR has_function_privilege(subject, contract.signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Scoped enqueue effective ACL differs';
      END IF;
    END LOOP;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc p WHERE p.pronamespace = 'public'::regnamespace AND p.proname IN (
    'job_enqueue_roster','job_enqueue_admin','job_enqueue_alert','job_enqueue_child'
  )) <> 4 THEN
    RAISE EXCEPTION 'Scoped enqueue overload exists';
  END IF;
  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_any_column_privilege(subject, 'public.job_queue', 'SELECT,INSERT,UPDATE,REFERENCES')
      OR has_table_privilege(subject, 'public.job_queue', 'DELETE,TRUNCATE,TRIGGER')
    THEN
      RAISE EXCEPTION 'A workload has direct queue table privileges';
    END IF;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3c_local_fixture}
\if :b3c_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  ids uuid[];
  image_key text;
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3c enqueue assertion fixture'
  THEN
    RAISE EXCEPTION 'Scoped enqueue behavior assertions require a marked disposable database';
  END IF;
  SELECT array_agg(('c3c00000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid ORDER BY n)
    INTO ids FROM generate_series(1, 60) n;
  PERFORM set_config('coach_b3c.ids', ids::text, true);

  INSERT INTO auth.users(id) SELECT ids[n] FROM generate_series(1, 4) n;
  INSERT INTO public.profiles(id, email, role, full_name, first_name, last_name, school_name)
  SELECT ids[n], ids[n] || '@test.invalid', (CASE WHEN n <= 2 THEN 'coach' ELSE 'admin' END)::public.user_role,
    'Fixture User', 'Fixture', 'User', 'Fixture' FROM generate_series(1, 4) n;

  INSERT INTO public.competitors(id, coach_id, first_name, last_name, game_platform_id)
  VALUES (ids[11],ids[1],'Fixture','New',NULL), (ids[12],ids[1],'Fixture','Empty',''),
    (ids[13],ids[2],'Fixture','Foreign',NULL),
    (ids[14],ids[1],'Fixture','Linked 1',ids[14]::text),
    (ids[15],ids[1],'Fixture','Linked 2',ids[15]::text),
    (ids[16],ids[2],'Fixture','Linked 3',ids[16]::text);

  INSERT INTO public.teams(id, coach_id, name)
  VALUES (ids[21],ids[1],'Fixture eligible'), (ids[22],ids[2],'Fixture imaged'), (ids[23],ids[1],'Fixture pending');
  image_key := format('_team_uploads/%s/%s/%s.png', ids[2], ids[22], gen_random_uuid());
  INSERT INTO storage.objects(bucket_id, name, owner_id) VALUES ('team-images', image_key, ids[2]::text);
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub',ids[2],'role','authenticated')::text, true);
  UPDATE public.teams SET image_url = image_key WHERE id = ids[22];
  PERFORM set_config('request.jwt.claims', '', true);
  INSERT INTO public.team_image_candidates(team_id,status) VALUES (ids[23],'pending');

  INSERT INTO public.conversations(id,type,created_by) VALUES (ids[31],'group',ids[1]);
  INSERT INTO public.conversation_members(conversation_id,user_id) VALUES (ids[31],ids[1]),(ids[31],ids[3]);
  INSERT INTO public.messages(id,conversation_id,sender_id,body,high_priority)
  VALUES (ids[32],ids[31],ids[1],'Fixture',true),
    (ids[33],ids[31],ids[1],'Fixture',false),
    (ids[34],ids[31],ids[1],'Fixture',true);
  INSERT INTO public.admin_alert_queue(recipient_id,message_id)
  VALUES (ids[3],ids[32]),(ids[3],ids[33]),(ids[4],ids[34]);

  INSERT INTO public.competitor_announcement_campaigns(id,subject,body_markdown,body_html,created_by,status)
  VALUES (ids[41],'Fixture','Fixture','Fixture',ids[3],'pending'),
    (ids[42],'Fixture','Fixture','Fixture',ids[4],'pending'),
    (ids[43],'Fixture','Fixture','Fixture',ids[3],'sent');

  INSERT INTO public.job_queue(id,task_type,status,attempts,payload)
  VALUES
    (ids[51],'team_image_bulk_generate','running',2,jsonb_build_object('requestedBy',ids[3])),
    (ids[52],'team_image_bulk_generate','running',2,jsonb_build_object('requestedBy',ids[3],'teamIds',ARRAY[ids[22]])),
    (ids[53],'game_platform_totals_sweep','running',2,'{}'::jsonb
      || jsonb_build_object('dryRun',true,'coachId',ids[1],'batchSize',2,'forceAll',true,'ignored','synthetic')),
    (ids[54],'game_platform_totals_sweep','running',2,jsonb_build_object(
      'dryRun',false,'coachId',ids[1],'batchSize',1,'forceAll',true,'cursor',jsonb_build_object('id',ids[14]))),
    (ids[55],'game_platform_sync','running',2,'{}'::jsonb),
    (ids[56],'game_platform_totals_sweep','running',2,'{"forceAll":false}'::jsonb),
    (ids[57],'team_image_bulk_generate','pending',2,'{}'::jsonb);
END;
$fixture$;

SET LOCAL ROLE coach_app;
DO $direct$
DECLARE ids uuid[] := current_setting('coach_b3c.ids')::uuid[];
BEGIN
  BEGIN
    PERFORM public.job_enqueue_roster(ids[1],ids[1],ids[21],NULL,false);
    RAISE EXCEPTION 'Non-gateway session enqueued a job';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Job enqueue scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;
SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_app;

DO $app$
DECLARE
  ids uuid[] := current_setting('coach_b3c.ids')::uuid[];
  result jsonb;
  test_case record;
  denied text;
BEGIN
  FOR test_case IN SELECT * FROM (VALUES
    ('manual', public.job_enqueue_roster(ids[1],ids[1],NULL,ARRAY[ids[11]],false)),
    ('bulk', public.job_enqueue_roster(ids[1],ids[1],NULL,ARRAY[ids[11],ids[12]],true)),
    ('team', public.job_enqueue_roster(ids[1],ids[1],ids[21],NULL,false)),
    ('alert', public.job_enqueue_alert(ids[1],ids[32])),
    ('image', public.job_enqueue_child(ids[51],2,ids[21])),
    ('explicit_image', public.job_enqueue_child(ids[52],2,ids[22])),
    ('totals_child', public.job_enqueue_child(ids[53],2,ids[14])),
    ('totals_child_next', public.job_enqueue_child(ids[54],2,ids[15]))
  ) entries(label, result)
  LOOP
    IF test_case.result IS NULL OR test_case.result ->> 'status' IS DISTINCT FROM 'pending'
      OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(test_case.result) key)
        IS DISTINCT FROM ARRAY['id','status']
    THEN
      RAISE EXCEPTION 'Scoped app enqueue did not return the fixed id/status contract';
    END IF;
    PERFORM set_config('coach_b3c.' || test_case.label, test_case.result ->> 'id', true);
  END LOOP;

  result := public.job_enqueue_child(ids[51],2,ids[21]);
  IF result ->> 'id' IS DISTINCT FROM current_setting('coach_b3c.image') THEN
    RAISE EXCEPTION 'A repeated in-flight image child was duplicated';
  END IF;
  IF public.job_enqueue_child(ids[51],2,ids[22]) IS NOT NULL
    OR public.job_enqueue_child(ids[51],2,ids[23]) IS NOT NULL
  THEN
    RAISE EXCEPTION 'A team that already has an image or pending candidate was queued';
  END IF;

  FOREACH denied IN ARRAY ARRAY[
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L]::uuid[],false)',ids[1],ids[2],ids[13]),
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L]::uuid[],false)',ids[1],ids[1],ids[13]),
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L]::uuid[],false)',ids[1],ids[1],ids[14]),
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L,%L]::uuid[],false)',ids[1],ids[1],ids[11],ids[12]),
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L,%L]::uuid[],true)',ids[1],ids[1],ids[11],ids[11]),
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[]::uuid[],true)',ids[1],ids[1]),
    format('SELECT public.job_enqueue_roster(%L,%L,%L,NULL,false)',ids[1],ids[1],ids[22]),
    format('SELECT public.job_enqueue_roster(%L,%L,%L,ARRAY[%L]::uuid[],false)',ids[1],ids[1],ids[21],ids[11]),
    format('SELECT public.job_enqueue_alert(%L,%L)',ids[2],ids[32]),
    format('SELECT public.job_enqueue_alert(%L,%L)',ids[1],ids[33]),
    format('SELECT public.job_enqueue_alert(%L,%L)',ids[1],ids[34]),
    format('SELECT public.job_enqueue_child(%L,1,%L)',ids[51],ids[21]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[52],ids[21]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[53],ids[15]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[54],ids[14]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[54],ids[16]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[55],ids[21]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[56],ids[15]),
    format('SELECT public.job_enqueue_child(%L,2,%L)',ids[57],ids[21])
  ] LOOP
    BEGIN
      EXECUTE denied;
      RAISE EXCEPTION 'Scoped app admitted an invalid enqueue';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Job enqueue scope denied' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM public.job_queue_enqueue('fixture-unrestricted','{}',now(),5);
    RAISE EXCEPTION 'Scoped app can invoke the legacy generic enqueue successfully';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$app$;

SET LOCAL ROLE coach_admin;
DO $admin$
DECLARE
  ids uuid[] := current_setting('coach_b3c.ids')::uuid[];
  test_case record;
  denied text;
BEGIN
  FOR test_case IN SELECT * FROM (VALUES
    ('admin_manual', public.job_enqueue_roster(ids[3],ids[2],NULL,ARRAY[ids[13]],false)),
    ('sync', public.job_enqueue_admin(ids[3],'game_platform_sync',ids[1],true,NULL,NULL,NULL)),
    ('totals', public.job_enqueue_admin(ids[3],'game_platform_totals_sweep',NULL,false,1200,false,NULL)),
    ('bulk_image', public.job_enqueue_admin(ids[3],'team_image_bulk_generate',NULL,NULL,NULL,NULL,NULL)),
    ('campaign', public.job_enqueue_admin(ids[3],'competitor_announcement_dispatch',NULL,NULL,NULL,NULL,ids[41]))
  ) entries(label, result)
  LOOP
    IF test_case.result IS NULL OR test_case.result ->> 'status' IS DISTINCT FROM 'pending'
      OR (SELECT array_agg(key ORDER BY key) FROM jsonb_object_keys(test_case.result) key)
        IS DISTINCT FROM ARRAY['id','status']
    THEN
      RAISE EXCEPTION 'Scoped admin enqueue did not return the fixed id/status contract';
    END IF;
    PERFORM set_config('coach_b3c.' || test_case.label, test_case.result ->> 'id', true);
  END LOOP;
  IF public.job_enqueue_admin(ids[3],'competitor_announcement_dispatch',NULL,NULL,NULL,NULL,ids[41]) ->> 'id'
    IS DISTINCT FROM current_setting('coach_b3c.campaign')
  THEN
    RAISE EXCEPTION 'The pending campaign could be dispatched twice';
  END IF;

  FOREACH denied IN ARRAY ARRAY[
    format('SELECT public.job_enqueue_roster(%L,%L,NULL,ARRAY[%L]::uuid[],true)',ids[3],ids[1],ids[11]),
    format('SELECT public.job_enqueue_admin(%L,''game_platform_sync'',NULL,false,NULL,NULL,NULL)',ids[1]),
    format('SELECT public.job_enqueue_admin(%L,''arbitrary'',NULL,NULL,NULL,NULL,NULL)',ids[3]),
    format('SELECT public.job_enqueue_admin(%L,''game_platform_sync'',%L,false,NULL,NULL,NULL)',ids[3],ids[4]),
    format('SELECT public.job_enqueue_admin(%L,''game_platform_sync'',NULL,false,10,NULL,NULL)',ids[3]),
    format('SELECT public.job_enqueue_admin(%L,''team_image_bulk_generate'',NULL,false,NULL,NULL,NULL)',ids[3]),
    format('SELECT public.job_enqueue_admin(%L,''game_platform_totals_sweep'',NULL,false,0,false,NULL)',ids[3]),
    format('SELECT public.job_enqueue_admin(%L,''competitor_announcement_dispatch'',NULL,NULL,NULL,NULL,%L)',ids[3],ids[42]),
    format('SELECT public.job_enqueue_admin(%L,''competitor_announcement_dispatch'',NULL,NULL,NULL,NULL,%L)',ids[3],ids[43])
  ] LOOP
    BEGIN
      EXECUTE denied;
      RAISE EXCEPTION 'Scoped admin admitted an invalid enqueue';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Job enqueue scope denied' THEN RAISE; END IF;
    END;
  END LOOP;
END;
$admin$;

SET LOCAL ROLE service_role;
DO $legacy$
DECLARE ids uuid[] := current_setting('coach_b3c.ids')::uuid[];
BEGIN
  BEGIN
    PERFORM public.job_enqueue_roster(ids[1],ids[1],ids[21],NULL,false);
    RAISE EXCEPTION 'Legacy service role acquired scoped enqueue execution';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$legacy$;
RESET ROLE;
RESET SESSION AUTHORIZATION;

DO $payloads$
DECLARE
  ids uuid[] := current_setting('coach_b3c.ids')::uuid[];
  expected record;
BEGIN
  FOR expected IN SELECT * FROM (VALUES
    ('manual','game_platform_onboard_competitors',jsonb_build_object(
      'competitorIds',ARRAY[ids[11]],'coachId',ids[1],'initiatedByUserId',ids[1],'onlyActive',false,'source','manual')),
    ('admin_manual','game_platform_onboard_competitors',jsonb_build_object(
      'competitorIds',ARRAY[ids[13]],'coachId',ids[2],'initiatedByUserId',ids[3],'onlyActive',false,'source','manual')),
    ('bulk','game_platform_onboard_competitors',jsonb_build_object(
      'competitorIds',ARRAY[ids[11],ids[12]],'coachId',ids[1],'onlyActive',true,'source','bulk_import')),
    ('team','game_platform_onboard_coaches',jsonb_build_object('coachId',ids[1],'source','manual')),
    ('alert','admin_alert_dispatch','{"roles":["admin"],"allowSms":false,"force":true,"windowMinutes":5}'::jsonb),
    ('image','team_image_generate',jsonb_build_object('teamId',ids[21],'requestedBy',ids[3])),
    ('explicit_image','team_image_generate',jsonb_build_object('teamId',ids[22],'requestedBy',ids[3])),
    ('totals_child','game_platform_totals_sweep',jsonb_build_object('coachId',ids[1],'batchSize',2,
      'dryRun',true,'forceAll',true,'cursor',jsonb_build_object('id',ids[14]))),
    ('totals_child_next','game_platform_totals_sweep',jsonb_build_object('coachId',ids[1],'batchSize',1,
      'dryRun',false,'forceAll',true,'cursor',jsonb_build_object('id',ids[15]))),
    ('sync','game_platform_sync',jsonb_build_object('coachId',ids[1],'dryRun',true)),
    ('totals','game_platform_totals_sweep','{"dryRun":false,"coachId":null,"batchSize":1200,"forceAll":false}'::jsonb),
    ('bulk_image','team_image_bulk_generate',jsonb_build_object('requestedBy',ids[3])),
    ('campaign','competitor_announcement_dispatch',jsonb_build_object('campaignId',ids[41]))
  ) rows(label, task, payload)
  LOOP
    IF NOT EXISTS (
      SELECT FROM public.job_queue job WHERE job.id = current_setting('coach_b3c.' || expected.label)::uuid
        AND job.status = 'pending' AND job.task_type = expected.task AND job.payload = expected.payload
        AND job.run_at = now() AND job.max_attempts = 5
    ) THEN
      RAISE EXCEPTION 'Scoped enqueue inserted an unexpected task, payload, schedule, or attempt count (%)', expected.label;
    END IF;
  END LOOP;
END;
$payloads$;
ROLLBACK;
\endif
\endif
