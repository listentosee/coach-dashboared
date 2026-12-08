\set ON_ERROR_STOP on
-- Run only on a disposable replay. Fixtures and RLS-only ACLs roll back.
BEGIN;

SELECT gen_random_uuid() AS head, gen_random_uuid() AS assistant,
       gen_random_uuid() AS invite_head, gen_random_uuid() AS invited,
       gen_random_uuid() AS disabled_head, gen_random_uuid() AS disabled_assistant,
       gen_random_uuid() AS outsider, gen_random_uuid() AS replacement,
       gen_random_uuid() AS replacement_assistant, gen_random_uuid() AS spare,
       gen_random_uuid() AS student, gen_random_uuid() AS team,
       gen_random_uuid() AS mapping, gen_random_uuid() AS head_mapping,
       gen_random_uuid() AS media, gen_random_uuid() AS assistant_media \gset

SELECT set_config('roster_test.head', :'head', true),
       set_config('roster_test.assistant', :'assistant', true),
       set_config('roster_test.outsider', :'outsider', true),
       set_config('roster_test.spare', :'spare', true),
       set_config('roster_test.student', :'student', true),
       set_config('roster_test.team', :'team', true),
       set_config('roster_test.mapping', :'mapping', true),
       set_config('roster_test.head_mapping', :'head_mapping', true),
       set_config('roster_test.replacement', :'replacement', true),
       set_config('roster_test.replacement_assistant', :'replacement_assistant', true),
       set_config('roster_test.image', format('_team_uploads/%s/%s/%s.png', :'head', :'team', :'media'), true),
       set_config('roster_test.assistant_image', format('_team_uploads/%s/%s/%s.png', :'head', :'team', :'assistant_media'), true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, raw_app_meta_data, raw_user_meta_data)
SELECT id, id::text || '@fixture.invalid', now(), '{"provider":"email"}', '{}'
FROM unnest(ARRAY[
  :'head', :'assistant', :'invite_head', :'invited', :'disabled_head', :'disabled_assistant',
  :'outsider', :'replacement', :'replacement_assistant', :'spare'
]::uuid[]) ids(id);

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'head', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  IF public.roster_owner_id() IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'A head coach must resolve their own roster';
  END IF;
END;
$test$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
-- Direct table privileges below are only for exercising the underlying RLS predicates.
GRANT SELECT, INSERT, UPDATE, DELETE ON public.teams, public.team_members TO authenticated;
GRANT SELECT ON public.game_platform_stats, public.game_platform_teams,
  public.game_platform_sync_events TO authenticated;
-- Exercise both Storage RLS predicates with the disposable database's managed ACLs.
GRANT SELECT, DELETE ON storage.objects TO authenticated;

INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'student', :'head', 'Fixture', 'Student');
INSERT INTO public.teams (id, coach_id, name)
VALUES (:'team', :'head', 'Fixture team');
INSERT INTO public.team_members (team_id, competitor_id) VALUES (:'team', :'student');
INSERT INTO public.agreements (competitor_id, request_id) VALUES (:'student', 'fixture-' || :'student');
INSERT INTO public.competitor_certificates (competitor_id, certificate_year) VALUES (:'student', 2026);
INSERT INTO public.game_platform_stats (competitor_id) VALUES (:'student');
INSERT INTO public.game_platform_teams (team_id) VALUES (:'team');
INSERT INTO public.game_platform_profiles (id, competitor_id, metactf_role)
VALUES (:'mapping', :'student', 'user');
INSERT INTO public.game_platform_profiles (id, coach_id, metactf_role)
VALUES (:'head_mapping', :'head', 'coach');
INSERT INTO public.game_platform_sync_events (profile_id, event_type)
VALUES (:'mapping', 'fixture'), (:'head_mapping', 'fixture');
INSERT INTO public.survey_results (type, competitor_id, fillout_submission_id)
VALUES ('competitor', :'student', 'fixture-' || :'student');
INSERT INTO public.survey_results (type, coach_profile_id, fillout_submission_id)
VALUES ('coach', :'head', 'fixture-' || :'head');
INSERT INTO public.alert_log (coach_id, channel, unread_count) VALUES (:'head', 'email', 1);

INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES
  (:'head', :'assistant', :'assistant' || '@fixture.invalid', 'active', now()),
  (:'disabled_head', :'disabled_assistant', :'disabled_assistant' || '@fixture.invalid', 'active', now()),
  (:'replacement', :'replacement_assistant', :'replacement_assistant' || '@fixture.invalid', 'active', now());
INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
VALUES (:'invite_head', :'invited', :'invited' || '@fixture.invalid', 'invited');
UPDATE public.profiles SET is_approved = false WHERE id = :'assistant';
UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = :'disabled_assistant';

DO $test$
DECLARE
  head_id uuid := current_setting('roster_test.head')::uuid;
  fixture_assistant uuid := current_setting('roster_test.assistant')::uuid;
  spare_id uuid := current_setting('roster_test.spare')::uuid;
  outsider_id uuid := current_setting('roster_test.outsider')::uuid;
  fixture_student uuid := current_setting('roster_test.student')::uuid;
  fixture_team uuid := current_setting('roster_test.team')::uuid;
BEGIN
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, invited_email, status)
    VALUES (head_id, 'second@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added a second open link for one head coach';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
    VALUES (spare_id, fixture_assistant, 'different@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added a second open link for one assistant';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, invited_email, status)
    VALUES (spare_id, fixture_assistant::text || '@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added a second open link for one email';
  EXCEPTION WHEN unique_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
    VALUES (spare_id, head_id, 'has-roster@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added a roster owner as an assistant';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
    VALUES (spare_id, current_setting('roster_test.replacement')::uuid, 'acts-as-head@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added a coach with an existing assistant as an assistant';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status)
    VALUES (fixture_assistant, outsider_id, 'acts-as-assistant@fixture.invalid', 'invited');
    RAISE EXCEPTION 'Added an assistant as a head coach';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    INSERT INTO public.competitors (coach_id, first_name, last_name)
    VALUES (fixture_assistant, 'Fixture', 'Competitor');
    RAISE EXCEPTION 'Inserted a competitor owned by an assistant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.competitors SET coach_id = fixture_assistant WHERE id = fixture_student;
    RAISE EXCEPTION 'Reassigned a competitor to an assistant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    INSERT INTO public.teams (coach_id, name) VALUES (fixture_assistant, 'Fixture team');
    RAISE EXCEPTION 'Inserted a team owned by an assistant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    UPDATE public.teams SET coach_id = fixture_assistant WHERE id = fixture_team;
    RAISE EXCEPTION 'Reassigned a team to an assistant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'assistant', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
DECLARE
  head_id uuid := current_setting('roster_test.head')::uuid;
  fixture_student uuid := current_setting('roster_test.student')::uuid;
  fixture_team uuid := current_setting('roster_test.team')::uuid;
  mapping_id uuid := current_setting('roster_test.mapping')::uuid;
  head_mapping_id uuid := current_setting('roster_test.head_mapping')::uuid;
  new_student uuid;
  new_team uuid;
  touched integer;
BEGIN
  IF public.roster_owner_id() IS DISTINCT FROM head_id THEN
    RAISE EXCEPTION 'An active assistant must resolve the head coach roster even without personal approval';
  END IF;
  IF NOT EXISTS (SELECT FROM public.competitors WHERE id = fixture_student)
     OR NOT EXISTS (SELECT FROM public.teams WHERE id = fixture_team)
     OR NOT EXISTS (SELECT FROM public.team_members WHERE team_members.team_id = fixture_team AND competitor_id = fixture_student)
     OR NOT EXISTS (SELECT FROM public.agreements WHERE competitor_id = fixture_student)
     OR NOT EXISTS (SELECT FROM public.competitor_certificates WHERE competitor_id = fixture_student)
     OR NOT EXISTS (SELECT FROM public.game_platform_stats WHERE competitor_id = fixture_student)
     OR NOT EXISTS (SELECT FROM public.game_platform_teams WHERE game_platform_teams.team_id = fixture_team)
     OR NOT EXISTS (SELECT FROM public.game_platform_profiles WHERE id = mapping_id)
     OR NOT EXISTS (SELECT FROM public.game_platform_sync_events WHERE profile_id = mapping_id)
     OR NOT EXISTS (SELECT FROM public.survey_results WHERE competitor_id = fixture_student) THEN
    RAISE EXCEPTION 'One or more roster policies refused an active assistant';
  END IF;
  IF EXISTS (SELECT FROM public.alert_log WHERE coach_id = head_id)
     OR EXISTS (SELECT FROM public.survey_results WHERE coach_profile_id = head_id)
     OR EXISTS (SELECT FROM public.game_platform_profiles WHERE id = head_mapping_id)
     OR EXISTS (SELECT FROM public.game_platform_sync_events WHERE profile_id = head_mapping_id) THEN
    RAISE EXCEPTION 'An assistant can read the head coach personal rows';
  END IF;

  INSERT INTO public.competitors (coach_id, first_name, last_name)
  VALUES (head_id, 'Fixture', 'New competitor') RETURNING id INTO new_student;
  INSERT INTO public.teams (coach_id, name)
  VALUES (head_id, 'New fixture team') RETURNING id INTO new_team;
  INSERT INTO public.team_members (team_id, competitor_id, position) VALUES (new_team, new_student, 1);
  UPDATE public.competitors SET first_name = 'Updated' WHERE id = new_student;
  UPDATE public.teams SET name = 'Updated fixture team' WHERE id = new_team;
  UPDATE public.team_members SET position = 2 WHERE team_members.team_id = new_team AND competitor_id = new_student;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched <> 1
     OR NOT EXISTS (SELECT FROM public.competitors WHERE id = new_student AND first_name = 'Updated' AND coach_id = head_id)
     OR NOT EXISTS (SELECT FROM public.teams WHERE id = new_team AND name = 'Updated fixture team' AND coach_id = head_id) THEN
    RAISE EXCEPTION 'An assistant cannot update roster rows under head ownership';
  END IF;
  DELETE FROM public.team_members WHERE team_members.team_id = new_team AND competitor_id = new_student;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched <> 1 THEN RAISE EXCEPTION 'An assistant cannot delete a team member'; END IF;
  DELETE FROM public.teams WHERE id = new_team;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched <> 1 THEN RAISE EXCEPTION 'An assistant cannot delete a team'; END IF;
  DELETE FROM public.competitors WHERE id = new_student;
  GET DIAGNOSTICS touched = ROW_COUNT;
  IF touched <> 1 THEN RAISE EXCEPTION 'An assistant cannot delete a competitor'; END IF;
END;
$test$;
RESET ROLE;

INSERT INTO storage.objects (bucket_id, name, owner_id)
VALUES ('team-images', current_setting('roster_test.assistant_image'), :'assistant');
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  image_path text := current_setting('roster_test.assistant_image');
  assistant_id uuid := current_setting('roster_test.assistant')::uuid;
  fixture_team uuid := current_setting('roster_test.team')::uuid;
BEGIN
  IF team_image_security.can_access_object(image_path, assistant_id::text, 'insert') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'An assistant cannot upload for the head coach team';
  END IF;
  UPDATE public.teams SET image_url = image_path WHERE id = fixture_team;
  IF NOT FOUND OR team_image_security.can_access_object(image_path, assistant_id::text, 'select') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'An assistant cannot save and read their own image';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  actor_id uuid;
  head_id uuid := current_setting('roster_test.head')::uuid;
  fixture_assistant uuid := current_setting('roster_test.assistant')::uuid;
  fixture_student uuid := current_setting('roster_test.student')::uuid;
  fixture_team uuid := current_setting('roster_test.team')::uuid;
  mapping_id uuid := current_setting('roster_test.mapping')::uuid;
BEGIN
  FOREACH actor_id IN ARRAY ARRAY[current_setting('roster_test.outsider')::uuid, fixture_assistant] LOOP
    UPDATE public.coach_assistants SET status = 'ended', ended_at = now(), ended_by = head_id, end_reason = 'head_coach'
    WHERE coach_assistants.assistant_id = current_setting('roster_test.assistant')::uuid;
    SET LOCAL ROLE authenticated;
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor_id, 'role', 'authenticated')::text, true);
    IF public.roster_owner_id() IS DISTINCT FROM actor_id
       OR EXISTS (SELECT FROM public.competitors WHERE id = fixture_student)
       OR EXISTS (SELECT FROM public.teams WHERE id = fixture_team)
       OR EXISTS (SELECT FROM public.team_members WHERE competitor_id = fixture_student)
       OR EXISTS (SELECT FROM public.agreements WHERE competitor_id = fixture_student)
       OR EXISTS (SELECT FROM public.competitor_certificates WHERE competitor_id = fixture_student)
       OR EXISTS (SELECT FROM public.game_platform_stats WHERE competitor_id = fixture_student)
       OR EXISTS (SELECT FROM public.game_platform_teams WHERE game_platform_teams.team_id = fixture_team)
       OR EXISTS (SELECT FROM public.game_platform_profiles WHERE id = mapping_id)
       OR EXISTS (SELECT FROM public.game_platform_sync_events WHERE profile_id = mapping_id)
       OR EXISTS (SELECT FROM public.survey_results WHERE competitor_id = fixture_student) THEN
      RAISE EXCEPTION 'An ended assistant or unrelated coach can read the fixture roster';
    END IF;
    UPDATE public.competitors SET first_name = 'Denied' WHERE id = fixture_student;
    IF FOUND THEN RAISE EXCEPTION 'An ended assistant or unrelated coach can write the fixture roster'; END IF;
    IF team_image_security.can_access_object(current_setting('roster_test.assistant_image'), fixture_assistant::text, 'select')
       OR team_image_security.can_access_object(current_setting('roster_test.assistant_image'), fixture_assistant::text, 'delete') THEN
      RAISE EXCEPTION 'An ended assistant or unrelated coach can access the image';
    END IF;
    RESET ROLE;
  END LOOP;
END;
$test$;

SET LOCAL ROLE authenticated;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'invited', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  IF public.roster_owner_id() IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'An invited assistant can resolve another roster';
  END IF;
END;
$test$;
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'disabled_assistant', 'role', 'authenticated')::text, true) \g /dev/null
DO $test$
BEGIN
  IF public.roster_owner_id() IS DISTINCT FROM auth.uid() THEN
    RAISE EXCEPTION 'A disabled assistant can resolve another roster';
  END IF;
