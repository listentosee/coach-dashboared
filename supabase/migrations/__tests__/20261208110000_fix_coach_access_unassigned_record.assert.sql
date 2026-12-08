\set ON_ERROR_STOP on
-- Run only on an isolated replay, in its own session. All fixtures roll back.
-- The first admin_set_coach_access call in this session must be a non-Disable
-- action: PL/pgSQL fails on a never-assigned record only when it first prepares
-- the expression, so an earlier Disable in the same session hides the defect.
BEGIN;

SELECT gen_random_uuid() AS admin, gen_random_uuid() AS coach,
       gen_random_uuid() AS head, gen_random_uuid() AS assistant \gset
SELECT set_config('coach_access_fix.admin', :'admin', true),
       set_config('coach_access_fix.coach', :'coach', true),
       set_config('coach_access_fix.head', :'head', true),
       set_config('coach_access_fix.assistant', :'assistant', true) \g /dev/null

INSERT INTO auth.users (id, email, invited_at, email_confirmed_at, raw_app_meta_data, raw_user_meta_data)
SELECT id, id::text || '@fixture.invalid', now(), now(), '{"provider":"email"}', '{}'
FROM unnest(ARRAY[:'admin', :'coach', :'head', :'assistant']::uuid[]) fixture(id);
UPDATE public.profiles SET role = 'admin' WHERE id = :'admin';
UPDATE public.profiles SET is_approved = true WHERE id IN (:'coach', :'head');
UPDATE public.profiles SET is_approved = false WHERE id = :'assistant';
INSERT INTO public.coach_assistants (head_coach_id, assistant_id, invited_email, status, activated_at)
VALUES (:'head', :'assistant', :'assistant' || '@fixture.invalid', 'active', now())
RETURNING id AS link \gset
SELECT set_config('coach_access_fix.link', :'link', true) \g /dev/null

SET LOCAL ROLE coach_admin;
DO $test$
DECLARE
  admin_id uuid := current_setting('coach_access_fix.admin')::uuid;
  coach_id uuid := current_setting('coach_access_fix.coach')::uuid;
  assistant_id uuid := current_setting('coach_access_fix.assistant')::uuid;
  access_state jsonb;
BEGIN
  access_state := public.admin_set_coach_access(admin_id, coach_id, 'revoke');
  IF access_state IS DISTINCT FROM '{"is_approved":false,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Revoke failed as the first call of a session';
  END IF;
  access_state := public.admin_set_coach_access(admin_id, coach_id, 'restore');
  IF access_state IS DISTINCT FROM '{"is_approved":true,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Restore failed';
  END IF;
  -- Disable with no assistant link: the link audit row must be skipped.
  access_state := public.admin_set_coach_access(admin_id, coach_id, 'disable');
  IF access_state ->> 'disabled_at' IS NULL THEN RAISE EXCEPTION 'Disable failed'; END IF;
  access_state := public.admin_set_coach_access(admin_id, coach_id, 'enable');
  IF access_state IS DISTINCT FROM '{"is_approved":false,"disabled_at":null,"retired_assistant_id":null}'::jsonb THEN
    RAISE EXCEPTION 'Enable failed';
  END IF;
  -- Disable an active assistant: the link ends and gets its own audit row.
  access_state := public.admin_set_coach_access(admin_id, assistant_id, 'disable');
  IF access_state ->> 'disabled_at' IS NULL THEN RAISE EXCEPTION 'Assistant disable failed'; END IF;
END;
$test$;
RESET ROLE;

DO $test$
DECLARE
  admin_id uuid := current_setting('coach_access_fix.admin')::uuid;
  coach_id uuid := current_setting('coach_access_fix.coach')::uuid;
  head_id uuid := current_setting('coach_access_fix.head')::uuid;
  assistant_id uuid := current_setting('coach_access_fix.assistant')::uuid;
  link_id uuid := current_setting('coach_access_fix.link')::uuid;
BEGIN
  IF (SELECT array_agg(action ORDER BY action) FROM public.activity_logs
      WHERE user_id = admin_id AND entity_type = 'profiles' AND entity_id = coach_id)
     IS DISTINCT FROM ARRAY['admin_coach_disable','admin_coach_enable','admin_coach_restore','admin_coach_revoke'] THEN
    RAISE EXCEPTION 'Coach access audit rows are not one per action';
  END IF;
  IF NOT EXISTS (SELECT FROM public.coach_assistants
                 WHERE id = link_id AND status = 'ended' AND end_reason = 'admin') THEN
    RAISE EXCEPTION 'Disabling the assistant did not end the link';
  END IF;
  IF (SELECT count(*) FROM public.activity_logs
      WHERE user_id = admin_id AND action = 'coach_assistant_ended' AND entity_id = link_id
        AND metadata = jsonb_build_object('head_coach_id', head_id, 'assistant_id', assistant_id,
                                          'end_reason', 'admin', 'assistant_disabled', true,
                                          'released_monday_coach_id', NULL)) <> 1 THEN
    RAISE EXCEPTION 'The ended link has no matching audit row';
  END IF;
  IF (SELECT count(*) FROM public.activity_logs WHERE action = 'coach_assistant_ended'
      AND user_id = admin_id) <> 1 THEN
    RAISE EXCEPTION 'A link audit row was written without an ended link';
  END IF;
END;
$test$;

ROLLBACK;
