BEGIN;

SET LOCAL lock_timeout = '5s';

ALTER TABLE public.competitor_announcement_campaigns
  ADD COLUMN post_to_dashboard boolean NOT NULL DEFAULT false,
  ADD COLUMN audience_coach_id uuid REFERENCES public.profiles(id),
  ADD COLUMN published_at timestamptz,
  ADD CONSTRAINT competitor_announcement_campaigns_dashboard_publication_check
    CHECK (published_at IS NULL OR (post_to_dashboard AND status <> 'draft'));

GRANT SELECT (post_to_dashboard, audience_coach_id, published_at)
  ON TABLE public.competitor_announcement_campaigns TO coach_student;

ALTER POLICY central_student_select_competitor_announcement_campaigns
  ON public.competitor_announcement_campaigns
  USING (post_to_dashboard AND published_at IS NOT NULL);

COMMIT;