END;
$test$;
RESET ROLE;

SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
INSERT INTO storage.objects (bucket_id, name, owner_id)
VALUES ('team-images', current_setting('roster_test.image'), :'head');
SELECT set_config('request.jwt.claims',
  jsonb_build_object('sub', :'head', 'role', 'authenticated')::text, true) \g /dev/null
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  image_path text := current_setting('roster_test.assistant_image');
  owner_id text := current_setting('roster_test.assistant');
  head_id uuid := current_setting('roster_test.head')::uuid;
  outsider_id uuid := current_setting('roster_test.outsider')::uuid;
BEGIN
  IF team_image_security.can_access_object(image_path, owner_id, 'select') IS DISTINCT FROM true
     OR team_image_security.can_access_object(image_path, owner_id, 'delete') IS DISTINCT FROM false THEN
    RAISE EXCEPTION 'The current coach cannot read a saved assistant upload or the reference check failed';
  END IF;
  UPDATE public.teams SET image_url = NULL WHERE id = current_setting('roster_test.team')::uuid;
  IF team_image_security.can_access_object(image_path, owner_id, 'delete') IS DISTINCT FROM true THEN
    RAISE EXCEPTION 'The current coach cannot clean up an unreferenced assistant upload';
  END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', owner_id, 'role', 'authenticated')::text, true);
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = image_path;
  IF FOUND THEN RAISE EXCEPTION 'A former assistant removed the team upload'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', outsider_id, 'role', 'authenticated')::text, true);
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = image_path;
  IF FOUND THEN RAISE EXCEPTION 'An unrelated coach removed the team upload'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', head_id, 'role', 'authenticated')::text, true);

  DELETE FROM storage.objects
  WHERE bucket_id = 'team-images' AND name = image_path;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Storage DELETE could not see the unreferenced assistant upload';
  END IF;
