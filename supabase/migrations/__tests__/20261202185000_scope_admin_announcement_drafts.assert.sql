-- The catalog assertion is read-only. Local behavior uses a marked disposable
-- database, synthetic fixtures and a rollback-only transaction.
\set ON_ERROR_STOP on
BEGIN READ ONLY;
SET LOCAL search_path = pg_catalog;

DO $catalog$
DECLARE
  contract record;
  subject name;
  relation regclass;
BEGIN
  FOR contract IN SELECT * FROM (VALUES
    ('public.announcement_admin_save_draft(uuid,uuid,text,text,text)'::regprocedure, 'jsonb'::regtype),
    ('public.announcement_admin_delete_draft(uuid,uuid)'::regprocedure, 'boolean'::regtype),
    ('public.announcement_admin_history_stats(uuid,uuid[])'::regprocedure, 'jsonb'::regtype)
  ) entries(signature, result_type)
  LOOP
    IF NOT EXISTS (
      SELECT FROM pg_proc p WHERE p.oid = contract.signature AND p.proowner = 'postgres'::regrole
        AND p.prokind = 'f' AND p.prosecdef AND p.prorettype = contract.result_type
        AND NOT p.proretset AND p.proconfig = ARRAY['search_path=""']
    ) THEN
      RAISE EXCEPTION 'Announcement mailer routine owner or signature differs';
    END IF;
    IF EXISTS (
      SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(COALESCE(p.proacl, acldefault('f', p.proowner))) acl
      WHERE p.oid = contract.signature AND (acl.grantor <> 'postgres'::regrole
        OR acl.grantee NOT IN ('postgres'::regrole, 'coach_admin'::regrole)
        OR (acl.grantee = 'coach_admin'::regrole AND acl.is_grantable))
    ) THEN
      RAISE EXCEPTION 'Announcement mailer routine direct ACL differs';
    END IF;
    FOREACH subject IN ARRAY ARRAY['anon','authenticated','authenticator','service_role','coach_ingress','coach_app','coach_admin']::name[]
    LOOP
      IF has_function_privilege(subject, contract.signature, 'EXECUTE') IS DISTINCT FROM (subject = 'coach_admin')
        OR has_function_privilege(subject, contract.signature, 'EXECUTE WITH GRANT OPTION')
      THEN
        RAISE EXCEPTION 'Announcement mailer routine effective ACL differs';
      END IF;
    END LOOP;
  END LOOP;

  IF (SELECT count(*) FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND proname IN (
      'announcement_admin_save_draft','announcement_admin_delete_draft','announcement_admin_history_stats')) <> 3
  THEN
    RAISE EXCEPTION 'Unexpected announcement mailer routine overload';
  END IF;
  FOREACH subject IN ARRAY ARRAY['coach_app','coach_admin','coach_ingress']::name[] LOOP
    IF has_function_privilege(subject, 'public.get_campaign_stats(uuid)', 'EXECUTE') THEN
      RAISE EXCEPTION 'Scoped role can execute the legacy campaign aggregate directly';
    END IF;
    FOREACH relation IN ARRAY ARRAY[
      'public.competitor_announcement_campaigns'::regclass, 'public.competitor_announcement_recipients'::regclass
    ] LOOP
      IF has_any_column_privilege(subject, relation, 'SELECT,INSERT,UPDATE,REFERENCES')
        OR has_table_privilege(subject, relation, 'DELETE,TRUNCATE,TRIGGER,MAINTAIN')
      THEN
        RAISE EXCEPTION 'Scoped role can access an announcement table directly';
      END IF;
    END LOOP;
  END LOOP;
END;
$catalog$;
ROLLBACK;

\if :{?b3f_local_fixture}
\if :b3f_local_fixture
BEGIN;
SET LOCAL search_path = pg_catalog, public, extensions, pg_temp;

DO $fixture$
DECLARE
  admin_a uuid := 'b3f00000-0000-4000-8000-000000000001';
  admin_b uuid := 'b3f00000-0000-4000-8000-000000000002';
  ordinary_coach uuid := 'b3f00000-0000-4000-8000-000000000003';
  competitor_id uuid := 'b3f00000-0000-4000-8000-000000000011';
  history_id uuid := 'b3f00000-0000-4000-8000-000000000021';
  zero_id uuid := 'b3f00000-0000-4000-8000-000000000022';
  delete_id uuid := 'b3f00000-0000-4000-8000-000000000023';
