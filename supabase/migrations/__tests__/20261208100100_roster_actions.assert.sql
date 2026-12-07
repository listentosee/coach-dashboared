\set ON_ERROR_STOP on
-- Run only on an isolated replay. All fixtures roll back.
BEGIN;

SELECT gen_random_uuid() AS admin, gen_random_uuid() AS old_coach,
       gen_random_uuid() AS promoted, gen_random_uuid() AS recipient,
       gen_random_uuid() AS another_head, gen_random_uuid() AS another_assistant,
       gen_random_uuid() AS ineligible, gen_random_uuid() AS spare,
       gen_random_uuid() AS student, gen_random_uuid() AS team \gset

SELECT set_config('roster_actions.admin', :'admin', true),
       set_config('roster_actions.old_coach', :'old_coach', true),
       set_config('roster_actions.promoted', :'promoted', true),
       set_config('roster_actions.recipient', :'recipient', true),
       set_config('roster_actions.another_head', :'another_head', true),
       set_config('roster_actions.another_assistant', :'another_assistant', true),
       set_config('roster_actions.ineligible', :'ineligible', true),
       set_config('roster_actions.spare', :'spare', true),
       set_config('roster_actions.student', :'student', true),
       set_config('roster_actions.team', :'team', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
SELECT id, id::text || '@fixture.invalid', now(), now(), '{"provider":"email"}', '{}'
FROM unnest(ARRAY[
  :'admin', :'old_coach', :'promoted', :'recipient', :'another_head', :'another_assistant',
  :'ineligible', :'spare'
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

  IF public.end_assistant(coach_id, other_link, 'head_coach') IS DISTINCT FROM jsonb_build_object('link_id', other_link) THEN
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
    PERFORM public.designate_assistant(head_id, head_id::text || '@fixture.invalid', head_id);
    RAISE EXCEPTION 'A coach designated themself';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.designate_assistant(head_id, 'fixture-roster@fixture.invalid', current_setting('roster_actions.old_coach')::uuid);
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
  PERFORM public.end_assistant(head_id, invitation_id, 'head_coach');

  outcome := public.designate_assistant(head_id, upper(registered_id::text) || '@FIXTURE.INVALID', registered_id);
  IF outcome ->> 'status' IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'A verified registered candidate was not activated at designation';
  END IF;
  PERFORM set_config('roster_actions.direct_link', outcome ->> 'link_id', true);
END;
$test$;
RESET ROLE;

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
SELECT public.end_assistant(:'admin', current_setting('roster_actions.direct_link')::uuid, 'admin') \g /dev/null
RESET ROLE;

DO $test$
DECLARE
  head_id uuid := current_setting('roster_actions.spare')::uuid;
  registered_id uuid := current_setting('roster_actions.ineligible')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.activity_logs WHERE user_id = head_id AND action = 'coach_assistant_designated') <> 2
     OR (SELECT count(*) FROM public.activity_logs WHERE user_id = registered_id AND action = 'coach_assistant_activated') <> 2
     OR NOT EXISTS (SELECT FROM public.activity_logs
        WHERE user_id = current_setting('roster_actions.admin')::uuid AND action = 'coach_assistant_ended'
          AND entity_id = current_setting('roster_actions.direct_link')::uuid AND metadata ->> 'end_reason' = 'admin') THEN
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
  promoted_id uuid := current_setting('roster_actions.promoted')::uuid;
BEGIN
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, promoted_id);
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
  outcome := public.admin_transfer_roster(actor_id, source_id, promoted_id);
  IF outcome IS DISTINCT FROM
     '{"competitors_moved":1,"teams_moved":1,"assistant_outcome":"promoted","promoted":true}'::jsonb THEN
    RAISE EXCEPTION 'Promotion returned the wrong result';
  END IF;
  IF NOT EXISTS (SELECT FROM public.profiles WHERE id = promoted_id AND is_approved)
     OR EXISTS (SELECT FROM public.profiles WHERE id = source_id AND (is_approved OR disabled_at IS NOT NULL))
     OR NOT EXISTS (SELECT FROM public.competitors WHERE id = current_setting('roster_actions.student')::uuid AND coach_id = promoted_id)
     OR NOT EXISTS (SELECT FROM public.teams WHERE id = current_setting('roster_actions.team')::uuid AND coach_id = promoted_id)
     OR NOT EXISTS (SELECT FROM public.coach_assistants
                    WHERE id = current_setting('roster_actions.promotion_link')::uuid AND status = 'ended' AND end_reason = 'promoted') THEN
    RAISE EXCEPTION 'Promotion did not move the roster and end the assistant link atomically';
  END IF;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, recipient_id);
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
  promoted_id uuid := current_setting('roster_actions.promoted')::uuid;
BEGIN
  IF (SELECT count(*) FROM public.activity_logs WHERE action = 'admin_roster_transferred' AND entity_id = source_id) <> 1
     OR NOT EXISTS (SELECT FROM public.activity_logs
         WHERE action = 'admin_roster_transferred' AND user_id = actor_id AND entity_id = source_id
           AND metadata = jsonb_build_object('from_coach_id', source_id, 'to_coach_id', promoted_id,
               'competitors_moved', 1, 'teams_moved', 1, 'assistant_outcome', 'promoted')) THEN
    RAISE EXCEPTION 'Promotion did not write its single audit row with the documented fields';
  END IF;
END;
$test$;


INSERT INTO public.competitors (coach_id, first_name, last_name)
VALUES (:'another_head', 'Other fixture', 'Competitor');
INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'another_head', :'another_assistant', :'another_assistant' || '@fixture.invalid', 'active', now())
RETURNING id AS next_link \gset
SELECT set_config('roster_actions.next_link', :'next_link', true) \g /dev/null

SET LOCAL ROLE coach_admin;
SELECT set_config('request.jwt.claims', '{"role":"coach_admin"}', true) \g /dev/null
DO $test$
DECLARE
  actor_id uuid := current_setting('roster_actions.admin')::uuid;
  source_id uuid := current_setting('roster_actions.another_head')::uuid;
  recipient_id uuid := current_setting('roster_actions.recipient')::uuid;
  roster_owner uuid := current_setting('roster_actions.promoted')::uuid;
  outcome jsonb;
BEGIN
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, source_id, roster_owner);
    RAISE EXCEPTION 'Transferred to a coach who already owns a roster';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  BEGIN
    PERFORM public.admin_transfer_roster(actor_id, roster_owner, current_setting('roster_actions.another_assistant')::uuid);
    RAISE EXCEPTION 'Transferred to another coach assistant';
  EXCEPTION WHEN check_violation THEN NULL;
  END;
  outcome := public.admin_transfer_roster(actor_id, source_id, recipient_id);
  IF outcome IS DISTINCT FROM
     '{"competitors_moved":1,"teams_moved":0,"assistant_outcome":"transfer","promoted":false}'::jsonb THEN
    RAISE EXCEPTION 'A non-promotion transfer returned the wrong result';
  END IF;
  IF NOT EXISTS (SELECT FROM public.coach_assistants WHERE id = current_setting('roster_actions.next_link')::uuid
       AND status = 'ended' AND end_reason = 'transfer') THEN
    RAISE EXCEPTION 'A non-promotion transfer did not end the open link';
  END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  routine regprocedure;
BEGIN
  FOREACH routine IN ARRAY ARRAY[
    'public.designate_assistant(uuid,text,uuid)'::regprocedure,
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

ROLLBACK;
