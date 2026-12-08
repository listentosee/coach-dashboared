\set ON_ERROR_STOP on
-- Run only on an isolated replay. All fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS admin, gen_random_uuid() AS old_coach,
       gen_random_uuid() AS promoted, gen_random_uuid() AS recipient,
       gen_random_uuid() AS another_head, gen_random_uuid() AS another_assistant,
       gen_random_uuid() AS ineligible, gen_random_uuid() AS spare,
       gen_random_uuid() AS next_assistant, gen_random_uuid() AS next_recipient,
       gen_random_uuid() AS student, gen_random_uuid() AS team \gset

SELECT set_config('roster_actions.admin', :'admin', true),
       set_config('roster_actions.old_coach', :'old_coach', true),
       set_config('roster_actions.promoted', :'promoted', true),
       set_config('roster_actions.recipient', :'recipient', true),
       set_config('roster_actions.another_head', :'another_head', true),
       set_config('roster_actions.another_assistant', :'another_assistant', true),
       set_config('roster_actions.ineligible', :'ineligible', true),
       set_config('roster_actions.spare', :'spare', true),
       set_config('roster_actions.next_assistant', :'next_assistant', true),
       set_config('roster_actions.next_recipient', :'next_recipient', true),
       set_config('roster_actions.student', :'student', true),
       set_config('roster_actions.team', :'team', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
SELECT id, id::text || '@fixture.invalid', now(), now(), '{"provider":"email"}', '{}'
FROM unnest(ARRAY[
  :'admin', :'old_coach', :'promoted', :'recipient', :'another_head', :'another_assistant',
  :'ineligible', :'spare', :'next_assistant', :'next_recipient'
]::uuid[]) fixture(id);
UPDATE public.profiles SET role = 'admin' WHERE id = :'admin';
UPDATE public.profiles SET is_approved = false WHERE id IN (:'promoted', :'ineligible');
INSERT INTO public.competitors (id, coach_id, first_name, last_name)
VALUES (:'student', :'old_coach', 'Fixture', 'Student');
INSERT INTO public.teams (id, coach_id, name)
VALUES (:'team', :'old_coach', 'Fixture team');

INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'old_coach', :'promoted', :'promoted' || '@fixture.invalid', 'active', now())
RETURNING id AS promotion_link \gset
INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'another_head', :'another_assistant', :'another_assistant' || '@fixture.invalid', 'active', now())
RETURNING id AS other_link \gset
SELECT set_config('roster_actions.promotion_link', :'promotion_link', true),
       set_config('roster_actions.other_link', :'other_link', true) \g /dev/null

SELECT set_config('request.jwt.claims', '{"role":"coach_app"}', true) \g /dev/null
DO $test$
BEGIN
  IF auth.uid() IS NOT NULL THEN RAISE EXCEPTION 'Workload fixture must have no user claim'; END IF;
END;
$test$;
SET LOCAL ROLE coach_app;
DO $test$
DECLARE
  coach_id uuid := current_setting('roster_actions.another_head')::uuid;
  stranger_id uuid := current_setting('roster_actions.spare')::uuid;
  other_link uuid := current_setting('roster_actions.other_link')::uuid;
BEGIN
  BEGIN
    PERFORM public.end_assistant(stranger_id, other_link, 'head_coach');
    RAISE EXCEPTION 'A coach ended another head coach assistant link';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  IF public.end_assistant(coach_id, other_link, 'head_coach') IS DISTINCT FROM jsonb_build_object('link_id', other_link,
        'retired_assistant_id', current_setting('roster_actions.another_assistant')::uuid) THEN
    RAISE EXCEPTION 'Ending a link returned the wrong ID';
  END IF;
  BEGIN
    PERFORM public.end_assistant(coach_id, other_link, 'head_coach');
    RAISE EXCEPTION 'An ended assistant link was ended twice';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;
RESET ROLE;
SELECT set_config('request.jwt.claims', '{}', true) \g /dev/null

