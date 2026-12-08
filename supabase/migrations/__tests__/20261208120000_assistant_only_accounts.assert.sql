\set ON_ERROR_STOP on
-- Disposable replay only. All fixtures, including the audit-failure trigger, roll back.
BEGIN;

DO $test$
BEGIN
  IF to_regprocedure('public.designate_assistant(uuid,text,uuid)') IS NOT NULL THEN
    RAISE EXCEPTION 'The three-argument designation still exists';
  END IF;
END;
$test$;

CREATE FUNCTION pg_temp.reject_retirement_audit() RETURNS trigger LANGUAGE plpgsql AS $test$
BEGIN
  IF current_setting('assistant_only.fail_audit', true) = 'on' THEN
    RAISE EXCEPTION 'Synthetic retirement audit failure';
  END IF;
  RETURN NEW;
END;
$test$;
CREATE TRIGGER fixture_reject_retirement_audit BEFORE INSERT ON public.activity_logs
FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_retirement_audit();

DO $test$
DECLARE
  admin_id uuid := gen_random_uuid();
  head_id uuid := gen_random_uuid();
  pending_id uuid := gen_random_uuid();
  finished_id uuid := gen_random_uuid();
  assistant_id uuid := gen_random_uuid();
  replacement_id uuid := gen_random_uuid();
  ordinary_id uuid := gen_random_uuid();
  invite_head_id uuid := gen_random_uuid();
  invite_recipient_id uuid := gen_random_uuid();
  head_ids uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  assistant_ids uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  active_links uuid[] := ARRAY[gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid(), gen_random_uuid()];
  active_link_id uuid := gen_random_uuid();
  invitation_id uuid;
  transfer_invitation_id uuid := gen_random_uuid();
  transfer_recipient_id uuid := gen_random_uuid();
  result jsonb;
  action text;
  snapshot_before jsonb;
  snapshot_after jsonb;