END;
$test$;
UPDATE public.teams SET image_url = current_setting('roster_test.image') WHERE id = :'team';
RESET ROLE;
SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
UPDATE public.teams SET coach_id = :'replacement' WHERE id = :'team';
RESET ROLE;

DO $test$
DECLARE
  old_owner uuid := current_setting('roster_test.head')::uuid;
  new_owner uuid := current_setting('roster_test.replacement')::uuid;
  new_assistant uuid := current_setting('roster_test.replacement_assistant')::uuid;
  image_path text := current_setting('roster_test.image');
  actor_id uuid;
BEGIN
  SET LOCAL ROLE authenticated;
  FOREACH actor_id IN ARRAY ARRAY[old_owner, new_owner, new_assistant] LOOP
    PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', actor_id, 'role', 'authenticated')::text, true);
    IF team_image_security.can_access_object(image_path, old_owner::text, 'select')
      IS DISTINCT FROM (actor_id <> old_owner) THEN
      RAISE EXCEPTION 'Transferred team image authorization did not follow the current owner';
    END IF;
  END LOOP;

  UPDATE public.teams SET image_url = NULL WHERE id = current_setting('roster_test.team')::uuid;
  IF NOT FOUND THEN RAISE EXCEPTION 'The replacement assistant could not unlink an image'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', old_owner, 'role', 'authenticated')::text, true);
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = image_path;
  IF FOUND THEN RAISE EXCEPTION 'The former team owner removed a transferred image'; END IF;
  PERFORM set_config('request.jwt.claims', jsonb_build_object('sub', new_owner, 'role', 'authenticated')::text, true);
  DELETE FROM storage.objects WHERE bucket_id = 'team-images' AND name = image_path;
  IF NOT FOUND THEN RAISE EXCEPTION 'The replacement could not remove the old-prefix upload'; END IF;
  RESET ROLE;