DO $test$
BEGIN
  IF (SELECT count(*) FROM public.activity_logs
      WHERE action = 'coach_assistant_ended' AND entity_id = current_setting('roster_actions.other_link')::uuid
        AND user_id = current_setting('roster_actions.another_head')::uuid
        AND metadata ->> 'end_reason' = 'head_coach') <> 1 THEN
    RAISE EXCEPTION 'Ending an assistant did not write the expected audit row';
  END IF;
END;
$test$;


SET LOCAL ROLE coach_app;
SELECT set_config('request.jwt.claims', '{"role":"coach_app"}', true) \g /dev/null
DO $test$
DECLARE
  head_id uuid := current_setting('roster_actions.spare')::uuid;
  active_actor uuid := current_setting('roster_actions.promoted')::uuid;
  registered_id uuid := current_setting('roster_actions.ineligible')::uuid;
  outcome jsonb;
  invitation_id uuid;
BEGIN
  BEGIN
    PERFORM public.designate_assistant(active_actor, 'fixture-denied@fixture.invalid');
    RAISE EXCEPTION 'An open assistant designated an assistant';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.designate_assistant(head_id, head_id::text || '@fixture.invalid');
    RAISE EXCEPTION 'A coach designated themself';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.designate_assistant(head_id, current_setting('roster_actions.old_coach') || '@fixture.invalid');
    RAISE EXCEPTION 'A coach with a live roster was added as an assistant';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  outcome := public.designate_assistant(head_id, '  Invited-Fixture@FIXTURE.INVALID  ');
  IF outcome ->> 'status' IS DISTINCT FROM 'invited' THEN
    RAISE EXCEPTION 'An address without an authenticated candidate was not invited';
  END IF;
  invitation_id := (outcome ->> 'link_id')::uuid;
  BEGIN
    PERFORM public.designate_assistant(head_id, 'duplicate@fixture.invalid');
    RAISE EXCEPTION 'A head coach designated two assistants';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  IF public.activate_assistant_link(registered_id, 'unmatched@fixture.invalid') IS NOT NULL
     OR public.activate_assistant_link(registered_id, '  INVITED-fixture@fixture.invalid  ')
        IS DISTINCT FROM jsonb_build_object('link_id', invitation_id, 'head_coach_id', head_id)
     OR public.activate_assistant_link(registered_id, 'invited-fixture@fixture.invalid') IS NOT NULL THEN
    RAISE EXCEPTION 'Activation did not use the verified address and resolve exactly once';
  END IF;
  PERFORM set_config('roster_actions.admin_end_link', invitation_id::text, true);
END;
$test$;
RESET ROLE;

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
SELECT public.end_assistant(:'admin', current_setting('roster_actions.admin_end_link')::uuid, 'admin') \g /dev/null
RESET ROLE;

DO $test$
DECLARE
  head_id uuid := current_setting('roster_actions.spare')::uuid;
  registered_id uuid := current_setting('roster_actions.ineligible')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.activity_logs WHERE user_id = head_id AND action = 'coach_assistant_designated') <> 1
     OR (SELECT count(*) FROM public.activity_logs WHERE user_id = registered_id AND action = 'coach_assistant_activated') <> 1
     OR NOT EXISTS (SELECT FROM public.activity_logs
        WHERE user_id = current_setting('roster_actions.admin')::uuid AND action = 'coach_assistant_ended'
          AND entity_id = current_setting('roster_actions.admin_end_link')::uuid AND metadata ->> 'end_reason' = 'admin') THEN
    RAISE EXCEPTION 'Assistant lifecycle events were not audited exactly once per action';
  END IF;
END;
$test$;

-- Force a failed audit after the transfer has already attempted its data writes.
CREATE FUNCTION pg_temp.reject_roster_audit()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  RAISE EXCEPTION 'Fixture audit write refused';
END;
$function$;

CREATE TRIGGER reject_roster_audit BEFORE INSERT ON public.activity_logs
FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_roster_audit();

SET LOCAL ROLE coach_app;
SELECT set_config('request.jwt.claims', '{"role":"coach_app"}', true) \g /dev/null
DO $test$
DECLARE
  head_id uuid := current_setting('roster_actions.spare')::uuid;
  source_id uuid := current_setting('roster_actions.old_coach')::uuid;
  recipient_id uuid := current_setting('roster_actions.recipient')::uuid;
  open_link uuid := current_setting('roster_actions.promotion_link')::uuid;