BEGIN
  INSERT INTO auth.users (id, email, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
  SELECT id, id::text || '@fixture.invalid', now(), '{"provider":"email"}', '{}'
  FROM unnest(ARRAY[admin_id, head_id, pending_id, finished_id, assistant_id, replacement_id, ordinary_id,
    invite_head_id, invite_recipient_id, transfer_recipient_id] || head_ids || assistant_ids) fixture(id);

  UPDATE public.profiles SET role = 'admin' WHERE id = admin_id;
  UPDATE public.profiles SET email = '  Done@Fixture.invalid ' WHERE id = finished_id;
  UPDATE public.profiles SET email = 'retirement-fixture@fixture.invalid', monday_coach_id = '12000001'
    WHERE id = assistant_id;
  UPDATE public.profiles SET coach_registration_pending = true WHERE id = pending_id;

  INSERT INTO public.coach_assistants (id, head_coach_id, assistant_id, invited_email, status, activated_at)
  SELECT link_id, head, assistant, assistant::text || '@fixture.invalid', 'active', now()
  FROM unnest(active_links, head_ids, assistant_ids) links(link_id, head, assistant);
  INSERT INTO public.coach_assistants (id, head_coach_id, assistant_id, invited_email, status, activated_at)
  VALUES (active_link_id, head_id, assistant_id, 'retirement-fixture@fixture.invalid', 'active', now());
  INSERT INTO public.coach_assistants (id, head_coach_id, invited_email, status)
  VALUES (transfer_invitation_id, invite_head_id, 'transfer-invitation@fixture.invalid', 'invited');
  INSERT INTO public.competitors (coach_id, first_name, last_name)
  VALUES (head_ids[4], 'Fixture', 'Student');
  INSERT INTO public.teams (coach_id, name)
  VALUES (head_ids[4], 'Fixture active team'), (invite_head_id, 'Fixture invited team');

  SET LOCAL ROLE coach_app;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
  result := public.designate_assistant(replacement_id, 'new@fixture.invalid');
  invitation_id := (result->>'link_id')::uuid;
  IF result->>'status' IS DISTINCT FROM 'invited' OR NOT EXISTS (
    SELECT FROM public.coach_assistants link WHERE link.id = invitation_id AND link.assistant_id IS NULL
  ) THEN RAISE EXCEPTION 'An unknown address was not invited'; END IF;
  result := public.end_assistant(replacement_id, invitation_id, 'head_coach');
  IF result->'retired_assistant_id' IS DISTINCT FROM 'null'::jsonb OR NOT EXISTS (
    SELECT FROM public.profiles WHERE id = replacement_id AND released_email IS NULL AND disabled_at IS NULL
  ) THEN RAISE EXCEPTION 'Ending an invitation retired an account'; END IF;

  BEGIN
    PERFORM public.designate_assistant(replacement_id, 'done@fixture.invalid');
    RAISE EXCEPTION 'A finished account was designated';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'That person cannot be added as an assistant coach.' THEN RAISE; END IF;
  END;
  IF public.designate_assistant(replacement_id, pending_id::text || '@fixture.invalid')->>'status' IS DISTINCT FROM 'invited'
    THEN RAISE EXCEPTION 'A pending registration could not be invited'; END IF;

  result := public.end_assistant(head_id, active_link_id, 'head_coach');
  RESET ROLE;
  IF (result->>'retired_assistant_id')::uuid IS DISTINCT FROM assistant_id
    OR NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = active_link_id AND status = 'ended')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = assistant_id
      AND email = 'retired-' || assistant_id::text || '@cyber-guild.org'
      AND released_email = 'retirement-fixture@fixture.invalid'
      AND disabled_at IS NOT NULL AND NOT is_approved AND monday_coach_id IS NULL)
    THEN RAISE EXCEPTION 'Removal did not retire the assistant'; END IF;
  IF (SELECT count(*) FROM public.activity_logs audit
    WHERE audit.action = 'coach_assistant_ended' AND audit.entity_id = active_link_id
      AND audit.metadata->'assistant_disabled' = 'true'::jsonb AND audit.metadata->>'released_monday_coach_id' = '12000001') <> 1
    THEN RAISE EXCEPTION 'Removal audit row is missing retirement fields'; END IF;
  BEGIN
    UPDATE public.profiles SET email = 'retirement-fixture@fixture.invalid', monday_coach_id = '12000001'
      WHERE id = replacement_id;
  EXCEPTION WHEN unique_violation THEN
    RAISE EXCEPTION 'The released email or Monday item could not be reused';
  END;

  SET LOCAL ROLE coach_admin;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_admin"}', true);
  FOREACH action IN ARRAY ARRAY['revoke', 'restore', 'enable'] LOOP
    IF public.admin_set_coach_access(admin_id, ordinary_id, action) IS NULL
      THEN RAISE EXCEPTION 'A non-Disable action failed'; END IF;
  END LOOP;

  result := public.end_assistant(admin_id, active_links[1], 'admin');
  IF (result->>'retired_assistant_id')::uuid IS DISTINCT FROM assistant_ids[1] OR NOT EXISTS (
    SELECT FROM public.profiles WHERE id = assistant_ids[1] AND released_email = assistant_ids[1]::text || '@fixture.invalid'
  ) THEN RAISE EXCEPTION 'Admin removal did not retire the assistant'; END IF;
  result := public.admin_set_coach_access(admin_id, assistant_ids[2], 'disable');
  IF (result->>'retired_assistant_id')::uuid IS DISTINCT FROM assistant_ids[2]
    OR NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = active_links[2] AND status = 'ended' AND end_reason = 'admin')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = assistant_ids[2] AND released_email = assistant_ids[2]::text || '@fixture.invalid')
    THEN RAISE EXCEPTION 'Disabling an assistant did not release the email'; END IF;
  result := public.admin_set_coach_access(admin_id, head_ids[3], 'disable');
  IF (result->>'retired_assistant_id')::uuid IS DISTINCT FROM assistant_ids[3]
    OR NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = active_links[3] AND status = 'ended' AND end_reason = 'head_disabled')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = assistant_ids[3] AND released_email = assistant_ids[3]::text || '@fixture.invalid')
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = head_ids[3] AND released_email IS NULL
                   AND email = head_ids[3]::text || '@fixture.invalid' AND disabled_at IS NOT NULL)
    THEN RAISE EXCEPTION 'Disabling a head coach did not retire the assistant'; END IF;
  result := public.admin_set_coach_access(admin_id, ordinary_id, 'disable');
  IF result->'retired_assistant_id' IS DISTINCT FROM 'null'::jsonb OR NOT EXISTS (
    SELECT FROM public.profiles WHERE id = ordinary_id AND email = ordinary_id::text || '@fixture.invalid'
      AND released_email IS NULL AND disabled_at IS NOT NULL
  ) THEN RAISE EXCEPTION 'An ordinary Disable released an email'; END IF;
  BEGIN
    PERFORM public.admin_set_coach_access(admin_id, assistant_id, 'enable');
    RAISE EXCEPTION 'A retired account was enabled';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'This assistant account was retired' THEN RAISE; END IF;
  END;
  BEGIN
    PERFORM public.admin_transfer_roster(admin_id, head_ids[4], assistant_ids[4]);
    RAISE EXCEPTION 'An open assistant received the roster';
  EXCEPTION WHEN check_violation THEN
    IF SQLERRM <> 'Choose a coach who has finished registration and has no students or teams.' THEN RAISE; END IF;
  END;

  RESET ROLE;
  -- The last head coach has no roster and can exercise Disable. The other
  -- surviving link can exercise end, assistant Disable, and roster transfer.
  SELECT jsonb_build_object(
    'links', (SELECT jsonb_agg(to_jsonb(link) ORDER BY id) FROM public.coach_assistants link
      WHERE id IN (active_links[4], active_links[5])),
    'profiles', (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.profiles p
      WHERE id IN (head_ids[4], assistant_ids[4], head_ids[5], assistant_ids[5], transfer_recipient_id)),
    'team', (SELECT coach_id FROM public.teams WHERE name = 'Fixture active team'),
    'student', (SELECT coach_id FROM public.competitors WHERE first_name = 'Fixture' AND last_name = 'Student')
  ) INTO snapshot_before;
  FOREACH action IN ARRAY ARRAY['end', 'disable_assistant', 'disable_head', 'transfer'] LOOP
    BEGIN
      PERFORM set_config('assistant_only.fail_audit', 'on', true);
      IF action = 'end' THEN
        SET LOCAL ROLE coach_app;
        PERFORM set_config('request.jwt.claims', '{"role":"coach_app"}', true);
        PERFORM public.end_assistant(head_ids[4], active_links[4], 'head_coach');
      ELSE
        SET LOCAL ROLE coach_admin;
        PERFORM set_config('request.jwt.claims', '{"role":"coach_admin"}', true);
        IF action = 'disable_assistant' THEN
          PERFORM public.admin_set_coach_access(admin_id, assistant_ids[4], 'disable');
        ELSIF action = 'disable_head' THEN
          PERFORM public.admin_set_coach_access(admin_id, head_ids[5], 'disable');
        ELSE
          PERFORM public.admin_transfer_roster(admin_id, head_ids[4], transfer_recipient_id);
        END IF;
      END IF;
      RAISE EXCEPTION 'A retirement survived a failed audit';
    EXCEPTION
      WHEN SQLSTATE 'PCA01' THEN IF action NOT IN ('disable_assistant', 'disable_head') THEN RAISE; END IF;
      WHEN raise_exception THEN
        IF action IN ('disable_assistant', 'disable_head') OR SQLERRM <> 'Synthetic retirement audit failure' THEN RAISE; END IF;
    END;
    SELECT jsonb_build_object(
      'links', (SELECT jsonb_agg(to_jsonb(link) ORDER BY id) FROM public.coach_assistants link
        WHERE id IN (active_links[4], active_links[5])),
      'profiles', (SELECT jsonb_agg(to_jsonb(p) ORDER BY id) FROM public.profiles p
        WHERE id IN (head_ids[4], assistant_ids[4], head_ids[5], assistant_ids[5], transfer_recipient_id)),
      'team', (SELECT coach_id FROM public.teams WHERE name = 'Fixture active team'),
      'student', (SELECT coach_id FROM public.competitors WHERE first_name = 'Fixture' AND last_name = 'Student')
    ) INTO snapshot_after;
    IF snapshot_after IS DISTINCT FROM snapshot_before THEN RAISE EXCEPTION 'A retirement survived a failed audit'; END IF;
  END LOOP;

  SET LOCAL ROLE coach_admin;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_admin"}', true);
  result := public.admin_transfer_roster(admin_id, head_ids[4], transfer_recipient_id);
  RESET ROLE;
  IF result->>'assistant_outcome' IS DISTINCT FROM 'transfer'
    OR (result->>'retired_assistant_id')::uuid IS DISTINCT FROM assistant_ids[4]
    OR (result->>'competitors_moved')::int IS DISTINCT FROM 1 OR (result->>'teams_moved')::int IS DISTINCT FROM 1
    OR result ? 'promoted'
    OR NOT EXISTS (SELECT FROM public.profiles WHERE id = assistant_ids[4] AND released_email = assistant_ids[4]::text || '@fixture.invalid')
    OR NOT EXISTS (SELECT FROM public.activity_logs audit
      WHERE audit.action = 'coach_assistant_ended' AND audit.entity_id = active_links[4]
        AND audit.metadata->'assistant_disabled' = 'true'::jsonb
        AND audit.metadata->'released_monday_coach_id' = 'null'::jsonb)
    THEN RAISE EXCEPTION 'The transfer did not retire the outgoing assistant'; END IF;

  SET LOCAL ROLE coach_admin;
  result := public.admin_transfer_roster(admin_id, invite_head_id, invite_recipient_id);
  IF result->'retired_assistant_id' IS DISTINCT FROM 'null'::jsonb OR NOT EXISTS (
    SELECT FROM public.coach_assistants WHERE id = transfer_invitation_id AND status = 'ended' AND end_reason = 'transfer'
  ) THEN RAISE EXCEPTION 'An invitation transfer retired an account'; END IF;
  FOREACH ordinary_id IN ARRAY ARRAY[assistant_id, admin_id] LOOP
    BEGIN
      PERFORM public.retire_assistant_profile(ordinary_id);
      RAISE EXCEPTION 'A profile was retired twice or outside the coach role';
    EXCEPTION WHEN check_violation THEN NULL;
    END;
  END LOOP;
  RESET ROLE;