END;
$test$;

SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null
DO $test$
DECLARE
  ended_assistant uuid := current_setting('roster_test.assistant')::uuid;
  failing_constraint text;
BEGIN
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE assistant_id = ended_assistant AND status = 'ended') THEN
    RAISE EXCEPTION 'Account-removal fixture must have an ended assistant link';
  END IF;
  BEGIN
    DELETE FROM auth.users WHERE id = ended_assistant;
    RAISE EXCEPTION 'Trusted deletion removed an Auth profile referenced by an ended link';
  EXCEPTION WHEN foreign_key_violation THEN
    GET STACKED DIAGNOSTICS failing_constraint = CONSTRAINT_NAME;
    IF failing_constraint <> 'coach_assistants_assistant_id_fkey' THEN RAISE; END IF;
  END;
END;
$test$;

DO $test$
BEGIN
  IF has_function_privilege('anon', 'public.roster_owner_id()', 'EXECUTE')
     OR has_function_privilege('coach_app', 'public.roster_owner_id()', 'EXECUTE')
     OR has_function_privilege('coach_admin', 'public.roster_owner_id()', 'EXECUTE')
     OR NOT has_function_privilege('authenticated', 'public.roster_owner_id()', 'EXECUTE')
     OR EXISTS (
       SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) acl
       WHERE p.oid IN ('public.roster_owner_id()'::regprocedure, 'public.guard_assistant_link()'::regprocedure)
         AND acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'
     ) THEN
    RAISE EXCEPTION 'New routine EXECUTE grants do not match the roster contract';
  END IF;
END;
$test$;

ROLLBACK;