BEGIN
  BEGIN
    PERFORM public.designate_assistant(head_id, 'refused-fixture@fixture.invalid');
    RAISE EXCEPTION 'Designation ignored an audit failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Fixture audit write refused' THEN RAISE; END IF;
  END;

  -- This fixture link has no audit by design so activation can fail independently.
  INSERT INTO public.coach_assistants (head_coach_id, invited_email, status)
  VALUES (head_id, 'refused-fixture@fixture.invalid', 'invited');
  BEGIN
    PERFORM public.activate_assistant_link(recipient_id, 'refused-fixture@fixture.invalid');
    RAISE EXCEPTION 'Activation ignored an audit failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Fixture audit write refused' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE head_coach_id = head_id
      AND invited_email = 'refused-fixture@fixture.invalid' AND status = 'invited' AND assistant_id IS NULL) THEN
    RAISE EXCEPTION 'Activation was applied despite a failed audit';
  END IF;

  BEGIN
    PERFORM public.end_assistant(source_id, open_link, 'head_coach');
    RAISE EXCEPTION 'Removal ignored an audit failure';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Fixture audit write refused' THEN RAISE; END IF;
  END;
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = open_link AND status = 'active') THEN
    RAISE EXCEPTION 'Removal was applied despite a failed audit';
  END IF;
END;
$test$;
RESET ROLE;

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  actor_id uuid := current_setting('roster_actions.admin')::uuid;
  source_id uuid := current_setting('roster_actions.old_coach')::uuid;
  recipient_id uuid := current_setting('roster_actions.recipient')::uuid;
BEGIN
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, recipient_id);
    RAISE EXCEPTION 'The transfer ignored its failed audit';
  EXCEPTION WHEN raise_exception THEN
    IF SQLERRM <> 'Fixture audit write refused' THEN RAISE; END IF;
  END;
END;
$test$;
RESET ROLE;
DROP TRIGGER reject_roster_audit ON public.activity_logs;

DO $test$
DECLARE
  source_id uuid := current_setting('roster_actions.old_coach')::uuid;
  promoted_id uuid := current_setting('roster_actions.promoted')::uuid;
  promotion_link uuid := current_setting('roster_actions.promotion_link')::uuid;
BEGIN
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = promotion_link AND status = 'active')
     OR NOT EXISTS (SELECT FROM public.competitors WHERE id = current_setting('roster_actions.student')::uuid AND coach_id = source_id)
     OR NOT EXISTS (SELECT FROM public.teams WHERE id = current_setting('roster_actions.team')::uuid AND coach_id = source_id)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = source_id AND is_approved)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = promoted_id AND NOT is_approved) THEN
    RAISE EXCEPTION 'The failed transfer audit left a roster, profile, or assistant link changed';
  END IF;
END;
$test$;

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  actor_id uuid := current_setting('roster_actions.admin')::uuid;
  source_id uuid := current_setting('roster_actions.old_coach')::uuid;
  promoted_id uuid := current_setting('roster_actions.promoted')::uuid;
  ineligible_id uuid := current_setting('roster_actions.ineligible')::uuid;
  recipient_id uuid := current_setting('roster_actions.recipient')::uuid;
  outcome jsonb;