BEGIN
  IF shobj_description((SELECT oid FROM pg_database WHERE datname = current_database()), 'pg_database')
    IS DISTINCT FROM 'codex disposable B3f announcement mailer assertion fixture'
  THEN
    RAISE EXCEPTION 'Announcement mailer behavior requires a marked disposable database';
  END IF;
  INSERT INTO auth.users(id) VALUES (admin_a),(admin_b),(ordinary_coach);
  INSERT INTO public.profiles(id,email,role,full_name,first_name,last_name,school_name)
  VALUES (admin_a,admin_a || '@test.invalid','admin','Fixture A','Fixture','A','Fixture'),
    (admin_b,admin_b || '@test.invalid','admin','Fixture B','Fixture','B','Fixture'),
    (ordinary_coach,ordinary_coach || '@test.invalid','coach','Fixture C','Fixture','C','Fixture');
  INSERT INTO public.competitors(id,coach_id,first_name,last_name)
  VALUES (competitor_id,ordinary_coach,'Fixture','Competitor');

  INSERT INTO public.competitor_announcement_campaigns (id,created_by,subject,body_markdown,body_html,status)
  VALUES (history_id,admin_a,'Fixture completed','Fixture text','<p>Fixture text</p>','sent'),
    (zero_id,admin_b,'Fixture pending','Fixture text','<p>Fixture text</p>','pending'),
    (delete_id,admin_a,'Fixture to remove','Fixture text','<p>Fixture text</p>','draft');
  INSERT INTO public.competitor_announcement_campaigns (id,created_by,subject,body_markdown,body_html,status)
  SELECT ('b3f00000-0000-4000-9000-' || lpad(sequence::text,12,'0'))::uuid,
    admin_a,'Fixture history','Fixture text','<p>Fixture text</p>','sent'
  FROM generate_series(1,51) sequence;
  INSERT INTO public.competitor_announcement_recipients (campaign_id,competitor_id,email,status,opened_at,clicked_at)
  SELECT history_id,competitor_id,'recipient-' || ordinality || '@test.invalid',status,
    CASE WHEN ordinality IN (1, 3) THEN now() END, CASE WHEN ordinality IN (2, 3, 8) THEN now() END
  FROM unnest(ARRAY['queued','failed','unconfirmed','delivered','bounced','dropped','blocked','skipped'])
    WITH ORDINALITY AS recipient(status,ordinality);

  PERFORM set_config('coach_b3f.admin_a',admin_a::text,true);
  PERFORM set_config('coach_b3f.admin_b',admin_b::text,true);
  PERFORM set_config('coach_b3f.coach',ordinary_coach::text,true);
  PERFORM set_config('coach_b3f.history',history_id::text,true);
  PERFORM set_config('coach_b3f.zero',zero_id::text,true);
  PERFORM set_config('coach_b3f.delete',delete_id::text,true);
END;
$fixture$;

SET LOCAL ROLE coach_admin;
DO $direct$
BEGIN
  BEGIN
    PERFORM public.announcement_admin_history_stats(current_setting('coach_b3f.admin_a')::uuid,ARRAY[]::uuid[]);
    RAISE EXCEPTION 'Non-gateway session reached the scoped mailer';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
  END;
END;
$direct$;
RESET ROLE;

SET LOCAL SESSION AUTHORIZATION authenticator;
SET LOCAL ROLE coach_admin;

DO $admin$
DECLARE
  admin_a uuid := current_setting('coach_b3f.admin_a')::uuid;
  admin_b uuid := current_setting('coach_b3f.admin_b')::uuid;
  ordinary_coach uuid := current_setting('coach_b3f.coach')::uuid;
  history_id uuid := current_setting('coach_b3f.history')::uuid;
  zero_id uuid := current_setting('coach_b3f.zero')::uuid;
  delete_id uuid := current_setting('coach_b3f.delete')::uuid;
  missing_id uuid := 'b3f00000-0000-4000-8000-000000000099';
  draft_id uuid;
  actor uuid;
  result jsonb;
  all_ids uuid[];
  invalid_batch uuid[];
