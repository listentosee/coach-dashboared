BEGIN;

SET LOCAL lock_timeout = '5s';

GRANT INSERT, SELECT ON TABLE public.game_handles TO coach_admin;

CREATE POLICY central_admin_select_game_handles
  ON public.game_handles FOR SELECT TO coach_admin USING (true);
CREATE POLICY central_admin_insert_game_handles
  ON public.game_handles FOR INSERT TO coach_admin WITH CHECK (true);

COMMIT;