BEGIN
  BEGIN
    PERFORM public.admin_transfer_roster(source_id, source_id, recipient_id);
    RAISE EXCEPTION 'A non-admin actor transferred a roster';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, ineligible_id);
    RAISE EXCEPTION 'An unapproved coach received the roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, source_id);
    RAISE EXCEPTION 'Transferred the roster back to its owner';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.profiles SET disabled_at = now(), is_approved = false WHERE id = ineligible_id;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, ineligible_id);
    RAISE EXCEPTION 'A disabled coach received the roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.profiles SET coach_registration_pending = true WHERE id = recipient_id;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, recipient_id);
    RAISE EXCEPTION 'A coach with pending registration received the roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  UPDATE public.profiles SET coach_registration_pending = false WHERE id = recipient_id;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, promoted_id);
    RAISE EXCEPTION 'The outgoing assistant received the roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  outcome := public.admin_transfer_roster(actor_id, source_id, recipient_id);
  IF outcome IS DISTINCT FROM jsonb_build_object('competitors_moved', 1, 'teams_moved', 1,
       'assistant_outcome', 'transfer', 'retired_assistant_id', promoted_id) THEN
    RAISE EXCEPTION 'Transfer with an assistant returned the wrong result';
  END IF;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = promoted_id AND disabled_at IS NOT NULL AND released_email IS NOT NULL)
     OR EXISTS (SELECT FROM public.profiles WHERE id = source_id AND (is_approved OR disabled_at IS NOT NULL))
     OR NOT EXISTS (SELECT FROM public.competitors WHERE id = current_setting('roster_actions.student')::uuid AND coach_id = recipient_id)
     OR NOT EXISTS (SELECT FROM public.teams WHERE id = current_setting('roster_actions.team')::uuid AND coach_id = recipient_id)
     OR NOT EXISTS (SELECT FROM public.coach_assistants
                    WHERE id = current_setting('roster_actions.promotion_link')::uuid AND status = 'ended' AND end_reason = 'transfer') THEN
    RAISE EXCEPTION 'Transfer did not move the roster and retire the assistant atomically';
  END IF;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, current_setting('roster_actions.next_recipient')::uuid);
    RAISE EXCEPTION 'The same roster was transferred twice';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  actor_id uuid := current_setting('roster_actions.admin')::uuid;
  source_id uuid := current_setting('roster_actions.old_coach')::uuid;
  recipient_id uuid := current_setting('roster_actions.recipient')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.activity_logs WHERE action = 'admin_roster_transferred' AND entity_id = source_id) <> 1
     OR NOT EXISTS (SELECT FROM public.activity_logs
         WHERE action = 'admin_roster_transferred' AND user_id = actor_id AND entity_id = source_id
           AND metadata = jsonb_build_object('from_coach_id', source_id, 'to_coach_id', recipient_id,
               'competitors_moved', 1, 'teams_moved', 1, 'assistant_outcome', 'transfer')) THEN
    RAISE EXCEPTION 'Transfer did not write its single audit row with the documented fields';
  END IF;
END;
$test$;


INSERT INTO public.competitors (coach_id, first_name, last_name)
VALUES (:'another_head', 'Other fixture', 'Competitor');
INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'another_head', :'next_assistant', :'next_assistant' || '@fixture.invalid', 'active', now())
RETURNING id AS next_link \gset
SELECT set_config('roster_actions.next_link', :'next_link', true) \g /dev/null

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  actor_id uuid := current_setting('roster_actions.admin')::uuid;
  source_id uuid := current_setting('roster_actions.another_head')::uuid;
  recipient_id uuid := current_setting('roster_actions.next_recipient')::uuid;
  roster_owner uuid := current_setting('roster_actions.recipient')::uuid;
  active_assistant uuid := current_setting('roster_actions.next_assistant')::uuid;
  outcome jsonb;
BEGIN
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, roster_owner);
    RAISE EXCEPTION 'Transferred to a coach who already owns a roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, roster_owner, active_assistant);
    RAISE EXCEPTION 'Transferred to another coach assistant';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  outcome := public.admin_transfer_roster(actor_id, source_id, recipient_id);
  IF outcome IS DISTINCT FROM jsonb_build_object('competitors_moved', 1, 'teams_moved', 0,
       'assistant_outcome', 'transfer', 'retired_assistant_id', active_assistant) THEN
    RAISE EXCEPTION 'A transfer returned the wrong result';
  END IF;
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = current_setting('roster_actions.next_link')::uuid
       AND status = 'ended' AND end_reason = 'transfer') THEN
    RAISE EXCEPTION 'A transfer did not end the open link';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  routine regprocedure;
BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'public.designate_assistant(uuid,text)'::regprocedure,
    'public.activate_assistant_link(uuid,text)'::regprocedure,
    'public.end_assistant(uuid,uuid,text)'::regprocedure,
    'public.admin_transfer_roster(uuid,uuid,uuid)'::regprocedure
  ] LOOP
    IF has_function_privilege('anon', routine::oid, 'EXECUTE')
       OR has_function_privilege('authenticated', routine::oid, 'EXECUTE')
       OR EXISTS (
         SELECT FROM pg_proc proc CROSS JOIN LATERAL aclexplode(proc.proacl) acl
         WHERE proc.oid = routine::oid AND (proc.prosecdef OR (acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'))
       ) THEN
      RAISE EXCEPTION 'An action function has an unauthorized execution boundary';
    END IF;
  END LOOP;
END;
$test$;


-- Verify the coach access actions with the existing coach_admin privileges.
SELECT gen_random_uuid() AS access_head, gen_random_uuid() AS access_assistant,
       gen_random_uuid() AS access_disabled, gen_random_uuid() AS access_inviting_head,
       gen_random_uuid() AS access_head_link, gen_random_uuid() AS access_inviting_link \gset
SELECT set_config('coach_access_test.head', :'access_head', true),
       set_config('coach_access_test.assistant', :'access_assistant', true),
       set_config('coach_access_test.disabled', :'access_disabled', true),
       set_config('coach_access_test.inviting_head', :'access_inviting_head', true),
       set_config('coach_access_test.head_link', :'access_head_link', true),
       set_config('coach_access_test.inviting_link', :'access_inviting_link', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
SELECT id, id::text || '@fixture.invalid', now(), now(), '{"provider":"email"}', '{}'
FROM unnest(ARRAY[:'access_head', :'access_assistant', :'access_disabled', :'access_inviting_head']::uuid[]) fixture(id);

UPDATE public.profiles SET is_approved = false WHERE id IN (:'access_assistant', :'access_disabled');
UPDATE public.profiles SET disabled_at = now() WHERE id = :'access_disabled';

INSERT INTO public.coach_assistants (id, head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'access_head_link', :'access_head', :'access_assistant', :'access_assistant' || '@fixture.invalid', 'active', now()),
       (:'access_inviting_link', :'access_inviting_head', NULL, 'pending-access@fixture.invalid', 'invited', NULL);

CREATE FUNCTION pg_temp.reject_coach_access_audit()
RETURNS trigger LANGUAGE plpgsql AS $function$
BEGIN
  IF NEW.action = current_setting('coach_access_test.reject_action', true) THEN
    RAISE EXCEPTION 'Private fixture audit failure';
  END IF;
  RETURN NEW;
END;
$function$;

CREATE TRIGGER reject_coach_access_audit BEFORE INSERT ON public.activity_logs
FOR EACH ROW EXECUTE FUNCTION pg_temp.reject_coach_access_audit();

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  admin_id uuid := current_setting('roster_actions.admin')::uuid;
  head_id uuid := current_setting('coach_access_test.head')::uuid;
  assistant_id uuid := current_setting('coach_access_test.assistant')::uuid;
  disabled_id uuid := current_setting('coach_access_test.disabled')::uuid;
  head_link uuid := current_setting('coach_access_test.head_link')::uuid;
  fixture record;
BEGIN
  FOR fixture IN SELECT * FROM (VALUES
    ('revoke', head_id, 'admin_coach_revoke'),
    ('restore', assistant_id, 'admin_coach_restore'),
    ('disable', head_id, 'admin_coach_disable'),
    ('enable', disabled_id, 'admin_coach_enable'),
    ('disable', assistant_id, 'coach_assistant_ended')
  ) AS cases(action, target_id, failed_audit)
  LOOP
    PERFORM set_config('coach_access_test.reject_action', fixture.failed_audit, true);
    BEGIN
      PERFORM public.admin_set_coach_access(admin_id, fixture.target_id, fixture.action);
      RAISE EXCEPTION 'Coach access action % ignored an audit failure', fixture.action;
    EXCEPTION WHEN SQLSTATE 'PCA01' THEN
      IF SQLERRM <> 'Could not record this change.' THEN RAISE; END IF;
    END;
  END LOOP;

  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = head_id AND is_approved AND disabled_at IS NULL)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = assistant_id AND NOT is_approved AND disabled_at IS NULL)
     OR NOT EXISTS (SELECT FROM public.profiles WHERE id = disabled_id AND NOT is_approved AND disabled_at IS NOT NULL)
     OR NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = head_link AND status = 'active') THEN
    RAISE EXCEPTION 'A profile change or assistant link ending survived a failed audit';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF EXISTS (
    SELECT FROM public.activity_logs
    WHERE entity_id IN (current_setting('coach_access_test.head')::uuid,
      current_setting('coach_access_test.assistant')::uuid, current_setting('coach_access_test.disabled')::uuid,
      current_setting('coach_access_test.head_link')::uuid)
  ) THEN
    RAISE EXCEPTION 'An audit row survived its transaction failure';
  END IF;