BEGIN
  result := public.announcement_admin_save_draft(admin_a,NULL,'New draft','Draft text','<p>Draft text</p>');
  draft_id := (result ->> 'id')::uuid;
  IF draft_id IS NULL OR result IS DISTINCT FROM jsonb_build_object('id',draft_id,'subject','New draft') THEN
    RAISE EXCEPTION 'Creating a draft returned the wrong receipt';
  END IF;
  PERFORM set_config('coach_b3f.draft',draft_id::text,true);
  result := public.announcement_admin_save_draft(admin_b,draft_id,'Edited by another admin','Edited text','');
  IF result IS DISTINCT FROM jsonb_build_object('id',draft_id,'subject','Edited by another admin') THEN
    RAISE EXCEPTION 'Existing cross-admin draft edit failed or returned extra fields';
  END IF;

  IF public.announcement_admin_delete_draft(admin_b,delete_id) IS DISTINCT FROM true
    OR public.announcement_admin_delete_draft(admin_b,delete_id) IS DISTINCT FROM true
    OR public.announcement_admin_delete_draft(admin_b,missing_id) IS DISTINCT FROM true
    OR public.announcement_admin_delete_draft(admin_b,history_id) IS DISTINCT FROM true
  THEN
    RAISE EXCEPTION 'Valid draft deletion or established no-op receipt changed';
  END IF;

  result := public.announcement_admin_history_stats(admin_b,ARRAY[zero_id,history_id]);
  IF result IS DISTINCT FROM jsonb_build_array(
    jsonb_build_object('campaign_id',zero_id,'total_recipients',0,'total_unconfirmed',0,'total_delivered',0,
      'total_bounced',0,'total_dropped',0,'total_blocked',0,'total_skipped',0,'total_opened',0,'total_clicked',0),
    jsonb_build_object('campaign_id',history_id,'total_recipients',8,'total_unconfirmed',1,'total_delivered',1,
      'total_bounced',1,'total_dropped',1,'total_blocked',1,'total_skipped',1,'total_opened',2,'total_clicked',3)
  ) THEN
    RAISE EXCEPTION 'Announcement history receipt differs in keys, order, or counts';
  END IF;
  IF public.announcement_admin_history_stats(admin_a,ARRAY[]::uuid[]) IS DISTINCT FROM '[]'::jsonb THEN
    RAISE EXCEPTION 'Empty campaign history did not return an empty list';
  END IF;
  SELECT array_agg(('b3f00000-0000-4000-9000-' || lpad(sequence::text,12,'0'))::uuid ORDER BY sequence)
  INTO all_ids FROM generate_series(1,51) sequence;
  IF jsonb_array_length(public.announcement_admin_history_stats(admin_a,all_ids[1:50])) IS DISTINCT FROM 50 THEN
    RAISE EXCEPTION 'Fifty unique current campaign IDs were rejected';
  END IF;

  FOREACH actor IN ARRAY ARRAY[NULL::uuid,ordinary_coach,missing_id] LOOP
    BEGIN
      PERFORM public.announcement_admin_save_draft(actor,NULL,'Fixture','Fixture','Fixture');
      RAISE EXCEPTION 'Unadmitted actor created a draft';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
    END;
    BEGIN
      PERFORM public.announcement_admin_delete_draft(actor,draft_id);
      RAISE EXCEPTION 'Unadmitted actor deleted a draft';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
    END;
    BEGIN
      PERFORM public.announcement_admin_history_stats(actor,ARRAY[history_id]);
      RAISE EXCEPTION 'Unadmitted actor read history';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
    END;
  END LOOP;

  FOREACH actor IN ARRAY ARRAY[history_id,missing_id] LOOP
    BEGIN
      PERFORM public.announcement_admin_save_draft(admin_a,actor,'Fixture','Fixture','Fixture');
      RAISE EXCEPTION 'Missing or non-draft campaign was edited';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM public.announcement_admin_save_draft(admin_a,NULL,'','Fixture','Fixture');
    RAISE EXCEPTION 'An empty subject was admitted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.announcement_admin_delete_draft(admin_a,NULL);
    RAISE EXCEPTION 'An absent draft ID was admitted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
  END;
  FOR invalid_batch IN SELECT * FROM (VALUES
    (ARRAY[history_id,draft_id]), (ARRAY[history_id,missing_id]),
    (ARRAY[history_id,NULL]), (ARRAY[history_id,history_id]),
    (ARRAY[[history_id,zero_id]]), (NULL::uuid[])
  ) invalid(campaign_ids) LOOP
    BEGIN
      PERFORM public.announcement_admin_history_stats(admin_a,invalid_batch);
      RAISE EXCEPTION 'Invalid campaign ID batch was admitted';
    EXCEPTION WHEN insufficient_privilege THEN
      IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
    END;
  END LOOP;
  BEGIN
    PERFORM public.announcement_admin_history_stats(admin_a,all_ids);
    RAISE EXCEPTION 'Oversized history request was admitted';
  EXCEPTION WHEN insufficient_privilege THEN
    IF SQLERRM IS DISTINCT FROM 'Announcement admin scope denied' THEN RAISE; END IF;
  END;
END;
$admin$;

RESET ROLE;
RESET SESSION AUTHORIZATION;
DO $retained$
BEGIN
  IF NOT EXISTS (SELECT FROM public.competitor_announcement_campaigns
      WHERE id=current_setting('coach_b3f.draft')::uuid AND status='draft'
        AND created_by=current_setting('coach_b3f.admin_a')::uuid
        AND subject='Edited by another admin' AND body_markdown='Edited text' AND body_html='')
    OR EXISTS (SELECT FROM public.competitor_announcement_campaigns WHERE id=current_setting('coach_b3f.delete')::uuid)
    OR NOT EXISTS (SELECT FROM public.competitor_announcement_campaigns
      WHERE id=current_setting('coach_b3f.history')::uuid AND status='sent' AND subject='Fixture completed')
    OR (SELECT count(*) FROM public.competitor_announcement_recipients
        WHERE campaign_id=current_setting('coach_b3f.history')::uuid) <> 8
  THEN
    RAISE EXCEPTION 'Announcement mailer changed protected campaign fields or recipient rows';
  END IF;
END;
$retained$;
ROLLBACK;
\endif
\endif