END;
$test$;

DO $test$
BEGIN
  IF EXISTS (
    SELECT FROM (VALUES
      ('public.retire_assistant_profile(uuid)', true, true),
      ('public.designate_assistant(uuid,text)', true, false),
      ('public.end_assistant(uuid,uuid,text)', true, true),
      ('public.admin_set_coach_access(uuid,uuid,text)', false, true),
      ('public.admin_transfer_roster(uuid,uuid,uuid)', false, true)
    ) expected(signature, app, admin)
    WHERE has_function_privilege('coach_app', signature, 'EXECUTE') IS DISTINCT FROM app
      OR has_function_privilege('coach_admin', signature, 'EXECUTE') IS DISTINCT FROM admin
      OR has_function_privilege('anon', signature, 'EXECUTE')
      OR has_function_privilege('authenticated', signature, 'EXECUTE')
      OR has_function_privilege('service_role', signature, 'EXECUTE')
      OR EXISTS (SELECT FROM pg_proc p CROSS JOIN LATERAL aclexplode(p.proacl) a
        WHERE p.oid = to_regprocedure(signature) AND a.grantee = 0 AND a.privilege_type = 'EXECUTE')
  ) THEN RAISE EXCEPTION 'An action function has an unauthorized execution boundary'; END IF;
  IF EXISTS (
    SELECT FROM unnest(ARRAY['anon', 'authenticated']) denied(role)
    WHERE has_column_privilege(role, 'public.profiles', 'released_email', 'INSERT')
      OR has_column_privilege(role, 'public.profiles', 'released_email', 'UPDATE')
  ) OR has_column_privilege('anon', 'public.profiles', 'released_email', 'SELECT')
    THEN RAISE EXCEPTION 'released_email is writable or public'; END IF;
END;
$test$;

\echo Assistant-only account assertions passed
ROLLBACK;