END;
$test$;

DROP TRIGGER reject_coach_access_audit ON public.activity_logs;

SET LOCAL ROLE coach_admin;
DO $test$
DECLARE
  admin_id uuid := current_setting('roster_actions.admin')::uuid;
  head_id uuid := current_setting('coach_access_test.head')::uuid;
  assistant_id uuid := current_setting('coach_access_test.assistant')::uuid;
  disabled_id uuid := current_setting('coach_access_test.disabled')::uuid;
  inviting_head_id uuid := current_setting('coach_access_test.inviting_head')::uuid;
  live_roster_id uuid := current_setting('roster_actions.recipient')::uuid;
  access_state jsonb;
BEGIN
  BEGIN
    PERFORM public.admin_set_coach_access(head_id, assistant_id, 'revoke');
    RAISE EXCEPTION 'A non-admin changed coach access';
  EXCEPTION WHEN insufficient_privilege THEN NULL;
  END;

  BEGIN
    PERFORM public.admin_set_coach_access(admin_id, live_roster_id, 'disable');
    RAISE EXCEPTION 'Disable ignored the live roster guard';
  EXCEPTION WHEN check_violation THEN NULL;
  END;

  access_state := public.admin_set_coach_access(admin_id, head_id, 'revoke');
  IF access_state IS DISTINCT FROM '{"is_approved":false,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Revoke did not clear approval for an enabled coach';
  END IF;
  access_state := public.admin_set_coach_access(admin_id, head_id, 'restore');
  IF access_state IS DISTINCT FROM '{"is_approved":true,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Restore did not approve an enabled coach';
  END IF;
  access_state := public.admin_set_coach_access(admin_id, disabled_id, 'enable');
  IF access_state IS DISTINCT FROM '{"is_approved":false,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Enable did not remove the disabled flag and preserve revoked approval';
  END IF;
  access_state := public.admin_set_coach_access(admin_id, assistant_id, 'disable');
  IF access_state -> 'is_approved' IS DISTINCT FROM 'false'::jsonb
     OR access_state ->> 'disabled_at' IS NULL THEN
    RAISE EXCEPTION 'Disable did not return the assistant''s disabled state';
  END IF;
  access_state := public.admin_set_coach_access(admin_id, inviting_head_id, 'disable');
  IF access_state -> 'is_approved' IS DISTINCT FROM 'false'::jsonb
     OR access_state ->> 'disabled_at' IS NULL THEN
    RAISE EXCEPTION 'Disable did not return the head coach''s disabled state';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  admin_id uuid := current_setting('roster_actions.admin')::uuid;
  head_id uuid := current_setting('coach_access_test.head')::uuid;
  assistant_id uuid := current_setting('coach_access_test.assistant')::uuid;
  disabled_id uuid := current_setting('coach_access_test.disabled')::uuid;
  head_link uuid := current_setting('coach_access_test.head_link')::uuid;
  inviting_head_id uuid := current_setting('coach_access_test.inviting_head')::uuid;
  inviting_link uuid := current_setting('coach_access_test.inviting_link')::uuid;
  routine regprocedure := 'public.admin_set_coach_access(uuid,uuid,text)'::regprocedure;
  fixture record;
BEGIN
  FOR fixture IN SELECT * FROM (VALUES
    ('admin_coach_revoke', head_id),
    ('admin_coach_restore', head_id),
    ('admin_coach_disable', assistant_id),
    ('admin_coach_disable', inviting_head_id),
    ('admin_coach_enable', disabled_id)
  ) AS cases(action, target_id)
  LOOP
    IF (SELECT count(*) FROM public.activity_logs WHERE user_id = admin_id
        AND action = fixture.action AND entity_type = 'profiles' AND entity_id = fixture.target_id
        AND metadata = jsonb_build_object('coach_id', fixture.target_id)) <> 1 THEN
      RAISE EXCEPTION 'Action % did not write exactly one coach access audit row', fixture.action;
    END IF;
  END LOOP;

  FOR fixture IN SELECT * FROM (VALUES
    (head_link, head_id, assistant_id, 'admin'),
    (inviting_link, inviting_head_id, NULL::uuid, 'head_disabled')
  ) AS cases(link_id, head_id, assistant_id, reason)
  LOOP
    IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = fixture.link_id
        AND status = 'ended' AND ended_by = admin_id AND end_reason = fixture.reason)
     OR (SELECT count(*) FROM public.activity_logs WHERE user_id = admin_id
        AND action = 'coach_assistant_ended' AND entity_type = 'coach_assistants'
        AND entity_id = fixture.link_id
        AND metadata = jsonb_build_object('head_coach_id', fixture.head_id,
          'assistant_id', fixture.assistant_id, 'end_reason', fixture.reason)
          || CASE WHEN fixture.assistant_id IS NULL THEN '{}'::jsonb
             ELSE '{"assistant_disabled":true,"released_monday_coach_id":null}'::jsonb END) <> 1 THEN
      RAISE EXCEPTION 'Disable did not end and audit the assistant link with reason %', fixture.reason;
    END IF;
  END LOOP;

  IF NOT has_function_privilege('coach_admin', routine::oid, 'EXECUTE')
     OR has_function_privilege('coach_app', routine::oid, 'EXECUTE')
     OR has_function_privilege('anon', routine::oid, 'EXECUTE')
     OR has_function_privilege('authenticated', routine::oid, 'EXECUTE')
     OR has_function_privilege('service_role', routine::oid, 'EXECUTE')
     OR EXISTS (
       SELECT FROM pg_proc proc CROSS JOIN LATERAL aclexplode(proc.proacl) acl
       WHERE proc.oid = routine::oid AND (proc.prosecdef OR (acl.grantee = 0 AND acl.privilege_type = 'EXECUTE'))
     ) THEN
    RAISE EXCEPTION 'Coach access function privileges do not match the workload contract';
  END IF;
END;
$test$;

-- Both browser sessions use the authenticated database role, including admins.
SET LOCAL ROLE authenticated;
DO $test$
DECLARE
  actor_id uuid;
  reserved_action text;
BEGIN
  FOREACH actor_id IN ARRAY ARRAY[
    current_setting('roster_actions.spare')::uuid,
    current_setting('roster_actions.admin')::uuid
  ] LOOP
    PERFORM set_config('request.jwt.claims',
      jsonb_build_object('role', 'authenticated', 'sub', actor_id)::text, true);

    INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
    VALUES (actor_id, 'team_created', 'teams', gen_random_uuid(), '{}'::jsonb);
    IF NOT FOUND THEN RAISE EXCEPTION 'An ordinary authenticated audit insert was not recorded'; END IF;

    FOREACH reserved_action IN ARRAY ARRAY[
      'coach_assistant_designated', 'coach_assistant_activated',
      'coach_assistant_ended', 'admin_roster_transferred'
    ] LOOP
      BEGIN
        INSERT INTO public.activity_logs (user_id, action, entity_type, entity_id, metadata)
        VALUES (actor_id, reserved_action, 'profiles', gen_random_uuid(), '{}'::jsonb);
        RAISE EXCEPTION 'Authenticated session inserted reserved action %', reserved_action;
      EXCEPTION WHEN insufficient_privilege THEN NULL;
      END;
    END LOOP;
  END LOOP;
END;
$test$;
RESET ROLE;

DO $test$
BEGIN
  IF NOT EXISTS (
    SELECT FROM pg_policies
    WHERE schemaname = 'public' AND tablename = 'activity_logs'
      AND policyname = 'authenticated_reserve_roster_audit_actions'
      AND permissive = 'RESTRICTIVE' AND cmd = 'INSERT'
      AND roles = ARRAY['authenticated']::name[]
  ) THEN
    RAISE EXCEPTION 'Expected a restrictive INSERT policy for the authenticated role only';
  END IF;
  RAISE NOTICE 'Coach and admin sessions cannot insert the four reserved roster audit actions; ordinary and workload audit inserts pass.';
END;
$test$;

-- The disposable replay lacks these legacy production grants. Both roll back.
GRANT DELETE ON public.teams TO authenticated;
GRANT SELECT ON public.game_platform_teams TO authenticated;

DO $test$
DECLARE
  admin_id uuid := current_setting('roster_actions.admin')::uuid;
  head_id uuid := current_setting('coach_access_test.head')::uuid;
  assistant_id uuid := gen_random_uuid();
  link_id uuid;
  unsynced_team uuid := gen_random_uuid();
  primary_bound_team uuid := gen_random_uuid();
  mapping_bound_team uuid := gen_random_uuid();
  ended_assistant_team uuid := gen_random_uuid();
BEGIN
  PERFORM set_config('request.jwt.claims', '{}', true);
  INSERT INTO auth.users (id, email, invited_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
  VALUES (assistant_id, assistant_id::text || '@fixture.invalid', now(), now(), '{"provider":"email"}', '{}');

  INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
  VALUES (head_id, assistant_id, assistant_id::text || '@fixture.invalid', 'active', now())
  RETURNING id INTO link_id;

  INSERT INTO public.teams (id, coach_id, name, game_platform_id)
  VALUES (unsynced_team, head_id, 'Unsynced deletion fixture', NULL),
         (primary_bound_team, head_id, 'Primary binding fixture', 'fixture-primary'),
         (mapping_bound_team, head_id, 'Mapping binding fixture', NULL),
         (ended_assistant_team, head_id, 'Former assistant fixture', NULL);
  INSERT INTO public.game_platform_teams (team_id, synced_team_id)
  VALUES (unsynced_team, NULL), (mapping_bound_team, 'fixture-mapping');

  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', assistant_id)::text, true);

  DELETE FROM public.teams WHERE id = unsynced_team;
  IF NOT FOUND THEN RAISE EXCEPTION 'Active assistant could not delete an unsynced team'; END IF;

  DELETE FROM public.teams WHERE id = primary_bound_team;
  IF FOUND THEN RAISE EXCEPTION 'Active assistant deleted a team with a primary sync binding'; END IF;

  DELETE FROM public.teams WHERE id = mapping_bound_team;
  IF FOUND THEN RAISE EXCEPTION 'Active assistant deleted a team with a mapping sync binding'; END IF;

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', head_id)::text, true);
  DELETE FROM public.teams WHERE id = primary_bound_team;
  IF NOT FOUND THEN RAISE EXCEPTION 'Head coach lost permission to delete a synced team'; END IF;

  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', admin_id)::text, true);
  DELETE FROM public.teams WHERE id = mapping_bound_team;
  IF NOT FOUND THEN RAISE EXCEPTION 'Admin lost permission to delete a synced team'; END IF;

  RESET ROLE;
  SET LOCAL ROLE coach_admin;
  PERFORM set_config('request.jwt.claims', '{"role":"coach_admin"}', true);
  PERFORM public.end_assistant(admin_id, link_id, 'admin');

  RESET ROLE;
  SET LOCAL ROLE authenticated;
  PERFORM set_config('request.jwt.claims',
    jsonb_build_object('role', 'authenticated', 'sub', assistant_id)::text, true);
  DELETE FROM public.teams WHERE id = ended_assistant_team;
  IF FOUND THEN RAISE EXCEPTION 'Ended assistant deleted a team from the former roster'; END IF;

  RESET ROLE;
  IF NOT EXISTS (SELECT FROM public.teams WHERE id = ended_assistant_team)
     OR EXISTS (SELECT FROM public.teams WHERE id IN (unsynced_team, primary_bound_team, mapping_bound_team)) THEN
    RAISE EXCEPTION 'Team deletion fixture did not end in the expected state';
  END IF;
  RAISE NOTICE 'Authenticated DELETE: active assistant unsynced allowed, both sync bindings denied, head coach and admin allowed, ended assistant denied.';
END;
$test$;

ROLLBACK;
